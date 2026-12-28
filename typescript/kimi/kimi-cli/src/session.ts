/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Sandbox, ProcessHandle } from '@daytona/sdk/v2'

const KIMI = '"$HOME/.local/bin/kimi"'

export class KimiSession {
  // The sandbox user's home directory (/root for the default root user), resolved
  // once in initialize(). Every PTY starts there, so Kimi always sees the same
  // working directory.
  private workDir = ''
  // The PTY of the turn currently in flight, if any, so an interrupt can kill it.
  private pty: ProcessHandle | null = null
  // False until the first turn completes; afterwards each turn adds -C so Kimi
  // continues the most recent session from workDir (the prior turn), carrying
  // context across turns.
  private resumable = false

  constructor(private sandbox: Sandbox) {}

  // Quote a string so it is passed to the shell literally (prevents shell injection).
  private shellQuote(s: string): string {
    return `'${s.replace(/'/g, "'\\''")}'`
  }

  // Runs `command` as the PTY's own process and streams its output to the local
  // terminal as a raw 1:1 stream (like `ssh` / `docker exec -it`). The PTY runs the
  // command itself rather than an interactive shell, so there is no shell prompt or
  // input echo wrapping Kimi's output, and the turn ends when Kimi exits.
  private async attach(command: string): Promise<number | undefined> {
    const { handle, connection } = await this.sandbox.pty.attach(command, {
      terminal: { cols: process.stdout.columns || 120, rows: process.stdout.rows || 30 },
      cwd: this.workDir,
    })
    this.pty = handle
    try {
      // The connection delivers the terminal's output from its start and ends when
      // the terminal closes.
      for await (const data of connection.readable) process.stdout.write(data)
      const result = await handle.wait()
      return result.exitCode
    } finally {
      this.pty = null
      connection.close()
    }
  }

  async initialize(): Promise<void> {
    // The Kimi Secret is attached at sandbox creation and PTYs are created per
    // invocation; only the working directory is resolved here.
    const home = await this.sandbox.exec('printf %s "$HOME"')
    this.workDir = home.stdout
  }

  // Run a single headless task. `-p` processes one prompt and exits, `--yolo`
  // auto-approves tool calls so the run never blocks on a confirmation, and `-C`
  // (every turn after the first) continues the most recent session from workDir
  // so context carries across turns.
  async processPrompt(prompt: string): Promise<void> {
    const cont = this.resumable ? ' -C' : ''
    const exitCode = await this.attach(`${KIMI} -p ${this.shellQuote(prompt)} --yolo${cont}`)
    // Kimi exits 0 even when the turn itself fails (and failed turns still create a
    // resumable session), so unlike a success check this gate only distinguishes "the
    // CLI ran to completion" from "the launch failed or the turn was killed" - the
    // two cases where a later -C might have no session to continue.
    if (exitCode === 0) this.resumable = true
    process.stdout.write('\n')
  }

  async cleanup(): Promise<void> {
    // Kill the PTY of any turn still in flight so an interrupt mid-turn does not
    // leave a live process behind while the sandbox is deleted; when idle, each
    // turn's PTY has already closed and there is nothing to tear down.
    if (this.pty) {
      try {
        await this.pty.kill()
      } catch {
        // Ignore kill errors on an already-closed PTY.
      }
      this.pty = null
    }
  }
}
