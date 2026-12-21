# Amp Code Coding Agent with Daytona

A coding agent powered by the [Amp Code CLI](https://ampcode.com/) running inside secure [Daytona sandboxes](https://www.daytona.io/).

## Prerequisites

- Node.js 22.15 or newer
- A Daytona API key from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- An Amp API key from [Amp Settings](https://ampcode.com/settings)
- **Amp paid credits** - Execute mode requires paid credits. [Add credits here](https://ampcode.com/pay)

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and add your API keys:

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   SANDBOX_AMP_API_KEY=your_amp_key
   ```

   We recommend keeping the Amp key in a [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret) instead; without it, the example passes the key into the sandbox environment, where it is accessible to any code executed within it.

## Recommended: inject the key as a Daytona Secret

By default, the example passes the Amp key into the sandbox as a plain environment variable, so anything running inside the sandbox - including the agent itself - can read the raw key with `env`. [Daytona Secrets](https://www.daytona.com/docs/secrets) keep the raw value out of the sandbox entirely: the environment variable holds only an opaque placeholder (`dtns_...`), and Daytona's outbound proxy substitutes the real value into HTTPS requests at egress - and only for requests to the hosts the Secret allows. An agent that dumps the environment or exfiltrates it never sees a usable key.

The Secret-based flow uses `daytona.v2.secrets` and needs a one-time Secret setup:

1. Create the Secret `amp-api-key` once for your project - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (allowed domain `ampcode.com`) or with a one-off script (save as `create-secret.ts` next to this guide's `.env` and run `npx tsx create-secret.ts`):

   ```typescript
   import { Daytona } from '@daytona/sdk'
   import * as dotenv from 'dotenv'

   dotenv.config()

   async function main() {
     const value = process.env.SANDBOX_AMP_API_KEY
     if (!value) throw new Error('SANDBOX_AMP_API_KEY is not set')

     const daytona = new Daytona()
     // The sandbox exposes the Secret as AMP_API_KEY (see `secrets` in src/index.ts)
     await daytona.v2.secrets.set('amp-api-key', value, {
       allowedDomains: ['ampcode.com'], // the only host the real key may be sent to
     })
   }

   main()
   ```

   Secrets are project-scoped. Creating a Secret needs a Daytona API key with the `write:secrets` permission; running the example needs `write:sandboxes` and `read:secrets` to attach it. Keys created before Secrets were available lack these permissions and get a `403` - create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

2. In `src/index.ts`, swap the `AMP_API_KEY` env var for the Secret, attached under the environment variable name the Amp CLI reads:

   ```diff
    sandbox = await daytona.v2.create(image.id, {
   -  env: { AMP_API_KEY: process.env.SANDBOX_AMP_API_KEY },
   +  secrets: [{ name: 'amp-api-key', env: 'AMP_API_KEY' }],
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete' },
    })
   ```

   The example no longer needs the Amp key locally: also delete the `SANDBOX_AMP_API_KEY` check in `src/index.ts` and remove the key from `.env`.

Inside the sandbox, `env` now shows `AMP_API_KEY=dtns_...`, yet the Amp CLI still authenticates: it sends the key as an HTTPS request header to `ampcode.com`, where the proxy swaps in the real value. Substitution happens only in HTTPS requests toward allowed hosts - requests to any other host carry the harmless placeholder. See the [Secrets documentation](https://www.daytona.com/docs/secrets#substitution-scope) for the full substitution scope.

To skip the Secret, run the example unchanged with `SANDBOX_AMP_API_KEY` in `.env`: the key is then passed into the sandbox as a plain environment variable.

## Usage

Run the agent:

```bash
npm run start
```

The agent gets a Daytona-aware system prompt: sandbox context, the preview URL pattern, and instructions to run services on a port between 3000 and 9999, bound to `0.0.0.0` and accepting any `Host` header (preview requests arrive with an internal one, so for Vite that means `server.allowedHosts: true`, added to the project's existing Vite config), and to write server startup commands to `$HOME/start.sh` (`/root/start.sh`) instead of executing them directly in Amp.

The agent will:

1. Create a Daytona sandbox with the Daytona v2 API (`daytona.v2`) from the official `node:22-bookworm` image, because the Amp CLI is installed with npm and the default Daytona v2 image has no Node.js. The sandbox is deleted automatically after one hour (`lifecyclePolicy`); raise `timeoutSeconds` in `src/index.ts` for longer sessions
2. Install the Amp CLI in the sandbox
3. Start an interactive prompt loop using CLI-per-turn mode with thread continuity
4. If `/root/start.sh` exists after a turn, move it aside (so the server starts once) and run it as a background process with `sandbox.process.start()`, then expose the port the server listens on as a private preview URL. The link Amp shares opens in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default)

Example session:

```
$ npm run start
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
