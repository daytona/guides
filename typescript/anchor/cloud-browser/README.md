# Anchor Cloud Browser

## Overview

This example runs your code in a [Daytona](https://www.daytona.com) sandbox and connects it to an [Anchor](https://anchorbrowser.io) cloud browser. The sandbox stays the code runtime. Chromium runs as a managed Anchor session, and the sandbox talks to it over HTTPS and CDP.

Setup follows the [Anchor Daytona integration](https://docs.anchorbrowser.io/integrations/sandboxes/daytona).

> Note: By default, this example passes your Anchor API key into the sandbox as an environment variable, where any code running in the sandbox can read it. We recommend [injecting the key as a Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret) instead.

## Features

- **Separate roles:** Daytona runs the script. Anchor runs the browser (stealth, proxies, live view, and session lifecycle).
- **Declarative browser task:** `agentTask` opens example.com and returns the page title. The result string is `result.data.result`.
- **One session per run:** The script sets `timeout.max_duration` and `timeout.idle_timeout`, prints the live view, and deletes the session when it finishes.
- **No local browser:** The sandbox does not launch Chromium. Playwright's browser download is skipped on install.

## Prerequisites

- **Node.js:** Version 22.15 or higher, on the machine that starts the guide. The sandbox runs from the official `node:22-bookworm` image, which provides Node.js and npm for the script that runs inside it.
- A **Daytona account** and **API key**.
- An **Anchor API key** (bring your own key). Anchor bills browser usage on that key. Daytona does not meter it.

## Environment Variables

- `DAYTONA_API_KEY`: Required for Daytona sandboxes. Get it from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).
- `ANCHOR_API_KEY`: Required for the Anchor cloud browser. Get it from the [Anchor Dashboard](https://app.anchorbrowser.io). With the [recommended Daytona Secret](#recommended-inject-the-key-as-a-daytona-secret), it is only used once to create the Secret; otherwise the example passes it into the sandbox.

Create a `.env` file in this directory with those variables. The host aliases `ANCHORBROWSER_API_KEY` to the same value inside the sandbox. The SDK reads `ANCHORBROWSER_API_KEY`. Without that alias, session and task calls return 401 even when `ANCHOR_API_KEY` is set.

## Recommended: inject the key as a Daytona Secret

By default, this example passes the Anchor key into the sandbox as a plain environment variable, so anything running inside the sandbox can read the raw key with `env`. We recommend a [Daytona Secret](https://www.daytona.com/docs/secrets) instead: it keeps the raw value out of the sandbox entirely. The environment variable holds only an opaque placeholder (`dtns_...`), and Daytona's outbound proxy substitutes the real value into outgoing HTTPS requests, and only for requests to the hosts the Secret allows. Code that dumps the environment or exfiltrates it never sees a usable key.

The Secret covers both ways the sandbox uses the key. The SDK sends it in the `anchor-api-key` header to `api.anchorbrowser.io`. `agentTask` also connects Playwright to the session over CDP, a WebSocket over HTTPS to `connect.anchorbrowser.io` with the key in the URL's query string (`?apiKey=...`). The proxy substitutes placeholders in the request line and query string as well as in headers and bodies, so both hosts go on the Secret's allowed domains.

The Secret-based flow uses `daytona.v2` from the `@daytona/sdk` version this guide pins and a one-time Secret setup. Secrets are project-scoped. Your Daytona API key needs the `write:secrets` permission to create the Secret, and `write:sandboxes` plus `read:secrets` to attach it to a sandbox; older API keys may lack the secret permissions (the calls fail with 403), so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys) if needed.

1. Create the Secret once for your project - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (name `anchor-api-key`, allowed domains `api.anchorbrowser.io` and `connect.anchorbrowser.io`) or with a one-off script: after `npm install` and a `.env` with both keys, save the script as `create-secret.ts` next to `.env` and run `npx tsx create-secret.ts`:

   ```typescript
   import { Daytona } from '@daytona/sdk'
   import * as dotenv from 'dotenv'

   dotenv.config()

   async function main() {
     const value = process.env.ANCHOR_API_KEY
     if (!value) throw new Error('ANCHOR_API_KEY is not set')

     const daytona = new Daytona()
     await daytona.v2.secrets.set('anchor-api-key', value, {
       // The API, and the CDP connection that agentTask opens
       allowedDomains: ['api.anchorbrowser.io', 'connect.anchorbrowser.io'],
     })
   }

   main()
   ```

2. In `src/index.ts`, swap the two env vars for the Secret, attached under the environment variable name the Anchor SDK reads. A Secret is attached under one variable per sandbox, and `sandbox/browse.ts` only reads `ANCHORBROWSER_API_KEY`:

   ```diff
    sandbox = await daytona.v2.create(image.id, {
   -  env: {
   -    ANCHOR_API_KEY: anchorApiKey,
   -    // Alias the name the SDK reads, so session and task calls authenticate
   -    // even when a script does not call setConfig or pass api_key.
   -    ANCHORBROWSER_API_KEY: anchorApiKey,
   -  },
   +  secrets: [{ name: 'anchor-api-key', env: 'ANCHORBROWSER_API_KEY' }],
      // Delete the sandbox after one hour, even if the cleanup handler never runs
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete' },
    })
   ```

3. The example no longer needs the Anchor key at runtime: delete the `const anchorApiKey = requireEnv('ANCHOR_API_KEY')` line at the top of `main()` in `src/index.ts`, and keep only `DAYTONA_API_KEY` in `.env`.

Inside the sandbox, `env` now shows `ANCHORBROWSER_API_KEY=dtns_...`, yet the session, the task, and the browser connection still authenticate. Substitution happens only in HTTPS requests toward allowed hosts; requests to any other host carry the harmless placeholder. Allowed hosts can still be called with the key, so the sandbox can create and delete Anchor sessions billed to it. See the [Secrets documentation](https://www.daytona.com/docs/secrets#substitution-scope) for the full substitution scope.

To skip the Secret, run the example unchanged with `ANCHOR_API_KEY` in `.env`: simpler, but the key is then readable by any code executed in the sandbox.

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

The script prints a live view URL while the task runs. Open it to watch the remote Anchor session. That stream is not the Daytona sandbox desktop.

## How It Works

1. A Daytona sandbox is created from the official `node:22-bookworm` image with `ANCHOR_API_KEY` and `ANCHORBROWSER_API_KEY` (or, with the [recommended Secret](#recommended-inject-the-key-as-a-daytona-secret), the `anchor-api-key` Secret as `ANCHORBROWSER_API_KEY`). A lifecycle policy deletes the sandbox one hour after it was created, even if the script never gets to clean up.
2. `anchorbrowser` is installed in `anchor` in the sandbox user's home directory (`/root/anchor`, the app directory, not globally). `npm install -g` is not importable from the project.
3. `browse.ts` creates one Anchor session, runs `agentTask`, and deletes the session.
4. The sandbox is deleted, also when you stop the script with Ctrl+C.

The CDP URL that `agentTask` connects to carries the API key in its query string. The script never prints it. Closing Playwright only disconnects from the session, so the script calls `Sessions.deleteSession` before it exits. If the process dies first, the session timeouts still end it (`max_duration` 30 minutes, `idle_timeout` 10 minutes). See [Session Timeout](https://docs.anchorbrowser.io/advanced/session-timeout).

## Egress

If you restrict the sandbox's outbound traffic with a [network policy](https://www.daytona.com/docs/network-limits), allow `registry.npmjs.org` for the install and these Anchor hosts:

- `https://api.anchorbrowser.io`
- `wss://connect.anchorbrowser.io`
- `https://live.anchorbrowser.io`

## Optional: full Playwright control

`playwright` / `playwright-core` are only required when you drive the session yourself. `agentTask` is the path this guide runs. To connect with Playwright instead, install `playwright-core` in the sandbox app and replace the body of `browse.ts` with the flow from the Anchor page:

```typescript
import { chromium } from 'playwright-core'
import { client, Sessions } from 'anchorbrowser'

client.setConfig({ auth: () => process.env.ANCHORBROWSER_API_KEY })

const session = await Sessions.createSession({
  body: {
    session: {
      timeout: { max_duration: 30, idle_timeout: 10 },
    },
  },
})

const sessionId = session.data?.id
if (!sessionId) {
  throw new Error('Anchor session did not return an id')
}

if (session.data?.live_view_url) {
  console.log(`Live view: ${session.data.live_view_url}`)
}

let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined
try {
  browser = await chromium.connectOverCDP(session.data.cdp_url)
  const page = browser.contexts()[0].pages()[0] ?? (await browser.newPage())
  await page.goto('https://example.com')
  console.log('Title:', await page.title())
} finally {
  try {
    await browser?.close()
  } catch (error) {
    console.error('Failed to close browser:', error)
  }
  try {
    await Sessions.deleteSession({ path: { session_id: sessionId } })
  } catch (error) {
    console.error('Failed to delete Anchor session:', error)
  }
}
```

You can also create the session outside the sandbox and pass `ANCHOR_CDP_URL` in. Prefer creating it inside the sandbox for this guide so the session is deleted on teardown.

## Python equivalent

The same contract works from Python inside the sandbox. Install with `pip install "anchorbrowser>=1.0"` and add `playwright` only for direct CDP control.

```python
import os
from anchorbrowser import Anchorbrowser

anchor_client = Anchorbrowser(api_key=os.getenv("ANCHORBROWSER_API_KEY"))
result = anchor_client.agent.task("Go to example.com and return the page title")
print(result.data.result)
```

## Earlier Versions

This example runs on the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) with `@daytona/sdk` 2.18.0. To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/f8e258c/typescript/anchor/cloud-browser).

## Keyless trial

Agents without a key can request a capped trial key through [Agent Access](https://docs.anchorbrowser.io/quickstart/agent-access). Trial keys are limited (1 credit, 60-minute session cap). They are for exploration, not a replacement for `ANCHOR_API_KEY`.

## License

See the main project LICENSE file for details.

## References

- [Anchor in Daytona sandboxes](https://docs.anchorbrowser.io/integrations/sandboxes/daytona)
- [Sandboxes overview](https://docs.anchorbrowser.io/integrations/sandboxes)
- [Create a Session](https://docs.anchorbrowser.io/quickstart/create-session)
- [Perform Web Task](https://docs.anchorbrowser.io/agentic-browser-control/ai-task-completion)
- [Daytona Documentation](https://www.daytona.com/docs)
