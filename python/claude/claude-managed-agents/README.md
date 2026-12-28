# Claude Managed Agents on Daytona

Reference implementation for running [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) inside Daytona sandboxes as a self-hosted environment. See the [full guide](https://www.daytona.io/docs/en/guides/claude/claude-managed-agents) for the architecture story; this README covers how to run the reference.

The reference uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona==2.18.0`). To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/fb1f8387fe696b51c91e2dc6c762ad92007e2cca/python/claude/claude-managed-agents).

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
- `sandbox_runner.py` — runs inside each Daytona sandbox. Wraps the SDK's `EnvironmentWorker.handle_item()`, which owns the session event stream for one residency.
- `host_lib.py` — host-side helpers for sandbox lifecycle and runner startup.
- `orchestrator_lib.py` — shared orchestration (work-queue draining, session locking, janitor thread).
- `host_orchestrator_polling.py` — long-polling entrypoint.
- `host_orchestrator_webhook.py` — FastAPI webhook entrypoint.

## Configuration

`.env.example` is the source of truth for environment variables.

Required:

- `ENVIRONMENT_ID` — the self-hosted environment id from the Console.
- `ANTHROPIC_ENVIRONMENT_KEY` — the environment-scoped key. Authenticates the orchestrator's work-queue and event-stream calls.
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

### Why the environment key is not a Daytona Secret

Other Daytona guides attach provider keys as [Daytona Secrets](https://www.daytona.com/docs/secrets), so the sandbox only sees a placeholder. This reference passes `ANTHROPIC_ENVIRONMENT_KEY` to the runner as a plain environment variable. The runner sends the key only as an `Authorization: Bearer` header to `api.anthropic.com`, which a Secret supports. But once a sandbox has any Secret attached, all of its traffic on ports 80 and 443 goes through Daytona's TLS-intercepting proxy. These sandboxes run whatever tools the agent needs, and clients that do not trust the proxy's certificate through the variables Daytona sets (`SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, ...) fail on HTTPS: Java tools such as Maven and Gradle (installed in the default image), commands started through `sudo` or `env -i`, certificate-pinned clients, and HTTP/2-only clients such as gRPC (see [certificate trust](https://www.daytona.com/docs/secrets#certificate-trust)). The orchestrator host needs the real key anyway to poll the work queue, so a Secret would only protect the sandbox's copy.

The SDK's `bash` tool removes `ANTHROPIC_*` variables from its shell, but agent commands run as `root` like the runner, so they can still read the key from the runner's process environment. With it, code in the sandbox can poll this environment's work queue and read events from and post tool results to any session in this environment. The key gives no access outside this environment. To limit the impact:

- Use a separate environment for each trust boundary, such as each tenant.
- If the key may have been exposed, revoke it and generate a new one in the Claude Console.
- Keep `DAYTONA_API_KEY`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_WEBHOOK_SECRET` on the host. The orchestrator never passes them into the sandbox.

If your workloads work through the proxy, you can change the reference to use a Secret instead. Store the key as a Secret allowed for `api.anthropic.com`, attach it to each session sandbox as `ANTHROPIC_ENVIRONMENT_KEY` (with `secrets` when the sandbox is created, or `replace_secrets` for sandboxes that already exist, including prepared ones), and remove the key from the environment the orchestrator passes when it starts the runner. The runner then sends the placeholder, and the proxy replaces it only on requests to `api.anthropic.com` (see [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope)). Attaching a Secret without these code changes does not change how the reference authenticates.

## Production notes

In production, the orchestrator and the customer application would run as separate processes with separate credentials: the orchestrator never needs `ANTHROPIC_API_KEY`, and the application never needs `ANTHROPIC_ENVIRONMENT_KEY` or `DAYTONA_API_KEY`. The single `.env` here is for local-machine simplicity.

## See also

- [Full Claude Managed Agents on Daytona guide](https://www.daytona.io/docs/en/guides/claude/claude-managed-agents)
- [Claude Managed Agents documentation](https://platform.claude.com/docs/en/managed-agents/overview)
- [Daytona documentation](https://www.daytona.com/docs)
