/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import { ensureSecret, SECRET_NAME } from './secret.js'
import { GeminiSession } from './session.js'

dotenv.config()

async function main() {
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    console.error('Create a .env file with your Daytona API key (see .env.example)')
    process.exit(1)
  }

  const daytona = new Daytona({ apiKey })

  // Store the Gemini key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, process.env.GEMINI_API_KEY)
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }

  let sandbox: Sandbox | undefined
  let creating: Promise<Sandbox> | undefined
  let session: GeminiSession | undefined
  let exiting: Promise<void> | undefined

  // Cleanup handler: ends the session and deletes the sandbox, then exits. However often it is
  // called, it cleans up once and exits only after the sandbox delete has finished.
  const cleanup = (exitCode = 0) =>
    (exiting ??= (async () => {
      try {
        console.log('\nCleaning up...')
        if (session) await session.cleanup()
        // On a signal during sandbox creation, wait for the sandbox, then delete it.
        const created = sandbox ?? (await creating?.catch(() => undefined))
        if (created) await created.delete()
      } catch (e) {
        console.error('Error during cleanup:', e)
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
    // Attach the Gemini Secret at create time so the CLI runs headless with no
    // browser OAuth. GEMINI_CLI_TRUST_WORKSPACE bypasses the CLI's workspace-trust prompt,
    // which otherwise blocks headless runs in a fresh sandbox directory.
    // The default sandbox image has no Node.js, so the sandbox boots from the
    // official Node.js image. Pulling the same reference again returns the
    // image already registered, so the pull is quick after the first run.
    console.log('Creating sandbox...')
    const image = await daytona.v2.images.pull('node:22-bookworm')
    creating = daytona.v2.create(image.id, {
      env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' },
      // GEMINI_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on HTTPS requests to generativelanguage.googleapis.com
      secrets: [{ name: SECRET_NAME, env: 'GEMINI_API_KEY' }],
      // Delete the sandbox one hour after creation, even if this script never
      // cleans up. Raise timeoutSeconds for longer sessions.
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating

    console.log('Installing Gemini CLI...')
    const install = await sandbox.exec('npm install -g @google/gemini-cli')
    if (install.exitCode !== 0) {
      throw new Error('Error installing Gemini CLI: ' + install.output)
    }

    console.log('Starting Gemini CLI...\n')
    session = new GeminiSession(sandbox)
    await session.initialize()

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    // Ctrl+C at the prompt (readline turns it into its own SIGINT event in a terminal)
    rl.on('SIGINT', () => cleanup())

    console.log('Agent ready. Press Ctrl+C at any time to exit.\n')

    // The prompt loop ends when stdin closes (Ctrl+D or the end of piped input), after the current turn
    rl.setPrompt('User: ')
    rl.prompt()
    for await (const prompt of rl) {
      if (prompt.trim()) {
        await session.processPrompt(prompt)
      }
      rl.prompt()
    }
    await cleanup()
  } catch (error) {
    // Ctrl+C starts cleanup, which marks the session closed before the PTY closes, so a
    // turn in flight is not rejected. If cleanup is already running, leave it to finish.
    if (exiting) return
    console.error(error)
    await cleanup(1)
  }
}

main().catch(console.error)
