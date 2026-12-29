/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED } from '@daytona/sdk/v2'
import type { ProcessHandle, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'

// Load environment variables from .env file
dotenv.config()
import { ensureSecret, SECRET_NAME } from './secret'
import { renderMarkdown } from './utils'

// Printed by the sandbox agent (src/coding_agent.py) when it is ready for the next prompt
const TURN_END_MARKER = '__AGENT_TURN_END__'

// Stream the agent's output until it finishes the current turn
async function streamTurn(agent: ProcessHandle, cursor?: string): Promise<string> {
  let pending = ''
  for await (const event of agent.streamLogs(cursor ? { cursor } : {})) {
    if (event.type !== 'log') continue
    if (event.frame.channel === 'stderr') {
      process.stdout.write(renderMarkdown(event.frame.data))
      continue
    }
    pending += event.frame.data
    let newline: number
    while ((newline = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, newline)
      pending = pending.slice(newline + 1)
      // Resume the next turn's stream after this frame
      if (line === TURN_END_MARKER) return event.cursor
      process.stdout.write(renderMarkdown(line) + '\n')
    }
  }
  throw new Error('The agent process exited')
}

async function processPrompt(
  prompt: string,
  sandbox: Sandbox,
  agent: ProcessHandle,
  cursor: string,
): Promise<string> {
  console.log('Thinking...')

  // Send the prompt to the agent as one JSON-encoded line
  await agent.writeStdin(JSON.stringify(prompt) + '\n')
  const nextCursor = await streamTurn(agent, cursor)

  // Make the web services the agent started reachable through their preview URLs
  // (private: the browser asks you to sign in to Daytona)
  const { items: listeningPorts } = await sandbox.ports.list()
  for (const port of listeningPorts) {
    if (port === 80 || (port >= 3000 && port <= 9999)) await sandbox.ports.expose(port)
  }
  return nextCursor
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

  // Store the Anthropic key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, process.env.ANTHROPIC_API_KEY)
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
    // Create a new Daytona sandbox from the default image, which has Python 3.12 and pip
    console.log('Creating sandbox...')
    creating = daytona.v2.create({
      // ANTHROPIC_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on HTTPS requests to api.anthropic.com
      secrets: [{ name: SECRET_NAME, env: 'ANTHROPIC_API_KEY' }],
      // Claude Code is memory intensive, so we reserve 4 GiB of memory and 1 core (2 vCPUs)
      resources: { cpu: 1, memoryMib: 4096 },
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating

    // Install the Claude Agent SDK
    console.log('Installing Agent SDK...')
    const install = await sandbox.exec('python3 -m pip install claude-agent-sdk==0.2.200', {
      executionTimeoutSeconds: 300,
    })
    if (install.exitCode !== 0) throw new Error('Error installing Agent SDK: ' + install.stderr)

    // Upload the coding agent script and start it as a background process
    console.log('Initializing Agent SDK...')
    await sandbox.fs.uploadFile('src/coding_agent.py', '/tmp/coding_agent.py')
    const previewLink = await sandbox.ports.previewLink(80)
    // Resolve the home directory of the sandbox user (root: /root)
    const home = (await sandbox.exec('printf %s "$HOME"')).stdout
    const agent = await sandbox.process.start('python3 -u /tmp/coding_agent.py', {
      cwd: home,
      env: { PREVIEW_URL: previewLink.url },
      stdin: 'open',
    })
    let cursor = await streamTurn(agent)

    // Set up readline interface for user input
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

    // Register cleanup handler on readline SIGINT (Ctrl+C in a terminal)
    rl.on('SIGINT', () => cleanup())

    // Start the interactive prompt loop; it ends when stdin closes (Ctrl+D or the end of piped input)
    console.log('Press Ctrl+C at any time to exit.')
    rl.setPrompt('User: ')
    rl.prompt()
    for await (const prompt of rl) {
      if (prompt.trim()) cursor = await processPrompt(prompt, sandbox, agent, cursor)
      rl.prompt()
    }
    await cleanup()
  } catch (error) {
    // Deleting the sandbox in the cleanup handler ends a running turn's stream
    if (!exiting) console.error(error)
    await cleanup(1)
  }
}

main().catch(console.error)
