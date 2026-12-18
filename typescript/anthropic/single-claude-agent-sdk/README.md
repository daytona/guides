# Claude Coding Agent

## Overview

This example runs a coding agent with the capabilities of Claude Code inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview links](https://www.daytona.io/docs/en/preview-and-authentication/#fetching-a-preview-link).

> The checked-in example forwards a raw Anthropic key. Apply the recommended local adaptation below before running it.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Claude Agent integration:** Includes the full abilities of the Claude Agent SDK, including reading and editing code files, and running shell commands.
- **Preview deployed apps:** Use Daytona preview links to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Recommended: configure a Daytona Secret

Get a [Daytona API key](https://app.daytona.io/dashboard/keys) and an [Anthropic API key](https://console.anthropic.com/settings/keys).

Copy `.env.example` to `.env`. Remove `SANDBOX_ANTHROPIC_API_KEY` and keep only the host's Daytona credential:

```bash
DAYTONA_API_KEY=your_daytona_key
```

In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), create an organization-scoped Secret named `anthropic-api-key`. Store the Anthropic key as its value. Use the organization that will own the sandbox, and set allowed hosts to exactly `api.anthropic.com`. Omitting hosts leaves the Secret unrestricted.

Provisioning requires `manage:secrets`. The runtime Daytona key needs `write:sandboxes` to mount an existing Secret and `delete:sandboxes` for cleanup, not `manage:secrets`. Keep that Daytona key on the host.

**Apply these local edits before running the checked-in example.** Its pinned `@daytona/sdk` 2.1.0 uses `daytona.v0`.

In `src/index.ts`, delete the `// Check for Anthropic API key` comment and this entire startup check:

```typescript
if (!process.env.SANDBOX_ANTHROPIC_API_KEY) {
  console.error('Error: SANDBOX_ANTHROPIC_API_KEY environment variable is not set')
  console.error('Please create a .env file with your Anthropic API key')
  process.exit(1)
}
```

Keep the `DAYTONA_API_KEY` check. Replace the sandbox creation call with:

```typescript
sandbox = await daytona.v0.create({
  snapshot: 'daytona-medium',
  secrets: { ANTHROPIC_API_KEY: 'anthropic-api-key' },
})
```

The mapping is **sandbox environment variable → stored Secret name**. The sandbox receives a placeholder as `ANTHROPIC_API_KEY`. Daytona substitutes it in the Claude Agent SDK's outbound HTTPS `x-api-key` header to `api.anthropic.com`, not bodies or query strings. The host allowlist does not restrict API actions or charges; use provider-side limits. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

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

When this example is run, the agent follows the following workflow:

1. A new Daytona sandbox is created.
2. The coding agent is installed and launched inside the sandbox.
3. User queries are passed to the agent, and the result is displayed to the user.
4. Ctrl+C or a caught error attempts sandbox deletion. Confirm deletion in the Daytona Dashboard after another exit path or failed cleanup.

## Example Output

```
Creating sandbox...
Installing Agent SDK...
Initializing Agent SDK...
Press Ctrl+C at any time to exit.
User: make a lunar lander web app
Thinking...
I'll help you create a lunar lander web app! This is a fun game where players control a lunar module trying to land safely on the moon's surface. Let me plan the implementation first to make sure we build something great.
🔨 EnterPlanMode
Let me create a lunar lander web app for you! I'll build a complete game with:
- Physics simulation (gravity, thrust, velocity)
- Canvas-based graphics
- Keyboard controls (arrow keys for thrust)
- Landing detection (safe vs crash)
- Fuel management
- Visual feedback and game states

Let me start by creating the necessary files:
> 🔨 Write
🔨 Write
> 🔨 Write
...
Perfect! The web server is now running successfully. 🚀

Your Lunar Lander game is live at:
🌐 https://80-17ac1c0f-d684-4122-93b5-8f52fd5393f8.proxy.daytona.works

The server is serving the files from /home/daytona/. Click the link above to start playing!

Objective: Land gently on the green platform with safe speeds. Good luck! 🌙
```

## License

See the main project LICENSE file for details.

## References

- [Claude Agent SDK Overview](https://platform.claude.com/docs/en/agent-sdk/overview)
- [Claude Agent SDK Reference (Python)](https://platform.claude.com/docs/en/agent-sdk/python)
- [Daytona Documentation](https://www.daytona.io/docs)
