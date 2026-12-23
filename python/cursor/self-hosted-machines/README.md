# Cursor Self-Hosted Machines on Daytona

Run Cursor Self-Hosted Pool workers in Daytona Linux sandboxes. A macOS or Linux computer runs `agent worker controller` and the Python helper in this guide. The controller claims Cursor requests, creates one sandbox for each worker, and deletes the sandbox when the worker exits.

Cursor keeps the agent loop and model access in its cloud. Commands, file changes, builds, and repository data stay in the Daytona sandbox. Each sandbox is a Linux virtual machine built from the included Dockerfile, with the workspace at `/home/daytona/workspace`.

The guide uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona==2.18.0`). The Daytona v2 SDK does not create Windows sandboxes yet, and every v2 Linux sandbox is already a virtual machine, so the separate `container`, `linux-vm`, and `windows` classes of the previous version are now one Linux image. For Windows workers, or to keep using the Daytona v0 API, use the [previous version of this guide](https://github.com/daytona/guides/tree/18307dd0150d595470b7c10282aab63e68e89ec6/python/cursor/self-hosted-machines).

The controller commands below need a POSIX shell.

## Prerequisites

- A macOS or Linux computer that stays online while workers run.
- Python 3.12 or newer, with the `venv` module.
- A POSIX shell and `curl`.
- A Daytona account and an API key from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).
- Daytona quota for one image build and one sandbox for each active worker. See [Daytona limits](https://www.daytona.com/docs/limits).
- A Cursor Enterprise team and a Cursor service-account API key.
- A team-level Cursor GitHub App installation with access to each requested repository.
- Cursor team-administrator access to Cloud Agents settings.

Pool workers require an [Enterprise service-account key](https://cursor.com/docs/account/enterprise/service-accounts). A personal Cursor API key cannot start a pool worker.

## Install

Install the lab channel of the Cursor CLI on the computer that runs the controller. The stable channel does not include `agent worker controller`.

```bash
curl 'https://cursor.com/install?channel=lab' -fsS | bash
export PATH="$HOME/.local/bin:$PATH"
```

If the Cursor CLI is already installed, select the lab channel and install its current release:

```bash
agent set-channel lab
agent update
```

Verify the installed release and the controller command:

```bash
agent --version
agent worker controller --help
```

`agent --version` must report `2026.09.02-e3e9343`. `agent worker controller --help` must list `--spawn`.

Install this package from a clean clone of the guides repository. `python3 --version` must report 3.12 or newer; otherwise use a versioned interpreter such as `python3.12` to create the environment:

```bash
git clone https://github.com/daytona/guides.git
cd guides/python/cursor/self-hosted-machines
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install --editable .
command -v spawn-cursor-self-hosted-worker
command -v build-cursor-self-hosted-image
```

Both commands must resolve inside the current `.venv`.

The package pins `daytona==2.18.0` and uses the Daytona v2 API for image and
sandbox operations.

## Set up Cursor

A Cursor team administrator must complete these steps:

1. Open **Dashboard > Cloud Agents > Self-Hosted**.
2. Enable **Allow Self-Hosted Agents**.
3. Enable Self-Hosted Pools for the team.
4. Enable GitHub token minting for self-hosted pool workers.
5. Give the Cursor GitHub App access to each requested repository.
6. Create a pool for the Daytona workers, for example `daytona-linux`.

See [Cursor Self-Hosted Pools](https://cursor.com/docs/cloud-agent/self-hosted/pool) for current team settings and limits.

The spawn command configures the request's repository as the workspace `origin` before the worker starts, and the worker starts with `--mint-github-token --on-session-start <checkout hook>`. When Cursor claims the worker, it mints a short-lived GitHub token for the run and runs the checkout hook (`checkout_repo.sh`), which fetches the requested ref into the workspace.

Do not put a GitHub personal access token in `.env`.

## Set the environment

Create the local environment file:

```bash
cp .env.example .env
```

Set the keys. Leave `IMAGE_NAME` empty before the first build:

```dotenv
DAYTONA_API_KEY=replace-with-your-daytona-api-key
IMAGE_NAME=
CURSOR_API_KEY=replace-with-your-cursor-service-account-key
```

Images and sandboxes use your Daytona project's default region. Do not add `CURSOR_AGENT_WORKER_ID`, `CURSOR_POOL`, or `CURSOR_REQUEST_ID`. Cursor supplies these claim values.

## Build the image

The builder creates or reuses a content-addressed Daytona [image](https://www.daytona.com/docs/images) from `cursor_self_hosted/Dockerfile` and the checkout hook it copies. It stores no API keys:

```bash
build-cursor-self-hosted-image
```

The command prints JSON:

```json
{"image_name": "cursor-self-hosted-linux-1234abcd", "reused": false, "status": "ready"}
```

Copy the exact `image_name` into `IMAGE_NAME` in `.env`. The name above is only an example. If an image with that name was already built from the same inputs, Daytona returns it and the builder prints `"reused": true`.

Use `--name` only when you need a stable explicit name. The default name changes when any pinned recipe input changes. The builder also reads `IMAGE_NAME` from `.env` as an explicit name, so clear it before rebuilding after a recipe change, then copy the new name back. A name that another recipe already uses is a collision (exit code 4).

The image runs as the `daytona` user, as its Dockerfile sets. The spawn command gives each sandbox 1 core (2 vCPUs), 8 GiB memory, and 10 GiB disk when it creates it; edit `SANDBOX_RESOURCES` in `cursor_self_hosted/spawn.py` to change that.

## Start a controller

Load the environment and start one controller for the image:

```bash
set -a; . ./.env; set +a
agent worker controller \
  --spawn "$(pwd)/.venv/bin/spawn-cursor-self-hosted-worker" \
  --pool daytona-linux
```

Keep this foreground process running. Do not run `spawn-cursor-self-hosted-worker` directly during normal operation.

One controller configuration selects one image. Run a separate controller, environment, and Cursor pool for each image you serve.

## Submit one request

1. Open [Cursor Agents](https://cursor.com/agents).
2. Create an agent for an HTTPS GitHub repository.
3. Select the Daytona pool.
4. Submit the request while that pool's controller runs.

The minted GitHub token does not authenticate an SSH remote.

## Runtime flow

1. A user submits a request to a Cursor pool.
2. The controller claims the request and calls the installed spawn command.
3. The spawn command deletes any earlier sandbox for the same worker and creates a fresh sandbox from `IMAGE_NAME`.
4. The spawn command sets the request's repository as the workspace `origin` and starts `/usr/local/bin/agent` in the background.
5. Cursor mints a GitHub token for the run and runs the checkout hook, which fetches the requested ref into the workspace.
6. The controller computer starts a monitor, which checks the worker process through `/proc` in the sandbox.
7. The monitor deletes the sandbox after the worker exits.
8. If startup fails, the spawn command releases the claim, deletes the sandbox, and reports a redacted error.

If the monitor fails, the sandbox's [lifecycle policy](https://www.daytona.com/docs/lifecycle) provides a fallback: the monitor's checks count as activity, so without them the sandbox is deleted once it has been idle for `CURSOR_WORKER_IDLE_RELEASE_TIMEOUT` seconds (at least 60), and 24 hours after it started at the latest, the longest lifetime a sandbox can have.

## Code map

- `cursor_self_hosted/build_image.py` builds or reuses the worker image.
- `cursor_self_hosted/config.py` parses controller values and builds worker commands and labels.
- `cursor_self_hosted/spawn.py` creates the sandbox, launches the worker, and starts cleanup.
- `cursor_self_hosted/monitor.py` deletes the sandbox when its worker exits.

## Controller configuration

| Variable | Required | Purpose |
| --- | --- | --- |
| `DAYTONA_API_KEY` | Yes | Creates, finds, and deletes Daytona sandboxes. |
| `IMAGE_NAME` | Yes after the build | Selects the image from the builder output. |
| `CURSOR_API_KEY` | Yes | Authenticates the controller and worker. Use an Enterprise service-account key. |
| `CURSOR_WORKER_IDLE_RELEASE_TIMEOUT` | No | Keeps a completed worker available for follow-up work, and sets the sandbox's idle timeout fallback. Default: `900` seconds. |
| `MONITOR_POLL_SECONDS` | No | Sets the monitor interval. Default: `5` seconds. |
| `SANDBOX_CREATE_TIMEOUT_SECONDS` | No | Sets how long the spawn command waits for a sandbox to be created, deleted, or replaced. Default: `120` seconds. |
| `SANDBOX_LAUNCH_TIMEOUT_SECONDS` | No | Sets the worker launch timeout. Default: `60` seconds. |

## Security and network

No inbound port is required. The worker management address `0.0.0.0:8080` stays inside the sandbox.

| Runs from | Outbound HTTPS destination |
| --- | --- |
| Controller computer | `cursor.com`, `downloads.cursor.com`, the configured Python package index, `api.cursor.com`, and `https://api.daytona.com` |
| Daytona sandbox | `api2.cursor.sh` or `api2direct.cursor.sh` |
| Daytona sandbox | `cloud-agent-artifacts.s3.us-east-1.amazonaws.com` for optional artifact uploads |
| Daytona sandbox | The requested HTTPS Git host and task-specific package or tool hosts |

The controller computer holds both API keys. The sandbox receives the Cursor service-account key, but not the Daytona key.

Cursor requires the key in the worker process. Agent tools and repository code run as the same OS user. Untrusted code can inspect same-user process state and obtain the Cursor key.

Use a dedicated, least-privilege service account for each customer. Rotate the key after suspected exposure. Do not reuse sandboxes, service accounts, or Cursor keys across customers.

Cursor sends short-lived GitHub credentials to the claimed worker. This guide stores no GitHub token. Cursor receives file chunks for inference and uploaded artifacts. Review [Cursor's security and network model](https://cursor.com/docs/cloud-agent/security-network).

The checkout hook fetches with that short-lived token only. Nothing stores a long-lived credential in the sandbox.

## Validation

Run the deterministic checks:

```bash
.venv/bin/python -m pytest -q
.venv/bin/python tests/live_e2e.py --help
```

The live verifier spends real Daytona and Cursor credits. It creates an agent and sandbox, asks Cursor to write an exact marker, checks the worker process, stops that process, verifies monitor cleanup, and deletes the Cursor agent. In `team-pool` mode it also confirms that the requested repository is checked out in the workspace.

The default `machine` mode needs a personal Cursor user key. It uses Cursor My Machines so that any Cloud Agents account can verify the image:

```bash
set -a; . ./.env; set +a
export CURSOR_API_KEY=replace-with-your-personal-cursor-api-key
.venv/bin/python tests/live_e2e.py --image "$IMAGE_NAME"
```

Personal My Machines proves real Cursor execution in the selected image. It does not prove the Enterprise pool claim path.

Use an Enterprise service-account key (reload `.env` to restore its `CURSOR_API_KEY`) to test the complete controller and claim path. Pass a repository that the team's Cursor GitHub App can access:

```bash
.venv/bin/python tests/live_e2e.py \
  --image "$IMAGE_NAME" \
  --cursor-mode team-pool \
  --repo-url https://github.com/your-org/your-repo
```

## Troubleshooting

- **`agent` is not found or has the wrong version.** Export `PATH` again. Select the lab channel and run `agent update`. Use `2026.09.02-e3e9343` on the controller and in the image.
- **The controller rejects the Cursor key.** Confirm `CURSOR_API_KEY` is an Enterprise service-account key. Load `.env` again.
- **The spawn command reports missing claim values.** Start it through `agent worker controller`. Do not set claim values by hand.
- **The request stays queued.** Confirm the controller and request use the same pool. Confirm **Allow Self-Hosted Agents** is enabled.
- **Daytona cannot find the image.** Confirm `IMAGE_NAME` matches the builder output and the API key belongs to the project that built it.
- **The workspace is empty after a run.** Inspect `/tmp/cursor-self-hosted/checkout.log` in the sandbox. Confirm GitHub token minting is enabled for the team and the Cursor GitHub App can access the repository.
- **A sandbox remains after worker exit.** Confirm the controller computer retained Daytona access. Delete the sandbox only when no worker uses it.
- **A failed startup leaves a claimed request.** Use the [release-claim endpoint](https://cursor.com/docs/cloud-agent/api/endpoints#release-a-claim). Release only the failed request ID.
