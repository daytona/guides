# Anchor Cloud Browser

## Overview

This example runs your code in a [Daytona](https://www.daytona.io) sandbox and connects it to an [Anchor](https://anchorbrowser.io) cloud browser. The sandbox stays the code runtime. Chromium runs as a managed Anchor session, and the sandbox talks to it over HTTPS and CDP.

Setup follows the [Anchor Daytona integration](https://docs.anchorbrowser.io/integrations/sandboxes/daytona).

> The unmodified example passes your raw Anchor key into the sandbox for CDP. For HTTPS-only browser tasks, apply the recommended Secret-based adaptation below before running.

## Features

- **Separate roles:** Daytona runs the script. Anchor runs the browser (stealth, proxies, live view, and session lifecycle).
- **Declarative browser task:** `agentTask` opens example.com and returns the page title. The result string is `result.data.result`.
- **One session per run:** The script sets `timeout.max_duration` and `timeout.idle_timeout`, prints the live view, and deletes the session when it finishes.
- **No local browser:** The sandbox does not launch Chromium. Playwright's browser download is skipped on install.

## Prerequisites

- **Node.js:** Version 22.15 or higher, on the machine that starts the guide. The default Daytona sandbox image provides Node.js and npm for the script that runs inside it.
- A **Daytona account** and **API key**.
- An **Anchor API key** (bring your own key). Anchor bills browser usage on that key. Daytona does not meter it.

## Environment Variables

- `DAYTONA_API_KEY`: Required for Daytona sandboxes. Get it from the [Daytona Dashboard](https://app.daytona.io/dashboard/keys).
- `ANCHOR_API_KEY`: Required by the unmodified CDP flow. Get it from the [Anchor Dashboard](https://app.anchorbrowser.io). The recommended adaptation stores this value in a named Daytona Secret instead.

Keep `DAYTONA_API_KEY` in the host's `.env`. The unmodified host aliases `ANCHOR_API_KEY` to `ANCHORBROWSER_API_KEY` inside the sandbox, which is the name the Anchor SDK reads.

## Recommended: HTTPS-only tasks with a Secret

The checked-in `agentTask` helper opens a CDP connection whose URL contains the API key. This guide's v0 Secrets flow cannot substitute query parameters. Use Anchor's direct HTTPS task API instead when you do not need sandbox-side Playwright or CDP.

1. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), create the organization Secret `anchor-api-key` with your Anchor key. Set allowed hosts to exactly `api.anchorbrowser.io`. Omitting hosts leaves it unrestricted.
2. Keep only `DAYTONA_API_KEY` in the runtime `.env`; remove `ANCHOR_API_KEY`. Create the Secret with a separate key that has `manage:secrets`. The runtime Daytona key needs `write:sandboxes` to mount an existing Secret and `delete:sandboxes` for cleanup, not `manage:secrets`.
3. In `src/index.ts`, delete `const anchorApiKey = requireEnv('ANCHOR_API_KEY')`. Keep the Daytona key validation. Replace sandbox creation with:

   ```typescript
   sandbox = await daytona.v0.create({
     secrets: { ANCHORBROWSER_API_KEY: 'anchor-api-key' },
   })
   ```

   This uses the guide's pinned SDK 2.1.0. The mapping is **sandbox environment variable → stored Secret name**.

4. In `sandbox/browse.ts`, replace the import with:

   ```typescript
   import { client, Sessions, Tools } from 'anchorbrowser'
   ```

   Keep `client.setConfig`, session creation, timeouts, and the `finally` session deletion. Replace the `agentTask` call and its output handling inside `try` with:

   ```typescript
   await Sessions.goto({
     path: { sessionId },
     body: { url: 'https://example.com' },
   })
   const result = await Tools.performWebTask({
     query: { sessionId },
     body: { prompt: 'Return the page title', async: false },
   })
   if (!result.data || !('result' in result.data)) {
     throw new Error('Anchor did not return a synchronous task result')
   }
   const value = result.data.result
   console.log(typeof value === 'string' ? value : JSON.stringify(value))
   ```

   The response type also permits an asynchronous workflow ID, so check for a synchronous result before reading it. Do not call `agentTask`, `createBrowser`, or `connectBrowser` in this HTTPS-only path; those helpers open CDP.

These are local adaptations; the checked-in executable has not changed. The sandbox receives a placeholder, and Daytona substitutes it in Anchor's `anchor-api-key` HTTPS header. The allowlist limits the destination, not browser actions or charges authorized by the key. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

For direct CDP or Playwright, retain the unmodified raw-key path. In the host's `.env`, set `ANCHOR_API_KEY` alongside `DAYTONA_API_KEY`; do not add `ANCHORBROWSER_API_KEY`. The host creates that sandbox alias itself. Sandbox code can read the raw Anchor key. Do not replace it with a Secret placeholder.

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

1. The recommended adaptation creates a sandbox with an `ANCHORBROWSER_API_KEY` placeholder. The unmodified code passes the raw key as both `ANCHOR_API_KEY` and `ANCHORBROWSER_API_KEY`.
2. `anchorbrowser` is installed in `/home/daytona/anchor` (the app directory, not globally). `npm install -g` is not importable from the project.
3. `browse.ts` creates one Anchor session, runs the task, and deletes the session. The adaptation calls the HTTPS task API; unmodified code calls the CDP-opening `agentTask` helper.
4. The sandbox is deleted.

`cdp_url` contains the API key in its query string. The script never prints it. The HTTPS-only adaptation does not use it. Closing Playwright only disconnects from a session, so retain `Sessions.deleteSession` during cleanup. If the process dies first, session timeouts still end it (`max_duration` 30 minutes, `idle_timeout` 10 minutes). See [Session Timeout](https://docs.anchorbrowser.io/advanced/session-timeout).

## Egress

The recommended HTTPS-only adaptation needs `https://api.anchorbrowser.io` for authenticated API calls. The unmodified CDP path also needs `wss://connect.anchorbrowser.io`. Open `https://live.anchorbrowser.io` from your browser to watch a session.

## Credential limits

The [Anchor Daytona page](https://docs.anchorbrowser.io/integrations/sandboxes/daytona) describes mounting a Daytona Secret. That works for the direct HTTPS API's `anchor-api-key` header on `api.anchorbrowser.io`, as shown above.

It does not cover the unmodified `agentTask` helper or the optional Playwright flow below. Both open CDP with an API key in the connection URL's query string. A Secret placeholder cannot authenticate those connections.

Browser-login credentials are separate from the Anchor API key. Anchor's task `secret_values` are request-body fields; this v0 flow does not substitute Secret placeholders there.

## Optional: full Playwright control

The unmodified `agentTask` helper already opens CDP internally. To drive the browser directly, retain the raw-key setup, install `playwright-core` in the sandbox app, and replace `browse.ts` with:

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

You can create a session on the trusted host and pass its `ANCHOR_CDP_URL` into a separately adapted sandbox script. Sandbox code can read that credential-bearing URL; keep it out of logs. Delete the session from the host after the sandbox finishes; earlier deletion interrupts its browser work. This v0 Secrets flow does not substitute credentials embedded in the URL.

## Python equivalent

For Python, reuse the named Secret mapping above as `ANCHORBROWSER_API_KEY` and install `anchorbrowser==1.0.0` inside the sandbox. Use the direct HTTPS task API below. Python's `agent.task` helper also opens credential-bearing CDP internally and is not a Secret-compatible replacement.

```python
import os
from anchorbrowser import Anchorbrowser

with Anchorbrowser(api_key=os.environ["ANCHORBROWSER_API_KEY"], max_retries=0) as anchor_client:
    session = anchor_client.sessions.create_session(
        session={"timeout": {"max_duration": 30, "idle_timeout": 10}},
    )
    session_id = session.data.id
    try:
        result = anchor_client.tools.perform_web_task(
            session_id=session_id,
            url="https://example.com",
            prompt="Return the page title",
            async_=False,
            timeout=None,
        )
        data = result.data
        if data is None or not hasattr(data, "result"):
            raise RuntimeError("Anchor did not return a synchronous task result")
        print(data.result)
    finally:
        anchor_client.sessions.delete_session(session_id)
```

## Keyless trial

Agents without a key can request a capped trial key through [Agent Access](https://docs.anchorbrowser.io/quickstart/agent-access). Trial keys are limited (1 credit, 60-minute session cap). They are for exploration, not a replacement for `ANCHOR_API_KEY`.

## License

See the main project LICENSE file for details.

## References

- [Anchor in Daytona sandboxes](https://docs.anchorbrowser.io/integrations/sandboxes/daytona)
- [Sandboxes overview](https://docs.anchorbrowser.io/integrations/sandboxes)
- [Create a Session](https://docs.anchorbrowser.io/quickstart/create-session)
- [Perform Web Task](https://docs.anchorbrowser.io/agentic-browser-control/ai-task-completion)
- [Daytona Documentation](https://www.daytona.io/docs)
