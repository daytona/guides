# Claude Coding Agent - Two-Agent System

## Overview

This example demonstrates a **two-agent system** where:

- A **Project Manager Agent** runs locally with its own Claude instance
- A **Developer Agent** runs inside a Daytona sandbox with the full capabilities of Claude Code

The Project Manager receives user requests, breaks them down into tasks, delegates coding work to the Developer Agent, reviews the outputs, and communicates results back to the user. This creates a hierarchical agent architecture where high-level planning is separated from low-level code execution.

> Note: The Developer Agent's Anthropic API key never enters the sandbox. It is stored as a [Daytona Secret](#anthropic-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to Anthropic.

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

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `ANTHROPIC_API_KEY`: Required for the **Project Manager Agent**, which runs on your machine and calls Anthropic with this key directly. Get it from [Claude Developer Platform](https://console.anthropic.com/settings/keys). When the `anthropic-api-key` Daytona Secret does not exist yet, the example also creates it from this key for the **Developer Agent** (runs in the sandbox); once the Secret exists, this key is used only by the Project Manager Agent and is not sent to Daytona

Copy `.env.example` to `.env` and fill in these variables.

To give the Developer Agent a different Anthropic key than the Project Manager Agent, for example for separate billing, create the `anthropic-api-key` Secret in the Daytona Dashboard with that key before the first run (see below).

## Anthropic API key as a Daytona Secret

The Developer Agent's Claude Agent SDK reads `ANTHROPIC_API_KEY` inside the sandbox, but any code running there, including the agent itself, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `anthropic-api-key`. Only if it does not exist yet, it creates it from `ANTHROPIC_API_KEY`, allowed only for `api.anthropic.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `ANTHROPIC_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key.
3. The Claude Agent SDK sends the placeholder in the `x-api-key` header of its HTTPS requests to `api.anthropic.com`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `anthropic-api-key` Secret only if its allowed domains are exactly `api.anthropic.com`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

The Project Manager Agent runs on your machine, not in the sandbox, so it keeps using the real `ANTHROPIC_API_KEY` from `.env`.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets` or to use a separate key for the Developer Agent, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets) in the project where the example creates its sandbox and create `anthropic-api-key` with the Developer Agent's Anthropic key as its value and `api.anthropic.com` as its only allowed domain. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the Developer Agent's key, update the Secret's value in the dashboard. Changing `ANTHROPIC_API_KEY` in `.env` changes only the Project Manager Agent's key and does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `ANTHROPIC_API_KEY`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds the raw key or `write:secrets`. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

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
   - The `anthropic-api-key` Daytona Secret is created, or an existing one is checked (see [Anthropic API key as a Daytona Secret](#anthropic-api-key-as-a-daytona-secret))
   - A new Daytona sandbox is created for the Developer Agent from the default image, which has Python 3.12 and pip, with the Secret attached as `ANTHROPIC_API_KEY`. It reserves 4 GiB of memory and 1 core (2 vCPUs), because Claude Code is memory intensive, and its lifecycle policy (`lifecyclePolicy`) deletes it one hour after creation, even if the script never cleans up, with no idle timeout, not even a project default, so a long request or a pause between requests cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions
   - The Claude Agent SDK (which bundles the Claude Code CLI) is installed with `pip`, and the Developer Agent (`src/coding_agent.py`) is uploaded and started as a background process in the sandbox user's home directory (`/root`). It keeps one Claude Agent SDK client, and with it the conversation, for the whole session
   - The Project Manager Agent is initialized locally with `ANTHROPIC_API_KEY` from `.env`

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
   - When the script exits, it deletes the sandbox and waits for the delete to finish: on Ctrl+C, when the input ends (Ctrl+D or the end of piped input, after the current request), on `SIGTERM` or a closed terminal, and on an error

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
Created Daytona Secret 'anthropic-api-key' for api.anthropic.com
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
