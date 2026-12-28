# Amp Code Coding Agent with Daytona

A coding agent powered by the [Amp Code CLI](https://ampcode.com/) running inside secure [Daytona sandboxes](https://www.daytona.io/).

> Note: Your Amp API key never enters the sandbox. It is stored as a [Daytona Secret](#amp-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to Amp.

## Prerequisites

- Node.js 22.15 or newer
- **Amp paid credits** - Execute mode requires paid credits. [Add credits here](https://ampcode.com/pay)

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `AMP_API_KEY`: Your Amp API key, needed by the Amp CLI. Use an access token from [Amp Security Settings](https://ampcode.com/settings/security#access-token), not a short-lived login session token. It is read only when the `amp-api-key` Daytona Secret does not exist yet, to create it; once the Secret exists, the value in `.env` is not sent anywhere (Daytona's proxy uses the stored Secret) and you can remove it. Leave it empty if you created the Secret in the Daytona Dashboard

Copy `.env.example` to `.env` and fill in these variables.

## Amp API key as a Daytona Secret

The Amp CLI reads `AMP_API_KEY` inside the sandbox, but any code running there, including the agent itself, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `amp-api-key`. Only if it does not exist yet, it creates it from `AMP_API_KEY`, allowed only for `ampcode.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `AMP_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key.
3. The Amp CLI sends the placeholder in the `Authorization` header of its HTTPS requests to `ampcode.com`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. The allowed domain does not limit Amp API operations or charges. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `amp-api-key` Secret only if its allowed domains are exactly `ampcode.com`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets), create `amp-api-key` in the project where the example creates its sandbox, with your Amp key as its value and `ampcode.com` as its only allowed domain, and leave `AMP_API_KEY` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard. Changing `AMP_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `AMP_API_KEY`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds the raw key or `write:secrets`. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

## Setup

Install dependencies:

```bash
npm install
```

## Usage

Run the agent:

```bash
npm run start
```

The agent gets a Daytona-aware system prompt: sandbox context, the preview URL pattern, and instructions to run services on a port between 3000 and 9999, bound to `0.0.0.0` and accepting any `Host` header (preview requests arrive with an internal one, so for Vite that means `server.allowedHosts: true`, added to the project's existing Vite config), and to write server startup commands to `$HOME/start.sh` (`/root/start.sh`) instead of executing them directly in Amp.

The agent will:

1. Create the `amp-api-key` Daytona Secret, or check an existing one (see [Amp API key as a Daytona Secret](#amp-api-key-as-a-daytona-secret))
2. Create a Daytona sandbox with the Daytona v2 API (`daytona.v2`) from the official `node:22-bookworm` image, because the Amp CLI is installed with npm and the default Daytona v2 image has no Node.js, with the Secret attached as `AMP_API_KEY`. Its lifecycle policy (`lifecyclePolicy`) deletes it one hour after creation, even if the script never cleans up, and sets no idle timeout, not even a project default, so a long turn or a pause between prompts cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions
3. Install the Amp CLI in the sandbox
4. Start an interactive prompt loop using CLI-per-turn mode with thread continuity
5. If `/root/start.sh` exists after a turn, move it aside (so the server starts once) and run it as a background process with `sandbox.process.start()`, then expose the port the server listens on as a private preview URL. The link Amp shares opens in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default)

Example session:

```
$ npm run start
Created Daytona Secret 'amp-api-key' for ampcode.com
Creating sandbox...
Installing Amp CLI...
Starting Amp Code...
Thinking...
Got it! I'm ready to help. What would you like to build or work on?

Agent ready. Press Ctrl+C at any time to exit.

User: say hello
Thinking...
Hello! 👋 How can I help you today?

User:
```

## Features

- Secure, isolated execution in Daytona sandboxes
- Amp CLI with streaming JSON output for real-time updates
- Thread-based session continuity across multiple turns
- Automatic cleanup on exit

## How It Works

This example uses a PTY (pseudo-terminal) to stream output from Amp CLI, running one command per user turn with thread-based session continuity:

1. A PTY running a shell in the sandbox user's home directory (`/root`) is created for streaming output from Amp commands
2. First prompt: Run `amp --dangerously-allow-all --stream-json -m medium -x "prompt" --no-archive-after-execute` and capture the thread ID from the streaming JSON init message. `-m medium` selects Amp's balanced [agent mode](https://ampcode.com/news/the-dial), which replaced the deprecated `smart` mode. `--no-archive-after-execute` keeps the new thread unarchived: Amp archives threads that `-x` creates once the command finishes, and an archived thread cannot be continued
3. Follow-up prompts: Run `amp --dangerously-allow-all --stream-json -m medium -x "prompt" threads continue <thread-id>`
4. If the thread ID isn't captured from the stream, fall back to parsing `amp threads list` text output
5. Each command streams JSON output for real-time display of assistant messages and tool usage
6. After each command, a `printf` reports Amp's exit code as one more JSON line, which ends the turn. If Amp exits without a result message (for example on an invalid API key, which it reports as plain text), the turn still ends and Amp's error is shown instead of the session waiting forever

## Learn More

- [Amp Manual - CLI](https://ampcode.com/manual#cli)
- [Amp Manual - Streaming JSON](https://ampcode.com/manual#cli-streaming-json)
- [Daytona Documentation](https://www.daytona.com/docs)
