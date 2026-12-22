/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Sandbox, ProcessHandle, PtyDuplex } from '@daytona/sdk/v2'
import { AmpExitMessage, AmpMessage, AssistantMessage, ResultMessage, UserMessage } from './types.js'
import { renderMarkdown } from './utils.js'

const DEBUG = process.env.DEBUG === '1' || process.env.DEBUG === 'true'
function debug(...args: unknown[]) {
  if (DEBUG) console.error('[debug]', ...args)
}

// Terminal control sequences (CSI), such as the ESC[?2004l (bracketed paste off) that the
// PTY shell's line editor writes right before a command's first line of output, or the
// ESC[=0u keyboard-mode reset a CLI can write as it exits, just before the next line
const CONTROL_SEQUENCE = /\u001b\[[0-?]*[ -\/]*[@-~]/g
const BRACKETED_PASTE_OFF = '\u001b[?2004l'
// At most this many lines of the CLI's plain-text output are shown for a failed turn
const MAX_PLAIN_LINES = 20

// Formats a tool call for display (Amp uses cmd, path, file_path, command, etc.)
function formatToolUse(block: { name: string; input?: Record<string, unknown> }): string {
  const inp = block.input
  const description =
    (inp?.description as string) ||
    (inp?.cmd as string) ||
    (inp?.command as string) ||
    (inp?.path && `${block.name} ${inp.path}`) ||
    (inp?.file_path && `${block.name} ${inp.file_path}`) ||
    (inp?.query && `${block.name}: ${inp.query}`) ||
    block.name
  return `🔧 ${description}`
}

// Represents an Amp Code session within a Daytona sandbox
export class AmpSession {
  private threadId: string | null = null
  private systemPrompt: string | null = null
  private pty: { handle: ProcessHandle; connection: PtyDuplex } | null = null
  private buffer = ''
  private onResponseComplete?: () => void
  private onTurnFailed?: (error: Error) => void
  // Whether the current command has emitted its result message
  private turnEnded = false
  // Non-JSON lines Amp printed in the current command, shown if it exits without a result
  // message. Collection starts at the beginning of the turn; ESC[?2004l resets it so the
  // shell's echo of the command line is left out when the PTY writes that sequence
  private plainOutput: string[] | null = null
  // Set during cleanup so an intentional PTY close is not reported as a stream failure
  private closed = false
  // True once the PTY reader has exited; later turns cannot complete
  private readerStopped = false

  // workDir is the directory every Amp command runs in: the sandbox user's home directory
  constructor(
    private sandbox: Sandbox,
    private workDir: string,
  ) {
    debug('AmpSession constructed. Initial threadId:', this.threadId)
  }

  // Quote a string so it is passed to a shell command literally.
  private shellQuote(s: string): string {
    return `'${s.replace(/'/g, "'\\''")}'`
  }

  // Handle a single JSON line from Amp's --stream-json output
  private handleJsonLine(line: string): void {
    try {
      const parsed = JSON.parse(line) as AmpMessage
      debug('parsed', parsed.type, parsed.subtype ?? '')

      // System message with thread ID
      if (parsed.type === 'system' && parsed.subtype === 'init') {
        const sysMsg = parsed as { session_id?: string; thread_id?: string }
        // Amp uses session_id in init message
        if (sysMsg.session_id && !this.threadId) {
          this.threadId = sysMsg.session_id
          debug('captured thread_id from init:', this.threadId)
        }
        return
      }

      // Assistant messages contain text and tool use blocks
      if (parsed.type === 'assistant') {
        const msg = parsed as AssistantMessage
        const outputs: string[] = []

        for (const block of msg.message.content) {
          if (block.type === 'text' && block.text) {
            outputs.push(renderMarkdown(block.text))
          } else if (block.type === 'tool_use') {
            outputs.push(formatToolUse(block))
          }
        }

        if (outputs.length > 0) {
          const rendered = outputs.join('\n')
          process.stdout.write(rendered.endsWith('\n') ? rendered : `${rendered}\n`)
        }
        return
      }

      // User message with tool_result = output from a tool run
      if (parsed.type === 'user') {
        const msg = parsed as UserMessage
        const blocks = msg.message?.content ?? []
        const toolResults = blocks.filter((b) => b.type === 'tool_result') as Array<{
          type: 'tool_result'
          content: string
          is_error?: boolean
        }>
        if (toolResults.length > 0) {
          const lines = toolResults.map((b) => (b.is_error ? `⚠ ${b.content}` : b.content))
          const rendered = lines.join('\n')
          process.stdout.write(rendered.endsWith('\n') ? rendered : `${rendered}\n`)
        }
        return
      }

      // Result message at end
      if (parsed.type === 'result') {
        const msg = parsed as ResultMessage
        this.turnEnded = true
        if (msg.is_error) {
          if (msg.error?.includes('require paid credits')) {
            console.error('\n❌ Amp execute mode requires paid credits. Please add credits at https://ampcode.com/pay')
            // Stop the prompt loop through its error path, which deletes the sandbox; the
            // PTY closing then is expected, so it is not reported as a stream failure
            this.closed = true
            this.failTurn(new Error('Amp execute mode requires paid credits'))
            return
          }
          process.stdout.write(`\n❌ Error: ${msg.error}`)
        }
        return
      }

      // Not an Amp message: the exit code line printed after each command. If Amp exited
      // without a result message (for example on an invalid API key, which it reports as
      // plain text), the turn still ends here instead of hanging, with Amp's own output
      if (parsed.type === 'amp_exit') {
        if (!this.turnEnded) {
          const code = (parsed as AmpExitMessage).code
          const output = (this.plainOutput ?? []).slice(-MAX_PLAIN_LINES).join('\n')
          process.stdout.write(`\n❌ Error: amp exited with code ${code}${output ? `:\n${output}` : ''}\n`)
        }
        // Signal that the response is complete
        this.finishTurn()
      }
    } catch {
      // Not valid JSON: keep it in case Amp exits without a result message
      debug('invalid JSON line:', line)
      if (line.trim() && this.plainOutput) {
        this.plainOutput.push(line.trim())
        if (this.plainOutput.length > MAX_PLAIN_LINES) this.plainOutput.shift()
      }
    }
  }

  // Handle streamed data from PTY
  private handleData(data: Uint8Array): void {
    // Append new data to the buffer
    this.buffer += new TextDecoder().decode(data)
    // Split the buffer into complete lines
    const lines = this.buffer.split('\n')
    // Keep any incomplete line in the buffer for next time
    this.buffer = lines.pop() || ''
    // Process each complete line
    for (const line of lines.filter((l) => l.trim())) {
      // Drop the shell echo once the line editor turns bracketed paste off
      if (line.includes(BRACKETED_PASTE_OFF)) this.plainOutput = []
      // Strip control sequences so the first line of each command still parses as JSON
      this.handleJsonLine(line.replace(CONTROL_SEQUENCE, ''))
    }
  }

  // Run an amp command via PTY and wait for completion
  private async runAmpCommand(args: string[]): Promise<void> {
    const command = ['amp', '--dangerously-allow-all', '--stream-json', '-m medium', ...args].join(' ')
    debug('running:', command)

    // Register the completion handler before sending, so a fast command can't finish
    // before anything is listening for it
    if (this.readerStopped) throw new Error('PTY output stream closed')

    this.turnEnded = false
    this.plainOutput = []
    const commandDone = new Promise<void>((resolve, reject) => {
      this.onResponseComplete = resolve
      this.onTurnFailed = reject
    })

    // Send command to the PTY's shell, which runs in workDir. The printf runs however amp
    // exits and reports its exit code as an amp_exit line, which ends the turn. The leading
    // newline keeps that line separate if Amp's last write had no trailing newline
    this.pty!.connection.write(`${command}; printf '\\n{"type":"amp_exit","code":%d}\\n' $?\n`)
    await commandDone
  }

  // Fallback: get most recent thread ID by parsing `amp threads list` text output
  private async getThreadIdFromList(): Promise<string | null> {
    const result = await this.sandbox.exec('amp threads list', { cwd: this.workDir })
    if (result.exitCode !== 0 || !result.output) {
      debug('failed to list threads via text output:', result.output)
      return null
    }

    const lines = result.output
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length <= 2) {
      return null
    }

    for (const line of lines) {
      // Skip header and separator rows
      if (line.startsWith('Title') || line.startsWith('─')) continue

      const parts = line.split(/\s{2,}/)
      const maybeId = parts[parts.length - 1]
      if (maybeId && maybeId.startsWith('T-')) {
        debug('parsed threadId from list:', maybeId)
        return maybeId
      }
    }

    return null
  }

  // Processes a user prompt by running amp CLI
  async processPrompt(prompt: string): Promise<void> {
    debug('processPrompt called. Current threadId:', this.threadId)
    console.log('Thinking...')

    if (this.threadId) {
      // Continue existing thread. Place -x before subcommand so it's treated as a global option.
      await this.runAmpCommand(['-x', this.shellQuote(prompt), 'threads', 'continue', this.threadId])
    } else {
      // Start new thread; thread/session id should be captured from streamed JSON init message.
      // Amp archives threads that --execute creates once the command finishes, and an
      // archived thread cannot be continued, so keep this one unarchived for later turns.
      await this.runAmpCommand(['-x', this.shellQuote(prompt), '--no-archive-after-execute'])

      // If we still don't have a threadId from the stream, fall back to parsing `amp threads list`
      if (!this.threadId) {
        this.threadId = await this.getThreadIdFromList()
      }
      debug('after initial prompt, threadId is:', this.threadId)
    }

    console.log()
  }

  // Resolve the in-flight turn, if any, so runAmpCommand does not wait forever
  private finishTurn(): void {
    const done = this.onResponseComplete
    this.onResponseComplete = undefined
    this.onTurnFailed = undefined
    done?.()
  }

  // Reject the in-flight turn so the prompt loop stops instead of writing to a dead PTY
  private failTurn(error: Error): void {
    const fail = this.onTurnFailed
    this.onResponseComplete = undefined
    this.onTurnFailed = undefined
    fail?.(error)
  }

  // Read the PTY output until the terminal closes
  private async readOutput(connection: PtyDuplex): Promise<void> {
    let failed = false
    try {
      for await (const data of connection.readable) this.handleData(data)
    } catch (e) {
      failed = true
      debug('PTY connection closed:', e)
      // Debug logging is off unless DEBUG is set, so surface unexpected stream failures
      if (!this.closed) console.error('PTY output stream failed:', e)
    } finally {
      this.readerStopped = true
      // The reader is gone, so a waiting turn cannot finish and later prompts would hang
      if (!this.closed) {
        this.failTurn(new Error(failed ? 'PTY output stream failed' : 'PTY output stream closed'))
      }
    }
  }

  // Initialize the session with an optional system prompt
  async initialize(options?: { systemPrompt?: string }): Promise<void> {
    console.log('Starting Amp Code...')

    // Create a PTY (pseudo-terminal) for streaming output from Amp. Without a
    // command, the PTY runs an interactive shell, here started in workDir.
    this.pty = await this.sandbox.pty.attach(undefined, {
      terminal: { cols: 120, rows: 30 },
      cwd: this.workDir,
    })
    void this.readOutput(this.pty.connection)
    debug('created PTY session')

    if (options?.systemPrompt?.trim()) {
      this.systemPrompt = options.systemPrompt.trim()
      // Send system prompt as first message
      await this.processPrompt(`Follow these instructions for the rest of this conversation:\n\n${this.systemPrompt}`)
    }

    console.log('Agent ready. Press Ctrl+C at any time to exit.\n')
  }

  // Cleanup the PTY session
  async cleanup(): Promise<void> {
    this.closed = true
    try {
      if (this.pty) {
        this.pty.connection.close()
        // An interactive shell ignores the default TERM signal, so delete the
        // PTY instead: that stops the shell and removes its log
        await this.pty.handle.delete()
        debug('deleted PTY session')
      }
    } catch (e) {
      debug('error deleting PTY session:', e)
    }
  }
}
