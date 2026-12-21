# Letta Code Agent

## Overview

This example runs a Letta Code agent inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview URLs](https://www.daytona.com/docs/preview).

> Note: We recommend keeping your Letta API key in a [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret). Without it, the example passes the key into the sandbox environment, where it is accessible to any code executed within it.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Letta Code integration:** Includes the full capabilities of Letta Code, including reading and editing code files, running shell commands, and persistent memory.
- **Stateful Agents:** Letta Code uses stateful agents under the hood (with the Letta API), which have built-in memory that carries across the turns of a session. While the script runs, the agent can also be viewed in Letta's [Agent Development Environment](https://app.letta.com/); the script deletes it on exit.
- **Preview deployed apps:** Use Daytona preview URLs to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required
- **Letta account:** Letta Cloud runs the agent and its model calls. On the Free plan, model calls need credits or a connected model provider key (BYOK), and an organization can keep at most 3 agents. The script creates one agent per run and deletes it on exit.

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- `SANDBOX_LETTA_API_KEY`: Required to run Letta Code. With the recommended [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret), the sandbox gets the key from the Secret instead, and the script uses this value only on your machine, to delete the agent on exit. Get it from [Letta Platform](https://app.letta.com/api-keys)
- `LETTA_MODEL` (optional): The model handle the agent runs on. Defaults to `openai/gpt-5.4-mini`; any model your Letta organization can use works (`GET https://api.letta.com/v1/models/` lists their handles).

Create a `.env` file in the project directory with these variables.

## Recommended: inject the key as a Daytona Secret

By default, the example passes the Letta key into the sandbox as a plain environment variable, so anything running inside the sandbox - including the agent itself - can read the raw key with `env`. [Daytona Secrets](https://www.daytona.com/docs/secrets) keep the raw value out of the sandbox entirely: the environment variable holds only an opaque placeholder (`dtns_...`), and Daytona's outbound proxy substitutes the real value into HTTPS requests at egress - and only for requests to the hosts the Secret allows. An agent that dumps the environment or exfiltrates it never sees a usable key.

The Secret-based flow uses `daytona.v2.secrets` and needs a one-time Secret setup:

1. Create the Secret `letta-api-key` once for your project - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (allowed domain `api.letta.com`) or with a one-off script (save as `create-secret.ts` next to this guide's `.env` and run `npx tsx create-secret.ts`):

   ```typescript
   import { Daytona } from '@daytona/sdk'
   import * as dotenv from 'dotenv'

   dotenv.config()

   async function main() {
     const value = process.env.SANDBOX_LETTA_API_KEY
     if (!value) throw new Error('SANDBOX_LETTA_API_KEY is not set')

     const daytona = new Daytona()
     // The sandbox exposes the Secret as LETTA_API_KEY (see `secrets` in src/index.ts)
     await daytona.v2.secrets.set('letta-api-key', value, {
       allowedDomains: ['api.letta.com'], // the only host the real key may be sent to
     })
   }

   main()
   ```

   Secrets are project-scoped. Creating a Secret needs a Daytona API key with the `write:secrets` permission; running the example needs `write:sandboxes` and `read:secrets` to attach it. Keys created before Secrets were available lack these permissions and get a `403` - create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

2. In `src/index.ts`, swap the `LETTA_API_KEY` env var for the Secret, attached under the environment variable name Letta Code reads. `DISABLE_AUTOUPDATER` carries no credentials and stays a plain env var, and the script still reads `SANDBOX_LETTA_API_KEY` on your machine to delete the agent on exit:

   ```diff
    sandbox = await daytona.v2.create(image.id, {
      env: {
   -    LETTA_API_KEY: process.env.SANDBOX_LETTA_API_KEY,
        DISABLE_AUTOUPDATER: '1',
      },
   +  secrets: [{ name: 'letta-api-key', env: 'LETTA_API_KEY' }],
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete' },
    })
   ```

Inside the sandbox, `env` now shows `LETTA_API_KEY=dtns_...`, yet Letta Code still authenticates: it sends the key as an HTTPS `Authorization` header to `api.letta.com`, where the proxy swaps in the real value. Substitution happens only in HTTPS requests toward allowed hosts - requests to any other host carry the harmless placeholder. See the [Secrets documentation](https://www.daytona.com/docs/secrets#substitution-scope) for the full substitution scope.

To skip the Secret, run the example unchanged: the key is then passed into the sandbox as a plain environment variable.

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

1. A new Daytona sandbox is created from the official `node:22-bookworm` image, because Letta Code is an npm package and the default Daytona v2 image has no Node.js. The sandbox is deleted automatically after one hour (`lifecyclePolicy`); raise `timeoutSeconds` in `src/index.ts` for longer sessions.
2. Letta Code `0.34.110` is installed in the sandbox. The sandbox sets `DISABLE_AUTOUPDATER=1`, because Letta Code otherwise updates itself to the latest release every time it starts.
3. Letta Code is launched in [bidirectional headless mode](https://docs.letta.com/letta-code/headless#bidirectional-mode) in a PTY that runs it from the sandbox user's home directory (`/root`). `--new-agent` creates a new agent on the chosen model (`-m`) with a Daytona-specific system prompt (`--system-custom`), and `--yolo` approves its tool calls. The system prompt asks the agent to create new projects in their own folder without a git repository (Letta Code otherwise asks for one), gives it the preview URL pattern, and asks it to run servers on a port between 3000 and 9999, bound to `0.0.0.0` and accepting any `Host` header (preview requests arrive with an internal one, so for Vite that means `server.allowedHosts: true`, added to the project's existing Vite config). If Letta Code exits, for example because it cannot authenticate, the script prints its output and deletes the sandbox.
4. User queries are passed to the agent as JSON. Every query goes to the same agent and conversation, so the agent remembers earlier turns. The JSON responses are parsed: each tool call is shown as it starts, and the agent's final response is displayed when the turn ends. An error, such as a model the organization cannot use or missing credits, is shown and also ends the turn.
5. After each query, every port between 3000 and 9999 that a service listens on is exposed as a private preview URL. The links the agent shares open in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default).
6. When the script exits on Ctrl+C, on `SIGTERM`, after Letta Code exits, or after an error, the sandbox is deleted, and the Letta agent is deleted through the Letta API, so repeated runs don't hit the plan's agent limit. If the script is killed in another way, for example with `SIGKILL` or by closing its terminal, the lifecycle policy still deletes the sandbox, but the Letta agent stays in your organization; delete it in the [Agent Development Environment](https://app.letta.com/).

## Example Output

```
Creating sandbox...
Installing Letta Code...
Starting Letta Code...
Initializing agent...
Agent initialized. Press Ctrl+C at any time to exit.

User: Remember this codeword for later: LYNX-9. Create a tiny Python web server at /root/app/server.py (standard library only) on port 3000 that answers GET / with the plain text 'hello from letta'. Start it in the background so it keeps running after your turn, check that it responds, and give me the preview URL.
Thinking...

🔧 Create and start the Python web server
🔧 Create and start the Python web server
🔧 Verify the server responds
Done — server is running.

Preview URL: https://3000-<sandbox-id>.ash-1.daytonaproxy03.net/

Codeword noted: LYNX-9

User: What codeword did I give you in my first message, and which port is your server listening on? Answer from memory without running any tools.
Thinking...

LYNX-9, port 3000.

User: ^C
Cleaning up...
```

## License

See the main project LICENSE file for details.

## References

- [Letta Code Documentation](https://docs.letta.com/letta-code/)
- [Letta Code CLI Reference](https://docs.letta.com/letta-code/cli-reference)
- [Daytona Documentation](https://www.daytona.com/docs)
