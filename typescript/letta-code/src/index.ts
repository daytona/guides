/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import { LettaSession } from './letta-session'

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

  // Check for Letta API key
  if (!process.env.SANDBOX_LETTA_API_KEY) {
    console.error('Error: SANDBOX_LETTA_API_KEY environment variable is not set')
    console.error('Please create a .env file with your Letta API key')
    process.exit(1)
  }

  // Initialize the Daytona client
  const daytona = new Daytona({ apiKey })

  let sandbox: Sandbox | undefined

  // Reusable cleanup handler to delete the sandbox on exit
  let exiting = false
  const cleanup = async () => {
    if (exiting) return
    exiting = true
    try {
      console.log('\nCleaning up...')
      if (sandbox) await sandbox.delete()
    } catch (e) {
      console.error('Error deleting sandbox:', e)
    } finally {
      process.exit(0)
    }
  }

  try {
    // Create a new Daytona sandbox from the official Node.js image, since Letta Code
    // is an npm package and the default sandbox image has no Node.js. Pulling the same
    // reference again returns the image already registered.
    console.log('Creating sandbox...')
    const image = await daytona.v2.images.pull('node:22-bookworm')
    sandbox = await daytona.v2.create(image.id, {
      env: { LETTA_API_KEY: process.env.SANDBOX_LETTA_API_KEY },
      // Delete the sandbox one hour after creation, even if this script never
      // cleans up. Raise timeoutSeconds for longer sessions.
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete' },
    })
    const activeSandbox = sandbox

    // Register cleanup handler on process exit
    process.once('SIGINT', cleanup)

    // Install Letta Code in the sandbox
    console.log('Installing Letta Code...')
    await sandbox.exec('npm install -g @letta-ai/letta-code@0.12.5').then((r) => {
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
      'Run services on a port between 3000 and 9999.',
      `When running services on localhost, they will be accessible as: ${previewUrlPattern}`,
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
    const lettaSession = new LettaSession(sandbox)
    await lettaSession.initialize(systemPrompt)

    // Set up readline interface for user input
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

    // Register cleanup handler on readline SIGINT
    rl.once('SIGINT', cleanup)

    // Start the interactive prompt loop
    while (true) {
      const prompt = await new Promise<string>((resolve) => rl.question('User: ', resolve))
      if (prompt.trim()) {
        await lettaSession.processPrompt(prompt)
        await exposeListeningPorts()
      }
    }
  } catch (error) {
    // Deleting the sandbox on Ctrl+C also closes the Letta Code PTY; the cleanup
    // already under way exits.
    if (exiting) return
    console.error(error)
    if (sandbox) await sandbox.delete()
    process.exit(1)
  }
}

main().catch(console.error)
