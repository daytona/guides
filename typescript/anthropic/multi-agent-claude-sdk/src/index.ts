/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED } from '@daytona/sdk/v2'
import type { ProcessHandle, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import * as readline from 'readline'
import Anthropic from '@anthropic-ai/sdk'

// Load environment variables from .env file
dotenv.config()
import { ensureSecret, SECRET_NAME } from './secret'
import { renderMarkdown, GREEN, RESET } from './utils'

// Printed by the Developer Agent (src/coding_agent.py) when it is ready for the next task
const TURN_END_MARKER = '__AGENT_TURN_END__'

// Helper to print Project Manager messages in green
function printPM(message: string) {
  console.log(`${GREEN}${message}${RESET}`)
}

// Stream the Developer Agent's output until it finishes the current task
// Returns the cursor to resume the next task's stream from, and the collected output
async function streamTurn(agent: ProcessHandle, cursor?: string): Promise<{ cursor: string; output: string }> {
  let pending = ''
  let output = ''
  for await (const event of agent.streamLogs(cursor ? { cursor } : {})) {
    if (event.type !== 'log') continue
    if (event.frame.channel === 'stderr') {
      process.stdout.write(renderMarkdown(event.frame.data)) // White (default) text for developer
      output += event.frame.data
      continue
    }
    pending += event.frame.data
    let newline: number
    while ((newline = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, newline)
      pending = pending.slice(newline + 1)
      // Resume the next task's stream after this frame
      if (line === TURN_END_MARKER) return { cursor: event.cursor, output }
      process.stdout.write(renderMarkdown(line) + '\n') // White (default) text for developer
      output += line + '\n'
    }
  }
  throw new Error('The Developer Agent process exited')
}

// Project Manager Agent - runs locally and manages the developer agent
class ProjectManagerAgent {
  private anthropic: Anthropic
  private conversationHistory: any[] = []

  constructor(
    apiKey: string,
    private sandbox: Sandbox,
    private developer: ProcessHandle,
    private cursor: string,
  ) {
    this.anthropic = new Anthropic({ apiKey })
  }

  async processUserRequest(userMessage: string): Promise<void> {
    // Add user message to conversation history
    this.conversationHistory.push({
      role: 'user',
      content: userMessage,
    })

    printPM('\n[Project Manager] Processing your request...\n')

    // Project Manager decides what to do and communicates with developer agent
    let continueLoop = true
    while (continueLoop) {
      const response = await this.anthropic.messages.create({
        model: 'claude-sonnet-5-5',
        max_tokens: 4096,
        system: `You are a Project Manager Agent. Your role is to:
1. Understand user requirements and break them down into clear tasks
2. Delegate coding tasks to a Developer Agent that works in a Daytona sandbox
3. Review the Developer Agent's responses and outputs
4. Communicate results back to the user

When you need the Developer Agent to do something:
- Use the <developer_task> tag to specify what you want the developer to do
- Wait for the developer's response which will include their output
- Analyze the results and decide if more work is needed

The Developer Agent has access to file operations, code execution, and can start services.
They have a preview URL available for port 80 and can start services on other ports.

When you're done with all tasks, say "TASK_COMPLETE" to finish.`,
        messages: this.conversationHistory,
      })

      // Extract assistant response
      const assistantMessage = response.content
        .filter((block: any) => block.type === 'text')
        .map((block: any) => block.text)
        .join('\n')

      printPM(`[Project Manager]: ${renderMarkdown(assistantMessage, GREEN)}`)

      // Add assistant response to history
      this.conversationHistory.push({
        role: 'assistant',
        content: response.content,
      })

      // Check if Project Manager wants to delegate to Developer Agent
      const developerTaskMatch = assistantMessage.match(/<developer_task>([\s\S]*?)<\/developer_task>/)

      if (developerTaskMatch) {
        const developerTask = developerTaskMatch[1].trim()
        printPM('\n[Delegating to Developer Agent]...\n')

        // Get developer agent's response
        const developerOutput = await this.runDeveloperAgent(developerTask)

        // Feed developer's response back to Project Manager
        this.conversationHistory.push({
          role: 'user',
          content: `Developer Agent completed the task. Here's their output:\n\n${developerOutput}`,
        })
      } else if (assistantMessage.includes('TASK_COMPLETE')) {
        continueLoop = false
        printPM('\n[Project Manager] All tasks completed!\n')
      } else {
        // Project Manager is done processing
        continueLoop = false
      }
    }
  }

  private async runDeveloperAgent(task: string): Promise<string> {
    console.log('[Developer Agent] Starting task...\n')

    // Send the task to the Developer Agent as one JSON-encoded line
    await this.developer.writeStdin(JSON.stringify(task) + '\n')
    const { cursor, output } = await streamTurn(this.developer, this.cursor)
    this.cursor = cursor

    // Make the web services the Developer Agent started reachable through their preview URLs
    // (private: the browser asks you to sign in to Daytona)
    const { items: listeningPorts } = await this.sandbox.ports.list()
    for (const port of listeningPorts) {
      if (port === 80 || (port >= 3000 && port <= 9999)) await this.sandbox.ports.expose(port)
    }

    console.log('\n[Developer Agent] Task completed.\n')

    return output || 'Developer Agent completed the task with no output.'
  }
}

async function main() {
  // Get the Daytona API key from environment variables
  const daytonaApiKey = process.env.DAYTONA_API_KEY

  if (!daytonaApiKey) {
    console.error('Error: DAYTONA_API_KEY environment variable is not set')
    console.error('Please create a .env file with your Daytona API key')
    process.exit(1)
  }

  // Check for Anthropic API key
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('Error: ANTHROPIC_API_KEY environment variable is not set')
    console.error('This is for the Project Manager Agent (local)')
    process.exit(1)
  }

  // Initialize the Daytona client
  const daytona = new Daytona({ apiKey: daytonaApiKey })

  // Store the Developer Agent's Anthropic key as a Daytona Secret; the sandbox only ever gets a placeholder for it
  try {
    await ensureSecret(daytona, process.env.ANTHROPIC_API_KEY)
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }

  let sandbox: Sandbox | undefined
  let creating: Promise<Sandbox> | undefined
  let exiting: Promise<void> | undefined

  // Cleanup handler: deletes the sandbox, then exits. However often it is called, it deletes
  // the sandbox once and exits only after the delete has finished.
  const cleanup = (exitCode = 0) =>
    (exiting ??= (async () => {
      try {
        console.log('\nCleaning up...')
        // On a signal during sandbox creation, wait for the sandbox, then delete it
        const created = sandbox ?? (await creating?.catch(() => undefined))
        if (created) await created.delete()
      } catch (e) {
        console.error('Error deleting sandbox:', e)
      }
      process.exit(exitCode)
    })())

  // Register the cleanup handler for Ctrl+C, kill and a closed terminal before creating the sandbox.
  // The handlers stay registered, so a repeated signal cannot end the process while the sandbox is
  // being deleted. Ctrl+C is the normal way to exit (code 0); the others exit with 128 + the signal number.
  const exitCodes = { SIGINT: 0, SIGTERM: 143, SIGHUP: 129 }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => cleanup(exitCodes[signal]))
  }

  try {
    // Create a new Daytona sandbox for the Developer Agent from the default image,
    // which has Python 3.12 and pip
    console.log('Creating Developer Agent sandbox...')
    creating = daytona.v2.create({
      // ANTHROPIC_API_KEY holds a placeholder; Daytona's proxy swaps in the real key on HTTPS requests to api.anthropic.com
      secrets: [{ name: SECRET_NAME, env: 'ANTHROPIC_API_KEY' }],
      // Claude Code is memory intensive, so we reserve 4 GiB of memory and 1 core (2 vCPUs)
      resources: { cpu: 1, memoryMib: 4096 },
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating

    // Install the Claude Agent SDK for Developer Agent
    console.log('Installing Developer Agent SDK...')
    const install = await sandbox.exec('python3 -m pip install claude-agent-sdk==0.2.200', {
      executionTimeoutSeconds: 300,
    })
    if (install.exitCode !== 0) throw new Error('Error installing Developer Agent SDK: ' + install.stderr)

    // Upload the coding agent script and start it as a background process
    console.log('Initializing Developer Agent...')
    await sandbox.fs.uploadFile('src/coding_agent.py', '/tmp/coding_agent.py')
    const previewLink = await sandbox.ports.previewLink(80)
    // Resolve the home directory of the sandbox user (root: /root)
    const home = (await sandbox.exec('printf %s "$HOME"')).stdout
    const developer = await sandbox.process.start('python3 -u /tmp/coding_agent.py', {
      cwd: home,
      env: { PREVIEW_URL: previewLink.url },
      stdin: 'open',
    })
    const { cursor } = await streamTurn(developer)

    // Initialize the Project Manager Agent
    console.log('Initializing Project Manager Agent...')
    const projectManager = new ProjectManagerAgent(process.env.ANTHROPIC_API_KEY as string, sandbox, developer, cursor)

    // Set up readline interface for user input
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

    // Register cleanup handler on readline SIGINT (Ctrl+C in a terminal)
    rl.on('SIGINT', () => cleanup())

    // Start the interactive prompt loop; it ends when stdin closes (Ctrl+D or the end of piped input)
    console.log('\n=== Two-Agent System Ready ===')
    printPM('Project Manager Agent: Manages tasks and delegates to Developer (Green text)')
    console.log('Developer Agent: Executes code in Daytona sandbox (White text)')
    console.log('Press Ctrl+C at any time to exit.\n')

    rl.setPrompt('User: ')
    rl.prompt()
    for await (const prompt of rl) {
      if (prompt.trim()) await projectManager.processUserRequest(prompt)
      rl.prompt()
    }
    await cleanup()
  } catch (error) {
    // Deleting the sandbox in the cleanup handler ends a running task's stream
    if (!exiting) console.error('An error occurred:', error)
    await cleanup(1)
  }
}

main().catch(console.error)
