# Letta Code Agent

## Overview

This example runs a Letta Code agent inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview URLs](https://www.daytona.com/docs/preview).

> Note: In this example, your Letta API key is passed into the sandbox environment and may be accessible to any code executed within it.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Letta Code integration:** Includes the full capabilities of Letta Code, including reading and editing code files, running shell commands, and persistent memory.
- **Stateful Agents:** Letta Code uses stateful agents under the hood (with the Letta API), which have built-in memory and can be resumed across sandbox sessions. Agents can also be viewed in Letta's [Agent Development Environment](https://app.letta.com/).
- **Preview deployed apps:** Use Daytona preview URLs to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- `SANDBOX_LETTA_API_KEY`: Required to run Letta Code. Get it from [Letta Platform](https://app.letta.com/api-keys)

Create a `.env` file in the project directory with these variables.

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
2. Letta Code is installed in the sandbox.
3. Letta Code is launched in [bidirectional headless mode](https://docs.letta.com/letta-code/headless#bidirectional-mode) with a Daytona-specific system prompt, in a PTY that runs it from the sandbox user's home directory (`/root`). If Letta Code exits, for example because it cannot authenticate, the script prints its output and deletes the sandbox.
4. User queries are passed to the agent as JSON, and JSON responses are parsed and displayed to the user.
5. After each query, every port between 3000 and 9999 that a service listens on is exposed as a private preview URL. The links the agent shares open in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port)`.
6. When the script is terminated, the sandbox is deleted.

## Alternative: inject the key as a Daytona Secret

The quickstart passes the Letta key into the sandbox as a plain environment variable, so anything running inside the sandbox - including the agent itself - can read the raw key with `env`. [Daytona Secrets](https://www.daytona.com/docs/secrets) keep the raw value out of the sandbox entirely: the environment variable holds only an opaque placeholder (`dtns_...`), and Daytona's outbound proxy substitutes the real value into HTTPS requests at egress - and only for requests to the hosts the Secret allows. An agent that dumps the environment or exfiltrates it never sees a usable key.

The Secret-based flow uses `daytona.v2.secrets` and needs a one-time Secret setup:

1. Create the Secret once for your project - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) or with a one-off script (save as `create-secret.ts` next to this guide's `.env` and run `npx tsx create-secret.ts`). A sandbox exposes a Secret as an environment variable of the same name, so name it `LETTA_API_KEY`:

   ```typescript
   import { Daytona } from '@daytona/sdk'
   import * as dotenv from 'dotenv'

   dotenv.config()

   async function main() {
     const value = process.env.SANDBOX_LETTA_API_KEY
     if (!value) throw new Error('SANDBOX_LETTA_API_KEY is not set')

     const daytona = new Daytona()
     await daytona.v2.secrets.set('LETTA_API_KEY', value, {
       allowedDomains: ['api.letta.com'], // the only host the real key may be sent to
     })
   }

   main()
   ```

2. In `src/index.ts`, swap the `LETTA_API_KEY` env var for the Secret's name in `secrets`:

   ```diff
    sandbox = await daytona.v2.create(image.id, {
   -  env: { LETTA_API_KEY: process.env.SANDBOX_LETTA_API_KEY },
   +  secrets: ['LETTA_API_KEY'],
      lifecyclePolicy: { timeoutSeconds: 3600, onTimeout: 'delete' },
    })
   ```

Inside the sandbox, `env` now shows `LETTA_API_KEY=dtns_...`, yet Letta Code still authenticates: it sends the key as an HTTPS `Authorization` header to `api.letta.com`, where the proxy swaps in the real value. Substitution happens only in HTTPS requests toward allowed hosts - requests to any other host carry the harmless placeholder. See the [Secrets documentation](https://www.daytona.com/docs/secrets#substitution-scope) for the full substitution scope.

## Example Output

```
Creating sandbox...
Installing Letta Code...
Starting Letta Code...
Initializing agent...
Agent initialized. Press Ctrl+C at any time to exit.

You: make and run a lunar lander web server
Thinking...

🔧 TodoWrite
🔧 Write /root/workspace/index.html
🔧 TodoWrite
🔧 Start HTTP server on port 8000
🔧 BashOutput
🔧 TodoWrite
Perfect! 🚀 Your Lunar Lander game is now running!

Play the game here: https://8000-<sandbox-id>.ash-1.daytonaproxy03.net

## How to Play:
- ↑ / W - Fire main thruster (slow descent)
- ← / A - Fire left thruster (move right)
- → / D - Fire right thruster (move left)

## Objective:
Land on the green landing pad with:
- Vertical speed < 2 m/s
- Horizontal speed < 1 m/s

Watch your fuel! You start with 1000 units and each thruster burns fuel. The lander starts with some horizontal drift to make it challenging. Good luck, astronaut! 🌙
```

## License

See the main project LICENSE file for details.

## References

- [Letta Code Documentation](https://docs.letta.com/letta-code/)
- [Letta Code CLI Reference](https://docs.letta.com/letta-code/cli-reference)
- [Daytona Documentation](https://www.daytona.com/docs)
