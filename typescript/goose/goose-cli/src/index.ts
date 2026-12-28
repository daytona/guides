/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import { ensureSecret, SECRET_NAME } from './secret.js'
import { GooseSession, formatPreview } from './session.js'

dotenv.config()

async function main() {
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    console.error('Create a .env file with your Daytona API key (see .env.example)')
    process.exit(1)
  }

  const daytona = new Daytona({ apiKey })

  // Store the OpenAI key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, process.env.OPENAI_API_KEY)
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }

  let sandbox: Sandbox | undefined
  let session: GooseSession | undefined

  let exiting = false
  const cleanup = async (exitCode = 0) => {
    if (exiting) return
    exiting = true
    try {
      console.log('\nCleaning up...')
      if (session) await session.cleanup()
      // Deleting the sandbox also stops the servers started from Goose's start scripts.
      if (sandbox) await sandbox.delete()
    } catch (e) {
      console.error('Error during cleanup:', e)
    } finally {
      process.exit(exitCode)
    }
  }

  try {
    // Attach the OpenAI key and set a fixed provider/model at create time, since a fresh
    // sandbox has no `goose configure` history - without these, `goose run` would
    // fall back to an interactive setup wizard, which can't be answered headlessly.
    // GOOSE_MODE=auto approves tool calls automatically (otherwise each one would
    // block waiting for a confirmation we have no way to answer). GOOSE_DISABLE_KEYRING
    // avoids Goose trying to reach a desktop keyring service that doesn't exist in the
    // sandbox, falling back to file-based secret storage instead.
    // The Goose installer unpacks a .tar.bz2 archive and the default sandbox image
    // has no bzip2, so the sandbox boots from the official Node.js image, which has
    // bzip2 and Python and lets the agent run JavaScript as well. Pulling the same
    // reference again returns the image already registered, so the pull is quick
    // after the first run.
    console.log('Creating sandbox...')
    const image = await daytona.v2.images.pull('node:22-bookworm')
    sandbox = await daytona.v2.create(image.id, {
      env: {
        GOOSE_PROVIDER: 'openai',
        GOOSE_MODEL: 'gpt-4o',
        GOOSE_MODE: 'auto',
        GOOSE_DISABLE_KEYRING: '1',
      },
      // OPENAI_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on HTTPS requests to api.openai.com
      secrets: [{ name: SECRET_NAME, env: 'OPENAI_API_KEY' }],
      // Delete the sandbox one hour after creation, even if this script never
      // cleans up. Raise timeoutSeconds for longer sessions.
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })

    const activeSandbox = sandbox

    process.once('SIGINT', () => cleanup())

    console.log('Installing Goose CLI...')
    // CONFIGURE=false skips the installer's trailing `goose configure` step. Without
    // it, the script tries to run that interactively - `[ -r /dev/tty ]` reports true
    // in the sandbox's exec environment even though there is no real controlling
    // terminal attached, so the read fails instead of falling back cleanly.
    // The pipe hides a failed download (bash exits 0 on empty input), so the trailing
    // `goose --version` makes the exit code reflect whether Goose actually installed.
    const install = await activeSandbox.exec(
      'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash && $HOME/.local/bin/goose --version',
    )
    if (install.exitCode !== 0) {
      throw new Error('Error installing Goose CLI: ' + install.output)
    }

    // Daytona-aware system prompt, passed to Goose via its native --system flag.
    // We ask Goose to write server commands to start.sh instead of running them,
    // because `goose run` is a one-shot blocking command per turn: a foreground dev
    // server would never exit, so the turn (and the whole prompt loop) would hang.
    const previewLink = await activeSandbox.ports.previewLink(1234)
    const previewUrlPattern = previewLink.url.replace(/1234/, '{PORT}')
    // Goose works in the sandbox user's home directory (/root for the default root user).
    const home = (await activeSandbox.exec('printf %s "$HOME"')).stdout
    const defaultSystemPrompt = [
      'You are running in a Daytona sandbox.',
      'Run services on a port between 3000 and 9999.',
      // Preview requests reach the server through the sandbox network with an internal
      // Host header, so a server bound to localhost or one that checks the host rejects them.
      'Bind servers to 0.0.0.0, not localhost or 127.0.0.1, and make dev servers that check the Host header accept any host.',
      'For Vite, which has no command-line flag for allowedHosts, set server: { host: "0.0.0.0", allowedHosts: true } in its config: if the project has a vite.config.* file, edit it and keep its imports and plugins; otherwise create a vite.config.js.',
      `When running services, they will be accessible as: ${previewUrlPattern}`,
      'When you need to start a server, DO NOT run it directly.',
      `Instead, write only the server start command to ${home}/start.sh (one command, no markdown).`,
      'After writing the start command, provide the preview URL to the user.',
    ].join(' ')

    console.log('Starting Goose CLI...\n')
    session = new GooseSession(activeSandbox, home)
    await session.initialize({ systemPrompt: defaultSystemPrompt })

    // Expose the port a new server listens on, so the preview URL Goose shares opens
    // (privately: the browser asks you to sign in to Daytona). A server takes a moment
    // to start listening, so keep checking for up to 10 seconds.
    const exposedPorts = new Set<number>()
    const exposeServerPorts = async () => {
      for (let attempt = 0; attempt < 10; attempt++) {
        const { items: listeningPorts } = await activeSandbox.ports.list()
        const newPorts = listeningPorts.filter((port) => port >= 3000 && port <= 9999 && !exposedPorts.has(port))
        for (const port of newPorts) {
          await activeSandbox.ports.expose(port)
          exposedPorts.add(port)
        }
        if (newPorts.length > 0) return
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
      console.error('No server port appeared within 10 seconds; the preview URL may not open yet.')
    }

    const startServerFromScript = async () => {
      // Only run when Goose has produced a start script for this turn. Moving it out of
      // the way claims it, so a later turn doesn't start the same server again.
      const startScript = `/tmp/goose-start-${Date.now()}.sh`
      const claim = await activeSandbox.exec(`mv ${home}/start.sh ${startScript}`)
      if (claim.exitCode !== 0) {
        return
      }

      const startScriptContents = await activeSandbox.fs.readText(startScript)
      const clippedStartScript = formatPreview(startScriptContents)
      console.log(`Running \`${clippedStartScript}\` in the background...`)
      // Execute server startup outside Goose so long-running/background commands
      // do not keep the turn (and `goose run`) from completing.
      await activeSandbox.process.start(`bash ${startScript}`, { cwd: home })
      // Port exposure is best-effort: a list/expose failure should not end the session.
      await exposeServerPorts().catch((e) => console.error('Error exposing server port:', e))
    }

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    rl.once('SIGINT', () => cleanup())
    rl.once('close', () => cleanup())

    console.log('Agent ready. Press Ctrl+C at any time to exit.\n')

    while (true) {
      const prompt = await new Promise<string>((resolve) => rl.question('User: ', resolve))
      if (prompt.trim()) {
        await session.processPrompt(prompt)
        await startServerFromScript()
      }
    }
  } catch (error) {
    // Deleting the sandbox on Ctrl+C also closes the PTY of a turn in flight; the
    // cleanup already under way exits.
    if (exiting) return
    console.error(error)
    await cleanup(1)
  }
}

main().catch(console.error)
