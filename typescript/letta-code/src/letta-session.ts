/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Sandbox, ProcessHandle, PtyDuplex } from '@daytona/sdk/v2'
import { LettaMessage, SystemMessage, ToolCallMessage, ErrorMessage, ResultMessage, ToolCall } from './types'
import { renderMarkdown } from './utils'

// Terminal control sequences (CSI), which a CLI can write around its output; they are
// stripped so every line still parses as JSON.
const CONTROL_SEQUENCE = /\u001b\[[0-?]*[ -\/]*[@-~]/g

// Quote a string so the shell passes it to a command literally.
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`
}

// Formats a tool call for display
function formatToolCall(toolCall: ToolCall): string {
  let description = ''

  // Generate an easy-to-read description based on tool arguments
  try {
    const args = JSON.parse(toolCall.arguments || '{}')
    description =
      args.description ||
      args.command ||
      args.cmd ||
      (args.file_path && `${toolCall.name} ${args.file_path}`) ||
      (args.query && `${toolCall.name}: ${args.query}`) ||
      (args.url && `${toolCall.name} ${args.url}`) ||
      toolCall.name
  } catch (error) {
    // Fall back to a basic description and log the parse error
    description = toolCall.name || 'Tool call'
    console.warn('Failed to parse tool call arguments as JSON:', toolCall.arguments, error)
  }

  return `\n🔧 ${description}`
}

// Represents a Letta Code session within a Daytona sandbox
export class LettaSession {
  // The ID of the Letta agent this session created, from Letta Code's init message
  agentId: string | null = null
  private buffer = ''
  // Reused across handleData calls so multi-byte UTF-8 characters split across PTY
  // chunks are decoded correctly
  private decoder = new TextDecoder('utf-8')
  private pty: { handle: ProcessHandle; connection: PtyDuplex } | null = null
  private onResponseComplete?: () => void
  private onAgentInitialized?: () => void
  private agentInitialized = false
  // Output Letta prints before the agent initializes, such as a connection error
  private startupOutput = ''
  // Rejects once Letta Code exits, which closes the PTY, or the PTY connection fails
  exited: Promise<never> = new Promise(() => {})

  constructor(private sandbox: Sandbox) {}

  // Handles parsed messages from Letta's stream-json output
  handleParsedMessage(parsed: LettaMessage): string | undefined {
    // The init message signals Letta has finished initializing and names the new agent
    if (parsed.type === 'system') {
      this.agentId = (parsed as SystemMessage).agent_id ?? this.agentId
      this.onAgentInitialized?.()
    }

    // Each tool call arrives as one complete message, before the tool runs
    else if (parsed.type === 'message' && parsed.message_type === 'tool_call_message') {
      return formatToolCall((parsed as ToolCallMessage).tool_call)
    }

    // An error, such as a rejected model or missing credits, precedes an error result
    else if (parsed.type === 'error') {
      return `\n❌ ${(parsed as ErrorMessage).message}\n`
    }

    // Result contains the agent's final formatted response after all processing
    // This is the complete output to display to the user
    else if (parsed.type === 'result') {
      const msg = parsed as ResultMessage
      this.onResponseComplete?.()
      return msg.result ? `\n${renderMarkdown(msg.result)}` : undefined
    }
  }

  // Handle streamed JSON data from Letta Code
  handleData(data: Uint8Array): void {
    // Append new data to the buffer
    this.buffer += this.decoder.decode(data, { stream: true })
    // Split the buffer into complete lines
    const lines = this.buffer.split('\n')
    // Keep any incomplete line for next time
    this.buffer = lines.pop() || ''
    // Process each complete line
    for (const line of lines.map((l) => l.replace(CONTROL_SEQUENCE, '').trim()).filter(Boolean)) {
      try {
        const output = this.handleParsedMessage(JSON.parse(line))
        if (output) process.stdout.write(output)
      } catch (err) {
        if (!this.agentInitialized) {
          this.startupOutput += line + '\n'
          continue
        }
        console.error('Failed to parse JSON line from Letta:', line, err)
      }
    }
  }

  // Processes a user prompt by sending it to Letta and waiting for a response
  async processPrompt(prompt: string): Promise<void> {
    console.log('Thinking...')

    // Send the user's message to Letta in stream-json format
    this.pty!.connection.write(
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: prompt },
      }) + '\n',
    )

    // Wait for the response to complete
    await Promise.race([
      new Promise<void>((resolve) => {
        this.onResponseComplete = resolve
      }),
      this.exited,
    ])

    console.log('\n')
  }

  // Reads the PTY output until the terminal closes, when Letta Code exits. A connection
  // error, such as the one deleting the sandbox causes, rejects with its cause.
  private async readOutput(connection: PtyDuplex): Promise<void> {
    for await (const data of connection.readable) this.handleData(data)
  }

  // Initializes the Letta Code session
  async initialize(systemPrompt: string, model: string): Promise<void> {
    console.log('Starting Letta Code...')

    // Run Letta Code from the sandbox user's home directory (/root for the default root user)
    const home = await this.sandbox.exec('printf %s "$HOME"')

    // Start Letta Code in a PTY (pseudo-terminal) for bidirectional communication: a new
    // agent with the given model and the custom system prompt, reading prompts from stdin
    // and streaming JSON events back. The PTY runs the command itself, with no
    // interactive shell in between.
    this.pty = await this.sandbox.pty.attach(
      `letta --new-agent -m ${shellQuote(model)} --system-custom ${shellQuote(systemPrompt)} --input-format stream-json --output-format stream-json --yolo -p`,
      { terminal: { cols: 120, rows: 30 }, cwd: home.stdout },
    )
    this.exited = this.readOutput(this.pty.connection).then(() => {
      throw new Error(`Letta Code exited${this.startupOutput ? `:\n${this.startupOutput}` : ''}`)
    })
    this.exited.catch(() => {})

    // Wait for agent to initialize
    console.log('Initializing agent...')
    await Promise.race([
      new Promise<void>((resolve) => {
        this.onAgentInitialized = resolve
      }),
      this.exited,
    ])
    this.agentInitialized = true
    console.log('Agent initialized. Press Ctrl+C at any time to exit.\n')
  }
}
