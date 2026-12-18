# CopilotKit Generative-UI Coding Agent

## Overview

A [CopilotKit](https://docs.showcase.copilotkit.ai/) Built-in Agent backed by a [Daytona](https://www.daytona.io/) sandbox with full shell and filesystem access. The agent can build apps, debug or analyze code, run scripts, work with data, install packages. Every tool call streams into the chat as generative UI: shell commands render as terminal cards, file edits show up as syntax-highlighted code, directory listings and grep results render as structured cards, and any hosted process (dev server, static site preview, API) embeds as a live `<iframe>` in the message stream.

This guide pins `@daytona/sdk` 2.1.0 and uses its legacy `daytona.v0` API. The `secrets` map below belongs to that API, not the current `daytona.v2` attachment format.

## Prerequisites

- **Node.js 22.15 or newer**
- A **Daytona API key**, from the [Daytona Dashboard](https://app.daytona.io/dashboard/keys)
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

These keys belong to the trusted host app: OpenAI runs the agent, and Daytona manages its sandboxes. Keep both on the host. Do not send them to the agent or attach them to a sandbox.

This example is for trusted, single-operator local use. It does not authenticate callers or authorize their requested Secret attachments. Do not expose `/api/copilotkit` to other callers as-is. Before multi-user deployment, authenticate users and enforce server-owned, per-user environment-variable-to-Secret-name allowlists before sandbox creation. Chat instructions and model-generated mappings must not determine authorization.

### Prepare sandbox credentials before chatting

Skip this step for tasks that do not need external credentials.

1. Create a provider key with only the permissions and quota the task needs.
2. Store it as a named Daytona Secret through the trusted Daytona dashboard or a separate trusted host workflow.
3. Set an exact hostname allowlist. For Fireworks, name the secret `fireworks-api-key` and allow only `api.fireworks.ai`.
4. Before the agent creates a sandbox, provide only the mapping `FIREWORKS_API_KEY` → `fireworks-api-key` in chat.

Provisioning requires `manage:secrets`. Attaching existing secrets requires `write:sandboxes`, not `manage:secrets`; keep secret-management permissions out of the host runtime key. Sandbox writers can attach organization secrets, so restrict organization access and provider permissions.

Never paste raw credentials into chat, tool arguments, commands, or files. Use `envVars` only for non-sensitive configuration such as `LOG_LEVEL`. Tool arguments stream into chat; UI redaction is not a credential boundary.

Daytona mounts opaque placeholders, not raw values. The proxy substitutes them only in HTTPS headers sent to allowed hosts, including HTTP Basic authentication. It does not substitute body/query credentials, SSH, native database protocols, or local signing. Keep unsupported authentication in a separate trusted host workflow. Allowed-service usage and charges remain possible; an allowlist does not limit API operations.

### Install dependencies

```bash
npm install
```

## Run

Bind the development server to loopback for local use:

```bash
npm run dev -- --hostname 127.0.0.1
```

Open [http://localhost:3000](http://localhost:3000) and ask the agent for something. For example:

> Build the classic Snake game in Vite + React using HTML canvas. Use arrow keys to control the snake, count score, end on collision with wall or self, with a restart button. Make the game area dark green and the snake bright green.

The agent creates a sandbox, scaffolds the project (it chooses Vite, Next.js, plain HTML, whatever fits), installs dependencies, starts the dev server, and surfaces the preview as an iframe in the chat. Follow-up edits like "make it red themed" hot-reload the iframe in place. You can also ask it non-app things like "find every TODO comment under src/" or "write a Python script that downloads X and shows Y", and the same tool cards render the work.

## Tool surface

The backend in `app/api/copilotkit/route.ts` exposes 11 tools to the `BuiltInAgent`, all defined with `defineTool` from `@copilotkit/runtime/v2`:

| Tool | What it does | Daytona SDK call |
|---|---|---|
| `createSandbox({secrets?, envVars?, labels?, autoStopInterval?})` | Create an ephemeral sandbox with existing named secrets and non-sensitive configuration | `daytona.v0.create({ public: true, ephemeral: true, secrets, envVars, labels, autoStopInterval })` |
| `runCommand({sandboxId, command, background?})` | Run a shell command; `background:true` is for fire-and-forget processes (test/build watchers, log followers). Dev servers should use `startWebServer` instead | `sandbox.process.executeCommand` / `executeSessionCommand(..., {runAsync:true})` |
| `writeFile({sandboxId, path, content})` | Overwrite a file with the FULL new content | `sandbox.fs.uploadFile` |
| `readFile({sandboxId, path})` | Read a file's text content | `sandbox.fs.downloadFile` |
| `listFiles({sandboxId, path})` | Directory listing with metadata | `sandbox.fs.listFiles` |
| `findFiles({sandboxId, path, pattern})` | Grep file CONTENTS, returns file/line matches | `sandbox.fs.findFiles` |
| `searchFiles({sandboxId, path, pattern})` | Glob file NAMES, returns matching paths | `sandbox.fs.searchFiles` |
| `replaceInFiles({sandboxId, files, pattern, newValue})` | Codemod-style find-and-replace across multiple files | `sandbox.fs.replaceInFiles` |
| `getFileDetails({sandboxId, path})` | File metadata (size, mode, owner, modifiedAt) | `sandbox.fs.getFileDetails` |
| `startWebServer({sandboxId, command, port})` | Start a dev server in the background AND return its preview URL atomically. Polls the session logs for a ready signal (URL with the port, or a `ready / listening / listen / started / running / serving` phrase near the port) for up to 90 s. | `process.createSession` + `executeSessionCommand({runAsync:true})` + `getSessionCommandLogs` polling + `getPreviewLink` |
| `getPreviewUrl({sandboxId, port})` | Public preview URL for an already-open port; fallback for when `startWebServer` isn't the right shape | `sandbox.getPreviewLink` |

`createSandbox` creates an ephemeral sandbox (auto-deletes on stop) and accepts optional `secrets`, `envVars`, `labels`, and `autoStopInterval` (idle-stop in minutes, default 15). For a Fireworks task, provision the secret first as described above, then ask the agent to create the sandbox with:

```json
{
  "secrets": { "FIREWORKS_API_KEY": "fireworks-api-key" },
  "envVars": { "LOG_LEVEL": "info" }
}
```

The `secrets` map contains environment variable names and stored secret names, never credential values. Both maps are optional; tasks without credentials can still call `createSandbox({})`.

Filesystem operations like `mkdir`, `mv`, `rm`, and `chmod` are intentionally left to `runCommand` since they only need success/fail, not structured output.

## How it works

The system prompt instructs the agent to request existing Secret names, avoid raw credentials, and wait for trusted provisioning when a Secret is missing. These instructions are best-effort guidance, not credential filtering or an authorization boundary. The tool schemas check argument types, not whether a string contains a credential or whether a caller may attach a Secret. Inspector redaction hides values in that card, not in chat history, streamed tool arguments, logs, or other tool output.

The prompt also instructs the agent to reuse the returned `sandboxId` across tool calls, recreate an auto-deleted sandbox, and work under `/home/daytona`. For sandbox-hosted web apps, it recommends Vite, binding to `0.0.0.0`, and using `startWebServer` to return the preview URL. The trusted host app remains bound to loopback.

On the React side, `app/page.tsx` registers `useRenderTool` per tool. Each renderer reads streaming `{ status, parameters, result }` and produces a card:

- `createSandbox` → sandbox card with the new `sandboxId`, environment variable names, redacted `secrets` and `envVars` values, labels, and auto-stop interval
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
- [Daytona](https://www.daytona.io/)
