/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import { ensureSecret, SECRET_NAME } from './secret.js'
import { KimiSession } from './session.js'

dotenv.config()

async function main() {
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    console.error('Create a .env file with your Daytona API key (see .env.example)')
    process.exit(1)
  }

  const daytona = new Daytona({ apiKey })

  // Store the Kimi key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, process.env.KIMI_API_KEY)
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }

  let sandbox: Sandbox | undefined
  let creating: Promise<Sandbox> | undefined
  let session: KimiSession | undefined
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
    // Inject the Kimi settings at create time so the CLI runs headless with no
    // browser login or device flow. All three variables are required: with no config
    // file present, the CLI builds its LLM provider entirely from the environment, and
    // it refuses to start a turn ("LLM not set") unless the base URL and model name are
    // also set. The base URL host must be one of the Secret's ALLOWED_DOMAINS.
    // The default sandbox image (Debian with Python 3.12 and pip) has what the
    // Kimi CLI needs; the CLI requires Python 3.12 or newer.
    console.log('Creating sandbox...')
    creating = daytona.v2.create({
      env: {
        KIMI_BASE_URL: 'https://api.moonshot.ai/v1',
        KIMI_MODEL_NAME: 'kimi-k3',
      },
      // KIMI_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on HTTPS requests to api.moonshot.ai
      secrets: [{ name: SECRET_NAME, env: 'KIMI_API_KEY' }],
      // Delete the sandbox one hour after creation, even if this script never
      // cleans up. Raise timeoutSeconds for longer sessions.
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating

    // pip's exit code is a reliable success signal, so it is asserted directly.
    // `--user` installs into the sandbox user's home even as root, so the version
    // check can use the absolute path `$HOME/.local/bin/kimi` (where pip's user
    // install drops the entrypoint) and does not depend on the sandbox shell's PATH.
    // kimi-cli 1.52.0 only prints a deprecation notice in favor of the new Kimi Code
    // CLI, so the install pins 1.51.0, the last release that runs prompts.
    console.log('Installing Kimi CLI...')
    const install = await sandbox.exec('pip install --user kimi-cli==1.51.0')
    if (install.exitCode !== 0) {
      throw new Error('Error installing Kimi CLI: ' + install.output)
    }
    const version = await sandbox.exec('"$HOME/.local/bin/kimi" --version')
    if (version.exitCode !== 0) {
      throw new Error(
        'Kimi CLI did not install correctly.\n' +
          `Install output:\n${install.output}\n` +
          `Version check output:\n${version.output}`,
      )
    }

    console.log('Starting Kimi CLI...')
    session = new KimiSession(sandbox)
    await session.initialize()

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
