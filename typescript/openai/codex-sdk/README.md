# Codex Agent

## Overview

This example runs an [OpenAI Codex](https://chatgpt.com/features/codex) agent inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview URLs](https://www.daytona.com/docs/preview).

> Note: Your OpenAI API key never enters the sandbox. It is stored as a [Daytona Secret](#openai-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to OpenAI.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Codex integration:** Includes the full abilities of the Codex SDK, including reading and editing code files, and running shell commands.
- **Preview deployed apps:** Use Daytona preview URLs to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `OPENAI_API_KEY`: Your OpenAI API key, needed by Codex. Get it from [OpenAI Developer Platform](https://platform.openai.com/api-keys). It is read only when the `openai-api-key` Daytona Secret does not exist yet, to create it; once the Secret exists, the key is not sent anywhere and you can remove it from `.env`. Leave it empty if you created the Secret in the Daytona Dashboard

Copy `.env.example` to `.env` and fill in these variables.

## OpenAI API key as a Daytona Secret

Codex reads `OPENAI_API_KEY` inside the sandbox, but any code running there, including the agent itself, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `openai-api-key`. Only if it does not exist yet, it creates it from `OPENAI_API_KEY`, allowed only for `api.openai.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `OPENAI_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key.
3. Codex sends the placeholder in the `Authorization` header of its HTTPS requests to `api.openai.com`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `openai-api-key` Secret only if its allowed domains are exactly `api.openai.com`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets), create `openai-api-key` in the project where the example creates its sandbox, with your OpenAI key as its value and `api.openai.com` as its only allowed domain, and leave `OPENAI_API_KEY` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard. Changing `OPENAI_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `OPENAI_API_KEY`; without them, recreate the Secret in the dashboard instead.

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

1. The `openai-api-key` Daytona Secret is created, or an existing one is checked (see [OpenAI API key as a Daytona Secret](#openai-api-key-as-a-daytona-secret)).
2. A new Daytona sandbox is created from the official `node:22-bookworm` image, because the agent needs Node.js, with the Secret attached as `OPENAI_API_KEY`. Its lifecycle policy (`lifecyclePolicy`) deletes it one hour after creation, even if the script never cleans up, and sets no idle timeout, not even a project default, so a long turn or a pause between prompts cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions.
3. The Codex system prompt is written to `.codex/config.toml` in the sandbox user's home directory (`/root`), and the agent package is uploaded and installed.
4. Each user query starts the agent as a background process in the sandbox; its output is streamed back and displayed as it arrives.
5. After each query, every port between 3000 and 9999 that a service listens on is exposed as a private preview URL. The links the agent shares open in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default).
6. When the script exits, it deletes the sandbox and waits for the delete to finish: on Ctrl+C, when the input ends (Ctrl+D or the end of piped input, after the current query), on `SIGTERM` or a closed terminal, and on an error.

## Example Output

```
Created Daytona Secret 'openai-api-key' for api.openai.com
Creating sandbox...
Installing Codex agent in sandbox...
Press Ctrl+C at any time to exit.
User: make a lunar lander web app
Thinking...
🔨 ✓ Run: /bin/sh -lc ls
🔨 ✓ Run: /bin/sh -lc pwd
🔨 ✓ Run: /bin/sh -lc '/bin/ls -a'
🔨 ✓ Run: /bin/sh -lc '/bin/ls -a .daytona'
📝 Add /root/index.html
📝 Add /root/style.css
📝 Add /root/main.js
📝 Update /root/main.js
📝 Update /root/main.js
Built a playable lunar lander experience with stylized cockpit UI and physics-driven canvas gameplay.
- index.html: Hero copy, control pill, stat bar, canvas playfield with mission brief sidebar and reset control wired for keyboard/onscreen use.
- style.css: Bold dark-space treatment with gradients, neon accent palette, pill stats, responsive two-column → single-column layout, and hover states.
- main.js: Physics loop with gravity/thrust/side-thrust, fuel burn, tilt stabilization, landing pad detection, win/lose overlays, HUD updates, and keyboard handling (arrows/WASD/space, R to reset).
Usage Summary: Cached: 49152, Input: 105923, Output: 11037
User: run the server
Thinking...
🔨 ✓ Run: /bin/sh -lc 'cd /root && nohup python3 -m http.server 8000 >/root/server.log 2>&1 & echo $!'
Server running on port 8000 (PID 343). Open https://8000-583a999c-64f7-4ef7-9f04-b533afe4a61e.ash-1.daytonaproxy03.net to play. Check logs at /root/server.log if needed; stop with kill 343.
Usage Summary: Cached: 8192, Input: 24947, Output: 266
User:
Cleaning up...
```

## License

See the main project LICENSE file for details.

## References

- [Codex SDK](https://developers.openai.com/codex/sdk/)
- [Codex SDK README](https://github.com/openai/codex/blob/main/sdk/typescript/README.md)
- [Daytona Documentation](https://www.daytona.com/docs)
