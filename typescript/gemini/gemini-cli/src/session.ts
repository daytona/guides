/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Sandbox, ProcessHandle, PtyDuplex } from '@daytona/sdk/v2'
import {
  GeminiStreamEvent,
  InitEvent,
  MessageEvent,
  ToolUseEvent,
  ToolResultEvent,
  ErrorEvent,
  ResultEvent,
  GeminiExitEvent,
} from './types.js'

const DEBUG = false
function debug(...args: unknown[]) {
  if (DEBUG) console.error('[debug]', ...args)
}

// Terminal control sequences (CSI), such as the ESC[?2004l (bracketed paste off) that the
// PTY shell's line editor writes right before a command's first line of output, or the
// ESC[=0u keyboard-mode reset a CLI can write as it exits, just before the next line.
const CONTROL_SEQUENCE = /\u001b\[[0-?]*[ -\/]*[@-~]/g
const BRACKETED_PASTE_OFF = '\u001b[?2004l'
// At most this many lines of the CLI's plain-text output are shown for a failed turn.
const MAX_PLAIN_LINES = 20

export class GeminiSession {
  private sessionId: string | null = null
  // The session ID from the current turn's init event, kept only once the turn succeeds:
  // a failed turn may never save its session, so resuming it would fail every later turn.
  private turnSessionId: string | null = null
  // Whether the current turn has emitted its result event.
  private turnEnded = false
  // Non-JSON lines the CLI printed in the current turn, shown if it exits without a
  // result event. Collection starts at ESC[?2004l, so the shell's echo of the command
  // line is left out; it stays null if the shell never writes that sequence.
  private plainOutput: string[] | null = null
  private pty: { handle: ProcessHandle; connection: PtyDuplex } | null = null
  private buffer = ''
  // Reused across handleData calls so partial multi-byte UTF-8 sequences split
  // across PTY chunks are preserved instead of producing corrupt characters.
  private decoder = new TextDecoder('utf-8')
  private onResponseComplete?: () => void
  private onTurnFailed?: (error: Error) => void
  // Set during cleanup so an intentional PTY close is not reported as a stream failure.
  private closed = false
  // True once the PTY reader has exited; later turns cannot complete.
  private readerStopped = false

  constructor(private sandbox: Sandbox) {}

  // Quote a string so it is passed to a shell command literally.
  private shellQuote(s: string): string {
    return `'${s.replace(/'/g, "'\\''")}'`
  }

  private handleEvent(event: GeminiStreamEvent): void {
    switch (event.type) {
      case 'init': {
        const init = event as InitEvent
        if (init.session_id) this.turnSessionId = init.session_id
        return
      }
      case 'message': {
        const msg = event as MessageEvent
        if (msg.role === 'assistant' && msg.content) {
          process.stdout.write(msg.content)
        }
        return
      }
      case 'tool_use': {
        const tool = event as ToolUseEvent
        // Skip update_topic: an internal Gemini bookkeeping tool, not a user-facing action.
        if (tool.tool_name === 'update_topic') return
        process.stdout.write(`\n[tool] ${tool.tool_name}\n`)
        return
      }
      case 'tool_result': {
        const result = event as ToolResultEvent
        if (result.status === 'error' && result.error) {
          process.stdout.write(`\n[tool error] ${result.error.message}\n`)
        }
        return
      }
      case 'error': {
        const err = event as ErrorEvent
        process.stderr.write(`\n[${err.severity}] ${err.message}\n`)
        return
      }
      case 'result': {
        const res = event as ResultEvent
        this.turnEnded = true
        if (res.status === 'success' && this.turnSessionId && !this.sessionId) {
          this.sessionId = this.turnSessionId
          debug('captured session_id:', this.sessionId)
        }
        if (res.status === 'error' && res.error) {
          process.stderr.write(`\nFailed: ${res.error.message}\n`)
        }
        process.stdout.write('\n')
        return
      }
      case 'gemini_exit': {
        // `gemini` has exited. If it never emitted a result event (for example a session
        // it cannot resume, reported as plain text), the turn still ends here instead of
        // hanging, and the CLI's own output explains why.
        if (!this.turnEnded) {
          const code = (event as GeminiExitEvent).code
          const output = (this.plainOutput ?? []).slice(-MAX_PLAIN_LINES).join('\n')
          process.stderr.write(`\nFailed: gemini exited with code ${code}${output ? `:\n${output}` : ''}\n\n`)
          // A turn that never produced a result cannot be resumed safely: drop the
          // saved session so the next prompt starts fresh instead of retrying -r.
          this.sessionId = null
        }
        this.finishTurn()
        return
      }
    }
  }

  // Buffer raw PTY bytes and dispatch each complete newline-delimited JSON event.
  private handleData(data: Uint8Array): void {
    this.buffer += this.decoder.decode(data, { stream: true })
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() || ''
    for (const rawLine of lines) {
      if (rawLine.includes(BRACKETED_PASTE_OFF)) this.plainOutput = []
      // Strip control sequences so the first line of each command (the init event with
      // the session ID) still parses as JSON.
      const line = rawLine.replace(CONTROL_SEQUENCE, '').trim()
      if (!line) continue
      let event: unknown
      try {
        event = JSON.parse(line)
      } catch {
        debug('non-JSON line:', line)
        this.plainOutput?.push(line)
        continue
      }
      // JSON.parse can return null or a primitive; those have no event type.
      if (!event || typeof event !== 'object') continue
      try {
        this.handleEvent(event as GeminiStreamEvent)
      } catch (e) {
        // Report handler bugs instead of throwing: an exception here would stop
        // the PTY reader and leave every later turn waiting.
        console.error('Error handling Gemini event:', e)
      }
    }
  }

  // Resolve the in-flight turn, if any, so processPrompt does not wait forever.
  private finishTurn(): void {
    const done = this.onResponseComplete
    this.onResponseComplete = undefined
    this.onTurnFailed = undefined
    done?.()
  }

  // Reject the in-flight turn so the prompt loop stops instead of writing to a dead PTY.
  private failTurn(error: Error): void {
    const fail = this.onTurnFailed
    this.onResponseComplete = undefined
    this.onTurnFailed = undefined
    fail?.(error)
  }

  // Read the PTY output until the terminal closes.
  private async readOutput(connection: PtyDuplex): Promise<void> {
    let failed = false
    try {
      for await (const data of connection.readable) this.handleData(data)
    } catch (e) {
      failed = true
      debug('PTY connection closed:', e)
      // Debug logging is off by default, so surface unexpected stream failures.
      if (!this.closed) console.error('PTY output stream failed:', e)
    } finally {
      this.readerStopped = true
      // The reader is gone, so a waiting turn cannot finish and later prompts would hang.
      if (!this.closed) {
        this.failTurn(new Error(failed ? 'PTY output stream failed' : 'PTY output stream closed'))
      }
    }
  }

  async initialize(): Promise<void> {
    // Run every turn from the sandbox user's home directory (/root for the
    // default root user); Gemini keys its resumable sessions by directory.
    const home = await this.sandbox.exec('printf %s "$HOME"')
    // Without a command, the PTY runs an interactive shell.
    this.pty = await this.sandbox.pty.attach(undefined, {
      terminal: { cols: 120, rows: 30 },
      cwd: home.stdout,
    })
    void this.readOutput(this.pty.connection)
  }

  // Run a single headless turn and resolve once `gemini` exits.
  async processPrompt(prompt: string): Promise<void> {
    const flags = ['-p', this.shellQuote(prompt), '--yolo', '--output-format', 'stream-json']
    // -r resumes the existing session for multi-turn continuity.
    if (this.sessionId) flags.unshift('-r', this.shellQuote(this.sessionId))
    const command = ['gemini', ...flags].join(' ')
    debug('running:', command)

    if (this.readerStopped) throw new Error('PTY output stream closed')

    // Register the completion handler before sending, so a fast turn can't finish
    // before anything is listening for it.
    this.turnEnded = false
    this.turnSessionId = null
    this.plainOutput = null
    const turnDone = new Promise<void>((resolve, reject) => {
      this.onResponseComplete = resolve
      this.onTurnFailed = reject
    })
    // The printf runs however gemini exits and reports its exit code as a gemini_exit line.
    this.pty!.connection.write(`${command}; printf '{"type":"gemini_exit","code":%d}\\n' $?\n`)
    await turnDone
  }

  async cleanup(): Promise<void> {
    this.closed = true
    try {
      if (this.pty) {
        this.pty.connection.close()
        // An interactive shell ignores the default TERM signal, so delete the
        // PTY instead: that stops the shell and removes its log.
        await this.pty.handle.delete()
      }
    } catch (e) {
      debug('error deleting PTY session:', e)
    }
  }
}
