/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import { LettaSession } from './letta-session'
import { ensureSecret, SECRET_NAME } from './secret'

// Load environment variables from .env file
dotenv.config()

async function main() {
  // Get the Daytona API key from environment variables
  const apiKey = process.env.DAYTONA_API_KEY

  if (!apiKey) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    console.error('Please create a .env file with your Daytona API key')
    process.exit(1)
  }

  // Check for the Letta API key, which this script uses on your machine to delete the agent on exit
  const lettaApiKey = process.env.LETTA_API_KEY
  if (!lettaApiKey) {
    console.error('Error: LETTA_API_KEY environment variable is not set')
    console.error('Please create a .env file with your Letta API key')
    process.exit(1)
  }

  // The model the agent runs on: any model handle your Letta organization can use
  const model = process.env.LETTA_MODEL || 'openai/gpt-5.4-mini'

  // Initialize the Daytona client
  const daytona = new Daytona({ apiKey })

  // Store the Letta key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, lettaApiKey)
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }

  let sandbox: Sandbox | undefined
  let creating: Promise<Sandbox> | undefined
  let lettaSession: LettaSession | undefined

  // Delete the Letta agent this run created, so repeated runs don't pile up agents
  // (Letta plans limit how many agents an organization can keep)
  const deleteAgent = async () => {
    const agentId = lettaSession?.agentId
    if (!agentId) return
    const response = await fetch(`https://api.letta.com/v1/agents/${agentId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${lettaApiKey}` },
      // Don't let a stalled request keep the script from exiting
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok && response.status !== 404) {
      throw new Error(`HTTP ${response.status} deleting Letta agent ${agentId}`)
    }
  }

  // Cleanup handler to delete the sandbox and the Letta agent on exit. However often it is
  // called, it cleans up once and exits only after both deletes have finished.
  let exiting: Promise<void> | undefined
  const cleanup = (exitCode = 0) =>
    (exiting ??= (async () => {
      console.log('\nCleaning up...')
      try {
        // On a signal during sandbox creation, wait for the sandbox, then delete it
        const created = sandbox ?? (await creating?.catch(() => undefined))
        if (created) await created.delete()
      } catch (e) {
        console.error('Error deleting sandbox:', e)
      }
      try {
        await deleteAgent()
      } catch (e) {
        console.error('Error deleting Letta agent:', e)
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
    // Create a new Daytona sandbox from the official Node.js image, since Letta Code
    // is an npm package and the default sandbox image has no Node.js. Pulling the same
    // reference again returns the image already registered.
    console.log('Creating sandbox...')
    const image = await daytona.v2.images.pull('node:22-bookworm')
    creating = daytona.v2.create(image.id, {
      // LETTA_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on HTTPS requests to api.letta.com
      secrets: [{ name: SECRET_NAME, env: 'LETTA_API_KEY' }],
      env: {
        // Keep the pinned Letta Code version: it otherwise updates itself to the latest
        // release every time it starts
        DISABLE_AUTOUPDATER: '1',
      },
      // Delete the sandbox one hour after creation, even if this script never
      // cleans up. Raise timeoutSeconds for longer sessions.
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating
    const activeSandbox = sandbox

    // Install Letta Code in the sandbox
    console.log('Installing Letta Code...')
    await sandbox.exec('npm install -g @letta-ai/letta-code@0.34.110').then((r) => {
      if (r.exitCode) throw new Error('Error installing Letta Code: ' + r.output)
    })

    // Create the URL pattern for Daytona preview links
    // This is a URL where {PORT} is a placeholder for the port number
    // We first generate a preview link with the dummy port 1234, then replace it with {PORT}
    const previewLink = await sandbox.ports.previewLink(1234)
    const previewUrlPattern = previewLink.url.replace(/1234/, '{PORT}')

    // Configure the system prompt
    const systemPrompt = [
      'You are running in a Daytona sandbox.',
      // Letta Code otherwise looks for a git repository to work in and asks for one
      'Create new projects in their own folder in the current directory; they need no git repository or worktree.',
      'Run services on a port between 3000 and 9999.',
      // Preview requests reach the server through the sandbox network with an internal
      // Host header, so a server bound to localhost or one that checks the host rejects them.
      'Bind servers to 0.0.0.0, not localhost or 127.0.0.1, and make dev servers that check the Host header accept any host.',
      'Vite rejects preview requests unless its config allows all hosts, and it has no command-line flag for that: before starting a Vite dev server, add server: { host: "0.0.0.0", allowedHosts: true } to the existing vite.config.* file, keeping its other settings, or create a vite.config.js with it if there is none.',
      `When running services, they will be accessible as: ${previewUrlPattern}`,
      'When starting a server, always give the user the preview URL to access it.',
    ].join(' ')

    // Expose the web services the agent started, so their preview URLs open
    // (private: the browser asks you to sign in to Daytona)
    const exposeListeningPorts = async () => {
      const { items: listeningPorts } = await activeSandbox.ports.list()
      for (const port of listeningPorts) {
        if (port >= 3000 && port <= 9999) await activeSandbox.ports.expose(port)
      }
    }

    // Start Letta Code using PTY for bidirectional communication
    lettaSession = new LettaSession(sandbox)
    await lettaSession.initialize(systemPrompt, model)
    const activeSession = lettaSession

    // Letta Code can also exit while the prompt waits for input: report it and clean up
    activeSession.exited.catch((error) => {
      if (exiting) return
      console.error(error)
      cleanup(1)
    })

    // Set up readline interface for user input
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

    // Register cleanup handler on readline SIGINT (Ctrl+C in a terminal)
    rl.on('SIGINT', () => cleanup())

    // Start the interactive prompt loop; it ends when stdin closes (Ctrl+D or the end of piped input)
    rl.setPrompt('User: ')
    rl.prompt()
    for await (const prompt of rl) {
      if (prompt.trim()) {
        await activeSession.processPrompt(prompt)
        await exposeListeningPorts()
      }
      rl.prompt()
    }
    await cleanup()
  } catch (error) {
    // Deleting the sandbox on Ctrl+C also closes the Letta Code PTY; the cleanup
    // already under way exits.
    if (exiting) return
    console.error(error)
    await cleanup(1)
  }
}

main().catch(console.error)
