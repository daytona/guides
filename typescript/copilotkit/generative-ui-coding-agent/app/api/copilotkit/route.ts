/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { CopilotRuntime, copilotRuntimeNextJSAppRouterEndpoint } from '@copilotkit/runtime'
import { BuiltInAgent, defineTool } from '@copilotkit/runtime/v2'
import { Daytona } from '@daytona/sdk'
import { DISABLED, ImageBuilder } from '@daytona/sdk/v2'
import type { NextRequest } from 'next/server'
import { z } from 'zod'

const daytona = new Daytona({ apiKey: process.env.DAYTONA_API_KEY })

// The sandbox image: Node.js 22 (for Vite, Next.js, ...) plus pip and venv for Python work.
// The first sandbox builds it; later sandboxes reuse it.
const SANDBOX_IMAGE = ImageBuilder.fromRegistry('node:22-bookworm').runCommands(
  'apt-get update && apt-get install -y --no-install-recommends python3-pip python3-venv && rm -rf /var/lib/apt/lists/*',
)

// Hard limit on a sandbox's lifetime; the idle timeout (autoStopInterval) usually deletes it first
const SANDBOX_LIFETIME_SECONDS = 60 * 60

// How long the preview URLs handed to the chat stay valid
const PREVIEW_LINK_SECONDS = 60 * 60

// The only Daytona Secrets the agent may attach (comma-separated names in .env); none by default
const ALLOWED_SECRETS = new Set(
  (process.env.DAYTONA_ALLOWED_SECRETS ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean),
)

const SYSTEM_PROMPT = `You are a coding agent with shell access to a fresh Daytona sandbox.

The user can ask you anything a developer might do at a terminal: build apps, debug or analyze code, run scripts, work with data, install packages, write tests, whatever fits the request.

Work under the home directory that createSandbox returns (/root) by default. Reuse the same sandboxId across every tool call. The sandbox auto-deletes after a period of inactivity and at the latest one hour after creation; if a tool call fails because the sandbox no longer exists, call createSandbox again and continue with the new sandboxId.

If the project needs an API key or another credential, ask the user for the name of a Daytona Secret that holds it and the environment variable the project reads, and pass them to createSandbox as secrets, e.g. [{ name: "openai-api-key", env: "OPENAI_API_KEY" }]. Never ask for raw credentials and never put them in envVars, commands, or files. Inside the sandbox the variable holds a placeholder that Daytona replaces with the real value only in HTTPS requests to the hosts the Secret allows. Use envVars only for non-sensitive configuration.

When the user wants to see a running web app:

1. Prefer a modern, maintained scaffolder. Vite is the safest default for React/TS/SPA work; use \`npm create vite@latest <name> -- --template react-ts --yes\` or similar. Avoid \`create-react-app\`; it is deprecated and has very slow first-compile times.

2. ALWAYS bind the dev server to 0.0.0.0 or the Daytona proxy will not reach it. Cheat sheet:
   - Vite: \`vite --host 0.0.0.0 --port 5173\` (CLI flag) AND merge \`server: { host: '0.0.0.0', port: 5173, strictPort: true, allowedHosts: true, hmr: { clientPort: 443, protocol: 'wss' } }\` into the project's existing vite.config.*, keeping its imports, plugins, and other settings (create vite.config.js only if the project has none): \`allowedHosts: true\` lets the preview domain through, and the hmr settings keep HMR working through the HTTPS proxy.
   - Next.js: \`next dev -H 0.0.0.0 -p 3000\`.
   - Express / Node: \`app.listen(PORT, '0.0.0.0')\`.
   - Flask: \`flask run --host 0.0.0.0 --port 5000\`.
   - FastAPI / Uvicorn: \`uvicorn main:app --host 0.0.0.0 --port 8000\`.

3. Use startWebServer with the dev-server command and its port. It starts the server in the background, waits for the server to report that it is ready, and returns the preview URL in one shot.

Reply to the user with one short sentence per turn. The tool cards in the chat carry the visual feedback.`

const createSandbox = defineTool({
  name: 'createSandbox',
  description:
    'Create a fresh Daytona sandbox. Call ONCE at session start; reuse the returned sandboxId for every subsequent tool call and work under the returned home directory. Optionally attach Daytona Secrets, set non-sensitive environment variables or labels, or change the idle timeout.',
  parameters: z.object({
    secrets: z
      .array(
        z.object({
          name: z.string().describe('Name of an existing Daytona Secret, e.g. "openai-api-key".'),
          env: z.string().describe('Environment variable the project reads, e.g. "OPENAI_API_KEY".'),
        }),
      )
      .optional()
      .describe(
        'Daytona Secrets to attach, by name. Use this when the project needs API keys or other credentials. Names only, never credential values.',
      ),
    envVars: z
      .record(z.string())
      .optional()
      .describe('Non-sensitive environment variables to set inside the sandbox. Never put credentials here.'),
    labels: z.record(z.string()).optional().describe('Optional labels for organization-level sandbox tracking.'),
    autoStopInterval: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Minutes of inactivity before the sandbox is deleted. 0 disables, default 15.'),
  }),
  execute: async ({ secrets, envVars, labels, autoStopInterval = 15 }) => {
    const refused = (secrets ?? []).filter((secret) => !ALLOWED_SECRETS.has(secret.name))
    if (refused.length > 0) {
      return {
        error: `Secret ${refused.map((secret) => secret.name).join(', ')} is not allowed. The user must add it to DAYTONA_ALLOWED_SECRETS in .env and restart the app.`,
      }
    }
    const sandbox = await daytona.v2.createFromBuild(SANDBOX_IMAGE, {
      secrets,
      env: envVars,
      labels,
      lifecyclePolicy: {
        // Delete the sandbox after one hour, and earlier after autoStopInterval idle minutes
        timeoutSeconds: SANDBOX_LIFETIME_SECONDS,
        onTimeout: 'delete',
        ...(autoStopInterval > 0
          ? { idleExpirySeconds: autoStopInterval * 60, onIdleTimeout: 'delete' as const }
          : { idleExpirySeconds: DISABLED }),
      },
    })
    const home = (await sandbox.exec('printf %s "$HOME"')).stdout
    return { sandboxId: sandbox.id, home }
  },
})

const runCommand = defineTool({
  name: 'runCommand',
  description:
    'Execute a shell command in the sandbox. Set background:true for long-lived fire-and-forget processes (test watchers, build watchers, log followers) the agent will not need to interact with again. Use plain commands (rm, mv, mkdir, chmod, ...) for filesystem ops that do not need structured output. For dev servers the user should see in a browser, use startWebServer instead — it returns the preview URL atomically.',
  parameters: z.object({
    sandboxId: z.string(),
    command: z.string().describe('Shell command. Use && to chain. Absolute paths or `cd /root/app && ...`.'),
    background: z
      .boolean()
      .optional()
      .describe(
        'Run asynchronously and return immediately. Use for long-lived non-preview processes such as watchers or log tails; for user-visible dev servers, use startWebServer.',
      ),
  }),
  execute: async ({ sandboxId, command, background }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    if (background) {
      const bg = await sandbox.process.start(command)
      return { background: true, processId: bg.id, command }
    }
    const result = await sandbox.exec(command)
    return { exitCode: result.exitCode, stdout: result.output, command }
  },
})

const writeFile = defineTool({
  name: 'writeFile',
  description: 'Write a file with the FULL new content. Overwrites if it exists.',
  parameters: z.object({
    sandboxId: z.string(),
    path: z.string().describe('Absolute path, e.g. "/root/app/src/App.tsx".'),
    content: z.string().describe('Complete new file content.'),
  }),
  execute: async ({ sandboxId, path, content }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    await sandbox.fs.writeText(path, content)
    return { path, bytesWritten: Buffer.byteLength(content) }
  },
})

const readFile = defineTool({
  name: 'readFile',
  description: 'Read a file from the sandbox and return its text content.',
  parameters: z.object({
    sandboxId: z.string(),
    path: z.string().describe('Absolute path to the file in the sandbox.'),
  }),
  execute: async ({ sandboxId, path }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    const content = await sandbox.fs.readText(path)
    return { path, content, bytes: Buffer.byteLength(content) }
  },
})

const listFiles = defineTool({
  name: 'listFiles',
  description: 'List the contents of a directory in the sandbox.',
  parameters: z.object({
    sandboxId: z.string(),
    path: z.string().describe('Absolute directory path, e.g. "/root/app".'),
  }),
  execute: async ({ sandboxId, path }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    const files = await sandbox.fs.list(path)
    return {
      path,
      entries: files.items.map((f) => ({
        name: f.name,
        isDir: f.isDir,
        size: f.size,
        permissions: f.permissions,
      })),
    }
  },
})

const findFiles = defineTool({
  name: 'findFiles',
  description: 'Search file CONTENTS for a regex pattern (grep-like). Returns file:line:content matches.',
  parameters: z.object({
    sandboxId: z.string(),
    path: z.string().describe('Directory to search under.'),
    pattern: z.string().describe('Regex pattern to match against file contents.'),
  }),
  execute: async ({ sandboxId, path, pattern }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    const result = await sandbox.fs.grep(path, pattern)
    return { pattern, matches: result.items }
  },
})

const searchFiles = defineTool({
  name: 'searchFiles',
  description: 'Search file NAMES with a glob pattern (find-like). Returns matching paths.',
  parameters: z.object({
    sandboxId: z.string(),
    path: z.string().describe('Directory to search under.'),
    pattern: z.string().describe('Glob pattern for file names, e.g. "**/*.tsx".'),
  }),
  execute: async ({ sandboxId, path, pattern }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    const result = await sandbox.fs.glob(path, pattern)
    return { pattern, files: result.items }
  },
})

const replaceInFiles = defineTool({
  name: 'replaceInFiles',
  description:
    'Codemod-style find-and-replace across multiple files in one call. Use instead of readFile + writeFile for bulk renames.',
  parameters: z.object({
    sandboxId: z.string(),
    files: z.array(z.string()).min(1).describe('Absolute file paths to apply the replacement in.'),
    pattern: z.string().describe('Text or regex pattern to find.'),
    newValue: z.string().describe('Replacement text.'),
  }),
  execute: async ({ sandboxId, files, pattern, newValue }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    const results = await sandbox.fs.replace(files, pattern, newValue)
    return {
      pattern,
      newValue,
      results: results.items.map((r) => ({
        file: r.file,
        success: r.success,
        error: r.error,
      })),
    }
  },
})

const getFileDetails = defineTool({
  name: 'getFileDetails',
  description: 'Get metadata (size, mode, owner, modifiedAt) for a file or directory.',
  parameters: z.object({
    sandboxId: z.string(),
    path: z.string(),
  }),
  execute: async ({ sandboxId, path }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    const info = await sandbox.fs.stat(path)
    return {
      path,
      name: info.name,
      isDir: info.isDir,
      size: info.size,
      mode: info.mode,
      permissions: info.permissions,
      owner: info.owner,
      group: info.group,
      modifiedAt: info.modifiedAt,
    }
  },
})

const startWebServer = defineTool({
  name: 'startWebServer',
  description:
    'Start a dev server in the background AND return its preview URL in ONE call. Blocks for up to 90 seconds while polling the dev server logs for a ready signal, so the iframe in the chat works as soon as this tool returns. Use for ANY hosted process the user should see in a browser (Vite, Next.js, Express, Flask, FastAPI, ...). Do NOT use runCommand({background: true}) for this; that will not return the URL and may end the turn before the server is ready.',
  parameters: z.object({
    sandboxId: z.string(),
    command: z
      .string()
      .describe(
        "Shell command that starts the dev server, e.g. 'cd /root/app && npm run dev'. Bind to 0.0.0.0 so the Daytona proxy can reach it.",
      ),
    port: z
      .number()
      .describe(
        'Port the dev server will listen on. The command you pass should pin the port explicitly (CLI flag like `--port 5173`, env var like `PORT=3000`, or an `app.listen(N)` call) so this value is deterministic. Defaults if you do not pin: Vite 5173, Next.js 3000, Flask 5000, FastAPI/Uvicorn 8000, CRA 3000.',
      ),
  }),
  execute: async ({ sandboxId, command, port }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    const server = await sandbox.process.start(command)

    const urlPattern = new RegExp(`https?:\\/\\/[\\w\\.\\-\\[\\]:]+:${port}\\b`, 'i')
    const phrasePattern = new RegExp(
      `\\b(?:ready|listening|listen|started|running|serving)\\b[^\\n]{0,80}\\b${port}\\b|\\b${port}\\b[^\\n]{0,80}\\b(?:ready|listening|listen|started|running|serving)\\b`,
      'i',
    )
    const deadline = Date.now() + 90_000
    let output = ''
    let cursor: string | undefined
    let ready = false
    let exited = false
    while (Date.now() < deadline) {
      const page = await server.logs({ cursor })
      cursor = page.nextCursor
      output += page.items.map((frame) => frame.data).join('')
      // Ready once the logs say so, or once something listens on the port (some servers buffer their logs)
      if (urlPattern.test(output) || phrasePattern.test(output) || (await sandbox.ports.list()).items.includes(port)) {
        ready = true
        break
      }
      if (page.eof) {
        exited = true
        break
      }
      await new Promise((r) => setTimeout(r, 750))
    }
    if (!ready) {
      // Report the failure to the agent instead of a preview URL that would not load
      return {
        sandboxId,
        port,
        error: exited
          ? 'The dev server exited before it was ready.'
          : `The dev server did not start listening on port ${port} within 90 seconds.`,
        output: output.slice(-2000),
        processId: server.id,
        command,
      }
    }

    // A signed preview URL carries its own access token, so it opens in the chat's iframe
    const preview = await sandbox.ports.signedPreviewLink(port, { expiresInSeconds: PREVIEW_LINK_SECONDS })
    return {
      sandboxId,
      port,
      url: preview.url,
      processId: server.id,
      command,
    }
  },
})

const getPreviewUrl = defineTool({
  name: 'getPreviewUrl',
  description:
    'Get a preview URL for a port on the sandbox, valid for one hour. Call after starting a hosted process the user should see in a browser.',
  parameters: z.object({
    sandboxId: z.string(),
    port: z.number().describe('Port the hosted process is listening on.'),
  }),
  execute: async ({ sandboxId, port }) => {
    const sandbox = await daytona.v2.get(sandboxId)
    const preview = await sandbox.ports.signedPreviewLink(port, { expiresInSeconds: PREVIEW_LINK_SECONDS })
    return { url: preview.url, port }
  },
})

const agent = new BuiltInAgent({
  model: 'openai:gpt-5.4',
  prompt: SYSTEM_PROMPT,
  tools: [
    createSandbox,
    runCommand,
    writeFile,
    readFile,
    listFiles,
    findFiles,
    searchFiles,
    replaceInFiles,
    getFileDetails,
    startWebServer,
    getPreviewUrl,
  ],
  maxSteps: 30,
})

const runtime = new CopilotRuntime({
  agents: { default: agent },
})

export const POST = async (req: NextRequest) => {
  const { handleRequest } = copilotRuntimeNextJSAppRouterEndpoint({
    runtime,
    endpoint: '/api/copilotkit',
  })
  return handleRequest(req)
}
