# Code Execution Agent

An advanced Mastra template that provides a coding agent capable of planning, writing, executing, and iterating on code in secure, isolated sandbox environments with comprehensive file management and development workflow capabilities.

## Overview

This template demonstrates how to build an AI coding assistant that can work with real development environments. The agent can create sandboxes, manage files and directories, execute code in multiple languages, and monitor development workflows - all within secure, isolated sandbox environments.

This guide uses the Daytona v2 API (`daytona.v2`). The previous version of this example, which uses the v0 API (`daytona.v0`), is available [at commit f8e258c](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/mastra/coding-agent).

## Features

- **Secure Code Execution**: Run Python, JavaScript, and TypeScript code in isolated sandboxes
- **Complete File Management**: Create, read, write, delete files and directories with batch operations
- **Multi-Language Support**: Execute code in Python, JavaScript, and TypeScript environments
- **Live Development Monitoring**: Watch directory changes and monitor development workflows
- **Command Execution**: Run shell commands, install packages, and manage dependencies
- **Memory System**: Persistent conversation memory with semantic recall and working memory
- **Development Workflows**: Professional development patterns with build automation

## Prerequisites

- Node.js 22.15 or higher
- API key for Daytona ([Daytona Dashboard](https://app.daytona.com/dashboard/keys))
- API key for your chosen model provider

## Setup

1. **Install dependencies:**

   Make sure you are in this project directory before running the install command:

   ```bash
   pnpm install
   ```

2. **Set up environment variables:**

   ```bash
   cp .env.example .env
   # Edit .env and add your API keys
   ```

   **Configure Daytona and your model provider** by setting the API keys:

   ```env
   DAYTONA_API_KEY="your-daytona-api-key-here"
   OPENAI_API_KEY="your-openai-api-key-here"
   ```

3. **Start the development server:**

   ```bash
   pnpm run dev
   ```

## Model Configuration

This template supports any AI model provider through Mastra's model router. You can use models from:

- **OpenAI**: `openai/gpt-4o-mini`, `openai/gpt-4o`
- **Anthropic**: `anthropic/claude-sonnet-4-6`, `anthropic/claude-haiku-4-5`
- **Google**: `google/gemini-2.5-pro`, `google/gemini-2.0-flash-exp`
- **Fireworks AI**: `fireworks-ai/accounts/fireworks/models/kimi-k2p6`, `fireworks-ai/accounts/fireworks/models/glm-5p2`
- **Groq**: `groq/llama-3.3-70b-versatile`, `groq/llama-3.1-8b-instant`
- **Cerebras**: `cerebras/llama-3.3-70b`
- **Mistral**: `mistral/mistral-medium-2508`

Set the `MODEL` environment variable in your `.env` file to your preferred model. The model runs on your machine (in the Mastra server), so its API key stays in your local `.env` and never enters a sandbox.

## Sandboxes

The tools in `src/mastra/tools/daytona/` use the Daytona v2 API:

- **Image:** The default Daytona image has no Node.js, so sandboxes run from the official `node:22-bookworm` image plus `python3-venv`, which the Python code interpreter needs. The image is defined in `src/mastra/tools/daytona/utils.ts` with `ImageBuilder`; the first `createSandbox` call builds it (about a minute), and later ones reuse it. If Daytona has removed the unused image in the meantime, the next call builds it again.
- **Lifetime:** Nothing deletes the sandboxes the agent creates when a conversation ends, so each one is created with a lifecycle policy that deletes it one hour after creation (the sandboxes are never stopped or resumed, which would restart the countdown). The policy sets no idle timeout, not even a project default, so a pause in the conversation cannot delete a sandbox sooner. Change `timeoutSeconds` in `createSandbox` in `src/mastra/tools/daytona/tools.ts` for longer sessions.
- **Names:** Sandbox names may contain only letters, digits, `.`, `_` and `-` (not starting with `.`); the `createSandbox` tool rejects other names, and the agent can retry with a valid one. A name identifies a sandbox while it exists: creating one with the name of an existing sandbox returns that sandbox when the other options match, and fails otherwise.
- **Paths:** The working directory is the sandbox user's home directory (`/root`). Relative paths in the file tools, `runCommand` and `runCode` resolve against it.
- **Code runs:** Each `runCode` call runs in a fresh, isolated interpreter (`python`, `typescript` or `javascript`); `runCommand` waits for the command to finish (10 minutes by default).
- **Services:** The agent is told to start servers in the background, bound to `0.0.0.0`, so a [Daytona preview URL](https://www.daytona.com/docs/preview) can reach them. Preview URLs are private and open in a browser after you sign in to Daytona; get one with `sandbox.ports.previewLink(port)`.

## Architecture

### Core Components

#### **Coding Agent** (`src/mastra/agents/coding-agent.ts`)

The main agent with comprehensive development capabilities:

- **Sandbox Management**: Creates and manages isolated execution environments
- **Code Execution**: Runs code with real-time output capture
- **File Operations**: Complete CRUD operations for files and directories
- **Development Monitoring**: Watches for changes and monitors workflows
- **Memory Integration**: Maintains conversation context and project history

#### **Sandbox Tools** (`src/mastra/tools/`)

Complete toolkit for sandbox interaction with Daytona:

**Sandbox Management:**

- `createSandbox` - Initialize new isolated environments, deleted one hour after creation

**Code Execution:**

- `runCode` - Execute Python, JavaScript, TypeScript code
- Real-time output capture and error handling
- Environment variable and timeout configuration

**File Operations:**

- `writeFile` - Create individual files
- `writeFiles` - Batch create multiple files for project setup
- `readFile` - Read file contents for analysis and validation
- `listFiles` - Explore directory structures
- `deleteFile` - Clean up files and directories
- `createDirectory` - Set up project structures

**File Information & Monitoring:**

- `getFileInfo` - Get detailed file metadata
- `checkFileExists` - Validate file existence for conditional logic
- `getFileSize` - Monitor file sizes and track changes
- `watchDirectory` - Watch a directory for file changes for a set time (at most 2 minutes) and return them

**Development Workflow:**

- `runCommand` - Execute shell commands, build scripts, package management

### Memory System

The agent includes a configured memory system:

- **Thread Management**: Automatic conversation title generation
- **Semantic Recall**: Search through previous interactions
- **Working Memory**: Maintains context across interactions
- **Vector Storage**: Semantic search capabilities with `LibSQLVector`

## Configuration

### Environment Variables

**Sandbox Provider:**

```bash
DAYTONA_API_KEY=your_daytona_api_key_here
```

**Model Provider:**

```bash
OPENAI_API_KEY=your_openai_api_key_here
```

### Customization

You can customize the agent behavior by modifying the instructions in `src/mastra/agents/coding-agent.ts`:

```typescript
export const codingAgent = new Agent({
  id: 'coding-agent',
  name: 'Coding Agent',
  instructions: `
    // Customize agent instructions here
    // Focus on specific languages, frameworks, or development patterns
  `,
  model: openai('gpt-4.1'),
  // ... other configuration
});
```

## Common Issues

### "Sandbox creation failed"

- Check Daytona API key and account status
- Ensure you haven't exceeded sandbox limits
- Verify network connectivity to Daytona services

### "Code execution timeout"

- Increase timeout values for long-running operations
- Break down complex operations into smaller steps
- Monitor resource usage and optimize code

### "File operation errors"

- Validate file paths and permissions
- Check sandbox file system limits
- Ensure directories exist before file operations

### "Agent stopping with tool-call reason"

- Increase `maxSteps` in the agent configuration

## Development

### Project Structure

```text
src/mastra/
      agents/
        coding-agent.ts              # Main coding agent with development capabilities
      tools/
        index.ts                     # Daytona tool exports
        daytona/
          tools.ts                   # Daytona sandbox implementation
          utils.ts                   # Daytona helper functions
      index.ts                       # Mastra configuration with storage and logging
```

## License

See the main project LICENSE file for details.

## References

- [Mastra](https://mastra.ai/)
- [Daytona Documentation](https://www.daytona.com/docs)
