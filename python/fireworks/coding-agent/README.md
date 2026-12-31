# Fireworks Coding Agent Example (Fireworks AI + Daytona)

## Overview

This example demonstrates how to run a coding agent powered by [Fireworks AI](https://fireworks.ai) open models (Kimi, DeepSeek, Qwen, GLM, ...) inside a [Daytona](https://www.daytona.com) sandbox, with the Fireworks API key handled as a **BYOK (bring your own key) secret** that never enters the sandbox in plaintext.

The agent receives a small coding task (`tests.py`), iterates with `write_file` / `run_bash` tools until the tests pass, and exports its full trajectory in the OpenAI messages format — directly usable as a **Fireworks supervised fine-tuning dataset**.

## Features

- **BYOK via Daytona secrets:** The Fireworks key is stored as a project secret that may only be sent to `api.fireworks.ai`. The sandbox only ever holds an opaque placeholder; Daytona's outbound proxy substitutes the real key at request time, and responses carry the placeholder in place of the key, so sandbox code never reads it
- **Open-model inference:** The agent calls Fireworks' OpenAI-compatible serverless API from inside the sandbox — no code changes versus any other OpenAI-compatible provider
- **Safe code execution:** Everything the model writes and runs executes in an isolated Daytona sandbox, not on your machine
- **Verifiable outcome:** The task is graded by `python tests.py` — the same pass/fail signal a verifier produces in reinforcement learning
- **Fine-tuning data export:** The full multi-turn trajectory (system/user/assistant/tool messages, including `tool_calls`) is saved as `trajectory.jsonl`, ready for `firectl dataset create`

## Requirements

- **Python:** Version 3.10 or higher

> [!TIP]
> It's recommended to use a virtual environment (`venv` or `poetry`) to isolate project dependencies.

## Environment Variables

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys). The key needs `write:sandboxes` and `read:secrets` to create the sandbox with the secret attached, and `write:secrets` to create or update the secret (see [BYOK secret](#1-byok-secret-host-side-mainpy)). Keys created before Secrets were available lack the secret permissions and get a `403`; create a new key if needed
- `FIREWORKS_API_KEY`: Required. Get it from the [Fireworks Dashboard](https://app.fireworks.ai). Used once on the host to create or update the Daytona secret — it is never sent to the sandbox
- `FIREWORKS_MODEL` (optional): Any serverless model from the [Fireworks model library](https://fireworks.ai/models). Defaults to `accounts/fireworks/models/kimi-k3`

See the `.env.example` file for the exact structure. Copy `.env.example` to `.env` and fill in your API keys before running.

## Getting Started

1. Create and activate a virtual environment:

   ```bash
   python -m venv venv
   source venv/bin/activate  # macOS/Linux; Windows PowerShell: .\venv\Scripts\Activate.ps1
   ```

2. Install dependencies:

   ```bash
   pip install -e .
   ```

3. Copy `.env.example` to `.env` and add your API keys.

4. Run the example:

   ```bash
   python main.py
   ```

## How It Works

### 1. BYOK secret (host side, `main.py`)

The host stores your Fireworks key as a Daytona secret named `fireworks-api-key`, which may only be sent to `api.fireworks.ai`. `secrets.set` creates the secret, or updates its value if it already exists:

```python
daytona.v2.secrets.set(
    SECRET_NAME,
    value,
    allowed_domains=FIREWORKS_HOSTS,
    description="Fireworks AI API key (BYOK), substituted only for api.fireworks.ai",
)
```

Secrets are project-scoped, and setting one needs the `write:secrets` permission. If your Daytona API key lacks it, the script skips this step and assumes you created the secret in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) (name `fireworks-api-key`, allowed domain exactly `api.fireworks.ai`). Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project.

When the sandbox is created, the secret is attached under the environment variable name the agent reads, `FIREWORKS_API_KEY`. The variable holds an opaque placeholder (`dtns_...`), not the key. The sandbox deletes itself after 30 minutes, even if the script is killed, and has no idle timeout, not even a project default, so a slow model call cannot delete it sooner:

```python
from daytona.v2 import DISABLED

sandbox = daytona.v2.create(
    secrets=[{"name": SECRET_NAME, "env": "FIREWORKS_API_KEY"}],
    lifecycle_policy={
        "timeout_seconds": SANDBOX_TIMEOUT_SECONDS,
        "on_timeout": "delete",
        "idle_expiry_seconds": DISABLED,
    },
)
```

The script proves both halves of the model:

- `printenv FIREWORKS_API_KEY` inside the sandbox prints the placeholder
- an authenticated `curl` to `https://api.fireworks.ai/inference/v1/models` returns `200`, proving the proxy substituted the real key (Fireworks would reject the placeholder with a `401`)

```
✓ Value inside the sandbox: dtns_... (opaque placeholder)
✓ Fireworks auth check from sandbox: HTTP 200
```

Because substitution only happens for `api.fireworks.ai`, agent code cannot leak the key to any other host — a request anywhere else carries the harmless placeholder. See the [Secrets documentation](https://www.daytona.com/docs/secrets#substitution-scope) for details.

### 2. Agent loop (sandbox side, `agent.py`)

The sandbox runs the default Daytona image, which has Python 3.12 and pip. The host installs the OpenAI client there, uploads `tests.py` and `agent.py` into a `task` directory in the sandbox user's home (`/root/task`), and runs the agent. The agent runs entirely inside the sandbox and talks to Fireworks through the standard OpenAI client:

```python
client = OpenAI(
    base_url="https://api.fireworks.ai/inference/v1",
    api_key=os.environ["FIREWORKS_API_KEY"],  # the placeholder
)
```

It exposes two tools to the model — `write_file` and `run_bash` — and loops until the model stops calling tools or hits the turn limit. The task: implement `solution.py` so that `python tests.py` passes.

### 3. Verification and trajectory export

After the loop, the agent reruns `tests.py` as the final verdict and writes the complete message history to `trajectory.jsonl`:

```json
{"messages": [{"role": "system", "content": "..."}, {"role": "user", "content": "Make `python tests.py` pass."}, {"role": "assistant", "tool_calls": [{"id": "...", "type": "function", "function": {"name": "run_bash", "arguments": "{\"command\": \"python tests.py\"}"}}]}, {"role": "tool", "tool_call_id": "...", "content": "..."}]}
```

The host downloads the file. Fireworks uses the same OpenAI-compatible format for supervised fine-tuning data and requires between 3 and 3 million examples per dataset, so concatenate a few verified runs and upload the result:

```bash
cat trajectory.jsonl >> trajectories.jsonl   # append after each verified run
firectl dataset create my-agent-trajectories trajectories.jsonl   # once it has 3+ rows
```

Collect many successful runs (vary the tasks), and you have an SFT dataset distilled from your own agent — the standard first step before [reinforcement learning on the Fireworks Training API](https://docs.fireworks.ai/fine-tuning/training-api/cookbook/agentic-rl).

One caveat worth knowing before you scale this up: in this demo, `tests.py` doubles as the task spec the model is allowed to read, so a solution could in principle memorize the visible cases instead of generalizing. Production reward functions should also score **held-out cases** the policy never sees.

## Next Steps

- Swap in your own task by replacing `tests.py` — anything gradeable by exit code works
- Scale out: create hundreds of sandboxes in parallel for batch data generation (see the [RL guides](https://www.daytona.com/docs/guides) for the pool pattern)
- Train on the verifiable signal: the `tests.py` exit code used here is exactly the reward a verifier computes in Fireworks' [Agentic RL cookbook](https://docs.fireworks.ai/fine-tuning/training-api/cookbook/agentic-rl) — see also Daytona's [reinforcement learning guides](https://www.daytona.com/docs/guides/reinforcement-learning/openenv-finqa)

## Earlier Versions

This example runs on the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) with `daytona` 2.22.0. To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/f8e258c/python/fireworks/coding-agent).
