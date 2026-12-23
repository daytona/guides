# OpenAI Agents API with Daytona

## Overview

This example runs an [OpenAI Agents API](https://developers.openai.com/api/docs/guides/agents-api/overview) session in a Daytona sandbox. OpenAI hosts the agent (the Codex harness, which plans, calls tools, and manages the session); Daytona provides the sandbox where the agent runs commands, edits files, and produces artifacts.

The sandbox runs `codex exec-server`, which opens an outbound connection to OpenAI and registers as the session's execution environment. No inbound ports are exposed. Your application creates the session, connects the sandbox, sends input, and streams the result.

The example uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona==2.18.0`). To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/7f336aa761d9e7a1c4e99f0f9428c833b9de7a18/python/openai/agents-api).

## Features

- **OpenAI-hosted harness, your sandbox:** OpenAI runs orchestration, context management, and recovery; the agent's code runs in an isolated Daytona sandbox you control.
- **Least-privilege credentials:** Two keys. The broader application key never enters the sandbox; only a restricted executor key does.
- **Bring your own image:** Install any tools, languages, or dependencies the agent needs into the sandbox image.
- **Automatic cleanup:** The sandbox and session are deleted when the run finishes.

## Prerequisites

- **Python:** Version 3.11 or higher is required.
- **OpenAI project with Agents API access** (public beta).

## Environment Variables

The Agents API uses two OpenAI keys so the credential exposed to sandbox code is minimal:

- `OPENAI_API_KEY` — **application key.** Creates and streams sessions and runs model inference. Stays on your machine. Grant it `api.agents.read`, `api.agents.write`, and `api.responses.write`.
- `OPENAI_EXECUTOR_API_KEY` — **executor key.** The only credential passed into the sandbox, where agent-generated code can read it. Create it as a restricted **environment key** with `api.agents.environments.connect`; set every other permission to **None**.
- `DAYTONA_API_KEY` — access to Daytona sandboxes. Get it from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).
- `OPENAI_WEBHOOK_SECRET` — **webhook-managed example only.** The signing secret for your OpenAI webhook endpoint; `webhook_managed.py` uses it to verify that deliveries came from OpenAI.

Create the application key from the [OpenAI Developer Platform](https://platform.openai.com/api-keys) and the executor key on the [Agents tab](https://platform.openai.com/agents?tab=environments&environment_view=keys), both for the same organization, project, and user or service account that owns the session. Copy `.env.example` to `.env` and fill in the values.

> Note: the application key needs `api.agents.write` for session operations and `api.responses.write` for model inference. The executor key needs `api.agents.environments.connect`: an executor key without it makes `codex exec-server` exit with `403 Forbidden: missing required scope api.agents.environments.connect`, and `application_managed.py` reports that output and cleans up.

## Getting Started

### Clone the repository

```bash
git clone https://github.com/daytona/guides.git
cd guides/python/openai/agents-api
```

### Install dependencies

```bash
pip install openai "daytona==2.18.0" python-dotenv
```

The webhook-managed example additionally needs FastAPI and Uvicorn:

```bash
pip install fastapi uvicorn
```

### Run the example

```bash
python application_managed.py
```

The program creates a session, starts a Daytona sandbox running the executor, submits a task, streams the agent's answer, and deletes the sandbox and session when done. The first run builds the sandbox image, which takes a few minutes; later runs can reuse the cached build.

### Files

- `application_managed.py` — the runnable end-to-end example (start here).
- `webhook_managed.py` — the `connect_worker` / `delete_worker` helpers for the webhook-managed pattern (see below).
- `brief.txt` — the task the agent reads inside the sandbox; uploaded from disk into the workspace.

## How It Works

1. **Create the session.** `client.beta.agents.sessions.create(...)` with `environment.type = "self_hosted"` returns an environment ID and a session-specific `remote_url`.
2. **Start the sandbox.** `daytona.v2.create_from_build(...)` creates a sandbox from a Debian image with Node.js and the Codex CLI, declared in code with `ImageBuilder`. The sandbox runs as `root`, and the workspace is `/root/workspace`. The local `brief.txt` is uploaded into the workspace.
3. **Launch the executor.** `codex exec-server --remote <remote_url> --environment-id <id>` runs as a background process (`sandbox.process.start`), with the restricted executor key as `CODEX_API_KEY` in that process's environment only. It dials out to OpenAI (HTTPS to `api.openai.com`, WebSocket to `codex-cloud-environments.chatgpt.com`) and registers as the environment. If it exits within five seconds, for example because the executor key lacks its permission, the program raises with the executor's output instead of waiting for a connection that never comes.
4. **Send input and stream.** The turn waits for the environment to connect (reported by `agent.session.environment.connected`), then the agent reads the brief and streams its plan back.
5. **Clean up.** The session and sandbox are deleted in a `finally` block.

### Sandbox lifetime

The sandbox has a [lifecycle policy](https://www.daytona.com/docs/lifecycle) with a one-hour lifetime and no idle timeout (it also opts out of any project idle default). The executor's connection to OpenAI is an outbound, long-lived WebSocket that looks idle while the agent thinks, so an idle timeout could delete the sandbox mid-turn; the lifetime counts from the start whatever the sandbox does, and deletes it even if a run is interrupted before its `finally` block. Raise `SANDBOX_LIFETIME_SECONDS` (up to 24 hours) for longer runs. To release compute between turns instead, see the webhook-managed pattern below.

### Faster connect with a named image

`create_from_build` builds the image on first use and can reuse a cached build while the declaration is unchanged, which keeps this example self-contained. For regular use, build it once as a named [Daytona image](https://www.daytona.com/docs/images) (`daytona.v2.images.build(build_image(), name=...)`) and create sandboxes from that name.

## Application-managed vs webhook-managed

This example is **application-managed**: one process owns the whole session and keeps the sandbox up for its duration. That is the simplest shape and the right one for short, interactive runs.

For long-running or many-session workloads, use the **webhook-managed** pattern: stop the sandbox when the session goes idle to save compute, and start or reconnect it on the next turn. When new input arrives for a disconnected environment, OpenAI emits an `agent.session.action_required` (`environment_connection`) webhook; a handler starts or resumes the sandbox and relaunches the executor with the same environment ID and remote URL. The handler creates persistent sandboxes (`persistent=True`), so Daytona's stop/start preserves the sandbox filesystem across turns.

`webhook_managed.py` in this directory implements the core of that handler — `connect_worker(...)` (find the session's sandbox by name or create it, start it if it is stopped, then relaunch the executor and fail the delivery if the executor exits right away), `stop_worker(...)` (stop the sandbox on `agent.session.idle` to release compute), and `delete_worker(...)` — so you can wire it into your own webhook endpoint. A running sandbox is also stopped an hour after each start, in case an idle webhook is missed; the next turn starts it again. A stopped sandbox is kept until `delete_worker(...)` runs (on `agent.session.failed`), so delete the sandboxes of sessions you end yourself. It subscribes to `agent.session.action_required`, `agent.session.idle`, and `agent.session.failed`. See OpenAI's [Daytona provider guide](https://developers.openai.com/api/docs/guides/agents-api/environments/providers/daytona) and [environment lifecycle](https://developers.openai.com/api/docs/guides/agents-api/environments/lifecycle) for the full webhook-managed flow.

## A note on Daytona Secrets

Some Daytona guides inject the OpenAI key with [Daytona Secrets](https://www.daytona.com/docs/secrets), which keep the raw value out of the sandbox and substitute it into outbound HTTPS requests to the secret's allowed domains. That works for tools that call `https://api.openai.com` directly. It is **not** suitable for the Agents API executor: the executor's data plane is a WebSocket to `codex-cloud-environments.chatgpt.com`, and this example has not been verified with Secret substitution on that upgraded connection. Pass the executor key as an environment variable, and keep it least-privilege (`api.agents.environments.connect`) so its exposure to sandbox code is harmless.
