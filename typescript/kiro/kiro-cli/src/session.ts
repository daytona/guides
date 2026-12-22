/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Sandbox } from '@daytona/sdk/v2'

const KIRO = '"$HOME/.local/bin/kiro-cli"'

export class KiroSession {
  // The sandbox user's home directory (/root for the default root user), resolved
  // once in initialize(). Every PTY starts there, so Kiro always sees the same
  // working directory.
  private workDir = ''
  // False until the first turn creates a conversation; afterwards each turn adds
  // --resume so Kiro continues the most recent conversation from workDir (the
  // prior turn), carrying context across turns.
  private resumable = false

  constructor(private sandbox: Sandbox) {}

  // Quote a string so it is passed to the shell literally (prevents shell injection).
  private shellQuote(s: string): string {
    return `'${s.replace(/'/g, "'\\''")}'`
  }

  // Runs `command` as the PTY's own process and bridges it to the local terminal as
  // a raw 1:1 stream (like `ssh` / `docker exec -it`). The PTY runs the command itself
  // rather than an interactive shell, so there is no shell prompt or input echo
  // wrapping Kiro's output, and the terminal closes when Kiro exits.
  private async attach(command: string, interactive: boolean): Promise<number | undefined> {
    const { handle, connection } = await this.sandbox.pty.attach(command, {
      terminal: { cols: process.stdout.columns || 120, rows: process.stdout.rows || 30 },
      cwd: this.workDir,
    })

    const stdin = process.stdin
    const onStdin = (chunk: Buffer) => connection.write(chunk)
    if (interactive) {
      // Discard input buffered before this step (e.g. trailing bytes from a paste in
      // the prior step) so it is not misread as input to this command.
      while (stdin.read() !== null) {
        /* drain */
      }
      if (stdin.isTTY) stdin.setRawMode(true)
      stdin.resume()
      stdin.on('data', onStdin)
    }
    try {
      // The connection delivers the terminal's output from its start and ends when
      // the terminal closes.
      for await (const data of connection.readable) process.stdout.write(data)
      const result = await handle.wait()
      return result.exitCode
    } finally {
      if (interactive) {
        stdin.removeListener('data', onStdin)
        if (stdin.isTTY) stdin.setRawMode(false)
        stdin.pause()
      }
      connection.close()
    }
  }

  async initialize(): Promise<void> {
    // PTYs are created per invocation; only the working directory is resolved here.
    const home = await this.sandbox.exec('printf %s "$HOME"')
    this.workDir = home.stdout
  }

  // Drive Kiro's device-flow login: the user picks a provider (Builder ID, Google, or
  // GitHub - all free), opens the printed URL, and approves the sign-in in their own
  // browser while the sandbox-side CLI polls AWS until it completes. Kiro's native
  // login TUI runs directly in the PTY; `kiro-cli whoami` is the source of truth.
  async login(): Promise<void> {
    await this.attach(`${KIRO} login --use-device-flow`, true)
    const status = await this.sandbox.exec(`${KIRO} whoami`)
    if (status.exitCode !== 0) {
      throw new Error(
        'Kiro login did not complete. Re-run and approve the sign-in when prompted.\n' +
          `kiro-cli whoami (exit ${status.exitCode}):\n${status.output}`,
      )
    }
  }

  // Run a single headless task. `--no-interactive` prints the response and exits,
  // `--trust-all-tools` auto-approves tools so the run never blocks on a prompt, and
  // `--resume` (every turn after the first) continues the most recent conversation
  // from workDir so context carries across turns.
  async processPrompt(prompt: string): Promise<void> {
    const resume = this.resumable ? '--resume ' : ''
    const exitCode = await this.attach(
      `${KIRO} chat --no-interactive --trust-all-tools ${resume}${this.shellQuote(prompt)}`,
      false,
    )
    // Only mark the conversation resumable once a turn has actually succeeded. A failed first
    // turn creates no conversation, so a later --resume would have nothing to continue; once
    // any turn succeeds this stays true, so a later failure does not drop the resume context.
    if (exitCode === 0) this.resumable = true
    process.stdout.write('\n')
  }

  async cleanup(): Promise<void> {
    // Each PTY closes at the end of its invocation, so there is no session to tear
    // down. The one thing worth guarding is the local terminal: if the process is
    // interrupted while an interactive phase still has it in raw mode, restore cooked
    // mode so the shell is not left garbled after exit.
    if (process.stdin.isTTY) process.stdin.setRawMode(false)
  }
}
