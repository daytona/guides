/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { posix } from 'node:path'
import { Daytona } from '@daytona/sdk'
import { ImageBuilder } from '@daytona/sdk/v2'
import type { ProcessHandle, Sandbox } from '@daytona/sdk/v2'
import { AgentResult, NetworkRun } from '@inngest/agent-kit'
import type { TextMessage } from '@inngest/agent-kit'

// The default Daytona image has no Node.js, so the sandbox runs from the official Node.js image.
// node:22-bookworm ships Python 3 without venv, which the Python code interpreter needs for its kernel.
const SANDBOX_IMAGE = ImageBuilder.fromRegistry('node:22-bookworm').runCommands(
  'apt-get update && apt-get install -y --no-install-recommends python3-venv && rm -rf /var/lib/apt/lists/*',
)

export function extractTextMessageContent(result: AgentResult | undefined): string {
  const textMessage = result?.output.find((msg) => msg.type === 'text') as TextMessage
  if (!textMessage || !textMessage.content) return ''
  if (typeof textMessage.content === 'string') return textMessage.content
  if (Array.isArray(textMessage.content)) {
    return textMessage.content.map((c) => c.text).join('')
  }
  return ''
}

export async function createSandbox(network?: NetworkRun<Record<string, any>>) {
  const daytona = new Daytona()
  let sandbox: Sandbox
  try {
    // The first run builds the image; later runs reuse it
    sandbox = await daytona.v2.createFromBuild(SANDBOX_IMAGE, {
      // Delete the sandbox after one hour, or after 15 minutes without activity
      // (tool calls or preview requests), even if it still serves the app's preview
      lifecyclePolicy: {
        timeoutSeconds: 60 * 60,
        onTimeout: 'delete',
        idleExpirySeconds: 15 * 60,
        onIdleTimeout: 'delete',
      },
    })
  } catch (error) {
    throw new Error(`Failed to create Daytona sandbox: ${error}`)
  }
  if (network) network.state.data.sandbox = sandbox
  return sandbox
}

export async function getSandbox(network?: NetworkRun<Record<string, any>>) {
  let sandbox = network?.state.data.sandbox as Sandbox
  if (!sandbox) sandbox = await createSandbox(network)
  return sandbox
}

// The agent works in the sandbox user's home directory (root: /root)
export async function getSandboxHome(network: NetworkRun<Record<string, any>>): Promise<string> {
  if (network.state.data.sandboxHome) return network.state.data.sandboxHome
  const sandbox = await getSandbox(network)
  const result = await sandbox.exec('printf %s "$HOME"')
  if (result.exitCode !== 0 || !result.stdout.startsWith('/'))
    throw new Error(`Could not resolve the sandbox home directory: ${result.stderr}`)
  network.state.data.sandboxHome = result.stdout
  return result.stdout
}

// File system calls take absolute paths; resolve the agent's relative paths against the home directory
export function resolveSandboxPath(home: string, path: string): string {
  if (path === '~') return home
  if (path.startsWith('~/')) return posix.join(home, path.slice(2))
  return posix.resolve(home, path)
}

// Read every log frame a background process has written so far
export async function readAllLogs(handle: ProcessHandle) {
  const stdout: string[] = []
  const stderr: string[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await handle.logs(cursor ? { cursor } : {})
    for (const frame of page.items) {
      if (frame.channel === 'stdout') stdout.push(frame.data)
      else if (frame.channel === 'stderr') stderr.push(frame.data)
    }
    if (page.items.length === 0 || page.eof || !page.nextCursor || page.nextCursor === cursor) break
    cursor = page.nextCursor
  }
  return { stdout: stdout.join(''), stderr: stderr.join('') }
}

export const logDebug = (message: string) => {
  const enableDebugLogs = false
  if (enableDebugLogs) console.log(message)
}
