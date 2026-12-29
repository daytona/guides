/*
 * Copyright 2026 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED } from '@daytona/sdk/v2'
import type { Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as path from 'path'

dotenv.config()
import { ensureSecret, SECRET_NAME } from './secret'

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    console.error(`Error: ${name} environment variable is not set`)
    console.error('Copy .env.example to .env and fill in your keys')
    process.exit(1)
  }
  return value
}

async function runChecked(sandbox: Sandbox, cwd: string, command: string, timeoutSeconds: number): Promise<string> {
  const response = await sandbox.exec(command, { cwd, executionTimeoutSeconds: timeoutSeconds })
  const output = response.output.trim()
  if (output) console.log(output)
  if (response.exitCode !== 0) {
    throw new Error(`Command failed (${response.exitCode ?? response.reason}): ${command}`)
  }
  return output
}

async function main() {
  const daytonaApiKey = requireEnv('DAYTONA_API_KEY')

  const daytona = new Daytona({ apiKey: daytonaApiKey })

  // Store the Anchor key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, process.env.ANCHOR_API_KEY)
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }

  let sandbox: Sandbox | undefined
  let cleanupPromise: Promise<void> | undefined

  const cleanupSandbox = (): Promise<void> => {
    if (!cleanupPromise) {
      cleanupPromise = (async () => {
        if (!sandbox) return
        console.log('Deleting sandbox...')
        try {
          await sandbox.delete()
        } catch (error) {
          console.error('Failed to delete sandbox:', error)
        }
      })()
    }
    return cleanupPromise
  }

  const onSignal = (signal: NodeJS.Signals) => {
    void cleanupSandbox().finally(() => {
      process.exit(signal === 'SIGINT' ? 130 : 143)
    })
  }

  try {
    console.log('Creating sandbox...')
    // The script in the sandbox needs Node.js and npm, so the sandbox runs from the official Node.js image
    const image = await daytona.v2.images.pull('node:22-bookworm')
    sandbox = await daytona.v2.create(image.id, {
      // ANCHORBROWSER_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on requests to the Anchor hosts
      secrets: [{ name: SECRET_NAME, env: 'ANCHORBROWSER_API_KEY' }],
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)

    console.log('Installing Anchor SDK in the sandbox...')
    // The app directory, in the home directory of the sandbox user (root: /root/anchor)
    const appDir = `${(await sandbox.exec('printf %s "$HOME"')).stdout}/anchor`
    await sandbox.fs.mkdir(appDir)
    const localDir = path.join(__dirname, '..', 'sandbox')
    for (const fileName of ['package.json', 'browse.ts']) {
      await sandbox.fs.uploadFile(path.join(localDir, fileName), `${appDir}/${fileName}`)
    }

    // anchorbrowser depends on Playwright. Skip the local browser download:
    // Chromium runs in Anchor Cloud, not in this sandbox.
    await runChecked(sandbox, appDir, 'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install', 300)
    await runChecked(sandbox, appDir, 'npx tsx browse.ts', 600)

    console.log('Done.')
  } catch (error) {
    // After Ctrl+C the sandbox is already being deleted, so the running command fails: don't report that
    if (!cleanupPromise) {
      console.error(error)
      process.exitCode = 1
    }
  } finally {
    await cleanupSandbox()
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
