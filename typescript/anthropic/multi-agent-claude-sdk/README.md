# Claude Coding Agent - Two-Agent System

## Overview

This example demonstrates a **two-agent system** where:

- A **Project Manager Agent** runs locally with its own Claude instance
- A **Developer Agent** runs inside a Daytona sandbox with the full capabilities of Claude Code

The Project Manager receives user requests, breaks them down into tasks, delegates coding work to the Developer Agent, reviews the outputs, and communicates results back to the user. This creates a hierarchical agent architecture where high-level planning is separated from low-level code execution.

> The checked-in example forwards a raw Developer Agent key and falls back to the host's Project Manager key. Apply the required local credential adaptation below before running it.

## Features

- **Dual-agent architecture:** Project Manager oversees tasks while Developer Agent executes code
- **Color-coded output:** Project Manager messages in green, Developer Agent in white for easy differentiation
- **Secure sandbox execution:** Developer Agent operates within a controlled Daytona environment
- **Claude Agent SDK integration:** Developer Agent has full abilities including reading/editing files and running shell commands
- **Preview deployed apps:** Use Daytona preview links to view and interact with deployed applications
- **Intelligent delegation:** Project Manager analyzes outputs and decides if more work is needed

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Required before running: configure a Daytona Secret

Copy `.env.example` to `.env`. Keep real credentials for the host's Daytona client and Project Manager Agent:

```bash
DAYTONA_API_KEY=your_daytona_key
ANTHROPIC_API_KEY=your_local_project_manager_key
```

Get these from the [Daytona Dashboard](https://app.daytona.io/dashboard/keys) and [Claude Developer Platform](https://console.anthropic.com/settings/keys). Remove `SANDBOX_ANTHROPIC_API_KEY` from `.env`.

In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), create an organization-scoped Secret named `anthropic-api-key` for the sandbox Developer Agent. Store its Anthropic key as the value. Use the organization that will own the sandbox, and set allowed hosts to exactly `api.anthropic.com`. Omitting hosts leaves the Secret unrestricted.

Provisioning requires `manage:secrets`. The runtime Daytona key needs `write:sandboxes` to mount an existing Secret and `delete:sandboxes` for cleanup, not `manage:secrets`.

**Apply these local edits before running the checked-in example.** Its pinned `@daytona/sdk` 2.1.0 uses `daytona.v0`.

In `src/index.ts`, delete this entire fallback and logging block, including its preceding comment:

```typescript
const sandboxApiKey = process.env.SANDBOX_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY
if (process.env.SANDBOX_ANTHROPIC_API_KEY) {
  console.log('Using separate API key for Developer Agent sandbox')
} else {
  console.log('Using shared API key for both agents (SANDBOX_ANTHROPIC_API_KEY not set)')
}
```

Replace the sandbox creation call with:

```typescript
const sandbox = await daytona.v0.create({
  secrets: { ANTHROPIC_API_KEY: 'anthropic-api-key' },
})
```

Keep both existing startup checks: `DAYTONA_API_KEY` and `ANTHROPIC_API_KEY`. The Project Manager's Anthropic client runs locally and still needs a real key. Do not replace it with a sandbox placeholder.

The mapping is **sandbox environment variable → stored Secret name**. The Developer Agent receives a placeholder as `ANTHROPIC_API_KEY`. This v0 flow substitutes it in the Claude Agent SDK's outbound HTTPS `x-api-key` header to `api.anthropic.com`, not bodies or query strings. The host allowlist does not restrict API actions or charges; use provider-side limits. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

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
   - A new Daytona sandbox is created for the Developer Agent
   - The Claude Agent SDK is installed in the sandbox
   - The Project Manager Agent is initialized locally

2. **User interaction:**
   - User sends a request (e.g., "build a web app")
   - Project Manager Agent analyzes the request and plans the approach

3. **Task delegation:**
   - Project Manager uses `<developer_task>` tags to delegate specific tasks
   - Developer Agent receives the task and executes it in the sandbox
   - Developer Agent's output is streamed back in real-time

4. **Review and iteration:**
   - Project Manager reviews the Developer Agent's output
   - Decides if more work is needed or if the task is complete
   - Can delegate additional tasks if necessary

5. **Cleanup:**
   - Ctrl+C at the interactive prompt attempts sandbox deletion. After another exit path or failed cleanup, delete it from the Daytona Dashboard.

## Architecture

```
┌─────────────────────────┐
│        User             │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│  Project Manager Agent  │ (Local - Claude Sonnet 4) [GREEN OUTPUT]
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
Creating Developer Agent sandbox...
Installing Developer Agent SDK...
Initializing Developer Agent...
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

I'll help you create a lunar lander web app! Let me build a complete game with physics simulation, graphics, and controls.
🔨 Write
🔨 Write
🔨 Bash
Perfect! The web server is now running.

Your Lunar Lander game is live at:
🌐 https://80-17ac1c0f-d684-4122-93b5-8f52fd5393f8.proxy.daytona.works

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
- [Daytona Documentation](https://www.daytona.io/docs)
