# OpenCode Agent

## Overview

This example runs [OpenCode](https://opencode.ai/), an open source coding agent, inside a private Daytona sandbox. You can use its web interface to run automations, build apps, and start app servers. Browser access requires the signed-URL adaptation below; app servers need separate, port-specific signed URLs.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **75+ LLM providers:** OpenCode supports over 75 different LLM providers, giving you flexibility in choosing your AI model.
- **Custom Daytona-aware agent:** Preconfigured with a system prompt that understands Daytona sandbox paths and preview links.
- **Private browser access:** Use a short-lived signed URL for OpenCode after the documented edit. App previews require separate authorization.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variable:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.io/dashboard/keys)

Create a `.env` file in the project directory with this variable.

### Required for Browser Access: Use a Signed Preview URL

The checked-in script creates a private sandbox but prints only `getPreviewLink(...).url`. That URL alone does not authenticate browser requests.

Before `npm run start`, replace this line in `src/index.ts`:

```typescript
const opencodePreviewLink = await sandbox.getPreviewLink(OPENCODE_PORT)
```

with the pinned SDK 2.1.0 call:

```typescript
const opencodePreviewLink = await sandbox.getSignedPreviewUrl(OPENCODE_PORT, 900)
```

Keep the existing `replaceUrl` function using `.url`. Keep the separate `getPreviewLink(1234)` call unchanged; it constructs the agent's unsigned URL template, not authenticated app links. Keep the sandbox private.

Automatic agent-generated app previews are unavailable with this private-sandbox setup. The agent can start app servers, but its template URLs return HTTP 401 in a browser. The signed OpenCode UI URL authorizes only port 3000, not other app ports.

Ask the agent to report the app's actual listening port. If browser access is needed, the trusted host must issue a separate signed URL for that port using `sandbox.getSignedPreviewUrl`. The companion does not automate this step. Keep `DAYTONA_API_KEY` on the trusted host; do not give it to the agent.

The signed URL grants browser access for 15 minutes without extra headers. Anyone holding it can operate OpenCode and execute sandbox commands. If you mount a paid-provider key below, they can spend it too. Treat the complete URL as a credential; keep it out of public logs and messages.

URL expiry does not stop the sandbox or existing sessions. Stop and delete the sandbox after use. If you need a new link, generate one from the trusted host; do not set `public: true`.

### Optional Paid Provider: Mount a Named Secret

OpenCode selects a free provider by default; it needs no personal model key. For a paid provider, mount a named Secret before startup instead of entering a raw key in the sandbox web interface.

For Anthropic:

1. In [Daytona Secrets](https://app.daytona.io/dashboard/secrets), create `anthropic-api-key` in the organization that will own the sandbox. Store your Anthropic API key there.
2. Set allowed hosts to exactly `api.anthropic.com`. Omitting hosts leaves the secret unrestricted.
3. Before `npm run start`, replace the sandbox creation call in `src/index.ts`:

   ```typescript
   sandbox = await daytona.v0.create({
     secrets: { ANTHROPIC_API_KEY: 'anthropic-api-key' },
   })
   ```

4. After startup, select an Anthropic model from the model menu without entering a raw key.

The checked-in source pins `@daytona/sdk` 2.1.0 and does not mount provider Secrets until you apply this edit. There is no provider-key startup validator to remove. Keep `DAYTONA_API_KEY` in the host's `.env`; do not add the Anthropic key there or in the sandbox. Model calls run in the sandbox's OpenCode server.

Provisioning requires `manage:secrets`; mounting an existing organization-scoped secret requires `write:sandboxes`. The runtime key also needs `delete:sandboxes` for cleanup. OpenCode sends the placeholder in the HTTPS `x-api-key` header to `api.anthropic.com`. The allowlist does not restrict API actions or charges.

Anyone who can access the OpenCode web UI can spend the mounted Anthropic key. Keep the signed preview link private and do not set `public: true`. Delete the sandbox after use: Ctrl+C attempts cleanup; confirm deletion in the Daytona Dashboard after another exit path or failed cleanup.

For another provider, use its exact API hostname and confirm it sends the credential unchanged in HTTPS headers. This guide uses v0; bodies, query strings, WebSocket messages, and local signing are unsupported. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

## Getting Started

### Setup and Run

1. Install dependencies:

   ```bash
   npm install
   ```

2. Apply the signed-preview adaptation above and the paid-provider adaptation if needed. Then run the example:

   ```bash
   npm run start
   ```

## How It Works

When this example is run, the agent follows the following workflow:

1. A new private Daytona sandbox is created.
2. OpenCode AI is installed inside the sandbox.
3. A [custom agent](https://opencode.ai/docs/agents/) is configured with Daytona-specific instructions.
4. The [OpenCode web server](https://opencode.ai/docs/cli/#web) starts inside the sandbox.
5. After the local adaptation, open the short-lived signed URL to interact with the web interface.
6. Ctrl+C attempts sandbox deletion. If the process exits another way or cleanup fails, delete the sandbox from the Daytona Dashboard.

The checked-in agent prompt asks for preview links using a template built from `getPreviewLink(1234)`. Replacing `1234` with `{PORT}` changes the address, not authorization. Generated app links return HTTP 401 in a browser while the sandbox is private. The script does not sign template URLs dynamically. Ask the agent to report the actual app port; a trusted host must issue its signed URL separately.

## Example Output

```
Creating sandbox...
Installing OpenCode...
Starting OpenCode web server...
Press Ctrl+C to stop.


             ▄
█▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀█
█░░█ █░░█ █▀▀▀ █░░█ █░░░ █░░█ █░░█ █▀▀▀
▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀  ▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀

  Web interface:      <signed-preview-url>
```

After the signed-preview adaptation, open the printed OpenCode UI URL within 15 minutes. It authorizes only the UI port, not app links generated by the agent. Treat it as a credential and delete the sandbox after use.

## License

See the main project LICENSE file for details.

## References

- [OpenCode Documentation](https://opencode.ai/docs)
- [OpenCode GitHub Repository](https://github.com/anomalyco/opencode)
- [Daytona Documentation](https://www.daytona.io/docs)
