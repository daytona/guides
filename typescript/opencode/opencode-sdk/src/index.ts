/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED } from '@daytona/sdk/v2'
import type { Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import { Session } from './session.js'
import { Server } from './server.js'

dotenv.config()

// Create sandbox, start OpenCode server, and run an interactive query loop.
async function main(): Promise<void> {
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    process.exit(1)
  }

  const daytona = new Daytona({ apiKey })
  let sandbox: Sandbox | undefined

  // Delete sandbox and exit on Ctrl+C or error.
  const cleanup = async () => {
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
    console.log('Creating sandbox...')
    // OpenCode needs Node.js, so the sandbox runs from the official Node.js image
    const image = await daytona.v2.images.pull('node:22-bookworm')
    sandbox = await daytona.v2.create(image.id, {
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    process.once('SIGINT', cleanup)

    console.log('Installing OpenCode in sandbox...')
    const install = await sandbox.exec('npm i -g opencode-ai@1.19.6', { executionTimeoutSeconds: 300 })
    if (install.exitCode !== 0) throw new Error('Failed to install OpenCode: ' + install.stderr)

    // Start OpenCode server and wait until it is listening.
    const { baseUrl, token, ready } = await Server.start(sandbox)
    await ready
    console.log('Preview:', baseUrl)
    console.log('Press Ctrl+C at any time to exit.')

    // Create OpenCode session and run interactive prompt loop.
    const session = await Session.create(baseUrl, token)
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    rl.once('SIGINT', cleanup)

    while (true) {
      const query = await new Promise<string>((resolve) => rl.question('User: ', resolve))
      if (!query.trim()) continue
      await session.runQuery(query)

      // Make the web services the agent started reachable through their preview URLs
      // (private: the browser asks you to sign in to Daytona)
      const { items: listeningPorts } = await sandbox.ports.list()
      for (const port of listeningPorts) {
        if (port >= 3000 && port <= 9999) await sandbox.ports.expose(port)
      }
      console.log('')
    }
  } catch (error) {
    console.error('An error occurred:', error)
    try {
      if (sandbox) await sandbox.delete()
    } catch (e) {
      console.error('Error deleting sandbox:', e)
    }
    process.exit(1)
  }
}

main().catch(console.error)
