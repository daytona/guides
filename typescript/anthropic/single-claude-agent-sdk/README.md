# Claude Coding Agent

## Overview

This example runs a coding agent with the capabilities of Claude Code inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview URLs](https://www.daytona.com/docs/preview).

> Note: Your Anthropic API key never enters the sandbox. It is stored as a [Daytona Secret](#anthropic-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to Anthropic.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Claude Agent integration:** Includes the full abilities of the Claude Agent SDK, including reading and editing code files, and running shell commands.
- **Preview deployed apps:** Use Daytona preview URLs to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `ANTHROPIC_API_KEY`: Your Anthropic API key, needed by the Claude Agent SDK. Get it from [Claude Developer Platform](https://console.anthropic.com/settings/keys). It is read only when the `anthropic-api-key` Daytona Secret does not exist yet, to create it; once the Secret exists, the key is not sent anywhere and you can remove it from `.env`. Leave it empty if you created the Secret in the Daytona Dashboard

Copy `.env.example` to `.env` and fill in these variables.

## Anthropic API key as a Daytona Secret

The Claude Agent SDK reads `ANTHROPIC_API_KEY` inside the sandbox, but any code running there, including the agent itself, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `anthropic-api-key`. Only if it does not exist yet, it creates it from `ANTHROPIC_API_KEY`, allowed only for `api.anthropic.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `ANTHROPIC_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key.
3. The Claude Agent SDK sends the placeholder in the `x-api-key` header of its HTTPS requests to `api.anthropic.com`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `anthropic-api-key` Secret only if its allowed domains are exactly `api.anthropic.com`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets) in the project where the example creates its sandbox, create `anthropic-api-key` with your Anthropic key as its value and `api.anthropic.com` as its only allowed domain, and leave `ANTHROPIC_API_KEY` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard. Changing `ANTHROPIC_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `ANTHROPIC_API_KEY`; without them, recreate the Secret in the dashboard instead.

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

When this example is run, the agent follows the following workflow:

1. The `anthropic-api-key` Daytona Secret is created, or an existing one is checked (see [Anthropic API key as a Daytona Secret](#anthropic-api-key-as-a-daytona-secret)).
2. A new Daytona sandbox is created from the default image, which has Python 3.12 and pip, with the Secret attached as `ANTHROPIC_API_KEY`. The sandbox reserves 4 GiB of memory and 1 core (2 vCPUs), because Claude Code is memory intensive, and its lifecycle policy (`lifecyclePolicy`) deletes it one hour after creation, even if the script never cleans up, with no idle timeout, not even a project default, so a long query or a pause between queries cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions.
3. The Claude Agent SDK (which bundles the Claude Code CLI) is installed with `pip`, and the coding agent (`src/coding_agent.py`) is uploaded and started as a background process in the sandbox user's home directory (`/root`). It keeps one Claude Agent SDK client, and with it the conversation, for the whole session.
4. Each user query is written to the agent's standard input; the agent's response is streamed back and displayed as it arrives.
5. After each query, port 80 and every port between 3000 and 9999 that a service listens on are exposed as private preview URLs. The links the agent shares open in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default).
6. When the script exits, it deletes the sandbox and waits for the delete to finish: on Ctrl+C, when the input ends (Ctrl+D or the end of piped input, after the current query), on `SIGTERM` or a closed terminal, and on an error.

## Example Output

```
Created Daytona Secret 'anthropic-api-key' for api.anthropic.com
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
