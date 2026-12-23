/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { ImageBuilder } from '@daytona/sdk/v2'
import type { Sandbox } from '@daytona/sdk/v2'

let daytonaInstance: Daytona | null = null

export const getDaytonaClient = () => {
  if (!daytonaInstance) {
    daytonaInstance = new Daytona()
  }
  return daytonaInstance
}

// The default Daytona image has no Node.js, so sandboxes run from the official Node.js image, which
// the agent needs for npm and JavaScript/TypeScript projects. node:22-bookworm ships Python 3 without
// venv, which the Python code interpreter needs for its kernel. The first sandbox builds the image;
// later ones reuse it.
export const SANDBOX_IMAGE = ImageBuilder.fromRegistry('node:22-bookworm').runCommands(
  'apt-get update && apt-get install -y --no-install-recommends python3-venv && rm -rf /var/lib/apt/lists/*',
)

export const getSandboxById = async (sandboxId: string): Promise<Sandbox> => {
  const daytona = getDaytonaClient()
  const sandbox = await daytona.v2.get(sandboxId)
  return sandbox
}

// Working directory of each sandbox: the sandbox user's home directory (root: /root)
const sandboxHomes = new Map<string, string>()

export const getSandboxHome = async (sandbox: Sandbox): Promise<string> => {
  const cached = sandboxHomes.get(sandbox.id)
  if (cached) return cached
  const result = await sandbox.exec('printf %s "$HOME"')
  if (result.exitCode !== 0 || !result.stdout.startsWith('/'))
    throw new Error(`Could not resolve the sandbox home directory: ${result.stderr}`)
  sandboxHomes.set(sandbox.id, result.stdout)
  return result.stdout
}

export const normalizeSandboxPath = (home: string, path: string): string => {
  // If path is the working directory or inside it, return as-is
  if (path === home || path.startsWith(`${home}/`)) {
    return path
  }

  // If path starts with ./, remove the dot and treat as relative
  if (path.startsWith('./')) {
    return `${home}${path.slice(1)}`
  }

  // If path starts with /, treat it as relative to working directory
  if (path.startsWith('/')) {
    return `${home}${path}`
  }

  // For relative paths, prepend working directory
  return `${home}/${path}`
}

// Error objects serialize to "{}" with JSON.stringify, so tools report the message instead
export const errorMessage = (e: unknown): string => {
  if (e instanceof Error) return `${e.name}: ${e.message}`
  if (typeof e === 'object' && e !== null) return JSON.stringify(e)
  return String(e)
}
