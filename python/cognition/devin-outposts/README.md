# Devin Outposts on Daytona

Run Devin Outposts sessions on Daytona Linux sandboxes. A user runs the orchestrator on a machine they control. The orchestrator watches a Devin Outposts queue, claims sessions for one outpost, creates or resumes a Daytona sandbox for each session, launches the pinned `devin-remote` binary inside that sandbox, then releases and stops or deletes the sandbox when the session sleeps or ends.

The reference uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona==2.18.0`). The Daytona v2 SDK does not create Windows sandboxes yet, so this version serves Linux outposts only; it leaves Windows sessions in the queue unclaimed. For Windows outposts, or to keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/dd144d002f922a4941e3d25541d4abff64f9ced9/python/cognition/devin-outposts).

## Prerequisites

- Devin Enterprise with Outposts enabled.
- A Daytona account and an API key from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys) that can build images and manage sandboxes.
- Python 3.12 on the machine that runs the orchestrator.
- A Devin organization administrator who can manage enterprise settings and service users.
- A Linux outpost. Run one orchestrator process per outpost.

Install the package. It pins `daytona==2.18.0` and uses the Daytona v2 API:

```bash
git clone https://github.com/daytona/guides.git
cd guides/python/cognition/devin-outposts

python3.12 -m venv .venv
. .venv/bin/activate
pip install -e .
cp .env.example .env
```

`outposts-connect` fills in the Devin settings. Add your Daytona API key and
image name to `.env` before running commands that call Daytona.

## Connect Devin

Run the connection command on the same machine as your browser:

```bash
outposts-connect --platform linux
```

The command opens Devin's connection page. A Devin organization administrator
confirms the outpost name and platform and clicks **Connect**. Devin redirects the
browser to a temporary listener on `http://localhost:8765/callback`; the command
exchanges that one-time code directly with Devin and writes
`DEVIN_OUTPOSTS_TOKEN`, `DEVIN_API_URL`, and `OUTPOST_ID` to this project's `.env`.
The listener then exits. The machine token does not pass through the browser,
and nothing is written to a global environment store.

To serve several outposts, run one orchestrator per outpost, each from its own
checkout with its own `.env`.

The command and browser must run on the same machine because the callback uses
`localhost`. For a headless or remote orchestrator host, run the connection on a
workstation and transfer `.env` securely, or use manual setup. See Cognition's
[Outposts partner integration documentation](https://docs.devin.ai/cloud/outposts/partners)
for the authorization flow.

## Token scopes

| Token | Scope | Used for |
|---|---|---|
| `DEVIN_OUTPOSTS_TOKEN` | Outposts write (`account.outposts.write`) | Created with a service user by `outposts-connect`, or supplied during manual setup; used for queue list, watch, claim, and release. Sandboxes never receive this token; each remote gets its claim's connect token. |
| `DAYTONA_API_KEY` | Daytona API access | Image builds and sandbox lifecycle calls. |
| `GIT_TOKEN` | Repo-read access, only if `REPOS` needs it | Optional repo pre-clone step. |

The orchestrator lists and watches the queue, which the **Outposts read**
permission (`account.outposts.read`) allows, and it claims and releases
sessions, which needs **Outposts write** (`account.outposts.write`). Outposts
write implies read, so the token's service-user role needs Outposts write.
Cognition has deprecated the older `account.outposts.machine` and
`account.outposts.orchestrator` scopes: roles that already have them keep
working, because both imply the write scope, but new roles should use Outposts
write. See Cognition's [Outposts authentication reference](https://docs.devin.ai/cloud/outposts/reference#authentication).

For `outposts-connect`, Devin chooses the service user's role. Cognition's
partner documentation says only that Devin creates "a service user scoped to run
the outpost worker"; it does not name the permission. Earlier versions of this
guide listed `account.outposts.machine` for this token.

`DEVIN_OUTPOSTS_TOKEN` is intentionally named after Devin's Outposts
machine-serving contract. Do not treat it as interchangeable with a generic
`DEVIN_API_TOKEN` from unrelated Devin API scripts.

## What the sandbox holds

- The remote's environment, which the agent's shell inherits, contains the
  claim's connect token, `DEVIN_OUTPOST_CONNECT_TOKEN`. The orchestrator passes
  it in the `sandbox.exec()` environment, not in the command string, so it does
  not appear in the command Daytona records for the process.
- The remote stores its credentials in `DEVIN_REMOTE_STATE_DIR`
  (`/home/daytona/.devin/remote/sessions/<session>`). Sandboxes are persistent,
  so this directory stays on disk while the sandbox is stopped and is still
  there when the session resumes. It goes away when the sandbox is deleted.
- Each claim, including the one made when a session resumes, returns a connect
  token, and the orchestrator starts the remote with that claim's token.
- `DEVIN_OUTPOSTS_TOKEN` and `DAYTONA_API_KEY` never enter the sandbox.
- `GIT_TOKEN`, used for the optional `REPOS` pre-clone, is not saved in the
  sandbox after `sandbox.git.clone()`.

Cognition does not document the connect token's scope or lifetime.

## Manual outpost setup

If the connection flow is unavailable, install the Devin CLI and create one
outpost with an outpost-create token. Its service-user role also needs
**Outposts write**, which covers creating and deleting outposts, so it can be
the same key you later set as `DEVIN_OUTPOSTS_TOKEN`:

| Token | Scope | Used for |
|---|---|---|
| Devin outpost-create token | Outposts write (`account.outposts.write`) | One-time outpost creation with `devin worker outpost create`. Remove it from your shell after the outpost exists. |

```bash
export DEVIN_API_URL="https://api.devin.ai"
export DEVIN_OUTPOST_CREATE_TOKEN="replace-with-outpost-create-token"

devin worker outpost create daytona-linux \
  --platform linux \
  --description "Daytona Linux sandboxes for Devin Outposts" \
  --api-url "$DEVIN_API_URL" \
  --token "$DEVIN_OUTPOST_CREATE_TOKEN"
```

Do not add `/opbeta` to `DEVIN_API_URL`; the queue client appends that path.
Copy the returned outpost ID into `OUTPOST_ID` in `.env`, and set
`DEVIN_OUTPOSTS_TOKEN` to a service-user key whose role has Outposts write
(`account.outposts.write`).

## Build the Linux image

The image builder builds a Daytona [image](https://www.daytona.com/docs/images) from `devin_outposts/Dockerfile.default`. It adds the GitHub CLI and the directories the Devin remote expects on top of Daytona's standard sandbox image, and prints the Dockerfile hash prefix plus the image name. If `IMAGE_NAME` is set before the build, the builder uses that value. Otherwise it derives `devin-outposts-default-{sha8}` from `devin_outposts/Dockerfile.default`. If an image with that name and the same Dockerfile already exists, Daytona returns it and the builder reuses it; a name taken by a different Dockerfile is a collision (exit code 4).

The image runs as the `daytona` user (home `/home/daytona`), as its Dockerfile sets. The orchestrator gives each sandbox 1 core (2 vCPUs), 8 GiB memory, and 10 GiB disk when it creates it, and each concurrently served session runs one sandbox. If sandbox creation fails with a quota error, check your organization's [Daytona limits](https://www.daytona.com/docs/limits) and lower `MAX_CONCURRENT_SESSIONS` or the `SANDBOX_*` sizes in `devin_outposts/orchestrator.py` to fit.

```bash
set -a
. ./.env
set +a

build-devin-outposts-image
```

If you have not installed the package, run this instead:

```bash
python -m devin_outposts.build_linux_image
```

Copy the printed image name into `IMAGE_NAME` in `.env` before starting the orchestrator.

## Run the orchestrator

After `.env` has `DEVIN_OUTPOSTS_TOKEN`, `DEVIN_API_URL`, `DAYTONA_API_KEY`, `OUTPOST_ID`, and `IMAGE_NAME`, start the orchestrator:

```bash
set -a
. ./.env
set +a

devin-outposts-orchestrator
```

If you have not installed the package, run this instead:

```bash
python -m devin_outposts.orchestrator
```

Create Devin sessions from the Devin UI or Slack and select the outpost you created. The orchestrator will claim matching sessions from that outpost.

## Code map

- `devin_outposts.config` — defines the environment contract for orchestration.
- `devin_outposts.connect` — authorizes an outpost through Devin and writes its machine credentials to `.env`.
- `devin_outposts.queue` — provides the thin typed client for the early-access queue API.
- `devin_outposts.queue_shapes` — normalizes drifting beta queue payload shapes.
- `devin_outposts.sandbox` — identifies and inspects sandboxes across restarts.
- `devin_outposts.worker` — starts, reattaches to, and polls the remote; refuses platforms other than Linux.
- `devin_outposts.worker_linux` — launches the pinned, verified Linux remote.
- `devin_outposts.orchestrator` — reconciles queue state with sandbox and worker lifecycle.
- `devin_outposts.build_linux_image` — builds the hash-named Linux image.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the component and lifecycle design.

## Configuration

| Variable | Required | Notes |
|---|---:|---|
| `DEVIN_OUTPOSTS_TOKEN` | Yes | Service-user key whose role has Outposts write (`account.outposts.write`), or a deprecated scope that implies it, written by `outposts-connect` or supplied during manual setup. The orchestrator sends it as a bearer token to the queue API. Sandboxes never receive it; each remote gets only its claim's connect token. |
| `DEVIN_API_URL` | Yes | Devin API base without `/opbeta`. Default public base is `https://api.devin.ai`. |
| `DAYTONA_API_KEY` | Yes | Used by the Daytona SDK for image builds and sandbox lifecycle operations. |
| `OUTPOST_ID` | Yes | The outpost ID written by `outposts-connect` or returned by manual outpost creation. Run one orchestrator process per outpost. |
| `IMAGE_NAME` | Yes for the orchestrator | Daytona image used to create serving sandboxes. `build-devin-outposts-image` can derive this when the variable is blank, but the orchestrator needs the actual image name in `.env`. |
| `MAX_CONCURRENT_SESSIONS` | No | Default `5`. The orchestrator does not claim more sessions than this at once. |
| `ACCEPTOR_ID` | No | Leave blank for a generated ID that persists in `STATE_DIR`. Set it only when you need a stable, unique name for this orchestrator instance. Do not share one acceptor ID across instances. |
| `STATE_DIR` | No | Stores the watch cursor and generated acceptor ID. Default is `~/.devin-outposts-orchestrator`. |
| `WORKDIR` | No | Linux sandbox working directory for repo clones and the remote launch. Default is `/home/daytona/workspace`. |
| `REPOS` | No | Comma-separated clone URLs for optional pre-clone into `WORKDIR`. See repo handling below. |
| `GIT_USERNAME` | No | Optional username for private repos cloned from `REPOS`. |
| `GIT_TOKEN` | No | Optional token for private repos cloned from `REPOS`. Keep it local. |
| `DEVIN_CHROME_PATH` | No | Browser path inside Linux sandboxes. Default is `/usr/bin/chromium`. |

## Lifecycle and state machine

| Queue state | Orchestrator action |
|---|---|
| `phase=pending`, `session_status=pending` or `running` | Claim with this `ACCEPTOR_ID`, create or start the Daytona sandbox, clone `REPOS` when configured, then launch the pinned `devin-remote`. Entries for a Windows outpost are left unclaimed. |
| `phase=claimed`, `acceptor_id` matches this orchestrator | Re-attach on startup. If the sandbox or worker is gone, release the claim and stop or delete according to the latest queue status. |
| `session_status=suspended` | Release the claim and stop the sandbox. Daytona keeps the filesystem so the same session can resume later. |
| `session_status=terminated` | Release any held claim and delete the sandbox. |
| Queue entry missing or delete event | Treat as suspended: suspended sessions leave the queue entirely, so release any held claim and stop the sandbox while keeping its disk. |
| Claim conflict `409` | Another acceptor won the compare-and-set claim. The orchestrator leaves the session alone. |

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) covers the runtime flow behind this table: the watch loop, the serve sequence, reattach after restart, and the janitor.

## Sandbox names and labels

Serving sandboxes use this shape:

- Name: `devin-{session_id}-{hash}` after stripping unsafe characters from the queue session id. Daytona also stores it as the sandbox's `name` label.
- Label: `devin.session_id={session_id}`
- Label: `devin.outpost_id={outpost_id}`
- Persistent: a stop keeps the sandbox's disk, so a resumed session gets its files back.
- Lifecycle policy: no idle timeout (it also opts out of any project idle default); the orchestrator decides when to stop or delete. As a safety net, the sandbox is stopped (keeping its disk) 24 hours after each start, the longest a [lifecycle](https://www.daytona.com/docs/lifecycle) timeout can be, even if the orchestrator is down.

The name lets operators find the sandbox for a Devin session in the Daytona dashboard, and the orchestrator finds it again with `find_by_name`. The name is also the create's idempotency key, so a create that races a sandbox not yet visible in search returns that sandbox instead of a second one. The labels let the janitor filter only sandboxes created by this reference implementation for the configured outpost.

## Repo handling

Use `REPOS` when the worker needs repository state before the remote launches.

```bash
REPOS=https://github.com/example/private-app.git,https://github.com/example/shared-lib.git
GIT_USERNAME=replace-with-git-username
GIT_TOKEN=replace-with-git-token
```

When `REPOS` is configured, the orchestrator creates `WORKDIR` and clones those URLs with `sandbox.git.clone()` before starting the worker. Treat `GIT_TOKEN` like any other secret. Keep it in local environment only.

## Validation checklist

Run this before relying on the orchestrator in your own environment:

1. Build the image from `devin_outposts/Dockerfile.default`.
2. Create a fresh sandbox from that image and verify `gh --version` works inside it.
3. Create a Devin session on the outpost.
4. Confirm the orchestrator claims it, creates a sandbox, starts the worker, and completes a smoke prompt that writes `/tmp/outposts-refimpl-smoke.txt`.
5. Let the session sleep, then message it again. Confirm the same sandbox starts and the smoke file still exists.
6. Terminate the session. Confirm the orchestrator deletes the sandbox.
7. Stop the orchestrator during an active session, start it again, and confirm it re-attaches to entries claimed by its `ACCEPTOR_ID`.

## Caveats

- Outposts APIs are in early access. Keep the queue client thin and expect endpoint shapes to change.
- The current Devin session-create API may not expose outpost selection. If so, create sessions from the Devin UI or Slack and select the outpost there.
- Windows outposts are not served: the Daytona v2 SDK does not create Windows sandboxes yet, so Windows entries, including ones an earlier version of this orchestrator claimed, are left untouched. Use the [previous version of this example](https://github.com/daytona/guides/tree/dd144d002f922a4941e3d25541d4abff64f9ced9/python/cognition/devin-outposts) for them.

## Secret handling

- Keep real values in `.env`, shell environment, or your local secret manager only.
- Keep `.env.example` placeholders fake.
- Do not paste tokens into session prompts, logs, docs, generated artifacts, or issue comments.
- Pass secrets into subprocesses through environment variables.
