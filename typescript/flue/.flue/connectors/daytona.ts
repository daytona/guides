/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Daytona connector for Flue.
 *
 * Wraps an already-initialized Daytona sandbox into Flue's SandboxFactory
 * interface. The user creates and configures the sandbox using the Daytona
 * SDK directly — Flue just adapts it.
 *
 * @example
 * ```typescript
 * import { Daytona } from '@daytona/sdk';
 * import { daytona } from './connectors/daytona';
 *
 * const client = new Daytona({ apiKey: process.env.DAYTONA_API_KEY });
 * const image = await client.v2.images.pull('node:22-bookworm');
 * const sandbox = await client.v2.create(image.id);
 * const agent = await init({ sandbox: daytona(sandbox), model: 'anthropic/claude-sonnet-4-6' });
 * const session = await agent.session();
 * ```
 */
import { DaytonaNotFoundError } from '@daytona/sdk'
import { createSandboxSessionEnv } from '@flue/sdk/sandbox'
import type { SandboxApi, SandboxFactory, SessionEnv, FileStat } from '@flue/sdk/sandbox'
import type { Sandbox as DaytonaSandbox } from '@daytona/sdk/v2'

export interface DaytonaConnectorOptions {
  /**
   * Cleanup behavior when the session is destroyed.
   *
   * - `false` (default): No cleanup — user manages the sandbox lifecycle.
   * - `true`: Calls `sandbox.delete()` on session destroy.
   * - Function: Calls the provided function on session destroy.
   */
  cleanup?: boolean | (() => Promise<void>)
}

/**
 * Implements SandboxApi by wrapping Daytona's TypeScript SDK (v2 API).
 */
class DaytonaSandboxApi implements SandboxApi {
  constructor(private sandbox: DaytonaSandbox) {}

  async readFile(path: string): Promise<string> {
    return this.sandbox.fs.readText(path)
  }

  async readFileBuffer(path: string): Promise<Uint8Array> {
    return this.sandbox.fs.readBytes(path)
  }

  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    if (typeof content === 'string') {
      await this.sandbox.fs.writeText(path, content)
    } else {
      await this.sandbox.fs.writeBytes(path, content)
    }
  }

  async stat(path: string): Promise<FileStat> {
    const info = await this.sandbox.fs.stat(path)
    return {
      isFile: !info.isDir,
      isDirectory: info.isDir,
      isSymbolicLink: info.mode.startsWith('l'),
      size: info.size,
      mtime: info.modifiedAt ? new Date(info.modifiedAt) : new Date(),
    }
  }

  async readdir(path: string): Promise<string[]> {
    const { items } = await this.sandbox.fs.list(path)
    return items.map((e) => e.name)
  }

  async exists(path: string): Promise<boolean> {
    try {
      await this.sandbox.fs.stat(path)
      return true
    } catch (err) {
      if (err instanceof DaytonaNotFoundError) return false
      throw err
    }
  }

  async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
    if (options?.recursive) {
      await this.exec(`mkdir -p '${path.replace(/'/g, "'\\''")}'`)
      return
    }
    await this.sandbox.fs.mkdir(path)
  }

  async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    try {
      await this.sandbox.fs.remove(path, { recursive: options?.recursive })
    } catch (err) {
      // force: like rm -f, a missing path is not an error
      if (options?.force && err instanceof DaytonaNotFoundError) return
      throw err
    }
  }

  async exec(
    command: string,
    options?: { cwd?: string; env?: Record<string, string>; timeout?: number },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    // timeout is in seconds; the sandbox kills the command when it expires
    const response = await this.sandbox.exec(command, {
      cwd: options?.cwd,
      env: options?.env,
      executionTimeoutSeconds: options?.timeout,
    })
    return {
      stdout: response.stdout,
      stderr: response.stderr,
      exitCode: response.exitCode ?? 1,
    }
  }
}

/**
 * Create a Flue sandbox factory from an initialized Daytona sandbox.
 * The user owns the sandbox lifecycle; Flue wraps it into a SessionEnv
 * for agent use.
 */
export function daytona(sandbox: DaytonaSandbox, options?: DaytonaConnectorOptions): SandboxFactory {
  return {
    async createSessionEnv({ cwd }: { id: string; cwd?: string }): Promise<SessionEnv> {
      // Default to the home directory of the sandbox user (root: /root)
      const sandboxCwd = cwd ?? (await sandbox.exec('printf %s "$HOME"')).stdout
      const api = new DaytonaSandboxApi(sandbox)

      // Resolve cleanup function
      let cleanupFn: (() => Promise<void>) | undefined
      if (options?.cleanup === true) {
        cleanupFn = async () => {
          try {
            await sandbox.delete()
          } catch (err) {
            console.error('[flue:daytona] Failed to delete sandbox:', err)
          }
        }
      } else if (typeof options?.cleanup === 'function') {
        cleanupFn = options.cleanup
      }

      return createSandboxSessionEnv(api, sandboxCwd, cleanupFn)
    },
  }
}
