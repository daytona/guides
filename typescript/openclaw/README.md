# OpenClaw Daytona Sandbox

## Overview

This example runs [OpenClaw](https://openclaw.ai/), a general purpose AI assistant, inside a Daytona sandbox. You can interact with OpenClaw via its Control UI using a [Daytona preview URL](https://www.daytona.com/docs/preview).

> Note: Your Anthropic API key never enters the sandbox. It is stored as a [Daytona Secret](#anthropic-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to Anthropic.

This guide uses the Daytona v2 API (`daytona.v2`). The previous version of this example, which uses the v0 API (`daytona.v0`), is available [at commit f8e258c](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/openclaw).

## Features

- **Secure sandbox execution:** OpenClaw runs in a controlled environment, along with any code or commands run by agents.
- **Multi-channel gateway:** Can connect to WhatsApp, Telegram, Discord, and more simultaneously.
- **Preview Control UI:** Use Daytona preview links to access the OpenClaw web dashboard with no local install.
- **Flexible LLM support:** Connect to Anthropic, OpenAI, and other providers; configure models via `openclaw.json` and attach each provider key as its own [Daytona Secret](#another-provider-key).

## Prerequisites

- **Node.js:** Version 22.15 or higher is required
- **Daytona account:** the preview is private, so opening the preview link requires being signed in to Daytona

## Environment Variables

To run this example, you need to set the following environment variables:

**`.env`** (used by the main script only, never passed into the sandbox):

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `ANTHROPIC_API_KEY`: Your Anthropic API key, needed by OpenClaw for Claude. Get it from [Anthropic Console](https://console.anthropic.com/settings/keys). It is read only when the `anthropic-api-key` Daytona Secret does not exist yet, to create it; once the Secret exists, the key is not sent anywhere and you can remove it from `.env`. Leave it empty if you created the Secret in the Daytona Dashboard

**`.env.sandbox`** (optional, non-sensitive settings only):

- Every variable in this file is passed into the sandbox environment as is, for example `TZ=Europe/Berlin`. OpenClaw, its agents and any code they run can read these values, so never put an API key or token here; attach it as a [Daytona Secret](#another-provider-key) instead. The example stops if `.env.sandbox` sets `ANTHROPIC_API_KEY`

Copy `.env.example` to `.env` and fill in these variables. Copy `.env.sandbox.example` to `.env.sandbox` only if you need sandbox settings.

## Anthropic API key as a Daytona Secret

OpenClaw reads `ANTHROPIC_API_KEY` inside the sandbox, but any code running there, including OpenClaw's agents and the commands they run, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `anthropic-api-key`. Only if it does not exist yet, it creates it from `ANTHROPIC_API_KEY`, allowed only for `api.anthropic.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `ANTHROPIC_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key.
3. OpenClaw sends the placeholder in the `x-api-key` header of its HTTPS requests to `api.anthropic.com`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. The allowed domain does not limit Anthropic API operations or charges. See [Secrets substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `anthropic-api-key` Secret only if its allowed domains are exactly `api.anthropic.com`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

To create the Secret yourself, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets) and, in the project where the example creates its sandbox, create `anthropic-api-key` with your Anthropic key as its value and `api.anthropic.com` as its only allowed domain, and leave `ANTHROPIC_API_KEY` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard. Changing `ANTHROPIC_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandboxes are gone and run the example again with the new `ANTHROPIC_API_KEY`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds the raw key or `write:secrets`. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

### Another provider key

To use another provider, give its key its own Daytona Secret, allowed only for that provider's API host. For OpenAI, for example:

1. In [Daytona Secrets](https://app.daytona.com/dashboard/secrets), in the project where the example creates its sandbox, create `openai-api-key` with your OpenAI key as its value and `api.openai.com` as its only allowed domain.
2. In `src/index.ts`, attach it under the environment variable OpenClaw reads for that provider:

   ```typescript
   secrets: [
     { name: SECRET_NAME, env: 'ANTHROPIC_API_KEY' },
     { name: 'openai-api-key', env: 'OPENAI_API_KEY' },
   ],
   ```

3. Select one of the provider's models in `openclaw.json`.

The example checks the allowed domains of the `anthropic-api-key` Secret only, so give every other Secret exactly the API host its provider uses. Do not put the key in `.env.sandbox` or `openclaw.json` instead: both end up inside the sandbox as plain text, where any code running there can read it.

### The gateway token is not a Secret

The gateway token the example writes to `~/.openclaw/openclaw.json` stays a plain value on purpose. It is an inbound credential: your browser sends it to the gateway, and the gateway checks it against the value in its config. Daytona swaps a Secret's placeholder for the real value only in outbound HTTPS requests from the sandbox to the allowed hosts, so a gateway holding only a placeholder would reject the real token. The token is generated for each run and opens only this sandbox's gateway.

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

1. The `anthropic-api-key` Daytona Secret is created, or an existing one is checked (see [Anthropic API key as a Daytona Secret](#anthropic-api-key-as-a-daytona-secret)).
2. A new Daytona sandbox is created from the official `node:24-bookworm` image with OpenClaw (`OPENCLAW_VERSION`) installed: OpenClaw needs Node.js 24, and the default Daytona image has no Node.js. The image is defined in `src/index.ts` with `ImageBuilder`; the first run builds it (about a minute), and later runs reuse it while it remains available, and rebuild it if Daytona has removed it. The sandbox gets the Secret as `ANTHROPIC_API_KEY` and the non-sensitive settings from `.env.sandbox` as environment variables. It reserves 4 GiB of memory and 1 core (2 vCPUs), and its lifecycle policy deletes it `SANDBOX_LIFETIME_SECONDS` (24 hours) after creation, even when it is kept running after the script exits. The policy sets no idle timeout, not even a project default: messages from the messaging channels and requests to a public preview are not sandbox activity, so an idle timeout could delete the gateway while it is in use.
3. The preview link for `LOCAL_PROXY_PORT` is resolved first, because its origin must be allowlisted in the gateway config (`gateway.controlUi.allowedOrigins`) before the gateway starts. The preview is private unless you set `MAKE_PUBLIC`, which exposes `LOCAL_PROXY_PORT` publicly.
4. OpenClaw is configured with your `openclaw.json`, a generated gateway token, and that origin allowlist, and the config is written to `~/.openclaw/openclaw.json` in the sandbox user's home directory (`/root`). The gateway binds loopback only.
5. The OpenClaw gateway starts as a background process inside the sandbox, and the script waits until it responds.
6. `src/local-pairing-proxy.cjs` is uploaded and started on `LOCAL_PROXY_PORT`. It listens on all interfaces, because the Daytona preview proxy reaches only services that do, and it is the gateway's only entrance. It strips Daytona's forwarding headers, so the gateway treats your browser as a clean local client and silently auto-approves its device pairing (token auth still applies first). The Control UI connects on the first attempt - no approval prompt.
7. A Daytona preview link is shown pointing to the Control UI, with the gateway token appended as a `#token=` URL fragment (fragments are never sent to servers, so the token stays out of access logs). The Control UI consumes the token and strips it from the address bar. Because the preview is private, opening the link also requires Daytona authentication.
8. When the script is terminated (Ctrl+C), the sandbox is deleted - unless `PERSIST_SANDBOX` is set to `true` (the default), in which case the sandbox is left running until you delete it or its lifetime ends.

## Example Output

```
Created Daytona Secret 'anthropic-api-key' for api.anthropic.com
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

The default configuration is below. It selects Claude Sonnet 4.6; OpenClaw reads the Anthropic key from the `ANTHROPIC_API_KEY` environment variable, which holds the Secret's placeholder:

```json
{
  "agents": {
    "defaults": {
      "model": { "primary": "anthropic/claude-sonnet-4-6" }
    }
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

The merged config is written into the sandbox, so do not put API keys in `openclaw.json` (for example in its `auth` section); attach them as [Daytona Secrets](#another-provider-key) instead.

For a full reference see [Configuration Reference](https://docs.openclaw.ai/gateway/configuration-reference) and [Configuration Examples](https://docs.openclaw.ai/gateway/configuration-examples).

## License

See the main project LICENSE file for details.

## References

- [OpenClaw Documentation](https://docs.openclaw.ai/)
- [Daytona Documentation](https://www.daytona.com/docs)
