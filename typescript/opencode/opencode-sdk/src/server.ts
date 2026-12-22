/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Sandbox } from '@daytona/sdk/v2'

const PORT = 4096
const HOSTNAME = '0.0.0.0'
const SERVER_READY_LINE = 'opencode server listening'

export class Server {
  // Start an OpenCode server in the sandbox with Daytona-aware agent config
  static async start(sandbox: Sandbox): Promise<{ baseUrl: string; token: string; ready: Promise<void> }> {
    // The preview URL of the server is private: the SDK client sends the token with every request
    const previewLink = await sandbox.ports.previewLink(PORT)
    const baseUrl = previewLink.url.replace(/\/$/, '')
    const previewUrlPattern = (await sandbox.ports.previewLink(1234)).url.replace(/1234/, '{PORT}')
    // Resolve the home directory of the sandbox user (root: /root)
    const home = (await sandbox.exec('printf %s "$HOME"')).stdout
    const systemPrompt = [
      'You are running in a Daytona sandbox.',
      `Use the ${home} directory instead of /workspace for file operations.`,
      `When running services on localhost, they will be accessible as: ${previewUrlPattern}`,
      'Run services on a port between 3000 and 9999.',
      'Bind services to 0.0.0.0, not localhost or 127.0.0.1.',
      'For Vite dev servers, add server: { host: "0.0.0.0", allowedHosts: true } to the existing vite.config.* file, keeping its imports, plugins and other options, and create one only if none exists.',
      'When starting a server, always give the user the preview URL to access it.',
      'When starting a server, start it in the background with setsid nohup <command> > <log file> 2>&1 & so the command does not block further instructions.',
      'Before you finish, wait until each service you started responds on its port.',
      'Preview URLs are private: they open in a browser after Daytona sign-in and return 401 to requests without it, so test services on localhost.',
    ].join(' ')
    const opencodeConfig = JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      default_agent: 'daytona',
      agent: {
        daytona: {
          description: 'Daytona sandbox-aware coding agent',
          mode: 'primary',
          prompt: systemPrompt,
        },
      },
    })

    // Run the OpenCode server as a background process, with the config passed in its environment
    const server = await sandbox.process.start(`opencode serve --port ${PORT} --hostname ${HOSTNAME}`, {
      cwd: home,
      env: { OPENCODE_CONFIG_CONTENT: opencodeConfig },
    })

    // Resolve ready when stdout contains the server listening line (which can span log frames)
    const ready = (async () => {
      let tail = ''
      for await (const event of server.streamLogs()) {
        if (event.type !== 'log') continue
        tail = (tail + event.frame.data).slice(-(SERVER_READY_LINE.length + 4096))
        if (tail.includes(SERVER_READY_LINE)) return
      }
      throw new Error('The OpenCode server exited before it was ready')
    })()
    return { baseUrl, token: previewLink.token, ready }
  }
}
