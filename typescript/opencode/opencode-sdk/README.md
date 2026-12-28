# OpenCode Server

## Overview

This example runs an [OpenCode](https://opencode.ai/docs/sdk/) coding agent inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview URLs](https://www.daytona.com/docs/preview).

This guide uses the Daytona v2 API (`daytona.v2`). The previous version of this example, which uses the v0 API (`daytona.v0`), is available [at commit f8e258c](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/opencode/opencode-sdk).

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **OpenCode integration:** The OpenCode server runs in the sandbox while the host attaches via the SDK, enabling full agent capabilities including reading and editing code files, and running shell commands.
- **Private server access:** The OpenCode server is reached through its private preview URL; the SDK client sends the preview token with every request, so no one else can use the server.
- **Preview deployed apps:** Use Daytona preview URLs to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)

Create a `.env` file in the project directory with these variables.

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

1. A new Daytona sandbox is created from the official `node:22-bookworm` image, because OpenCode needs Node.js and the default Daytona image has none (pulling the same image again returns the one already registered). Its lifecycle policy (`lifecyclePolicy`) deletes it one hour after creation, even if the script never cleans up, and sets no idle timeout, not even a project default, so a long turn or a pause between prompts cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions.
2. OpenCode is installed in the sandbox, and the OpenCode server is started as a background process in the sandbox user's home directory (`/root`), with a [custom agent](https://opencode.ai/docs/agents/) configured through the `OPENCODE_CONFIG_CONTENT` environment variable.
3. The host attaches via the OpenCode SDK through the server's private preview URL, sending the preview token in the `X-Daytona-Preview-Token` header, and enters an interactive loop.
4. User queries are passed to the agent, tool events are streamed, and the result is displayed.
5. After each query, every port between 3000 and 9999 that a service listens on is exposed as a private preview URL. The links the agent shares open in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default).
6. When the script exits, it deletes the sandbox and waits for the delete to finish: on Ctrl+C, when the input ends (Ctrl+D or the end of piped input, after the current query), on `SIGTERM` or a closed terminal, and on an error.

## Optional: use your own provider key as a Daytona Secret

To use a paid provider such as Anthropic instead of the free models, keep the key in a [Daytona Secret](https://www.daytona.com/docs/secrets) rather than passing it into the sandbox. The sandbox then holds only an opaque placeholder (`dtns_...`) in the environment variable, and Daytona's outbound proxy substitutes the real value into outgoing HTTPS requests - and only for requests to the hosts the Secret allows. The agent, and any code it runs, never sees a usable key. Model requests run in the sandbox's OpenCode server, not in the host SDK client, so the key is not needed on your machine.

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
    creating = daytona.v2.create(image.id, {
   +  secrets: [{ name: 'anthropic-api-key', env: 'ANTHROPIC_API_KEY' }],
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })
    sandbox = await creating
   ```

3. In `src/server.ts`, select an Anthropic model in the OpenCode config:

   ```diff
    const opencodeConfig = JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
   +  model: 'anthropic/claude-sonnet-4-6',
      default_agent: 'daytona',
   ```

OpenCode receives the placeholder as `ANTHROPIC_API_KEY` and still authenticates: it sends the key as the `x-api-key` HTTPS request header to `api.anthropic.com`, where the proxy swaps in the real value. Requests to any other host carry the harmless placeholder. For another provider, create a Secret with that provider's API host and attach it under the environment variable OpenCode reads for it. See the [Secrets documentation](https://www.daytona.com/docs/secrets) for the full substitution scope.

## Example Output

```
Creating sandbox...
Installing OpenCode in sandbox...
Preview: https://4096-a08ac437-fe08-4b4e-b4a4-2af5578f5ba5.ash-1.daytonaproxy03.net
Press Ctrl+C at any time to exit.
User: Create index.html containing Hello from OpenCode and serve it on port 3000 in the background with python3 -m http.server, then give me the preview URL. Keep it short.
Thinking...
📝 Add root/index.html
🔨 ✓ Run: setsid nohup python3 -m http.server 3000 --bind 0.0.0.0 > /tmp/opencode/http-server.log 2>&1 & sleep 1; curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/
Done. Preview URL: https://3000-a08ac437-fe08-4b4e-b4a4-2af5578f5ba5.ash-1.daytonaproxy03.net/

User: What text did you put in index.html? Answer in one sentence.
Thinking...
I put "Hello from OpenCode" as the heading text in index.html.

User:
Cleaning up...
```

## License

See the main project LICENSE file for details.

## References

- [OpenCode SDK](https://opencode.ai/docs/sdk/)
- [Daytona Documentation](https://www.daytona.com/docs)
