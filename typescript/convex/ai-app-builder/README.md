# AI App Builder — Convex + Daytona

Describe an app in a prompt. An LLM writes the code, a [Daytona](https://www.daytona.com) sandbox runs it, and [Convex](https://www.convex.dev) streams every build step to the browser — ending with the running app rendered live in an iframe via a Daytona preview URL.

Built on the [`@daytona/convex`](https://www.npmjs.com/package/@daytona/convex) component ([directory listing](https://www.convex.dev/components/daytona/convex)), version 3.x, which runs on the Daytona v2 API.

> [!NOTE]
> The previous version of this example, built on `@daytona/convex` 2.x and the Daytona v0 API, is available [here](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/convex/ai-app-builder).

## How it works

```
Browser (React + useQuery — live)
   │  "build me a pomodoro timer"
   ▼
Convex action (builder.build)
   ├─ creates a Daytona sandbox            ──▶ status: "creating sandbox"
   ├─ LLM generates src/App.jsx (ai SDK)   ──▶ status: "generating code"
   ├─ writes Vite scaffold + generated app ──▶ status: "writing files"
   ├─ npm install in the sandbox           ──▶ status: "installing dependencies"
   ├─ starts the dev server (backgrounded) ──▶ status: "starting dev server"
   └─ signed preview URL                   ──▶ status: "ready" → iframe renders it
```

Every `status` update is a Convex document patch, and the UI subscribes with `useQuery` — so the build timeline animates live with zero polling code, survives page refreshes mid-build, and is visible to every open client at once. During generation the LLM's output streams into the row (`draftCode`, throttled), so the code visibly writes itself in the UI — durably: refresh mid-stream and it resumes.

Follow-up prompts ("make it dark mode") regenerate the app file and write it into the sandbox — Vite's file watcher hot-reloads the iframe within a second.

## Prerequisites

- Node.js 20+
- A [Daytona API key](https://app.daytona.com/dashboard/keys)
- An [OpenAI API key](https://platform.openai.com/api-keys)

## Setup

Clone the repository and install dependencies:

```bash
git clone https://github.com/daytona/guides.git
cd guides/typescript/convex/ai-app-builder
npm install
```

Start a Convex dev deployment. The first run creates a free local/anonymous deployment — or log in at the prompt to use a cloud dev deployment; the steps are the same either way. `DAYTONA_API_KEY` is declared as a required env var in `convex/convex.config.ts` and passed into the Daytona component, so this first push stops until the key is set:

```bash
npx convex dev --once
```

Set the API keys on the deployment (Convex actions read them; the browser never sees them). `DAYTONA_API_KEY` has to be set before the deployment will push. `OPENAI_API_KEY` is read from `process.env` when a build runs:

```bash
npx convex env set DAYTONA_API_KEY dtn_...
npx convex env set OPENAI_API_KEY sk-...
```

`npm run dev` (below) pushes again once the key is set.

## Run

```bash
npm run dev
```

Open http://localhost:5173, type a prompt like *"a kanban board with three columns"*, and watch the build steps stream in until the app appears. Then try an edit — *"make it dark mode"* — and watch the iframe hot-reload.

Refresh the page mid-build: the timeline keeps going. That's the Convex part.

## Project structure

```
ai-app-builder/
├── convex/
│   ├── convex.config.ts   # installs the Daytona component and passes DAYTONA_API_KEY
│   ├── schema.ts          # apps table — one row per generated app
│   ├── apps.ts            # reactive list query + status-patch mutations
│   ├── builder.ts         # build & iterate actions: LLM → sandbox pipeline
│   └── scaffold.ts        # fixed Vite scaffold + LLM system prompt
├── src/
│   ├── App.tsx            # prompt form, live build timeline, iframe previews
│   ├── main.tsx           # ConvexProvider setup
│   └── index.css
└── index.html
```

## Component APIs used

`convex/convex.config.ts` installs the component and passes `DAYTONA_API_KEY` into it (`app.use(daytona, { env: { DAYTONA_API_KEY: app.env.DAYTONA_API_KEY } })`). That registration is what `@daytona/convex` documents: components cannot read the app's env vars. Synchronous calls also forward the deployment's `DAYTONA_API_KEY`. Your existing Daytona API key works with the v2 API. `@daytona/convex` 3.x talks to `https://api.daytona.com`; for a self-hosted Daytona or the v0 API, stay on `@daytona/convex@2` (see the component's [migration notes](https://github.com/daytona/integrations/tree/main/packages/convex#migrating-from-2x)).

| Call | Purpose |
| --- | --- |
| `daytona.createSandbox` | a throwaway sandbox per generated app, from the `node:22-bookworm` image (`imageRef`; Daytona's base image has no Node.js). `persistent: false` with `autoStopInterval: 15` and `lifetimeSeconds: 7200`: deleted after 15 idle minutes, and 2 hours after creation at the latest. `queueTimeoutSeconds: 45`: if Daytona has no free capacity, the build fails within the call's 60-second wait instead of leaving a queued sandbox behind |
| `daytona.writeFile` | write the Vite scaffold and each generated/updated `App.jsx` into `/root/app` (the sandbox runs as `root`) |
| `daytona.run` | `npm install`, start the dev server (backgrounded with `nohup … &`), readiness poll |
| `daytona.startSandbox` | confirm the sandbox still exists before a follow-up edit spends tokens; a deleted sandbox fails fast with "build the app again" |
| `daytona.getPreviewUrl` | signed URL for port 3000, valid for the sandbox's 2-hour lifetime, rendered in the iframe |

Daytona preview URLs are private by default: the signed URL carries its own access token, so the iframe opens without a Daytona sign-in. Anyone holding the URL can open the app until it expires. The scaffold's `vite.config.js` binds the dev server to all interfaces (`host: true`) and sets `allowedHosts: true`, so Vite accepts the preview domain.

## Security note

This is a development example: its Convex functions are unauthenticated, and anyone with your deployment URL could trigger LLM generations and sandbox usage on your keys. Run it against a local/dev deployment. Before deploying anything like this publicly, add authentication in the Convex functions and scope sandboxes per user with the component's `userKey` (see the [component's authorization docs](https://github.com/daytona/integrations/tree/main/packages/convex#authorization)).

## Sandbox lifecycle & cost notes

Generated sandboxes are labeled `created-by: convex-ai-app-builder` and are deleted after 15 idle minutes (viewing the preview counts as activity), and 2 hours after creation at the latest — so experiments clean themselves up. A follow-up edit after that fails with a clear error; build the app again. Delete one immediately from the [Daytona dashboard](https://app.daytona.com) or with `daytona.deleteSandbox`. The first build pulls the `node:22-bookworm` image into your Daytona project; later builds reuse it.

## License

Apache-2.0
