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
  let creating: Promise<Sandbox> | undefined
  let exiting: Promise<void> | undefined

  // Delete sandbox and exit on Ctrl+C, end of input, a signal or an error. However often it is
  // called, it deletes the sandbox once and exits only after the delete has finished.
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
    // OpenCode needs Node.js, so the sandbox runs from the official Node.js image
    const image = await daytona.v2.images.pull('node:22-bookworm')
    creating = daytona.v2.create(image.id, {
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating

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
    rl.on('SIGINT', () => cleanup())

    // The prompt loop ends when stdin closes (Ctrl+D or the end of piped input)
    rl.setPrompt('User: ')
    rl.prompt()
    for await (const query of rl) {
      if (query.trim()) {
        await session.runQuery(query)

        // Make the web services the agent started reachable through their preview URLs
        // (private: the browser asks you to sign in to Daytona)
        const { items: listeningPorts } = await sandbox.ports.list()
        for (const port of listeningPorts) {
          if (port >= 3000 && port <= 9999) await sandbox.ports.expose(port)
        }
        console.log('')
      }
      rl.prompt()
    }
    await cleanup()
  } catch (error) {
    // Deleting the sandbox in the cleanup handler ends a running query's requests
    if (!exiting) console.error('An error occurred:', error)
    await cleanup(1)
  }
}

main().catch(console.error)
