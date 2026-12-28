/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED } from '@daytona/sdk/v2'
import type { Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'

// Load environment variables from .env file
dotenv.config()

// Port for the OpenCode web UI
const OPENCODE_PORT = 3000

// Make the web services the agent starts reachable through their preview URLs
// (private: the browser asks you to sign in to Daytona)
async function exposeListeningPorts(sandbox: Sandbox, exposed: Set<number>) {
  const { items: listeningPorts } = await sandbox.ports.list()
  for (const port of listeningPorts) {
    if (port < 3000 || port > 9999 || exposed.has(port)) continue
    await sandbox.ports.expose(port)
    exposed.add(port)
  }
}

async function main() {
  // Get the Daytona API key from environment variables
  if (!process.env.DAYTONA_API_KEY) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    console.error('Please create a .env file with your Daytona API key')
    process.exit(1)
  }

  // Initialize the Daytona client
  const daytona = new Daytona({ apiKey: process.env.DAYTONA_API_KEY })

  let sandbox: Sandbox | undefined

  try {
    console.log('Creating sandbox...')
    // OpenCode needs Node.js, so the sandbox runs from the official Node.js image
    const image = await daytona.v2.images.pull('node:22-bookworm')
    sandbox = await daytona.v2.create(image.id, {
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })

    // Register cleanup handler immediately after sandbox creation
    process.once('SIGINT', async () => {
      try {
        console.log('\nCleaning up...')
        if (sandbox) await sandbox.delete()
      } catch (e) {
        console.error('Error deleting sandbox:', e)
      } finally {
        process.exit(0)
      }
    })

    // Install OpenCode in the sandbox
    console.log('Installing OpenCode...')
    const install = await sandbox.exec('npm i -g opencode-ai@1.19.6', { executionTimeoutSeconds: 300 })
    if (install.exitCode !== 0) throw new Error('Failed to install OpenCode: ' + install.stderr)

    // Create the URL pattern for Daytona preview links
    // This is a URL where {PORT} is a placeholder for the port number
    // We first generate a preview link with the dummy port 1234, then replace it with {PORT}
    const previewLink = await sandbox.ports.previewLink(1234)
    const previewUrlPattern = previewLink.url.replace(/1234/, '{PORT}')

    // Resolve the home directory of the sandbox user (root: /root)
    const home = (await sandbox.exec('printf %s "$HOME"')).stdout

    // Configure the system prompt
    const systemPrompt = [
      'You are running in a Daytona sandbox.',
      `Use the ${home} directory instead of /workspace for file operations.`,
      `When running services on localhost, they will be accessible as: ${previewUrlPattern}`,
      `Run services on a port between 3000 and 9999, except ${OPENCODE_PORT}, which serves this web interface.`,
      'Bind services to 0.0.0.0, not localhost or 127.0.0.1.',
      'For Vite dev servers, add server: { host: "0.0.0.0", allowedHosts: true } to the existing vite.config.* file, keeping its imports, plugins and other options, and create one only if none exists.',
      'When starting a server, always give the user the preview URL to access it.',
      'When starting a server, start it in the background with setsid nohup <command> > <log file> 2>&1 & so the command does not block further instructions.',
      'Before you finish, wait until each service you started responds on its port.',
      'Preview URLs are private: they open in a browser after Daytona sign-in and return 401 to requests without it, so test services on localhost.',
    ].join(' ')

    // OpenCode config with Daytona-aware agent
    const opencodeConfig = {
      $schema: 'https://opencode.ai/config.json',
      default_agent: 'daytona',
      agent: {
        daytona: {
          description: 'Daytona sandbox-aware coding agent',
          mode: 'primary',
          prompt: systemPrompt,
        },
      },
    }

    // Start OpenCode web server with config
    console.log('Starting OpenCode web server...')
    const configJson = JSON.stringify(opencodeConfig)

    // Run the OpenCode web server as a background process, with the config passed in its environment
    // It listens on all interfaces, because the preview URL reaches only services that do
    const server = await sandbox.process.start(`opencode web --port ${OPENCODE_PORT} --hostname 0.0.0.0`, {
      cwd: home,
      env: { OPENCODE_CONFIG_CONTENT: configJson },
    })

    // OpenCode prints a sandbox-local URL pointing to the web UI
    // This function detects the URL and replaces it with a Daytona preview URL
    // The preview URL is private: it opens in your browser after you sign in to Daytona
    const opencodePreviewLink = await sandbox.ports.previewLink(OPENCODE_PORT)
    const replaceUrl = (text: string) =>
      text.replace(
        new RegExp(`http:\\/\\/(127\\.0\\.0\\.1|0\\.0\\.0\\.0|localhost):${OPENCODE_PORT}\\/?`, 'g'),
        opencodePreviewLink.url,
      )

    // Stream output from the OpenCode server
    void (async () => {
      for await (const event of server.streamLogs()) {
        if (event.type !== 'log') continue
        if (event.frame.channel === 'stderr') console.error(replaceUrl(event.frame.data).trim())
        else console.log(replaceUrl(event.frame.data).trim())
      }
    })().catch(() => {
      // The stream ends when the sandbox is deleted
    })

    // OpenCode may print its own banner late, so wait until the web UI responds and print its preview URL
    let ready = false
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      const probe = await sandbox.exec(`curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:${OPENCODE_PORT}`)
      ready = probe.stdout.trim() === '200'
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    if (!ready) throw new Error('The OpenCode web server did not start')
    console.log(`OpenCode web interface: ${opencodePreviewLink.url}`)
    console.log('The preview URL is private - open it in a browser signed in to Daytona.')

    // Keep the process running until Ctrl+C is pressed
    console.log('Press Ctrl+C to stop.\n')

    // Every few seconds, expose the ports of the services the agent started
    const exposed = new Set<number>([OPENCODE_PORT])
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 5000))
      await exposeListeningPorts(sandbox, exposed).catch(() => {
        // Retry on the next round
      })
    }
  } catch (error) {
    // If an error occurs, log it and clean up the sandbox
    console.error('Error:', error)
    try {
      if (sandbox) await sandbox.delete()
    } catch (e) {
      console.error('Error deleting sandbox:', e)
    }
    process.exit(1)
  }
}

main().catch((err) => {
  console.error('An error occurred:', err)
  process.exit(1)
})
