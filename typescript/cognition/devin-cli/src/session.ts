/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Sandbox } from '@daytona/sdk/v2'

const DEVIN = '"$HOME/.local/bin/devin"'

export class DevinSession {
  // The sandbox user's home directory (/root for the default root user), resolved
  // once in initialize(). Every PTY starts there, so Devin always sees the same
  // working directory.
  private workDir = ''
  // False until the first turn creates a session; afterwards each turn adds
  // --continue so Devin resumes the most recent session from workDir (the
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
  // wrapping Devin's output, and the terminal closes when Devin exits.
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

  // Drive Devin's manual-token login: the user opens the printed URL, signs in (any
  // plan, including the free tier), and pastes the code back. Devin's native login TUI
  // runs directly in the PTY; `devin auth status` is the source of truth for success.
  async login(): Promise<void> {
    await this.attach(`${DEVIN} auth login --force-manual-token-flow`, true)
    const status = await this.sandbox.exec(`${DEVIN} auth status`)
    if (status.exitCode !== 0) {
      throw new Error(`devin auth status failed (exit ${status.exitCode}):\n${status.output}`)
    }
    if (/not logged in/i.test(status.output)) {
      throw new Error('Devin login did not complete. Re-run and paste a valid code when prompted.')
    }
  }

  // Run Devin's one-time onboarding wizard interactively so the user can dismiss it
  // ("Skip for now" if no Git provider is needed). The installer normally runs this,
  // but it is skipped there because the install has no TTY; doing it once here records
  // setup as complete so later headless `-p` turns are not interrupted by the wizard.
  async setup(): Promise<void> {
    await this.attach(`${DEVIN} setup`, true)
  }

  // Run a single headless task. `-p` is one-shot print mode, `--permission-mode
  // dangerous` auto-approves tools so the run never blocks on a prompt, and
  // `--continue` (every turn after the first) resumes the most recent session
  // from workDir so context carries across turns. `--respect-workspace-trust false`
  // lets the headless run work in the sandbox's fresh home directory: Devin otherwise
  // refuses an untrusted workspace and only trusts one from an interactive session.
  async processPrompt(prompt: string): Promise<void> {
    const cont = this.resumable ? ' --continue' : ''
    const exitCode = await this.attach(
      `${DEVIN} -p ${this.shellQuote(prompt)} --permission-mode dangerous --respect-workspace-trust false${cont}`,
      false,
    )
    // Only mark the session resumable once a turn has actually succeeded. A failed first turn
    // creates no session, so a later --continue would have nothing to resume; once any turn
    // succeeds this stays true, so a later failure does not drop the resume context.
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
