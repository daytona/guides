# Gemini Managed Agents on Daytona

Reference implementation for running [Gemini Managed Agents](https://aistudio.google.com/docs/antigravity-agent) with a self-hosted environment backed by Daytona sandboxes. Gemini runs the agent; every shell command and file edit the agent makes runs in a Daytona sandbox you own. See the [full guide](https://www.daytona.io/docs/en/guides/gemini/gemini-managed-agents) for the architecture story; this README covers how to run the reference.

The reference uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona==2.18.0`). To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/463bdb5c56ddb3a3b03fb7c0b2e9834f40acfc97/python/gemini/gemini-managed-agents) with its `gemini-api` CLI pin raised to v0.8.0 (see below).

## How it works

A self-hosted environment hands the agent's tool calls to a worker you run: the environment runtime in the [`gemini-api` CLI](https://github.com/google-gemini/gemini-api-cli), which executes `execute_bash` and the file tools (`view_file`, `write_to_file`, `list_dir`, ...) in `/workspace` and streams the results back. This reference runs that worker in Daytona sandboxes, in one of two modes:

- **A sandbox per interaction** (`gemini-api environments poll` and `provision_sandbox.py`), the recommended mode: the poller runs on your host with the environment key. For each interaction, `provision_sandbox.py` creates a fresh sandbox that runs `gemini-api environments serve` with only that interaction's lease token, and deletes the sandbox when the interaction ends.
- **One worker sandbox** (`worker.py`), for a single user's development loop: a long-lived sandbox runs `gemini-api environments connect`, leases the environment's interactions, and runs all of them. The sandbox holds the environment key, and files stay in it between interactions.

Your application creates interactions with your Gemini API key (`run_agent.py`). That key never enters a sandbox. [What the sandbox holds](#what-the-sandbox-holds) lists what the agent's commands can reach in each mode.

## Prerequisites

- A Gemini API key from a project with access to Gemini Managed Agents self-hosted environments.
- A Daytona account and API key from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).
- Python 3.12.
- macOS or Linux. The commands below use a POSIX shell; on Windows, run them in WSL.
- For the per-interaction mode, the `gemini-api` CLI on the host that runs the poller, at the same version as the worker image. The install script's `GEMINI_VERSION` pins the binary it downloads:

  ```
  curl -fsSL https://raw.githubusercontent.com/google-gemini/gemini-api-cli/main/scripts/install.sh | GEMINI_VERSION=v0.8.0 bash
  ```

  With v0.4.6, which earlier versions of this guide pinned, a worker claims an interaction's lease and then never runs its tools, so the interaction stalls.

## Setup

```
git clone https://github.com/daytona/guides.git
cd guides/python/gemini/gemini-managed-agents

python3.12 -m venv .venv
.venv/bin/pip install -e .

cp .env.example .env
# Then set GEMINI_API_KEY and DAYTONA_API_KEY.
```

## Create a self-hosted environment

```
.venv/bin/python create_environment.py
```

Creates an environment with `{"mode": "self_hosted"}` and prints the two lines to add to `.env`:

```
GEMINI_ENVIRONMENT_ID=<environment-id>
GEMINI_ENVIRONMENT_KEY=<environment-key>
```

The API returns the environment key only once. Use the environment id exactly as printed: a bare id, not `environments/<id>`. The script makes the same request as:

```bash
curl -X POST "https://generativelanguage.googleapis.com/v1beta/environments" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"mode": "self_hosted"}'
```

`--image NAME` stores `{"daytona": {"image": NAME}}` as the environment's `custom_config`, for the per-interaction mode: the Gemini API passes `custom_config` through to `provision_sandbox.py` unchanged, which then creates this environment's sandboxes from the Daytona image `NAME` instead of the default image. For `worker.py`, set `IMAGE_NAME` instead. Environments created with the earlier `--snapshot` option (`custom_config.daytona.snapshot`) use the default image; create them again with `--image` to keep a custom image:

```
.venv/bin/python create_environment.py --image my-data-science-image
```

## Build the worker image

```
.venv/bin/python build_image.py
```

Builds a Daytona [image](https://www.daytona.com/docs/images) from `Dockerfile` (Python 3.12, git, ripgrep, jq, and the `gemini-api` CLI pinned to v0.8.0 and checksum-verified) and names it `gemini-managed-agents-{sha8}` after the Dockerfile's SHA-256. If an image with that name and the same Dockerfile already exists, Daytona returns it and the script skips the build. It exits with an error if the build fails.

Sandboxes run as `root` with 1 core (2 vCPUs), 4 GiB memory, and 10 GiB disk. To change that, edit `RESOURCES` in `sandbox_lib.py`; the sizes apply when a sandbox is created, so the image does not need a rebuild.

To give the agent more tools, add them to `Dockerfile` and rerun the script.

## Run a worker

### One worker sandbox

```
.venv/bin/python worker.py
```

Creates a sandbox from the image, starts `gemini-api environments connect --root-dir /workspace --workdir /workspace` in it as a background process with `GEMINI_ENVIRONMENT_KEY` in that process's environment, and prints the worker's log:

```
sandbox <sandbox-id> is up; connecting a worker to environment <environment-id>
2026/12/22 14:03:37 Worker worker-10.255.0.2-416 polling (maxConcurrent=4)
2026/12/22 14:03:56 [v1_...] Claimed interaction lease (env=<environment-id>)
2026/12/22 14:03:57 [v1_...] Executing function execute_bash
2026/12/22 14:04:05 [v1_...] Executing function write_to_file
2026/12/22 14:04:12 [v1_...] Completed interaction session
```

Ctrl-C stops the worker and deletes the sandbox. The sandbox's [lifecycle policy](https://www.daytona.com/docs/lifecycle) also deletes it after 15 minutes without activity and after 24 hours at the latest. Reading the worker log counts as activity, so the sandbox stays up while the script runs and is deleted if the script dies. 24 hours is the longest lifetime a sandbox can have; run `worker.py` again for a fresh worker.

Files stay in the sandbox across interactions while the worker runs, which suits a single user or a development loop.

### A sandbox per interaction

Run the poller from this directory:

```
export $(grep '^GEMINI_ENVIRONMENT_KEY=' .env)
gemini-api environments poll --provision-cmd ".venv/bin/python provision_sandbox.py"
```

For each interaction it leases, the poller runs `provision_sandbox.py` with a JSON payload on stdin:

```json
{
  "schema_version": "v1",
  "interaction_id": "v1_...",
  "environment_id": "<environment-id>",
  "lease_token": "...",
  "server_url": "https://generativelanguage.googleapis.com",
  "environment_config": {
    "custom_config": {
      "daytona": { "image": "gemini-managed-agents-<sha8>" }
    }
  }
}
```

The script creates a sandbox, starts `gemini-api environments serve --interaction-id ... --lease-token ...` in it as a background process, and exits once the worker has attached. A detached copy of the script then waits for the worker to finish and deletes the sandbox.

```
2026/12/22 14:04:39 PollerController started (maxInteractions=10)
2026/12/22 14:04:48 [v1_...] Claimed interaction lease (env=<environment-id>)
2026/12/22 14:04:53 [v1_...] Dispatched interaction lease for environment <environment-id>
```

The poller discards the provisioner's stdout and only shows its stderr when provisioning fails, so each interaction gets a log file under `logs/`, including the worker's log from inside the sandbox:

```
2026-12-22T14:04:49Z created sandbox <sandbox-id> from default image gemini-managed-agents-<sha8>
2026-12-22T14:04:52Z worker attached in sandbox <sandbox-id>; handed off
2026-12-22T14:04:53Z worker exited with code 0; worker log:
2026/12/22 14:04:49 [v1_...] Attached interaction session
2026/12/22 14:04:49 [v1_...] Executing function execute_bash
2026/12/22 14:04:51 [v1_...] Executing function write_to_file
2026/12/22 14:04:52 [v1_...] Completed interaction session

2026-12-22T14:04:53Z deleted sandbox <sandbox-id>
```

Each sandbox's lifecycle policy deletes it after 15 minutes without activity, which only happens if the watcher is gone, and after 2 hours at the latest. The poller kills the provisioner after `--provision-timeout` (2 minutes by default), so `provision_sandbox.py` gives sandbox creation up to 60 seconds and the attach wait up to 45 seconds. A create that fails with a dropped connection or a server error is retried with the same idempotency key, so a retry never makes a second sandbox. If the worker fails to attach, for example because the lease token is no longer valid, `provision_sandbox.py` deletes the sandbox and exits non-zero, which the poller reports as a failed dispatch.

## Run an interaction

With a worker running in either mode:

```
.venv/bin/python run_agent.py "Create hello.txt and run uname -a in bash."
```

`run_agent.py` creates a streaming interaction with `google-genai`, with `environment` set to `GEMINI_ENVIRONMENT_ID`. It prints the agent's tool calls and their results to stderr and the agent's reply to stdout:

````
interaction v1_...
→ execute_bash {"Cwd":"","command":"pwd; uname -a; ls -la; find .agents/skills ~/.agents/skills /.agents/skills /usr/share/agent/skills -mindepth 2 -maxdepth 2 -name SKILL.md 2>/dev/null; ..."}
← execute_bash (ok)
→ write_to_file {"CodeContent":"Hello!\n","Description":"Create hello.txt in the workspace directory","Overwrite":true,"TargetFile":"/workspace/hello.txt"}
← write_to_file (ok)
Created [hello.txt](file:///workspace/hello.txt) in `/workspace`.

Output of `uname -a`:
```text
Linux 10.255.0.2 6.18.57 #1 SMP PREEMPT_DYNAMIC @1796138875 x86_64 GNU/Linux
```
interaction completed
````

The `uname -a` output shows the sandbox's own kernel, not your machine's, because the command ran in your sandbox.

After a tool call that runs for a while, the interaction's event stream can stop delivering events while the interaction goes on and finishes; in our runs, tool calls of 45 seconds or longer triggered it and calls of 20 seconds or shorter did not. The server keeps the connection open with keep-alive comments, which the SDK does not pass on, so a plain `for event in stream` loop waits forever. Whenever the stream has been quiet for 30 seconds, `run_agent.py` checks the interaction's status; while a tool call runs, that request can wait a minute and answer 504, and the script checks again later. Once the interaction has ended, it reads the interaction's events again with `interactions.get(id, stream=True)` and prints the steps it has not printed yet:

```
interaction v1_...
→ execute_bash {"Cwd":"","command":"sleep 110 && echo done"}
(the event stream stopped early; reading the interaction's events again)
← execute_bash (ok)
done
interaction completed
```

A single `execute_bash` call runs for at most 2 minutes, the `gemini-api` CLI's default `--command-timeout`; a longer command fails with `command timed out after 2m0s`.

`run_agent.py` uses `antigravity-preview-09-2026`; set `GEMINI_AGENT` to run another agent. The `gemini-api` CLI works as a client too:

```
export $(grep -E '^GEMINI_(API_KEY|ENVIRONMENT_ID)=' .env)
gemini-api agent run "Create hello.txt and run uname -a in bash." \
  --agent antigravity-preview-09-2026 \
  --body "{\"environment\": \"$GEMINI_ENVIRONMENT_ID\"}"
```

## Files

- `Dockerfile`: worker image, Python 3.12 slim plus the pinned `gemini-api` CLI.
- `build_image.py`: builds the worker image from `Dockerfile`.
- `create_environment.py`: creates a self-hosted environment and prints its id and key.
- `worker.py`: one long-lived worker sandbox running `gemini-api environments connect`.
- `provision_sandbox.py`: the `--provision-cmd` for `gemini-api environments poll`; one sandbox per interaction running `gemini-api environments serve`.
- `run_agent.py`: the application side; creates an interaction and streams it, reading its events again if the stream stops early.
- `sandbox_lib.py`: image naming, sandbox sizing and creation, and the helpers that start and read the in-sandbox worker.

## Configuration

`.env.example` is the source of truth for environment variables.

- `GEMINI_API_KEY`: used by `create_environment.py` and `run_agent.py`. Never sent to a sandbox.
- `GEMINI_ENVIRONMENT_ID`, `GEMINI_ENVIRONMENT_KEY`: printed by `create_environment.py`. `worker.py` passes the key to the worker process in its sandbox; `gemini-api environments poll` reads it from its own environment.
- `DAYTONA_API_KEY`: used by `build_image.py`, `worker.py`, and `provision_sandbox.py`.
- `GEMINI_AGENT` (optional): the agent `run_agent.py` runs. Defaults to `antigravity-preview-09-2026`.
- `IMAGE_NAME` (optional): use this Daytona image instead of the Dockerfile-hash name.

## What the sandbox holds

Neither mode passes `GEMINI_API_KEY` or `DAYTONA_API_KEY` to a sandbox. The worker's Gemini credential depends on the mode:

- **A sandbox per interaction:** the environment key stays with the poller on your host. The sandbox gets only the lease token of the interaction it serves, which `provision_sandbox.py` passes to `gemini-api environments serve` as `--lease-token`; `gemini-api` v0.8.0 takes the token only as a command-line argument. A lease lasts 15 seconds, and the worker renews it every 5 seconds over its interaction stream.
- **One worker sandbox:** `worker.py` puts `GEMINI_ENVIRONMENT_KEY` in the worker process's environment.

The CLI removes credential variables from the environment of the agent's commands, but those commands run as `root` like the worker, so they can read the worker's command line and process environment under `/proc`, and with them the lease token or the environment key. Daytona also keeps the worker's command, lease token included, in the sandbox's process record (`sandbox.process.list()`) and in files under `/tmp/rlp-daemon/` inside the sandbox until the sandbox is deleted.

What each credential could do when we called the Gemini API with it:

| Request | Lease token | Environment key |
|---|---|---|
| Attach to its own interaction's tool stream, while the interaction runs | Accepted (this is how the worker connects) | Rejected: the stream requires a lease token |
| Attach to another interaction's tool stream, also running | Rejected | Rejected |
| Attach to its own interaction's tool stream, 2 and 4 minutes after the interaction completed | Rejected | — |
| Lease pending interactions and renew leases (`environments:leaseInteractions`) | Rejected (401) | Accepted: any pending interaction in the environment, whoever created it |
| Read interactions, environments, or models; create interactions | Rejected (403) | Rejected (403) |

The lease token stayed valid for the whole of each interaction, up to 14 minutes in our runs; we saw no expiry while an interaction was running. With the environment key, code in a one-worker sandbox can take over interactions that have not started yet and receive their tool calls, which is why the per-interaction mode is the recommended one whenever more than one user, or untrusted input, can create interactions.

## Security notes

- `--root-dir /workspace` confines the file tools. `execute_bash` runs model-generated commands with no such confinement, which is why the worker runs in a sandbox rather than on your host.
- The agent's commands can read the worker's credential in both modes; see [What the sandbox holds](#what-the-sandbox-holds).
- Daytona [Secrets](https://www.daytona.com/docs/secrets) keep API keys out of a sandbox, but this guide does not use them for the environment key or the lease token: the worker leases interactions over HTTPS, runs its interaction stream over WSS, and sends the lease token in request bodies and command-line arguments, and the guide has not been verified with Secret placeholders for that protocol.
- In production, run the poller and your application as separate processes with separate credentials: the poller needs `GEMINI_ENVIRONMENT_KEY` and `DAYTONA_API_KEY`, the application only `GEMINI_API_KEY`. The single `.env` here is for local-machine simplicity.

## See also

- [Full Gemini Managed Agents on Daytona guide](https://www.daytona.io/docs/en/guides/gemini/gemini-managed-agents)
- [Gemini Managed Agents environments](https://aistudio.google.com/docs/agent-environment)
- [`gemini-api` self-hosted environment docs](https://github.com/google-gemini/gemini-api-cli/tree/main/docs/self-hosted)
- [Daytona documentation](https://www.daytona.com/docs)
