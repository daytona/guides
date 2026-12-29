/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import { KiroSession } from './session.js'

dotenv.config()

async function main() {
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    console.error('Create a .env file with your Daytona API key (see .env.example)')
    process.exit(1)
  }

  const daytona = new Daytona({ apiKey })

  let sandbox: Sandbox | undefined
  let creating: Promise<Sandbox> | undefined
  let session: KiroSession | undefined
  let exiting: Promise<void> | undefined

  // Cleanup handler: ends the session and deletes the sandbox, then exits. However often it is
  // called, it cleans up once and exits only after the sandbox delete has finished.
  const cleanup = (exitCode = 0) =>
    (exiting ??= (async () => {
      console.log('\nCleaning up...')
      // Restoring the terminal must not keep the sandbox from being deleted, so each step
      // catches its own errors
      try {
        if (session) await session.cleanup()
      } catch (e) {
        console.error('Error during cleanup:', e)
      }
      try {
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
    // The default sandbox image has no Node.js, so the sandbox boots from the
    // official Node.js image, which lets the agent run JavaScript as well as Python.
    // Pulling the same reference again returns the image already registered, so
    // the pull is quick after the first run.
    console.log('Creating sandbox...')
    const image = await daytona.v2.images.pull('node:22-bookworm')
    creating = daytona.v2.create(image.id, {
      // Delete the sandbox one hour after creation, even if this script never
      // cleans up. Raise timeoutSeconds for longer sessions.
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating

    // The installer prints a colored, TTY-oriented summary and can exit non-zero in a
    // non-interactive shell even when the binary installed fine, so its exit code is
    // ignored. The version check uses the absolute path `$HOME/.local/bin/kiro-cli` so
    // it does not depend on the sandbox shell's PATH, and the install's combined
    // stdout+stderr is surfaced on failure for diagnostics.
    console.log('Installing Kiro CLI...')
    const install = await sandbox.exec('curl -fsSL https://cli.kiro.dev/install | bash')
    const version = await sandbox.exec('"$HOME/.local/bin/kiro-cli" --version')
    if (version.exitCode !== 0) {
      throw new Error(
        'Kiro CLI did not install correctly.\n' +
          `Install output:\n${install.output}\n` +
          `Version check output:\n${version.output}`,
      )
    }

    console.log('Starting Kiro CLI...')
    session = new KiroSession(sandbox)
    await session.initialize()

    console.log('\nLog in to Kiro to continue (any plan works, including the free tier).')
    console.log('Pick a provider, open the URL that appears below, and approve the sign-in in your browser.\n')
    await session.login()

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    // Ctrl+C at the prompt (readline turns it into its own SIGINT event in a terminal)
    rl.on('SIGINT', () => cleanup())

    console.log('\nAgent ready. Press Ctrl+C at any time to exit.\n')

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
    // Deleting the sandbox on Ctrl+C also closes the PTY of a turn in flight, which
    // ends that turn with a connection error; the cleanup already under way exits.
    if (exiting) return
    console.error(error)
    await cleanup(1)
  }
}

main().catch(console.error)
