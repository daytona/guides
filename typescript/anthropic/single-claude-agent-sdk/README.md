# Claude Coding Agent

## Overview

This example runs a coding agent with the capabilities of Claude Code inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview URLs](https://www.daytona.com/docs/preview).

> Note: We recommend keeping your Anthropic API key in a [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret). Without it, the example passes the key into the sandbox environment, where it is accessible to any code executed within it.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Claude Agent integration:** Includes the full abilities of the Claude Agent SDK, including reading and editing code files, and running shell commands.
- **Preview deployed apps:** Use Daytona preview URLs to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- `SANDBOX_ANTHROPIC_API_KEY`: Required to run Claude Code, unless you use the recommended [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret) (then only needed to create the Secret). Get it from [Claude Developer Platform](https://console.anthropic.com/settings/keys)

Create a `.env` file in the project directory with these variables.

## Recommended: inject the key as a Daytona Secret

By default, the example passes the Anthropic key into the sandbox as a plain environment variable, so anything running inside the sandbox - including the agent itself - can read the raw key with `env`. [Daytona Secrets](https://www.daytona.com/docs/secrets) keep the raw value out of the sandbox entirely: the environment variable holds only an opaque placeholder (`dtns_...`), and Daytona's outbound proxy substitutes the real value into outgoing HTTPS requests - and only for requests to the hosts the Secret allows. An agent that dumps the environment or exfiltrates it never sees a usable key.

The Secret-based flow uses `daytona.v2` from the `@daytona/sdk` version this guide pins and a one-time Secret setup:

1. Create the Secret `anthropic-api-key` once for your project - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (allowed domain `api.anthropic.com`) or with a one-off script (save as `create-secret.ts` next to this guide's `.env` and run `npx tsx create-secret.ts`):

   ```typescript
   import { Daytona } from '@daytona/sdk'
   import * as dotenv from 'dotenv'

   dotenv.config()

   async function main() {
     const value = process.env.SANDBOX_ANTHROPIC_API_KEY
     if (!value) throw new Error('SANDBOX_ANTHROPIC_API_KEY is not set')

     const daytona = new Daytona()
     // The sandbox exposes the Secret as ANTHROPIC_API_KEY (see `secrets` in src/index.ts)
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
   -    ANTHROPIC_API_KEY: process.env.SANDBOX_ANTHROPIC_API_KEY,
   -  },
   +  secrets: [{ name: 'anthropic-api-key', env: 'ANTHROPIC_API_KEY' }],
      // Claude Code is memory intensive, so we reserve 4 GiB of memory and 1 core (2 vCPUs)
      resources: { cpu: 1, memoryMib: 4096 },
   ```

   The example no longer needs the Anthropic key locally: also delete the `SANDBOX_ANTHROPIC_API_KEY` check in `src/index.ts` and remove the key from `.env`.

Inside the sandbox, `env` now shows `ANTHROPIC_API_KEY=dtns_...`, yet the Claude Agent SDK still authenticates: it sends the key as the `x-api-key` HTTPS request header to `api.anthropic.com`, where the proxy swaps in the real value. Substitution happens only in HTTPS requests toward allowed hosts - requests to any other host carry the harmless placeholder. See the [Secrets documentation](https://www.daytona.com/docs/secrets) for the full substitution scope.

To skip the Secret, run the example unchanged with `SANDBOX_ANTHROPIC_API_KEY` in `.env`: the key is then passed into the sandbox as a plain environment variable.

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

1. A new Daytona sandbox is created from the default image, which has Python 3.12 and pip. The sandbox reserves 4 GiB of memory and 1 core (2 vCPUs), because Claude Code is memory intensive, and it is deleted automatically after one hour (`lifecyclePolicy`); raise `timeoutSeconds` in `src/index.ts` for longer sessions.
2. The Claude Agent SDK (which bundles the Claude Code CLI) is installed with `pip`, and the coding agent (`src/coding_agent.py`) is uploaded and started as a background process in the sandbox user's home directory (`/root`). It keeps one Claude Agent SDK client, and with it the conversation, for the whole session.
3. Each user query is written to the agent's standard input; the agent's response is streamed back and displayed as it arrives.
4. After each query, port 80 and every port between 3000 and 9999 that a service listens on are exposed as private preview URLs. The links the agent shares open in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default).
5. When the script is terminated, the sandbox is deleted.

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
🌐 https://80-17ac1c0f-d684-4122-93b5-8f52fd5393f8.ash-1.daytonaproxy03.net

The server is serving the files from /root/. Click the link above to start playing!

Objective: Land gently on the green platform with safe speeds. Good luck! 🌙
```

## License

See the main project LICENSE file for details.

## References

- [Claude Agent SDK Overview](https://platform.claude.com/docs/en/agent-sdk/overview)
- [Claude Agent SDK Reference (Python)](https://platform.claude.com/docs/en/agent-sdk/python)
- [Daytona Documentation](https://www.daytona.com/docs)
