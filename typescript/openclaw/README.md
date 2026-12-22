# OpenClaw Daytona Sandbox

## Overview

This example runs [OpenClaw](https://openclaw.ai/), a general purpose AI assistant, inside a Daytona sandbox. You can interact with OpenClaw via its Control UI using a [Daytona preview URL](https://www.daytona.com/docs/preview).

> Note: We recommend keeping your Anthropic API key in a [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret). Without it, the example passes the key into the sandbox environment, where it is accessible to any code executed within it.

This guide uses the Daytona v2 API (`daytona.v2`). The previous version of this example, which uses the v0 API (`daytona.v0`), is available [at commit f8e258c](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/openclaw).

## Features

- **Secure sandbox execution:** OpenClaw runs in a controlled environment, along with any code or commands run by agents.
- **Multi-channel gateway:** Can connect to WhatsApp, Telegram, Discord, and more simultaneously.
- **Preview Control UI:** Use Daytona preview links to access the OpenClaw web dashboard with no local install.
- **Flexible LLM support:** Connect to Anthropic, OpenAI, and other providers; configure models via `openclaw.json` and `.env.sandbox`.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required
- **Daytona account:** the preview is private, so opening the preview link requires being signed in to Daytona

## Environment Variables

To run this example, you need to set the following environment variables:

**`.env`** (used by the main script only):

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)

**`.env.sandbox`** (available inside the OpenClaw sandbox):

- `ANTHROPIC_API_KEY`: Required for Claude, unless you use the recommended [Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret). Get it from [Anthropic Console](https://console.anthropic.com/)
- Any other variables you add here are loaded into the sandbox environment

Create these files in the project directory (copy from `.env.example` and `.env.sandbox.example`).

## Getting Started

### Setup and Run

1. Install dependencies:

   ```bash
   npm install
   ```

2. Run the example:

   ```bash
   npm start
   ```

## How It Works

When this example is run, the agent follows the following workflow:

1. A new Daytona sandbox is created from the official `node:24-bookworm` image with OpenClaw (`OPENCLAW_VERSION`) installed: OpenClaw needs Node.js 24, and the default Daytona image has no Node.js. The image is defined in `src/index.ts` with `ImageBuilder`; the first run builds it (about a minute), and later runs reuse it. The sandbox reserves 4 GiB of memory and 1 core (2 vCPUs), and its lifecycle policy deletes it `SANDBOX_LIFETIME_SECONDS` (24 hours) after creation, even when it is kept running after the script exits.
2. The preview link for `LOCAL_PROXY_PORT` is resolved first, because its origin must be allowlisted in the gateway config (`gateway.controlUi.allowedOrigins`) before the gateway starts. The preview is private unless you set `MAKE_PUBLIC`, which exposes `LOCAL_PROXY_PORT` publicly.
3. OpenClaw is configured with your `openclaw.json`, `.env.sandbox` variables, a generated gateway token, and that origin allowlist, and the config is written to `~/.openclaw/openclaw.json` in the sandbox user's home directory (`/root`). The gateway binds loopback only.
4. The OpenClaw gateway starts as a background process inside the sandbox, and the script waits until it responds.
5. `src/local-pairing-proxy.cjs` is uploaded and started on `LOCAL_PROXY_PORT`. It listens on all interfaces, because the Daytona preview proxy reaches only services that do, and it is the gateway's only entrance. It strips Daytona's forwarding headers, so the gateway treats your browser as a clean local client and silently auto-approves its device pairing (token auth still applies first). The Control UI connects on the first attempt - no approval prompt.
6. A Daytona preview link is shown pointing to the Control UI, with the gateway token appended as a `#token=` URL fragment (fragments are never sent to servers, so the token stays out of access logs). The Control UI consumes the token and strips it from the address bar. Because the preview is private, opening the link also requires Daytona authentication.
7. When the script is terminated (Ctrl+C), the sandbox is deleted - unless `PERSIST_SANDBOX` is set to `true` (the default), in which case the sandbox is left running until you delete it or its lifetime ends.

## Recommended: inject the key as a Daytona Secret

By default, the example loads everything in `.env.sandbox` - including `ANTHROPIC_API_KEY` - into the sandbox as plain environment variables, so anything running inside the sandbox (OpenClaw, its agents, any code they run) can read the raw key with `env`. [Daytona Secrets](https://www.daytona.com/docs/secrets) keep the raw value out of the sandbox entirely: the environment variable holds only an opaque placeholder (`dtns_...`), and Daytona's outbound proxy substitutes the real value into outgoing HTTPS requests - and only for requests to the hosts the Secret allows. An agent that dumps the environment or exfiltrates it never sees a usable key.

The Secret-based flow uses `daytona.v2` from the `@daytona/sdk` version this guide pins and a one-time Secret setup:

1. Create the Secret `anthropic-api-key` once for your project - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (allowed domain `api.anthropic.com`) or with a one-off script (save as `create-secret.ts` in the project directory and run `npx tsx create-secret.ts`):

   ```typescript
   import { Daytona } from '@daytona/sdk'
   import * as dotenv from 'dotenv'
   import { readFileSync } from 'node:fs'

   dotenv.config() // DAYTONA_API_KEY from .env

   async function main() {
     const sandboxEnv = dotenv.parse(readFileSync('.env.sandbox', 'utf8'))
     if (!sandboxEnv.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set in .env.sandbox')

     const daytona = new Daytona()
     // Attached as ANTHROPIC_API_KEY by the src/index.ts change below
     await daytona.v2.secrets.set('anthropic-api-key', sandboxEnv.ANTHROPIC_API_KEY, {
       allowedDomains: ['api.anthropic.com'], // the only host the real key may be sent to
     })
   }

   main()
   ```

   Secrets are project-scoped. Creating a Secret needs a Daytona API key with the `write:secrets` permission; running the example needs `write:sandboxes` and `read:secrets` to attach it. Keys created before Secrets were available lack these permissions and get a `403` - create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

2. In `src/index.ts`, attach the Secret under the environment variable name OpenClaw reads, and delete the `ANTHROPIC_API_KEY` line from `.env.sandbox` so the raw key is no longer injected. Any other variables in `.env.sandbox` keep flowing into the sandbox through `env` as before:

   ```diff
    const sandbox = await daytona.v2.createFromBuild(SANDBOX_IMAGE, {
      env: readEnvFile(ENV_SANDBOX_PATH),
   +  secrets: [{ name: 'anthropic-api-key', env: 'ANTHROPIC_API_KEY' }],
      // Reserve 4 GiB of memory and 1 core (2 vCPUs) for the gateway and its agents
      resources: { cpu: 1, memoryMib: 4096 },
   ```

Inside the sandbox, `env` now shows `ANTHROPIC_API_KEY=dtns_...`, yet OpenClaw still authenticates: the key is sent as the `x-api-key` HTTPS request header to `api.anthropic.com`, where the proxy swaps in the real value. Substitution happens only in HTTPS requests toward allowed hosts - requests to any other host carry the harmless placeholder. If you configure additional providers in `.env.sandbox`, create one Secret per key with that provider's API host. See the [Secrets documentation](https://www.daytona.com/docs/secrets) for the full substitution scope.

To skip the Secret, keep `ANTHROPIC_API_KEY` in `.env.sandbox` and run the example unchanged: the key is then passed into the sandbox as a plain environment variable.

## Example Output

```
Creating Daytona sandbox...
Configuring OpenClaw...
Starting OpenClaw...
(Ctrl+C to stop the script; the sandbox keeps running)

🔗 Secret link to Control UI: https://18790-898f722f-76fc-4ec6-85ca-a82bb30f3d72.ash-1.daytonaproxy03.net/#token=7e38c7347437c5642c57bc769f630e53fe118e001d7b6c6c

The preview is private - open the link while signed in to Daytona.

OpenClaw is ready.
--------------------------------
│
◇  Doctor changes ────────────────────────╮
│                                         │
│  WhatsApp configured, enabled automatically.  │
│                                         │
├─────────────────────────────────────────╯
```

Open the provided URL in your browser (while signed in to Daytona) to interact with the OpenClaw agent via the Control UI.

## Configuration

### Script configuration

You will find several constants in `src/index.ts` which control the behavior of the script:

| Constant | Default | Description |
|----------|---------|-------------|
| `OPENCLAW_PORT` | 18789 | OpenClaw Gateway and Control UI port |
| `SHOW_LOGS` | true | Stream OpenClaw stdout/stderr to the terminal. |
| `MAKE_PUBLIC` | false | When false the preview stays private and the preview URL requires Daytona authentication; when true, `LOCAL_PROXY_PORT` is exposed publicly. |
| `PERSIST_SANDBOX` | true | When true, the sandbox is not deleted when the script exits. |
| `SANDBOX_LIFETIME_SECONDS` | 86400 | Daytona deletes the sandbox this long after creation (24 hours, the maximum on most plans; lower it if your plan allows less). |
| `LOCAL_PROXY_PORT` | 18790 | In-sandbox pairing proxy port; the preview link targets it. |
| `OPENCLAW_VERSION` | 2026.12.17 | OpenClaw version installed in the sandbox image. |

### OpenClaw Configuration

You can tailor OpenClaw to your setup by editing `openclaw.json`. The script combines this file with built-in defaults and an authorization token, and writes the result to `~/.openclaw/openclaw.json` inside the sandbox.

The default configuration is:

```json
{
  "agents": {
    "defaults": {
      "model": { "primary": "anthropic/claude-sonnet-4-6" }
    }
  },
  "auth": {
    "profiles": {
      "anthropic:api": { "provider": "anthropic", "mode": "api_key" }
    },
    "order": { "anthropic": ["anthropic:api"] }
  },
  "channels": {
    "whatsapp": { "allowFrom": [] }
  }
}
```

In order to accept WhatsApp messages, the numbers of the allowed senders need to be added to the allowFrom list.

You can extend it with additional sections:

| Section | Purpose |
|--------|---------|
| `agents.defaults` | [Model, workspace path, timeouts, sandbox](https://docs.openclaw.ai/gateway/configuration-reference#agent-defaults) |
| `agents.list` | [Multiple agents with different names and tools](https://docs.openclaw.ai/gateway/configuration-reference#agents-list-per-agent-overrides) |
| `auth` | [API keys and OAuth for Claude, GPT, etc.](https://docs.openclaw.ai/gateway/configuration-reference#auth-storage) |
| `channels` | [Connect messaging apps and control who can message](https://docs.openclaw.ai/gateway/configuration-reference#channels) |
| `gateway` | [Port, authentication, Control UI access](https://docs.openclaw.ai/gateway/configuration-reference#gateway) |
| `models` | [Add OpenRouter, local models, other providers](https://docs.openclaw.ai/gateway/configuration-reference#custom-providers-and-base-urls) |
| `session` | [How conversations are grouped and reset](https://docs.openclaw.ai/gateway/configuration-reference#session) |
| `tools` | [What the agent can do (code, web, browser)](https://docs.openclaw.ai/gateway/configuration-reference#tools) |

For a full reference see [Configuration Reference](https://docs.openclaw.ai/gateway/configuration-reference) and [Configuration Examples](https://docs.openclaw.ai/gateway/configuration-examples).

## License

See the main project LICENSE file for details.

## References

- [OpenClaw Documentation](https://docs.openclaw.ai/)
- [Daytona Documentation](https://www.daytona.com/docs)
