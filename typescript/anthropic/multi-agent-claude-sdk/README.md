# Claude Coding Agent - Two-Agent System

## Overview

This example demonstrates a **two-agent system** where:

- A **Project Manager Agent** runs locally with its own Claude instance
- A **Developer Agent** runs inside a Daytona sandbox with the full capabilities of Claude Code

The Project Manager receives user requests, breaks them down into tasks, delegates coding work to the Developer Agent, reviews the outputs, and communicates results back to the user. This creates a hierarchical agent architecture where high-level planning is separated from low-level code execution.

> Note: We recommend keeping the Developer Agent's Anthropic API key in a [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret). Without it, the example passes the key into the sandbox environment, where it is accessible to any code executed within it.

This guide uses the Daytona v2 API (`daytona.v2`). The previous version of this example, which uses the v0 API (`daytona.v0`), is available [at commit f8e258c](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/anthropic/multi-agent-claude-sdk).

## Features

- **Dual-agent architecture:** Project Manager oversees tasks while Developer Agent executes code
- **Color-coded output:** Project Manager messages in green, Developer Agent in white for easy differentiation
- **Secure sandbox execution:** Developer Agent operates within a controlled Daytona environment
- **Claude Agent SDK integration:** Developer Agent has full abilities including reading/editing files and running shell commands
- **Preview deployed apps:** Use [Daytona preview URLs](https://www.daytona.com/docs/preview) to view and interact with deployed applications
- **Intelligent delegation:** Project Manager analyzes outputs and decides if more work is needed

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- `ANTHROPIC_API_KEY`: Required for the **Project Manager Agent** (runs locally). Get it from [Claude Developer Platform](https://console.anthropic.com/settings/keys)
- `SANDBOX_ANTHROPIC_API_KEY`: **Optional** for the **Developer Agent** (runs in sandbox). If not provided, defaults to using `ANTHROPIC_API_KEY`. Not needed when you use the recommended [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret) (then it is only used to create the Secret). Get it from [Claude Developer Platform](https://console.anthropic.com/settings/keys)

Create a `.env` file in the project directory with these variables.

**Note:** You can use a single `ANTHROPIC_API_KEY` for both agents, or provide a separate `SANDBOX_ANTHROPIC_API_KEY` for billing/tracking purposes.

## Recommended: inject the key as a Daytona Secret

By default, the example passes the Developer Agent's Anthropic key into the sandbox as a plain environment variable, so anything running inside the sandbox - including the agent itself - can read the raw key with `env`. [Daytona Secrets](https://www.daytona.com/docs/secrets) keep the raw value out of the sandbox entirely: the environment variable holds only an opaque placeholder (`dtns_...`), and Daytona's outbound proxy substitutes the real value into outgoing HTTPS requests - and only for requests to the hosts the Secret allows. An agent that dumps the environment or exfiltrates it never sees a usable key. The Project Manager Agent runs on your machine, not in the sandbox, so its `ANTHROPIC_API_KEY` is unaffected.

The Secret-based flow uses `daytona.v2` from the `@daytona/sdk` version this guide pins and a one-time Secret setup:

1. Create the Secret `anthropic-api-key` once for your project - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (allowed domain `api.anthropic.com`) or with a one-off script (save as `create-secret.ts` next to this guide's `.env` and run `npx tsx create-secret.ts`). Store whichever key you want the Developer Agent to use - the example's `SANDBOX_ANTHROPIC_API_KEY`-with-fallback logic moves here:

   ```typescript
   import { Daytona } from '@daytona/sdk'
   import * as dotenv from 'dotenv'

   dotenv.config()

   async function main() {
     const value = process.env.SANDBOX_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY
     if (!value) throw new Error('Set SANDBOX_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY in .env')

     const daytona = new Daytona()
     // Attached as ANTHROPIC_API_KEY by the src/index.ts change below
     await daytona.v2.secrets.set('anthropic-api-key', value, {
       allowedDomains: ['api.anthropic.com'], // the only host the real key may be sent to
     })
   }

   main()
   ```

   Secrets are project-scoped. Creating a Secret needs a Daytona API key with the `write:secrets` permission; running the example needs `write:sandboxes` and `read:secrets` to attach it. Keys created before Secrets were available lack these permissions and get a `403` - create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

2. In `src/index.ts`, swap the `ANTHROPIC_API_KEY` env var for the Secret, attached under the environment variable name the Claude Agent SDK reads:

   ```diff
    sandbox = await daytona.v2.create({
   -  env: {
   -    ANTHROPIC_API_KEY: sandboxApiKey,
   -  },
   +  secrets: [{ name: 'anthropic-api-key', env: 'ANTHROPIC_API_KEY' }],
      // Claude Code is memory intensive, so we reserve 4 GiB of memory and 1 core (2 vCPUs)
      resources: { cpu: 1, memoryMib: 4096 },
   ```

   The Project Manager Agent still reads `ANTHROPIC_API_KEY` from `.env` on your machine; `SANDBOX_ANTHROPIC_API_KEY` is then only used by the setup script.

Inside the sandbox, `env` now shows `ANTHROPIC_API_KEY=dtns_...`, yet the Developer Agent still authenticates: the Claude Agent SDK sends the key as the `x-api-key` HTTPS request header to `api.anthropic.com`, where the proxy swaps in the real value. Substitution happens only in HTTPS requests toward allowed hosts - requests to any other host carry the harmless placeholder. See the [Secrets documentation](https://www.daytona.com/docs/secrets) for the full substitution scope.

To skip the Secret, run the example unchanged: the Developer Agent's key is then passed into the sandbox as a plain environment variable.

## Getting Started

### Setup and Run

1. Install dependencies:

   ```bash
   npm install
   ```

2. Run the example:

   ```bash
   npm run start
   ```

## How It Works

The two-agent system follows this workflow:

1. **Initialization:**
   - A new Daytona sandbox is created for the Developer Agent from the default image, which has Python 3.12 and pip. It reserves 4 GiB of memory and 1 core (2 vCPUs), because Claude Code is memory intensive, and it is deleted automatically after one hour (`lifecyclePolicy`); raise `timeoutSeconds` in `src/index.ts` for longer sessions
   - The Claude Agent SDK (which bundles the Claude Code CLI) is installed with `pip`, and the Developer Agent (`src/coding_agent.py`) is uploaded and started as a background process in the sandbox user's home directory (`/root`). It keeps one Claude Agent SDK client, and with it the conversation, for the whole session
   - The Project Manager Agent is initialized locally

2. **User interaction:**
   - User sends a request (e.g., "build a web app")
   - Project Manager Agent analyzes the request and plans the approach

3. **Task delegation:**
   - Project Manager uses `<developer_task>` tags to delegate specific tasks
   - Each task is written to the Developer Agent's standard input, and the Developer Agent executes it in the sandbox
   - Developer Agent's output is streamed back in real-time

4. **Review and iteration:**
   - Project Manager reviews the Developer Agent's output
   - Decides if more work is needed or if the task is complete
   - Can delegate additional tasks if necessary

5. **Previews:**
   - After each task, port 80 and every port between 3000 and 9999 that a service listens on are exposed as private preview URLs. The links the agents share open in your browser after you sign in to Daytona
   - To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default)

6. **Cleanup:**
   - When the script is terminated, the sandbox is automatically deleted

## Architecture

```
┌─────────────────────────┐
│        User             │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│  Project Manager Agent  │ (Local - Claude Sonnet 5.5) [GREEN OUTPUT]
│  - Plans tasks          │
│  - Delegates work       │
│  - Reviews outputs      │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│   Developer Agent       │ (Daytona Sandbox) [WHITE OUTPUT]
│  - Executes code        │
│  - Manages files        │
│  - Starts services      │
│  - Provides previews    │
└─────────────────────────┘
```

**Color Coding:**

- 🟢 **Green text** = Project Manager Agent (high-level planning and coordination)
- ⚪ **White text** = Developer Agent (code execution and output)

## Example Output

```
Using shared API key for both agents (SANDBOX_ANTHROPIC_API_KEY not set)
Creating Developer Agent sandbox...
Installing Developer Agent SDK...
Initializing Developer Agent...
Agent SDK is ready.
Initializing Project Manager Agent...

=== Two-Agent System Ready ===
Project Manager Agent: Manages tasks and delegates to Developer (Green text)
Developer Agent: Executes code in Daytona sandbox (White text)
Press Ctrl+C at any time to exit.

User: make a lunar lander web app

[Project Manager] Processing your request...

[Project Manager]: I'll help you create a lunar lander web app! Let me delegate this task to the Developer Agent.

<developer_task>
Create a lunar lander web game with the following features:
- HTML/CSS/JavaScript based
- Canvas graphics for the game
- Physics simulation (gravity, thrust, velocity)
- Keyboard controls (arrow keys)
- Landing detection (safe landing vs crash)
- Fuel management system
- Start the game on port 80 and provide the preview URL
</developer_task>

[Delegating to Developer Agent]...

[Developer Agent] Starting task...

I'll help you create a lunar lander web app! Let me build a complete game with physics simulation, graphics, and controls.
🔨 Write
🔨 Write
🔨 Bash
Perfect! The web server is now running.

Your Lunar Lander game is live at:
🌐 https://80-17ac1c0f-d684-4122-93b5-8f52fd5393f8.ash-1.daytonaproxy03.net

[Developer Agent] Task completed.

[Project Manager]: Excellent! The Developer Agent has successfully created your lunar lander web app. The game is now running and accessible at the preview URL above. The implementation includes:

✓ Physics simulation with gravity and thrust
✓ Canvas-based graphics
✓ Keyboard controls for gameplay
✓ Landing detection system
✓ Fuel management
✓ Web server running on port 80

TASK_COMPLETE

[Project Manager] All tasks completed!
```

## Customization

You can customize the Project Manager Agent's behavior by modifying the system prompt in `src/index.ts`. The current implementation:

- Uses `<developer_task>` tags for delegation
- Automatically reviews Developer Agent outputs
- Says "TASK_COMPLETE" when finished

## License

See the main project LICENSE file for details.

## References

- [Claude Agent SDK Overview](https://platform.claude.com/docs/en/agent-sdk/overview)
- [Claude Agent SDK Reference (Python)](https://platform.claude.com/docs/en/agent-sdk/python)
- [Daytona Documentation](https://www.daytona.com/docs)
