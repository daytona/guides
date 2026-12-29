# Flue Bug-Fix Agent

## Overview

This example builds an autonomous bug-fix agent with [Flue](https://flueframework.com/) and [Daytona](https://www.daytona.com/). Given a GitHub issue, the agent:

1. Spins up a fresh Daytona sandbox, with your GitHub token attached as a [Daytona Secret](#github-token-as-a-daytona-secret).
2. Clones the target repository (your fork) into the sandbox.
3. Reads the issue and the relevant source code.
4. Writes a **failing test** that reproduces the bug.
5. Implements the minimal fix.
6. Runs the full test suite to verify the fix.
7. Pushes a new branch to your fork and opens a pull request via `gh`.

The whole TDD loop runs inside an isolated Daytona sandbox, so the agent can install dependencies and execute arbitrary code from any repository without ever touching your host machine. A sandbox is essential for this workflow: the agent clones unknown code, installs unknown dependencies, and executes the project's test suite — operations that need strict isolation from your host. Daytona provisions a fresh isolated environment for every run and tears it down on completion, so an untrusted repository can never affect your host.

> Note: Your GitHub token never enters the sandbox. It is stored as a [Daytona Secret](#github-token-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real token on requests to GitHub.

## Features

- **Test-driven by construction.** The agent's skill enforces a strict Reproduce → Fix → Verify → PR sequence: no fix lands without a failing test that turns green.
- **Real pull requests.** The agent uses `gh` inside the sandbox to push a branch and open a real PR on your fork. You can review and merge in the GitHub UI.
- **Skill-driven logic.** The TDD workflow lives in markdown (`.agents/skills/bug-fix/SKILL.md`), not code. Tweak the workflow without changing TypeScript.
- **Structured output.** The agent returns a typed result (`prUrl`, `branch`, `filesChanged`, `summary`) you can pipe into downstream automation.
- **Sandbox-isolated execution.** Cloning, dependency installation, and test runs happen entirely inside Daytona, so your host stays clean.

## Prerequisites

- **Node.js 22.15+** (Flue requires it)
- A **Daytona** account (sign up at [app.daytona.com](https://app.daytona.com))
- An **Anthropic** API key (for the default model `claude-sonnet-4-6`)
- A **GitHub Personal Access Token** with `repo` scope
- A **fork** of a target repository to demo against

### Recommended demo target

Fork [`vercel/ms`](https://github.com/vercel/ms), the well-known millisecond conversion utility (5.5k+ stars). It's small (single ~244-line source file), uses Jest, has an MIT license, and ships with real open bug issues you can demo against.

```bash
gh repo fork vercel/ms --clone=false
```

The agent will clone _your fork_ (so the PR you open lands on your fork, not upstream).

## Environment Variables

Copy `.env.example` to `.env` and fill in:

| Variable | Required | Purpose |
|---|---|---|
| `DAYTONA_API_KEY` | yes | Get one from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you |
| `ANTHROPIC_API_KEY` | yes | For this agent's default model, `anthropic/claude-sonnet-4-6`. Required only if you don't override `MODEL`. (Flue itself has no default; our `bug-fix.ts` picks one.) |
| `GITHUB_TOKEN` | no² | Personal Access Token (classic) with `repo` scope, used only to create the `github-token` Daytona Secret. The sandbox gets that Secret as `GH_TOKEN`, not this variable. Create at [github.com/settings/tokens](https://github.com/settings/tokens) |
| `MODEL` | no | Override this agent's default. Any `provider/model-id` recognized by [`@mariozechner/pi-ai`](https://www.npmjs.com/package/@mariozechner/pi-ai). Examples: `anthropic/claude-opus-4-7`, `openai/gpt-5.5` |
| `DEMO_REPO` | no¹ | Default target fork in `<owner>/<repo>` form (e.g. `your-username/your-fork`). Used when the webhook payload omits `repo` |
| `DEMO_ISSUE` | no¹ | Default issue number (e.g. `284`). Used when the webhook payload omits `issueNumber` |
| `ISSUE_REPO` | no | Override the issue source, in `<owner>/<repo>` form. By default the agent auto-detects the upstream parent of `DEMO_REPO` via `gh repo view`; set this if `DEMO_REPO` is not a fork or you want to point at a different repo |

¹ Either set both `DEMO_REPO`/`DEMO_ISSUE` in `.env` and trigger with an empty payload, **or** omit them from `.env` and pass `repo` / `issueNumber` in every webhook payload. One or the other must be present.

² `GITHUB_TOKEN` is read only when the `github-token` Daytona Secret does not exist yet, to create it; once the Secret exists, the token is not sent anywhere and you can remove it from `.env`. Leave it empty if you created the Secret in the Daytona Dashboard.

> **Why two repos?** GitHub forks have **issues disabled by default** and don't carry over issues from the upstream. The agent therefore reads the issue from the fork's upstream parent (which it auto-detects), but pushes its branch and opens the PR against your fork. So you keep the demo isolated to your account: no spam to `vercel/ms` maintainers, no extra setup on your side.

```bash
cp .env.example .env
# edit .env with your values
```

## GitHub token as a Daytona Secret

`gh` reads `GH_TOKEN` inside the sandbox, but any code running there, including the agent itself and the tests of the repository it cloned, could read a real token passed as a plain environment variable. Instead, the example stores the token as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `.flue/secret.ts` looks up the project Secret `github-token`. Only if it does not exist yet, it creates it from `GITHUB_TOKEN`, allowed only for `api.github.com` and `github.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `GH_TOKEN`, which holds an opaque placeholder (`dtns_...`), not the token.
3. `gh` sends the placeholder in the `Authorization` header of its HTTPS requests to `api.github.com` (`gh api`, `gh issue view`, `gh pr create`). Git over HTTPS (`gh repo clone`, `git push`) gets it from the credential helper that `gh auth setup-git` configures and sends it as HTTP Basic credentials to `github.com`. Daytona's outbound proxy swaps in the real token in both cases, decoding and re-encoding Basic credentials (see [HTTP Basic Auth](https://www.daytona.com/docs/secrets#http-basic-auth)). A request to any other host never receives the real token. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope); git over SSH is not covered.

The example attaches an existing `github-token` Secret only if its allowed domains are exactly `api.github.com` and `github.com`, and stops otherwise, so the token can never reach a host that code in the sandbox controls. The allowed hosts don't limit what the token can do on GitHub: the sandbox can still clone, push, and open pull requests with the token's permissions.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets), create `github-token` in the project where the example creates its sandbox, with your GitHub token as its value and `api.github.com` and `github.com` as its only allowed domains, and leave `GITHUB_TOKEN` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the token, update the Secret's value in the dashboard. Changing `GITHUB_TOKEN` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `GITHUB_TOKEN`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds the raw token or `write:secrets`. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

Keep `ANTHROPIC_API_KEY` (or the key for your `MODEL`) in `.env`: Flue calls the model from your machine, not from the sandbox.

## Getting Started

### 1. Install dependencies

```bash
npm install
```

### 2. Start the Flue dev server

```bash
npm run dev
```

You should see Flue's webhook server start on port `3583`:

```
[flue] Starting dev server (target: node)
[flue] Target: node
[flue] Found 1 role(s): test-driven-developer
[flue] Found 1 agent(s): bug-fix
[flue] Webhook agents: bug-fix
[flue] Built: dist/server.mjs
[flue] Server: http://localhost:3583
[flue] Try: curl -X POST http://localhost:3583/agents/bug-fix/test-1 \
         -H 'Content-Type: application/json' -d '{}'
[flue] Press Ctrl+C to stop
```

### 3. Trigger the agent

There are three ways to invoke the agent. Pick one.

**Option A: drive everything from `.env`** (simplest):

With `DEMO_REPO` and `DEMO_ISSUE` set in `.env`, fire an empty payload:

```bash
curl -X POST http://localhost:3583/agents/bug-fix/run-1 \
  -H "Content-Type: application/json" \
  -d '{}'
```

**Option B: pass target per call** (override `.env`):

```bash
curl -X POST http://localhost:3583/agents/bug-fix/run-1 \
  -H "Content-Type: application/json" \
  -d '{
    "repo": "your-username/your-fork",
    "issueNumber": <number>
  }'
```

Replace `your-username/your-fork` with your fork's slug and `<number>` with the issue number you want to target.

The payload always wins over `.env`, so you can keep one default in `.env` and freely override per request when running multiple targets.

Watch the first terminal. You'll see the agent provision the sandbox, clone, write a failing test, fix the bug, run tests, and open a PR.

**Option C: one-shot with live tool tracing** (recommended when iterating or debugging):

Stop `flue dev` (or leave it; doesn't matter) and run:

```bash
npm run run
```

That maps to `flue run bug-fix --target node --id run-1 --env .env --payload '{}'` and does the following:

1. Builds a fresh `dist/server.mjs`.
2. Spawns its own ephemeral Node server on a random port.
3. POSTs to the agent's webhook with `Accept: text/event-stream`.
4. Streams every event (`tool:start`, `tool:done`, agent text deltas) decorated to **stderr** as readable lines.
5. Prints the final `result` JSON to **stdout**.
6. Tears the server down on completion.

Use this for the best introspection into what the LLM is doing tool-by-tool; use Options A/B when you want quiet sync mode against a long-running `flue dev` server.

> **What if the issue you target no longer exists?** If the issue you point the agent at has been closed, deleted, or never existed, the run will fail honestly instead of fabricating a fix. Two failure modes:
>
> - **Issue not found**: the setup phase's `gh issue view` returns a non-zero exit code and the agent throws before reaching the LLM. Pick a different issue and rerun.
> - **Issue is already fixed**: the LLM proceeds through Phase 1, then in Phase 2 writes a "failing" test that actually passes. The `test-driven-developer` role's hard rule (_a test that doesn't fail isn't a reproduction_) makes the agent stop and return early with `prUrl: ""` and a `summary` explaining the situation. No PR is opened.
>
> Update `DEMO_ISSUE` in `.env` (or pass `issueNumber` in the payload) and try another open issue.

## How It Works

```
                ┌─────────────────────────────────────────────────┐
                │            Flue dev server (host)               │
                │                                                 │
   POST /run ──▶│  bug-fix.ts orchestrator                        │
                │     │                                           │
                │     ├─ ensure the github-token Daytona Secret   │
                │     ├─ create sandbox (Secret as GH_TOKEN)      │
                │     ├─ install gh + setup-git auth              │
                │     ├─ resolve token owner (gh api user)        │
                │     ├─ gh repo clone <user-fork>                │
                │     ├─ detect package manager from lockfile     │
                │     ├─ install deps (pnpm/yarn/bun/npm)         │
                │     ├─ resolve issue source (fork's upstream)   │
                │     ├─ fetch issue body via gh                  │
                │     ├─ upload SKILL.md into project sandbox     │
                │     └─ exclude .agents/ via .git/info/exclude   │
                │     │                                           │
                │     ▼                                           │
                │  session.skill('bug-fix', { args, role, ... })  │
                └─────┬───────────────────────────────────────────┘
                      │
                      ▼
                ┌──────────────────────────────────────┐
                │       Daytona sandbox (remote)       │
                │                                      │
                │  test-driven-developer role          │
                │     │                                │
                │     ├─ Phase 1: Understand           │
                │     ├─ Phase 2: Reproduce            │
                │     ├─ Phase 3: Fix                  │
                │     └─ Phase 4: Pull Request         │
                │                                      │
                │  returns { branch, prUrl,            │
                │            testFile, filesChanged,   │
                │            summary }                 │
                └──────────────────────────────────────┘
```

### Project layout

```
guides/typescript/flue/
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
├── README.md                 # this file
├── .flue/
│   ├── agents/
│   │   └── bug-fix.ts        # orchestrator: sandbox + setup + skill invocation
│   ├── connectors/
│   │   └── daytona.ts        # adapts Daytona SDK to Flue's SandboxFactory
│   ├── secret.ts             # creates or checks the github-token Daytona Secret
│   └── roles/
│       └── test-driven-developer.md   # subagent persona (TDD principles)
└── .agents/
    └── skills/
        └── bug-fix/
            └── SKILL.md      # the TDD workflow (markdown, not code)
```

The harness is intentionally minimal: a TypeScript orchestrator (`bug-fix.ts`), a Flue-spec connector (`daytona.ts`), one role markdown, and one skill markdown. There is **no `AGENTS.md`** at the guide root — Flue's runtime would prepend it to the LLM's system prompt for every agent call, but every guardrail it would contain (TDD discipline, minimal change, match host code style, etc.) is already covered by the `test-driven-developer` role and the `bug-fix` skill body. Adding `AGENTS.md` would be redundant and would also overwrite the target repository's `AGENTS.md` if it has one.

### Why split logic between `.ts` and `.md`?

Flue's design encourages keeping orchestration (sandbox lifecycle, payload validation, structured outputs) in TypeScript and **agent reasoning** in markdown. The `.ts` file is ~90 lines of plumbing; the actual TDD logic the LLM follows lives in the skill file and can be tuned without recompiling.

## Example Output

A successful run against `vercel/ms` issue #284 produces output like this in the `flue dev` terminal:

```
[bug-fix] target: your-username/your-fork#284 (model: anthropic/claude-sonnet-4-6)
[bug-fix] Created Daytona Secret 'github-token' for api.github.com, github.com
[bug-fix] sandbox ready (id: sbx_LJdqY73qpuc2EBgtHt5QCV-us-east-ash-1)
[bug-fix] installing gh CLI in sandbox...
[bug-fix] commits will be authored as Your Name <12345+your-username@users.noreply.github.com>
[bug-fix] cloning your-username/your-fork into sandbox...
[bug-fix] detected package manager: pnpm
[bug-fix] installing pnpm...
[bug-fix] installing project dependencies...
[bug-fix] resolving issue source: vercel/ms
[bug-fix] fetching issue #284 from vercel/ms...
[bug-fix] uploading skill into sandbox + excluding it from git...
[bug-fix] running TDD workflow (reproduce → fix → PR)...
[bug-fix] PR opened: https://github.com/your-username/your-fork/pull/1
[bug-fix] branch: flue/fix-issue-284
[bug-fix] files changed: src/index.ts, src/parse.test.ts
[bug-fix] tearing down agents + sandbox...
```

The four-phase TDD work happens inside the LLM's session in the sandbox, so it doesn't surface line by line in the dev-server log. To stream those events live, use Option C above (`npm run run`), or hit the webhook with `Accept: text/event-stream` from any HTTP client.

The HTTP response body returned to your `curl` is the structured result the agent emits:

```json
{
  "result": {
    "branch": "flue/fix-issue-284",
    "prUrl": "https://github.com/your-username/your-fork/pull/1",
    "testFile": "src/parse.test.ts",
    "filesChanged": ["src/index.ts", "src/parse.test.ts"],
    "summary": "The parse() regex only matched plain decimal numbers in the value group (`-?\\d*\\.?\\d+`), so when format() produced scientific notation (e.g. `5.696545792019405e+297y`) via JavaScript's default number serialisation for very large Math.round() results, parse() returned NaN; the fix extends the value capture group with an optional exponent part (`(?:e[+-]?\\d+)?`) so scientific notation is accepted transparently."
  }
}
```

The PR (and the underlying commit) are authored under the GitHub account that owns the token in the `github-token` Secret. The agent resolves your login + numeric ID via `gh api user` at startup and sets `git config user.email` to the GitHub-recommended `<id>+<login>@users.noreply.github.com` noreply format, so the commit attaches to your profile.

## Common Issues

- **`gh: command not found` after install**: the agent installs `gh` with `apt-get` if the sandbox image lacks it. If installation fails, create the sandbox from an [image](https://www.daytona.com/docs/images) that includes `gh` (or extend the install fallback in `bug-fix.ts`).
- **`Failed to clone` errors**: make sure the `repo` payload field points at _your fork_ (e.g. `your-username/your-fork`), not the upstream, and that the token in the `github-token` Secret is a classic PAT with the `repo` scope.
- **`Failed to query GitHub user: gh: Bad credentials (HTTP 401)`**: the token in the `github-token` Secret is invalid, expired, or revoked. Update the Secret's value in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets); changing `GITHUB_TOKEN` in `.env` does not update an existing Secret.
- **Test framework not detected**: the skill instructs the agent to read `package.json` and one existing test file. If the agent picks the wrong runner, tighten the Phase 1 instructions in `.agents/skills/bug-fix/SKILL.md`.
- **PR not opened**: check that your fork has push protection disabled for branches matching `flue/*`, and that the token user is the fork owner.

## Cleanup

The orchestrator wraps the entire two-agent flow in a `try { ... } finally { ... }` block. On both successful runs and failures, the `finally` block:

1. Destroys the **project** agent first (closes its session, no sandbox impact).
2. Destroys the **setup** agent next, which fires `cleanup: true`'s registered `sandbox.delete()` callback and tears the Daytona sandbox down.
3. As a fallback, if `init()` threw before the setup agent was created (so `cleanup: true` never armed), the orchestrator calls `sandbox.delete()` directly so we never leak a sandbox.

This is necessary because Flue **does not auto-destroy sessions on handler return** — sessions persist for resumability via the same `<id>`, and the registered cleanup callback only runs when `agent.destroy()` is explicitly called. Without the `try/finally`, the Daytona sandbox would stay up until its lifecycle policy deletes it, one hour after it was created. The policy sets no idle timeout, not even a project default, so a slow model call during the run cannot delete the sandbox sooner.

Cleanup is best-effort: if `destroy()` or `sandbox.delete()` throws inside the `finally` block, the error is logged and the sandbox stays up until the lifecycle policy deletes it, one hour after it was created (raise `timeoutSeconds` in `bug-fix.ts` for longer runs). Check your [Daytona Dashboard](https://app.daytona.com/dashboard) after a failed run and delete any leftover sandbox if you don't want to wait.

## Earlier Versions

This example runs on the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) with `@daytona/sdk` 2.18.0. To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/f8e258c/typescript/flue).

## License

Apache-2.0. See the root project `LICENSE`.

## References

- [Flue Documentation](https://flueframework.com/)
- [Flue GitHub](https://github.com/withastro/flue)
- [Daytona Documentation](https://www.daytona.com/docs)
- [Daytona TypeScript SDK](https://www.daytona.com/docs/typescript-sdk)
