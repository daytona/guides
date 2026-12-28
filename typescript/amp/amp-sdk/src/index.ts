/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import { ensureSecret, SECRET_NAME } from './secret.js'
import { AmpSession } from './session.js'

// Load environment variables from .env file
dotenv.config()

function formatCommandPreview(input: string, maxLength = 80): string {
  const normalized = input.replace(/\s+/g, ' ').trim()
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}...` : normalized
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

  // Store the Amp key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, process.env.AMP_API_KEY)
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }

  let sandbox: Sandbox | undefined
  let creating: Promise<Sandbox> | undefined
  let ampSession: AmpSession | undefined
  let exiting: Promise<void> | undefined

  // Cleanup handler: deletes the PTY session and the sandbox, then exits. However often it is
  // called, it cleans up once and exits only after the sandbox delete has finished.
  const cleanup = (exitCode = 0) =>
    (exiting ??= (async () => {
      try {
        console.log('\nCleaning up...')
        if (ampSession) await ampSession.cleanup()
        // On a signal during sandbox creation, wait for the sandbox, then delete it.
        // Deleting the sandbox also stops the servers started from Amp's start scripts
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
    // Create a new Daytona sandbox with the Amp Secret attached. The Amp CLI is installed with npm
    // and the default sandbox image has no Node.js, so the sandbox boots from the
    // official Node.js image. Pulling the same reference again returns the image
    // already registered, so the pull is quick after the first run.
    console.log('Creating sandbox...')
    const image = await daytona.v2.images.pull('node:22-bookworm')
    creating = daytona.v2.create(image.id, {
      // AMP_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on HTTPS requests to ampcode.com
      secrets: [{ name: SECRET_NAME, env: 'AMP_API_KEY' }],
      // Delete the sandbox one hour after creation, even if this script never
      // cleans up. Raise timeoutSeconds for longer sessions.
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating
    const activeSandbox = sandbox

    // Install Amp CLI in the sandbox
    console.log('Installing Amp CLI...')
    const installResult = await sandbox.exec('npm install -g @ampcode/cli')
    if (installResult.exitCode !== 0) {
      throw new Error('Error installing Amp CLI: ' + installResult.output)
    }

    // Daytona-aware system prompt.
    // We ask Amp to write server commands to start.sh instead of running them directly,
    // because background server commands in Amp execute mode can block/hang the turn.
    const previewLink = await sandbox.ports.previewLink(1234)
    const previewUrlPattern = previewLink.url.replace(/1234/, '{PORT}')
    // Amp works in the sandbox user's home directory (/root for the default root user)
    const home = (await sandbox.exec('printf %s "$HOME"')).stdout
    const defaultSystemPrompt = [
      'You are running in a Daytona sandbox.',
      'Run services on a port between 3000 and 9999.',
      // Preview requests reach the server through the sandbox network with an internal
      // Host header, so a server bound to localhost or one that checks the host rejects them.
      'Bind servers to 0.0.0.0, not localhost or 127.0.0.1, and make dev servers that check the Host header accept any host.',
      'For Vite, add server: { host: "0.0.0.0", allowedHosts: true } to the existing vite.config.* file, keeping its other settings, or create a vite.config.js with it if there is none, since Vite has no command-line flag for allowedHosts.',
      `When running services, they will be accessible as: ${previewUrlPattern}`,
      'When you need to start a server, DO NOT run it directly.',
      `Instead, write only the server start command to ${home}/start.sh (one command, no markdown).`,
      'After writing the start command, provide the preview URL to the user.',
      'Start the conversation with a greeting and ask the user what they would like to do.',
    ].join(' ')

    ampSession = new AmpSession(activeSandbox, home)
    await ampSession.initialize({
      systemPrompt: defaultSystemPrompt,
    })

    // Expose the port a new server listens on, so the preview URL Amp shares opens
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
    }

    const startServerFromScript = async () => {
      // Only run when Amp has produced a start script for this turn. Moving it out of
      // the way claims it, so a later turn doesn't start the same server again.
      const startScript = `/tmp/amp-start-${Date.now()}.sh`
      const claim = await activeSandbox.exec(`mv ${home}/start.sh ${startScript}`)
      if (claim.exitCode !== 0) {
        return
      }

      const startScriptContents = await activeSandbox.fs.readText(startScript)
      const clippedStartScript = formatCommandPreview(startScriptContents)
      console.log(`Running \`${clippedStartScript}\` in the background...`)
      // Execute server startup outside Amp so long-running/background commands
      // do not keep the Amp response from completing.
      await activeSandbox.process.start(`bash ${startScript}`, { cwd: home })
      await exposeServerPorts()
    }

    // Set up readline interface for user input
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

    // Register cleanup handler on readline SIGINT (Ctrl+C in a terminal)
    rl.on('SIGINT', () => cleanup())

    // Start the interactive prompt loop; it ends when stdin closes (Ctrl+D or the end of piped input)
    rl.setPrompt('User: ')
    rl.prompt()
    for await (const prompt of rl) {
      if (prompt.trim()) {
        await ampSession.processPrompt(prompt)
        await startServerFromScript()
      }
      rl.prompt()
    }
    await cleanup()
  } catch (error) {
    // Deleting the sandbox on Ctrl+C also closes the PTY of a turn in flight; the
    // cleanup already under way exits.
    if (!exiting) console.error(error)
    await cleanup(1)
  }
}

main().catch(console.error)
