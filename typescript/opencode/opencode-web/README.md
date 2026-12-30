# OpenCode Agent

## Overview

This example runs [OpenCode](https://opencode.ai/), an open source coding agent, inside a Daytona sandbox. You can interact with OpenCode via a web interface to run automations, build apps, and launch web apps or services using [Daytona preview URLs](https://www.daytona.com/docs/preview).

This guide uses the Daytona v2 API (`daytona.v2`). The previous version of this example, which uses the v0 API (`daytona.v0`), is available [at commit f8e258c](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/opencode/opencode-web).

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **75+ LLM providers:** OpenCode supports over 75 different LLM providers, giving you flexibility in choosing your AI model.
- **Custom Daytona-aware agent:** Preconfigured with a system prompt that understands Daytona sandbox paths and preview links.
- **Private previews:** The web interface and the apps the agent starts are served through private Daytona preview URLs, which open in your browser after you sign in to Daytona.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required
- **Daytona account:** the preview URLs are private, so opening them requires being signed in to Daytona

## Environment Variables

To run this example, you need to set the following environment variable:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)

Create a `.env` file in the project directory with this variable.

OpenCode uses its default provider, which offers free models without a provider key. To use your own provider key instead, see [Optional: use your own provider key as a Daytona Secret](#optional-use-your-own-provider-key-as-a-daytona-secret).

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

1. A new Daytona sandbox is created from the official `node:22-bookworm` image, because OpenCode needs Node.js and the default Daytona image has none (pulling the same image again returns the one already registered). Its lifecycle policy (`lifecyclePolicy`) deletes it one hour after creation, even if the script never cleans up, and sets no idle timeout, not even a project default, so a long task or a pause in the web UI cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions.
2. OpenCode is installed inside the sandbox.
3. A [custom agent](https://opencode.ai/docs/agents/) is configured with Daytona-specific instructions: the sandbox user's home directory (`/root`), the preview URL format, and how to start services so their previews work (bind to `0.0.0.0`, allow any host in Vite, run in the background, test on `localhost`).
4. The [OpenCode web server](https://opencode.ai/docs/cli/#web) starts inside the sandbox as a background process, listening on all interfaces on port 3000, and the script prints its preview URL.
5. You interact with the agent through the web interface. Every few seconds, the script exposes each port between 3000 and 9999 that a service in the sandbox listens on, so the preview links the agent shares open in your browser too.
6. When the script is terminated, the sandbox is deleted.

The preview URLs are private: they open in your browser after you sign in to Daytona, and return `401` to anyone else. OpenCode's web server has no password of its own (it warns that `OPENCODE_SERVER_PASSWORD` is not set), so keep port 3000 private. Pages that this sandbox serves on its other ports can send requests to port 3000 when you open them in the same browser. Do not serve content that you do not trust from this sandbox; use a separate sandbox for it. To share an app the agent built with someone without a Daytona account, create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) for its port with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default), or expose it publicly with `sandbox.ports.expose(port, { public: true })`.

## Optional: use your own provider key as a Daytona Secret

OpenCode works with [over 75 LLM providers](https://opencode.ai/docs/providers/). To use a paid provider such as Anthropic instead of the free models, keep the key in a [Daytona Secret](https://www.daytona.com/docs/secrets) rather than entering it in the web interface, where it would be stored inside the sandbox. The sandbox then holds only an opaque placeholder (`dtns_...`) in the environment variable, and Daytona's outbound proxy substitutes the real value into outgoing HTTPS requests - and only for requests to the hosts the Secret allows.

1. Create the Secret `anthropic-api-key` once for your project - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (allowed domain `api.anthropic.com`) or with a one-off script (add `ANTHROPIC_API_KEY` to `.env` for this step, save the script as `create-secret.ts` next to `.env`, and run `npx tsx create-secret.ts`):

   ```typescript
   import { Daytona } from '@daytona/sdk'
   import * as dotenv from 'dotenv'

   dotenv.config()

   async function main() {
     const value = process.env.ANTHROPIC_API_KEY
     if (!value) throw new Error('ANTHROPIC_API_KEY is not set')

     const daytona = new Daytona()
     // Attached as ANTHROPIC_API_KEY by the src/index.ts change below
     await daytona.v2.secrets.set('anthropic-api-key', value, {
       allowedDomains: ['api.anthropic.com'], // the only host the real key may be sent to
     })
   }

   main()
   ```

   Then remove `ANTHROPIC_API_KEY` from `.env` again. Secrets are project-scoped. Creating a Secret needs a Daytona API key with the `write:secrets` permission; running the example needs `write:sandboxes` and `read:secrets` to attach it. Keys created before Secrets were available lack these permissions and get a `403` - create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys). Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project.

2. In `src/index.ts`, attach the Secret under the environment variable name OpenCode reads:

   ```diff
    sandbox = await daytona.v2.create(image.id, {
   +  secrets: [{ name: 'anthropic-api-key', env: 'ANTHROPIC_API_KEY' }],
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
   ```

3. After startup, select an Anthropic model from the model menu below the prompt input, without entering an API key.

OpenCode receives the placeholder as `ANTHROPIC_API_KEY` and still authenticates: it sends the key as the `x-api-key` HTTPS request header to `api.anthropic.com`, where the proxy swaps in the real value. Requests to any other host carry the harmless placeholder. For another provider, create a Secret with that provider's API host and attach it under the environment variable OpenCode reads for it. See the [Secrets documentation](https://www.daytona.com/docs/secrets) for the full substitution scope.

## Example Output

```
Creating sandbox...
Installing OpenCode...
Starting OpenCode web server...
!  OPENCODE_SERVER_PASSWORD is not set; server is unsecured.

⠀                                ▄
  █▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀█
  █  █ █  █ █▀▀▀ █  █ █    █  █ █  █ █▀▀▀
  ▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀  ▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀

  Local access:        https://3000-4bbbbc91-8014-4ae2-953f-bf58f70abd96.ash-1.daytonaproxy03.net/
  Network access:      http://10.255.0.2:3000
OpenCode web interface: https://3000-4bbbbc91-8014-4ae2-953f-bf58f70abd96.ash-1.daytonaproxy03.net/
The preview URL is private - open it in a browser signed in to Daytona.
Press Ctrl+C to stop.
```

Open the provided URL in your browser (while signed in to Daytona) to interact with the OpenCode agent and start building applications within the sandbox. The `Network access` line is the sandbox's internal address and is not reachable from your machine.

## License

See the main project LICENSE file for details.

## References

- [OpenCode Documentation](https://opencode.ai/docs)
- [OpenCode GitHub Repository](https://github.com/anomalyco/opencode)
- [Daytona Documentation](https://www.daytona.com/docs)
