# Claude Managed Agents on Daytona

Reference implementation for running [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) inside Daytona sandboxes as a self-hosted environment. See the [full guide](https://www.daytona.io/docs/en/guides/claude/claude-managed-agents) for the architecture story; this README covers how to run the reference.

The reference uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona==2.22.0`). To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/fb1f8387fe696b51c91e2dc6c762ad92007e2cca/python/claude/claude-managed-agents).

## Prerequisites

- An Anthropic workspace with Claude Managed Agents self-hosted access. Create a self-hosted environment from the Claude Console under _Workspace → Environments → New → Self-hosted_, or from code (see below), then click _Generate environment key_ on the environment page.
- An Anthropic API key for `create_agent.py` and for the application that creates sessions.
- A Daytona account and API key from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).
- For webhook mode only: an Anthropic webhook configured with `session.status_run_started` enabled (Claude Console → _Workspace → Manage → Webhooks_), plus its signing secret.

## Setup

```
git clone https://github.com/daytona/guides.git
cd guides/python/claude/claude-managed-agents

python3.12 -m venv .venv
.venv/bin/pip install -e .
# Webhook mode also needs:
.venv/bin/pip install -e ".[webhook]"

cp .env.example .env
# Then fill in the values.
```

To create the self-hosted environment from code instead of the Console (the environment key is still generated in the Console):

```py
import anthropic

env = anthropic.Anthropic().beta.environments.create(
    name="my-daytona-env",
    config={"type": "self_hosted"},
)
print(f"ENVIRONMENT_ID={env.id}")  # add this line to .env
```

## Build the default image

```
.venv/bin/python build_default_image.py
```

Builds a Daytona [image](https://www.daytona.com/docs/images) from `Dockerfile.default`, naming it `byoc-env-default-{sha8}` from the Dockerfile's SHA-256. Idempotent: if an image with that name and the same Dockerfile already exists, Daytona returns it and the script skips the build. The first build compiles Ruby and installs several toolchains, so it takes a while. The orchestrator uses this image as the per-session sandbox image unless `session.metadata` overrides it (see below).

Session sandboxes run as `root` with 1 core (2 vCPUs), 8 GiB memory, and 10 GiB disk — edit `RESOURCES` in `host_lib.py` if you need different resources. The sizes apply when a sandbox is created, so the image does not need a rebuild.

To use your own image, edit `Dockerfile.default` and rerun the script, or build any Daytona image you like (for example with `daytona.v2.images.build(ImageBuilder.from_dockerfile(...), name=...)`) and pass its name as `daytona.image_name` on `session.metadata`. Custom images must include the runtime prerequisites the in-sandbox worker needs, including a writable `/root` (the runner is installed there, so run the image as `root`); see `Dockerfile.minimal` for the smallest viable example.

## Create an agent

```
.venv/bin/python create_agent.py my-agent
```

Prints an agent id. Use it when creating sessions.

The script creates a Sonnet 4.6 agent with the `bash`, `read`, `write`, `edit`, `glob`, `grep`, `web_fetch`, and `web_search` tools enabled, all set to `always_allow`. Edit `create_agent.py` to change the model, system prompt, or tool selection — or skip this script entirely and create your agent however you normally would.

## Run the orchestrator

Run exactly one orchestrator per `ENVIRONMENT_ID`. Both entrypoints enforce this with an exclusive `flock` on `/tmp/anthropic-selfhosted-orchestrator-{ENVIRONMENT_ID}.lock` (override the path with `ORCHESTRATOR_LOCK_FILE`) and fail fast if a second instance starts on the same host.

Pick polling when you don't want to expose an inbound endpoint or manage a webhook secret; pick webhook for lower per-event latency.

Both modes share the same sandbox lifecycle: ensure a labeled Daytona sandbox is running for each active session, start the in-sandbox runner, and let a janitor thread sweep idle and crashed sandboxes every minute.

Session sandboxes are persistent: stopping one keeps its disk, so the next run of the session starts the same sandbox with its files. The janitor stops a sandbox once its session is idle, stops it and marks it terminal once the session has ended, and deletes stopped sandboxes `MAX_IDLE_DAYS` after they were stopped. Sandboxes the orchestrator creates have no idle timeout (they opt out of any project idle default); a prepared sandbox keeps the lifecycle policy it was created with. As a safety net, each sandbox's [lifecycle policy](https://www.daytona.com/docs/lifecycle) stops it 24 hours after each start (the longest a lifecycle timeout can be), even if the orchestrator is down; the next run of the session starts it again.

### Polling mode

```
.venv/bin/python host_orchestrator_polling.py
```

No inbound network requirements. The main poll loop also covers crash recovery — replacing runners whose sandbox is still up but whose process exited — so the janitor leaves that case alone.

### Webhook mode

```
.venv/bin/python host_orchestrator_webhook.py
```

Listens on `:5051` and requires `ANTHROPIC_WEBHOOK_SECRET`. The server exposes `POST /` for Anthropic webhook deliveries and `GET /healthz` for liveness probes.

Anthropic requires the registered webhook endpoint to be a public HTTPS URL on port 443, so expose `:5051` through a TLS-terminating reverse proxy, load balancer, or tunnel. Register that public endpoint URL with Anthropic, not the raw orchestrator address.

In this mode the janitor thread also handles crash recovery: it polls the work queue to replace runners whose sandbox is still up but whose process exited.
Webhook-triggered drains are backed by a periodic safety-net drain loop, so a process restart after acknowledging a webhook cannot leave newly queued work waiting indefinitely for another webhook.

## Drive a session

You build the application that creates sessions and tails the event stream. A minimal example:

```py
import anthropic
client = anthropic.Anthropic()

session = client.beta.sessions.create(
    agent="agent_01...",
    environment_id="env_01...",
)

with client.beta.sessions.events.stream(session.id) as stream:
    client.beta.sessions.events.send(
        session.id,
        events=[{"type": "user.message",
                 "content": [{"type": "text", "text": "what python version is installed?"}]}],
    )
    for ev in stream:
        ...  # render events as they arrive
```

See [Events and streaming](https://platform.claude.com/docs/en/managed-agents/events-and-streaming) for the full event vocabulary.

## Per-session sandbox customisation

Two keys on `session.metadata` override the default sandbox source:

- `daytona.image_name`: create this session's sandbox from a named Daytona image instead of the default.
- `daytona.sandbox_id`: attach an already-prepared Daytona sandbox. Create it with `persistent=True`, label it with `byoc.environment_id=<env>` and `byoc.mode=prepared`, and pass its id. The orchestrator validates the labels, binds the session, starts the sandbox, and installs the runner.

The two keys are mutually exclusive. The full guide covers the prepared-sandbox flow in detail.

```py
session = client.beta.sessions.create(
    agent="agent_01...",
    environment_id="env_01...",
    metadata={"daytona.sandbox_id": "<sandbox-id>"},
)
```

For the prepared-sandbox path, create a persistent sandbox with the right labels before passing its id in `session.metadata`:

```py
from daytona import Daytona
from daytona.v2 import DISABLED

sb = Daytona().v2.create(
    "byoc-env-default-<sha8>",  # the image build_default_image.py printed
    labels={
        "byoc.environment_id": "env_01...",
        "byoc.mode": "prepared",
    },
    persistent=True,
    # No idle timeout, not even a project default, as for the sandboxes the orchestrator creates
    lifecycle_policy={"timeout_seconds": 86400, "on_timeout": "stop", "idle_expiry_seconds": DISABLED},
)
# do any per-session prep here (clone a repo, load data, ...)
# then pass sb.id as session.metadata["daytona.sandbox_id"]
```

## Memory stores

Sessions can attach [memory stores](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes-memory). When the runner starts, the SDK worker downloads each attached store into its `mount_path` (`/mnt/memory/<store-name>/`), syncs the agent's changes back while the session runs, and uploads changed files and removes the folders when it exits. `SIGTERM` runs the same teardown: when the orchestrator stops a runner that failed its launch probe, it waits up to 95 seconds for the runner to exit before it kills it. A runner killed before its teardown, for example by the 24-hour lifecycle stop, leaves its folders behind, and the next runner would refuse to mount a store whose folder already exists, so the orchestrator deletes `/mnt/memory` before it starts a runner. Edits that had not synced by then are lost.

## Sandbox naming and labels

Each session's sandbox is named `byoc-{session_id}`, so you can find it directly in the Daytona dashboard from the session id (Daytona stores the name as the sandbox's `name` label). The name is also the create's idempotency key: a second create for the same session returns the existing sandbox instead of making another one. The orchestrator also writes a small set of `byoc.*` labels onto every sandbox it manages. The janitor uses these to scope its cleanup; you can use the same labels to filter sandboxes or to script your own tooling.

- `byoc.environment_id`: the self-hosted environment this sandbox belongs to.
- `byoc.session_id`: the Anthropic session id bound to this sandbox.
- `byoc.mode`: `in-sandbox` (orchestrator-owned), `prepared` (operator-attached via `daytona.sandbox_id`, until the orchestrator binds it and flips it to `in-sandbox`), or `terminal` (session has ended; the sandbox is being aged out).
- `byoc.work_id`: the currently-claimed work item id, cleared when the runner exits.
- `byoc.stopped_at`: ISO-8601 timestamp of when the sandbox was stopped; drives the `MAX_IDLE_DAYS` deletion.

### Detaching a sandbox from the orchestrator

To take a sandbox out of management — for debugging, manual investigation, or any reason you want the janitor to leave it alone — change or remove its `byoc.environment_id` label. The orchestrator's Daytona search filters on this label, so a sandbox without the matching value isn't returned to it at all. Restore the label when you want it managed again.

```py
from daytona import Daytona

dayt = Daytona()
sb = dayt.v2.find_by_name("byoc-sess_01...")[0]  # or dayt.v2.get("<sandbox-id>")
sb.refresh_data()
labels = dict(sb.labels or {})
labels.pop("byoc.environment_id", None)
sb.set_labels(labels)  # replaces the whole label set
```

## Files

- `Dockerfile.default` — default sandbox image. Mirrors the Claude Managed Agents [container reference](https://platform.claude.com/docs/en/managed-agents/cloud-containers).
- `Dockerfile.minimal` — smallest viable example for custom images.
- `build_default_image.py` — builds the default image in Daytona.
- `create_agent.py` — creates a long-lived agent.
- `sandbox_runner.py` — runs inside each Daytona sandbox. Wraps the SDK's `EnvironmentWorker.handle_item()`, which owns the session event stream for one residency and authenticates with the work item's secret.
- `host_lib.py` — host-side helpers for sandbox lifecycle and runner startup.
- `orchestrator_lib.py` — shared orchestration (work-queue draining, session locking, janitor thread).
- `host_orchestrator_polling.py` — long-polling entrypoint.
- `host_orchestrator_webhook.py` — FastAPI webhook entrypoint.

## Configuration

`.env.example` is the source of truth for environment variables.

Required:

- `ENVIRONMENT_ID` — the self-hosted environment id from the Console.
- `ANTHROPIC_ENVIRONMENT_KEY` — the environment-scoped key. Authenticates the orchestrator's work-queue calls and session lookups. It stays on the host: each sandbox gets only its own session's work secret (see [What the sandbox holds](#what-the-sandbox-holds)).
- `DAYTONA_API_KEY` — for the image builder and the orchestrator.
- `ANTHROPIC_API_KEY` — for `create_agent.py` and for the application that creates sessions. Never read by the orchestrator.

Webhook mode also requires:

- `ANTHROPIC_WEBHOOK_SECRET` — the signing secret for the configured Anthropic webhook.

Optional tuning (see `.env.example` for defaults):

- `JANITOR_SECONDS`: how often the janitor sweeps labeled Daytona sandboxes.
- `RUNNER_MAX_IDLE_SECONDS`: SDK worker's idle window before it exits.
- `RUNNER_LAUNCH_PROBE_SECONDS`: delay between launching a runner and probing its state to confirm it started.
- `RUNNER_REPLACE_GRACE_SECONDS`: grace window for an existing runner to exit before a new launch on the same sandbox treats it as still live.
- `MAX_IDLE_DAYS`: delete stopped sandboxes this long after they were stopped. `0` disables.
- `PORT`: webhook receiver port.
- `POLL_BLOCK_MS`, `POLL_RECLAIM_OLDER_THAN_MS`: long-poll timing for polling mode. `POLL_BLOCK_MS` must be in `1..999`.
- `WEBHOOK_DRAIN_SECONDS`, `WEBHOOK_RECLAIM_OLDER_THAN_MS`: safety-net drain timing for webhook mode.
- `LOG_LEVEL`: log level for the in-sandbox runner (default `INFO`).
- `DEFAULT_IMAGE_NAME`: override the hash-derived default image name.
- `ORCHESTRATOR_LOCK_FILE`: override the single-instance lock file path (default `/tmp/anthropic-selfhosted-orchestrator-{ENVIRONMENT_ID}.lock`).

### What the sandbox holds

The environment key stays on the orchestrator host. It reaches the work queue and every session in the environment, so it never enters a sandbox. Each work item the orchestrator claims carries a `secret` for that item's session (see [Forward the work item's secret](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes-per-session#forward-the-work-items-secret)). The orchestrator passes it to the runner as `ANTHROPIC_WORK_SECRET`, and the SDK worker authenticates every call with the session token inside it. A work item that arrives without a secret is stopped and logged as `carries no secret`; the orchestrator does not fall back to the environment key.

The SDK's `bash` tool removes `ANTHROPIC_*` variables from its shell, but agent commands run as `root` like the runner, so they can read the secret from the runner's process environment. With its token, code in the sandbox can:

- read this session and its events, and post tool results to it,
- heartbeat and stop this session's work item,
- read the memory stores attached to this session, and write to those attached with `read_write` access.

Anthropic rejects the token for polling or listing the work queue, for reading from or posting to any other session, for sending user messages, for memory stores not attached to the session, and for other endpoints such as agents, environments, models, and messages. The token expires an hour after the work item is claimed, and it stays valid until then, even after the runner exits and the work item stops. The SDK worker does not renew it, so a runner that keeps serving one session for more than an hour loses access when the token expires.

Keep `ANTHROPIC_ENVIRONMENT_KEY`, `DAYTONA_API_KEY`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_WEBHOOK_SECRET` on the host. The orchestrator never passes them into the sandbox.

## Production notes

In production, the orchestrator and the customer application would run as separate processes with separate credentials: the orchestrator never needs `ANTHROPIC_API_KEY`, and the application never needs `ANTHROPIC_ENVIRONMENT_KEY` or `DAYTONA_API_KEY`. The single `.env` here is for local-machine simplicity.

## See also

- [Full Claude Managed Agents on Daytona guide](https://www.daytona.io/docs/en/guides/claude/claude-managed-agents)
- [Claude Managed Agents documentation](https://platform.claude.com/docs/en/managed-agents/overview)
- [Daytona documentation](https://www.daytona.com/docs)
