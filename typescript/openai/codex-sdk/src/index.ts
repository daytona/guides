/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED } from '@daytona/sdk/v2'
import type { Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'

// Load environment variables from .env file
dotenv.config()
import { ensureSecret, SECRET_NAME } from './secret'
import { renderMarkdown } from './utils'

async function processPrompt(prompt: string, sandbox: Sandbox): Promise<void> {
  console.log('Thinking...')

  // Run the agent as a background process, passing the prompt in its environment
  const agent = await sandbox.process.start('npm exec --prefix /tmp/agent tsx -- /tmp/agent/index.ts', {
    env: { PROMPT: prompt },
  })

  // Stream agent output as it arrives, until the agent process exits
  for await (const event of agent.streamLogs()) {
    if (event.type !== 'log') continue
    const text = event.frame.data.trim()
    if (!text) continue
    if (event.frame.channel === 'stderr') console.error(text)
    else console.log(renderMarkdown(text))
  }

  // Expose the web services the agent started, so their preview URLs open
  // (private: the browser asks you to sign in to Daytona)
  const { items: listeningPorts } = await sandbox.ports.list()
  for (const port of listeningPorts) {
    if (port >= 3000 && port <= 9999) await sandbox.ports.expose(port)
  }
}

async function main() {
  // Get the Daytona API key from environment variables
  const apiKey = process.env.DAYTONA_API_KEY

  if (!apiKey) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    console.error('Please create a .env file with your Daytona API key')
    process.exit(1)
  }

  // Initialize the Daytona client
  const daytona = new Daytona({ apiKey })

  // Store the OpenAI key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, process.env.OPENAI_API_KEY)
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }

  let sandbox: Sandbox | undefined
  let creating: Promise<Sandbox> | undefined
  let exiting: Promise<void> | undefined

  // Cleanup handler: deletes the sandbox, then exits. However often it is called, it deletes
  // the sandbox once and exits only after the delete has finished.
  const cleanup = (exitCode = 0) =>
    (exiting ??= (async () => {
      try {
        console.log('\nCleaning up...')
        // On a signal during sandbox creation, wait for the sandbox, then delete it
        const created = sandbox ?? (await creating?.catch(() => undefined))
        if (created) await created.delete()
      } catch (e) {
        console.error('Error deleting sandbox:', e)
      }
      process.exit(exitCode)
    })())

  // Register the cleanup handler for Ctrl+C, kill and a closed terminal before creating the sandbox.
  // The handlers stay registered, so a repeated signal cannot end the process while the sandbox is
  // being deleted. Ctrl+C is the normal way to exit (code 0); the others exit with 128 + the signal number.
  const exitCodes = { SIGINT: 0, SIGTERM: 143, SIGHUP: 129 }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => cleanup(exitCodes[signal]))
  }

  try {
    console.log('Creating sandbox...')
    // The agent needs Node.js, so the sandbox runs from the official Node.js image
    const image = await daytona.v2.images.pull('node:22-bookworm')
    creating = daytona.v2.create(image.id, {
      // OPENAI_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on HTTPS requests to api.openai.com
      secrets: [{ name: SECRET_NAME, env: 'OPENAI_API_KEY' }],
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating

    // Create the URL pattern for Daytona preview links
    // This is a URL where PORTNUMBER is a placeholder for the port number
    // We first generate a preview link with the dummy port 1234, then replace it with PORTNUMBER
    const previewLink = await sandbox.ports.previewLink(1234)
    const previewUrlPattern = previewLink.url.replace(/1234/, 'PORTNUMBER')

    // Resolve the home directory of the sandbox user (root: /root)
    const home = (await sandbox.exec('printf %s "$HOME"')).stdout

    // Configure the Codex system prompt
    const systemPrompt = [
      'You are running in a Daytona sandbox.',
      `Use the ${home} directory instead of /workspace for file operations.`,
      'Run services on a port between 3000 and 9999.',
      'Bind services to 0.0.0.0, not localhost or 127.0.0.1; for Vite dev servers also set server.allowedHosts: true.',
      'Start services in the background with setsid nohup <command> > <log file> 2>&1 & so they keep running after you finish.',
      'Before you finish, wait until each service you started responds on its port.',
      `When running services, they will be accessible as: ${previewUrlPattern}`,
    ].join(' ')
    const config = `developer_instructions = "${systemPrompt}"`
    await sandbox.fs.mkdir(`${home}/.codex`)
    await sandbox.fs.writeText(`${home}/.codex/config.toml`, config)

    // Upload the Node.js agent package into a temporary directory in the sandbox
    console.log('Installing Codex agent in sandbox...')
    await sandbox.fs.mkdir('/tmp/agent')
    await sandbox.fs.uploadFile('./agent/index.ts', '/tmp/agent/index.ts')
    await sandbox.fs.uploadFile('./agent/package.json', '/tmp/agent/package.json')
    const install = await sandbox.exec('npm install --prefix /tmp/agent', { executionTimeoutSeconds: 300 })
    if (install.exitCode !== 0) throw new Error(`Failed to install the agent: ${install.stderr}`)

    // Set up readline interface for user input
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

    // Register cleanup handler on readline SIGINT (Ctrl+C in a terminal)
    rl.on('SIGINT', () => cleanup())

    // Start the interactive prompt loop; it ends when stdin closes (Ctrl+D or the end of piped input)
    console.log('Press Ctrl+C at any time to exit.')
    rl.setPrompt('User: ')
    rl.prompt()
    for await (const prompt of rl) {
      if (prompt.trim()) await processPrompt(prompt, sandbox)
      rl.prompt()
    }
    await cleanup()
  } catch (error) {
    // Deleting the sandbox in the cleanup handler ends a running turn's log stream
    if (!exiting) console.error('An error occurred:', error)
    await cleanup(1)
  }
}

main().catch(console.error)
