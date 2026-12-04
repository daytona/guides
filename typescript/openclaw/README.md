# OpenClaw Daytona Sandbox

## Overview

This example runs [OpenClaw](https://openclaw.ai/), a general purpose AI assistant, inside a Daytona sandbox. You can interact with OpenClaw via its Control UI using a [Daytona preview link](https://www.daytona.io/docs/en/preview-and-authentication/#fetching-a-preview-link).

## Features

- **Secure sandbox execution:** OpenClaw runs in a controlled environment, along with any code or commands run by agents.
- **Multi-channel gateway:** Can connect to WhatsApp, Telegram, Discord, and more simultaneously.
- **Preview Control UI:** Use Daytona preview links to access the OpenClaw web dashboard with no local install.
- **Flexible LLM support:** Configure models in `openclaw.json`, mount named provider Secrets, and keep non-sensitive sandbox configuration in `.env.sandbox`.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required
- **Daytona account:** the sandbox is created private, so opening the preview link requires being signed in to Daytona

## Environment Variables

Keep `DAYTONA_API_KEY` on the host. Copy `.env.example` to `.env` and add your key from the [Daytona Dashboard](https://app.daytona.io/dashboard/keys).

The optional `.env.sandbox` file is loaded into the sandbox. The [template](.env.sandbox.example) contains only comments; copy it only if you need non-sensitive configuration. Do not add provider keys to that file.

### Recommended: Mount the Provider Key as a Daytona Secret

Apply this local adaptation **before running the example**. The checked-in source still forwards `.env.sandbox` through `envVars`.

1. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), create `anthropic-api-key` in the organization that will own the sandbox. Store your [Anthropic API key](https://console.anthropic.com/settings/keys) as its value.
2. Set allowed hosts to exactly `api.anthropic.com`. Omitting hosts leaves the secret unrestricted.
3. In `src/index.ts`, replace the sandbox creation call:

   ```typescript
   const sandbox = await daytona.v0.create({
     snapshot: DAYTONA_SNAPSHOT,
     autoStopInterval: 0,
     envVars: readEnvFile(ENV_SANDBOX_PATH),
     secrets: { ANTHROPIC_API_KEY: 'anthropic-api-key' },
     public: MAKE_PUBLIC,
   })
   ```

4. Remove `ANTHROPIC_API_KEY` from `.env.sandbox`, if present. The file is optional and needs no placeholder value. There is no provider-key startup validator to remove.

This example pins `@daytona/sdk` 2.1.0. The mapping is **sandbox environment variable → stored secret name**. Provisioning requires `manage:secrets`; mounting an existing organization-scoped secret requires `write:sandboxes`. The runtime key also needs `delete:sandboxes` for startup-failure cleanup and when persistence is disabled.

OpenClaw receives a placeholder and sends it in the HTTPS `x-api-key` header to `api.anthropic.com`. Daytona substitutes the real key there. The sandbox can still make API calls and incur charges; the allowlist does not restrict provider actions.

For another provider, confirm it sends the unchanged credential in HTTPS headers, then provision a separate secret with its exact API hostname. This guide uses v0; substitution does not cover bodies, query strings, WebSocket messages, or local signing. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

Keep the generated gateway token unchanged. OpenClaw verifies this inbound credential locally; an outbound Secret placeholder cannot replace it. Telegram bot tokens in URL paths and WhatsApp QR/session credentials are also outside this header-based flow.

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

1. A new Daytona sandbox is created (using the `daytona-medium` snapshot with OpenClaw preinstalled). It stays private unless you set `MAKE_PUBLIC`.
2. The preview link for `LOCAL_PROXY_PORT` is resolved first, because its origin must be allowlisted in the gateway config (`gateway.controlUi.allowedOrigins`) before the gateway starts.
3. OpenClaw is configured with your `openclaw.json`, a generated gateway token, and that origin allowlist. After the local adaptation above, the provider key is mounted as a named Secret and `.env.sandbox` carries only non-sensitive configuration. The gateway binds loopback only.
4. The OpenClaw gateway starts inside the sandbox, and the script waits until it responds.
5. `src/local-pairing-proxy.cjs` is uploaded and started on `LOCAL_PROXY_PORT`. It strips Daytona's forwarding headers, so the gateway treats your browser as a clean local client and silently auto-approves its device pairing (token auth still applies first). The Control UI connects on the first attempt - no approval prompt.
6. A Daytona preview link is shown pointing to the Control UI, with the gateway token appended as a `#token=` URL fragment (fragments are never sent to servers, so the token stays out of access logs). The Control UI consumes the token and strips it from the address bar. Because the sandbox is private, opening the link also requires Daytona authentication.
7. When the script is terminated (Ctrl+C), the sandbox is deleted—unless `PERSIST_SANDBOX` is set to `true` (the default), in which case the sandbox is left running.

## Example Output

```
Creating Daytona sandbox...
Configuring OpenClaw...
Starting OpenClaw...
(Ctrl+C to stop the script; the sandbox keeps running)

🔗 Secret link to Control UI: https://18790-898f722f-76fc-4ec6-85ca-a82bb30f3d72.proxy.daytona.works#token=7e38c7347437c5642c57bc769f630e53fe118e001d7b6c6c

The sandbox is private - open the link while signed in to Daytona.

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
| `MAKE_PUBLIC` | false | When false the sandbox stays private and the preview URL requires Daytona authentication. |
| `PERSIST_SANDBOX` | true | When true, the sandbox is not deleted when the script exits. |
| `LOCAL_PROXY_PORT` | 18790 | In-sandbox pairing proxy port; the preview link targets it. |
| `DAYTONA_SNAPSHOT` | daytona-medium | Sandbox image with OpenClaw preinstalled. |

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
- [Daytona Documentation](https://www.daytona.io/docs)
