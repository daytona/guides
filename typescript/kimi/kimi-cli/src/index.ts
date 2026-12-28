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
  let session: KimiSession | undefined

  let exiting = false
  const cleanup = async (exitCode = 0) => {
    if (exiting) return
    exiting = true
    try {
      console.log('\nCleaning up...')
      if (session) await session.cleanup()
      if (sandbox) await sandbox.delete()
    } catch (e) {
      console.error('Error during cleanup:', e)
    } finally {
      process.exit(exitCode)
    }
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
    sandbox = await daytona.v2.create({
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

    process.once('SIGINT', () => cleanup())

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
    rl.once('SIGINT', () => cleanup())

    console.log('\nAgent ready. Press Ctrl+C at any time to exit.\n')

    while (true) {
      const prompt = await new Promise<string>((resolve) => rl.question('User: ', resolve))
      if (prompt.trim()) {
        await session.processPrompt(prompt)
      }
    }
  } catch (error) {
    // Deleting the sandbox on Ctrl+C also closes the PTY of a turn in flight, which
    // ends that turn with a connection error; the cleanup already under way exits.
    if (exiting) return
    console.error(error)
    await cleanup(1)
  }
}

main().catch(console.error)
