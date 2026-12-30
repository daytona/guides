# Anchor Cloud Browser

## Overview

This example runs your code in a [Daytona](https://www.daytona.com) sandbox and connects it to an [Anchor](https://anchorbrowser.io) cloud browser. The sandbox stays the code runtime. Chromium runs as a managed Anchor session, and the sandbox talks to it over HTTPS and CDP.

Setup follows the [Anchor Daytona integration](https://docs.anchorbrowser.io/integrations/sandboxes/daytona).

> Note: Your Anchor API key never enters the sandbox. It is stored as a [Daytona Secret](#anchor-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to Anchor.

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

- `DAYTONA_API_KEY`: Required for Daytona sandboxes. Get it from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `ANCHOR_API_KEY`: Your Anchor API key, needed for the Anchor cloud browser. Get it from the [Anchor Dashboard](https://app.anchorbrowser.io). It is read only when the `anchor-api-key` Daytona Secret does not exist yet, to create it; once the Secret exists, the key is not sent anywhere and you can remove it from `.env`. Leave it empty if you created the Secret in the Daytona Dashboard

Copy `.env.example` to `.env` and fill in these variables.

## Anchor API key as a Daytona Secret

The Anchor SDK reads `ANCHORBROWSER_API_KEY` inside the sandbox, but any code running there, including `browse.ts` and its npm dependencies, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `anchor-api-key`. Only if it does not exist yet, it creates it from `ANCHOR_API_KEY`, allowed only for `api.anchorbrowser.io` and `connect.anchorbrowser.io`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `ANCHORBROWSER_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key. `ANCHOR_API_KEY` is not set in the sandbox.
3. The SDK sends the placeholder two ways, and Daytona's outbound proxy swaps in the real key in both:
   - In the `anchor-api-key` header of its HTTPS requests to `api.anchorbrowser.io`, which create the session, run the task, and delete the session.
   - In the query string of the CDP URL that `agentTask` connects Playwright to, `wss://connect.anchorbrowser.io?apiKey=...&sessionId=...`. The proxy substitutes placeholders anywhere in an HTTPS request, including its query string, and covers the HTTP upgrade handshake that opens the WebSocket. (Anchor's Daytona page advises against `agentTask` with a Secret because the Daytona v0 API substitutes headers only; this example runs on v2.)

   A request to any other host never receives the real key. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope). The live view (`live.anchorbrowser.io`) opens in your browser, not from the sandbox, so it needs no key.

The example attaches an existing `anchor-api-key` Secret only if its allowed domains are exactly `api.anchorbrowser.io` and `connect.anchorbrowser.io`, and stops otherwise, so the key can never reach a host that code in the sandbox controls. The allowed hosts don't limit what the key can do at Anchor: the sandbox can still create and delete Anchor sessions billed to it.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets), create `anchor-api-key` in the project where the example creates its sandbox, with your Anchor key as its value and `api.anchorbrowser.io` and `connect.anchorbrowser.io` as its only allowed domains, and leave `ANCHOR_API_KEY` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard. Changing `ANCHOR_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `ANCHOR_API_KEY`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds the raw key or `write:secrets`. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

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

A run that creates the Secret prints `Created Daytona Secret 'anchor-api-key' for api.anchorbrowser.io, connect.anchorbrowser.io`; when the Secret already exists, for example because you created it in the dashboard, it prints `Using existing Daytona Secret 'anchor-api-key'` instead. The script prints a live view URL while the task runs. Open it to watch the remote Anchor session. That stream is not the Daytona sandbox desktop.

## How It Works

1. The `anchor-api-key` Daytona Secret is created, or an existing one is checked (see [Anchor API key as a Daytona Secret](#anchor-api-key-as-a-daytona-secret)).
2. A Daytona sandbox is created from the official `node:22-bookworm` image with the Secret attached as `ANCHORBROWSER_API_KEY`. A lifecycle policy deletes the sandbox one hour after it was created, even if the script never gets to clean up, and sets no idle timeout, not even a project default, so a quiet stretch of the run cannot delete it sooner.
3. `anchorbrowser` is installed in `anchor` in the sandbox user's home directory (`/root/anchor`, the app directory, not globally). `npm install -g` is not importable from the project.
4. `browse.ts` creates one Anchor session, runs `agentTask`, and deletes the session.
5. The sandbox is deleted, also when you stop the script with Ctrl+C.

The CDP URL that `agentTask` connects to carries the key's placeholder in its query string, not the key. The script never prints it. Closing Playwright only disconnects from the session, so the script calls `Sessions.deleteSession` before it exits. If the process dies first, the session timeouts still end it (`max_duration` 30 minutes, `idle_timeout` 10 minutes). See [Session Timeout](https://docs.anchorbrowser.io/advanced/session-timeout).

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

This example runs on the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) with `@daytona/sdk` 2.22.0. To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/f8e258c/typescript/anchor/cloud-browser).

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
