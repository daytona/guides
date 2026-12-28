# CopilotKit Generative-UI Coding Agent

## Overview

A [CopilotKit](https://docs.showcase.copilotkit.ai/) Built-in Agent backed by a [Daytona](https://www.daytona.com/) sandbox with full shell and filesystem access. The agent can build apps, debug or analyze code, run scripts, work with data, install packages. Every tool call streams into the chat as generative UI: shell commands render as terminal cards, file edits show up as syntax-highlighted code, directory listings and grep results render as structured cards, and any hosted process (dev server, static site preview, API) embeds as a live `<iframe>` in the message stream.

> [!NOTE]
> This example uses the Daytona v2 API (`daytona.v2`). The previous version, built on the v0 API, is available [here](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/copilotkit/generative-ui-coding-agent).

## Prerequisites

- **Node.js 22.15 or newer**
- A **Daytona API key**, from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- An **OpenAI API key**, from [platform.openai.com](https://platform.openai.com/api-keys)

## Setup

Clone the repository and switch into the guide:

```bash
git clone https://github.com/daytona/guides.git
cd guides/typescript/copilotkit/generative-ui-coding-agent
```

Copy `.env.example` to `.env` and fill in your keys:

```bash
cp .env.example .env
```

```bash
DAYTONA_API_KEY=your_daytona_key
OPENAI_API_KEY=your_openai_key
```

Both keys stay in the Next.js server: OpenAI runs the agent there, and Daytona manages its sandboxes. Neither is passed into a sandbox.

Install dependencies:

```bash
npm install
```

## Recommended: give projects their API keys as Daytona Secrets

Some projects the agent builds need credentials of their own, for example an app that calls the OpenAI API. Do not paste such keys into the chat: everything you type, and every tool argument, passes through the model and stays in the chat history, and a key set as a plain environment variable can be read by any code in the sandbox. Store the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) instead and tell the agent its name. `createSandbox` attaches it under the environment variable the project reads, which then holds only an opaque placeholder (`dtns_...`); Daytona's outbound proxy substitutes the real value into HTTPS requests to the hosts the Secret allows, and nowhere else.

Secrets are project-scoped. The Daytona API key in `.env` needs `read:secrets` (plus `write:sandboxes`) to attach a Secret, and `write:secrets` to create one; older API keys may lack the secret permissions (the calls fail with 403), so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys) if needed. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project.

1. Create the Secret once - in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (name `openai-api-key`, allowed domain `api.openai.com`) or with a one-off script. This one stores the `OPENAI_API_KEY` from `.env`; save it as `create-secret.ts` in this directory and run `npx tsx --env-file=.env create-secret.ts`:

   ```typescript
   import { Daytona } from '@daytona/sdk'

   async function main() {
     const value = process.env.OPENAI_API_KEY
     if (!value) throw new Error('OPENAI_API_KEY is not set')

     const daytona = new Daytona()
     await daytona.v2.secrets.set('openai-api-key', value, {
       allowedDomains: ['api.openai.com'], // the only host the real key may be sent to
     })
   }

   main()
   ```

2. Allow the agent to attach it: add its name to `DAYTONA_ALLOWED_SECRETS` in `.env` (comma-separated; empty by default, so no Secret can be attached) and restart `npm run dev`:

   ```bash
   DAYTONA_ALLOWED_SECRETS=openai-api-key
   ```

3. In the chat, name the Secret and the variable before the agent creates its sandbox, for example:

   > Create the sandbox with the Daytona Secret openai-api-key as OPENAI_API_KEY, then build a small Node.js script that lists my OpenAI models.

   The agent calls `createSandbox` with `secrets: [{ name: 'openai-api-key', env: 'OPENAI_API_KEY' }]`. `app/api/copilotkit/route.ts` refuses any Secret that is not in `DAYTONA_ALLOWED_SECRETS` and passes the rest on to `daytona.v2.createFromBuild()`.

Inside the sandbox, `echo $OPENAI_API_KEY` shows `dtns_...`, yet the script's requests to `api.openai.com` authenticate: the proxy swaps in the real key in the request headers. See the [Secrets documentation](https://www.daytona.com/docs/secrets#substitution-scope) for the full substitution scope.

Without a Secret, a key could only reach the sandbox as a plain value in `createSandbox`'s `envVars`, passing through the chat and the model, where any code in the sandbox can read it. The system prompt tells the agent not to do that, so give every credential a project needs as a Secret; keep `envVars` for non-sensitive configuration.

> [!CAUTION]
> This example is for one trusted operator running it locally. The API route does not authenticate callers, and anyone who can reach it can have the agent attach the Secrets listed in `DAYTONA_ALLOWED_SECRETS`. Before exposing it to other users, authenticate them and keep a server-side allowlist per user.

## Run

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and ask the agent for something. For example:

> Build the classic Snake game in Vite + React using HTML canvas. Use arrow keys to control the snake, count score, end on collision with wall or self, with a restart button. Make the game area dark green and the snake bright green.

The agent creates a sandbox, scaffolds the project (it chooses Vite, Next.js, plain HTML, whatever fits), installs dependencies, starts the dev server, and surfaces the preview as an iframe in the chat. Follow-up edits like "make it red themed" hot-reload the iframe in place. You can also ask it non-app things like "find every TODO comment under src/" or "write a Python script that downloads X and shows Y", and the same tool cards render the work.

## Tool surface

The backend in `app/api/copilotkit/route.ts` exposes 11 tools to the `BuiltInAgent`, all defined with `defineTool` from `@copilotkit/runtime/v2`:

| Tool | What it does | Daytona SDK call |
|---|---|---|
| `createSandbox({secrets?, envVars?, labels?, autoStopInterval?})` | Create a sandbox that deletes itself when idle, with optional Secrets and creation params; returns the `sandboxId` and the home directory | `daytona.v2.createFromBuild(SANDBOX_IMAGE, { secrets, env, labels, lifecyclePolicy })` + `sandbox.exec` |
| `runCommand({sandboxId, command, background?})` | Run a shell command; `background:true` is for fire-and-forget processes (test/build watchers, log followers). Dev servers should use `startWebServer` instead | `sandbox.exec` / `sandbox.process.start` |
| `writeFile({sandboxId, path, content})` | Overwrite a file with the FULL new content | `sandbox.fs.writeText` |
| `readFile({sandboxId, path})` | Read a file's text content | `sandbox.fs.readText` |
| `listFiles({sandboxId, path})` | Directory listing with metadata | `sandbox.fs.list` |
| `findFiles({sandboxId, path, pattern})` | Grep file CONTENTS, returns file/line matches | `sandbox.fs.grep` |
| `searchFiles({sandboxId, path, pattern})` | Glob file NAMES, returns matching paths | `sandbox.fs.glob` |
| `replaceInFiles({sandboxId, files, pattern, newValue})` | Codemod-style find-and-replace across multiple files | `sandbox.fs.replace` |
| `getFileDetails({sandboxId, path})` | File metadata (size, mode, owner, modifiedAt) | `sandbox.fs.stat` |
| `startWebServer({sandboxId, command, port})` | Start a dev server in the background AND return its preview URL atomically. Polls the process logs for a ready signal (URL with the port, or a `ready / listening / listen / started / running / serving` phrase near the port) or a listener on the port, for up to 90 s; returns an error instead of a URL if the server exits or never listens. | `sandbox.process.start` + `logs()` polling + `sandbox.ports.list` + `sandbox.ports.signedPreviewLink` |
| `getPreviewUrl({sandboxId, port})` | Preview URL for an already-open port; fallback for when `startWebServer` isn't the right shape | `sandbox.ports.signedPreviewLink` |

`createSandbox` builds the sandbox from `SANDBOX_IMAGE`: the official `node:22-bookworm` image plus `pip` and `venv` for Python work, defined in `route.ts` with `ImageBuilder`. The first sandbox builds the image (about a minute); later sandboxes reuse it while Daytona keeps it (an anonymous image that goes unused for a while is removed, and the next sandbox builds it again). The sandbox runs as `root` with home directory `/root`. It accepts `secrets` (see [above](#recommended-give-projects-their-api-keys-as-daytona-secrets)), non-sensitive `envVars`, `labels`, and `autoStopInterval`: the sandbox is deleted after that many minutes without activity (default 15, `0` disables; viewing the preview counts as activity) and at the latest one hour after creation (`SANDBOX_LIFETIME_SECONDS`), so chats don't leave sandboxes accumulating in your Daytona account.

Preview URLs are private by default. `startWebServer` and `getPreviewUrl` therefore return a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls), which carries its own access token and expires after one hour (`PREVIEW_LINK_SECONDS`), so the chat's iframe and the "open in new tab" link work without a Daytona sign-in. Anyone holding the URL can open the preview until it expires; to make a port public instead, call `sandbox.ports.expose(port, { public: true })`.

Filesystem operations like `mkdir`, `mv`, `rm`, and `chmod` are intentionally left to `runCommand` since they only need success/fail, not structured output.

## How it works

The system prompt tells the agent to call `createSandbox` once at session start, reuse the returned `sandboxId` across every subsequent tool call (creating a new one if the sandbox was deleted after a long pause), and work under the returned home directory (`/root`) by default. It asks the agent to attach credentials as Daytona Secrets by name and never to request raw keys. For web apps, it tells the agent to prefer Vite over the deprecated `create-react-app`, bind any dev server to `0.0.0.0` so the Daytona preview proxy can reach it (for Vite, also `allowedHosts: true` in the existing `vite.config.*`), and hand it to `startWebServer` so the preview URL comes back in one shot.

On the React side, `app/page.tsx` registers `useRenderTool` per tool. Each renderer reads streaming `{ status, parameters, result }` and produces a card:

- `createSandbox` → sandbox card with the new `sandboxId`, home directory, attached Secrets (names only), env var names (values redacted), labels, and idle timeout
- `runCommand` → terminal card (dark, monospace) with command + stdout
- `writeFile` / `readFile` → collapsible file card with `react-syntax-highlighter` (`vscDarkPlus`)
- `listFiles` / `searchFiles` → file-list card with directory entries or matching paths
- `findFiles` → grep card with `file:line:content` matches
- `replaceInFiles` → codemod card showing `pattern → newValue` and per-file success/fail
- `getFileDetails` → compact metadata card (type / size / mode / permissions / owner / modified)
- `startWebServer` / `getPreviewUrl` → live `<iframe>` (~520px tall) with reload + open-in-tab actions

The `PreviewCard` iframe stays mounted across subsequent turns (its React `key` only bumps when the user hits the reload button), so when the agent calls `writeFile` to update a file in a running dev server, the dev server's HMR picks up the change and the iframe content reloads in place.

## File-naming aside

Next.js App Router has special file conventions inside `app/`:

- `app/page.tsx` renders a UI page at that URL
- `app/layout.tsx` wraps children in a layout
- `app/api/copilotkit/route.ts` makes `/api/copilotkit` an API route handler exporting HTTP methods (`POST`, etc.)

## References

- [CopilotKit](https://docs.showcase.copilotkit.ai/)
- [Daytona](https://www.daytona.com/docs)
