# Fireworks Coding Agent Example (Fireworks AI + Daytona)

## Overview

This example demonstrates how to run a coding agent powered by [Fireworks AI](https://fireworks.ai) open models (Kimi, DeepSeek, Qwen, GLM, ...) inside a [Daytona](https://daytona.io) sandbox, with the Fireworks API key handled as a **BYOK (bring your own key) secret** that never enters the sandbox in plaintext.

The agent receives a small coding task (`tests.py`), iterates with `write_file` / `run_bash` tools until the tests pass, and exports its full trajectory in the OpenAI messages format — directly usable as a **Fireworks supervised fine-tuning dataset**.

## Features

- **BYOK via Daytona secrets:** The Fireworks key is stored as an organization secret allowing exactly `api.fireworks.ai`. The sandbox receives a placeholder; Daytona substitutes the raw key only in outbound HTTPS headers to that host
- **Open-model inference:** The agent calls Fireworks' OpenAI-compatible serverless API from inside the sandbox — no code changes versus any other OpenAI-compatible provider
- **Safe code execution:** Everything the model writes and runs executes in an isolated Daytona sandbox, not on your machine
- **Verifiable outcome:** The task is graded by `python tests.py` — the same pass/fail signal a verifier produces in reinforcement learning
- **Fine-tuning data export:** The full multi-turn trajectory (system/user/assistant/tool messages, including `tool_calls`) is saved as `trajectory.jsonl`, ready for `firectl dataset create`

## Requirements

- **Python:** Version 3.10 or higher

> [!TIP]
> It's recommended to use a virtual environment (`venv` or `poetry`) to isolate project dependencies.

## Recommended: Provision the Secret Before Running

Create `fireworks-api-key` in the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), using your [Fireworks API key](https://app.fireworks.ai) as its value. Set allowed hosts to exactly `api.fireworks.ai`; omitting hosts leaves the Secret unrestricted.

Provisioning requires `manage:secrets`. Use a separate runtime Daytona key with `write:sandboxes` for creation and mounting, plus `delete:sandboxes` for cleanup. Secrets are organization-scoped; restrict sandbox writers and the provider key's permissions and quota.

**Apply this local adaptation before running.** The companion already mounts a Secret, but startup still requires the raw Fireworks key on the host. In `main.py`, replace:

```python
fireworks_key = os.environ.get("FIREWORKS_API_KEY")
if not fireworks_key:
    sys.exit("Set FIREWORKS_API_KEY (and DAYTONA_API_KEY) in your environment or .env")

daytona = Daytona()
upsert_fireworks_secret(daytona, fireworks_key)
```

with:

```python
daytona = Daytona()
```

Copy `.env.example` to `.env`, remove `FIREWORKS_API_KEY`, and set:

```bash
DAYTONA_API_KEY=your_daytona_runtime_key
# Optional non-sensitive model configuration:
# FIREWORKS_MODEL=accounts/fireworks/models/kimi-k3
```

The sandbox's `secrets={"FIREWORKS_API_KEY": "fireworks-api-key"}` mapping stays unchanged.

To run without local edits, also set `FIREWORKS_API_KEY` on the host. The helper needs `manage:secrets` to create or rotate the Secret. Without that permission, it continues assuming the Secret exists and **cannot verify its allowlist**; verify the exact host in the Dashboard first. The raw key remains on the host, not in the sandbox.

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

3. Apply the local adaptation and configure `.env` as described above.

4. Run the example:

   ```bash
   python main.py
   ```

## How It Works

### 1. BYOK secret (host side, `main.py`)

The unmodified host provisioning helper stores your Fireworks key as a Daytona organization secret. The example pins `daytona[v0-sdk]==2.1.0`, importing `Daytona` from `daytona` and parameter types from `daytona.v0`:

```python
daytona.v0.secret.create(CreateSecretParams(
    name="fireworks-api-key",
    value=fireworks_key,
    hosts=["api.fireworks.ai"],
))
```

When the sandbox is created, the secret is mounted as an environment variable. The variable holds an opaque placeholder (`dtn_secret_...`), not the key:

```python
sandbox = daytona.v0.create(CreateSandboxFromSnapshotParams(
    language="python",
    secrets={"FIREWORKS_API_KEY": "fireworks-api-key"},
))
```

The script proves both halves of the model:

- `printenv FIREWORKS_API_KEY` inside the sandbox prints the placeholder
- an authenticated `curl` to `https://api.fireworks.ai/inference/v1/models` returns `200`, proving the proxy substituted the real key (Fireworks would reject the placeholder with a `401`)

HTTP `200` confirms authentication, not the Secret's host allowlist. Requests to other hosts retain the placeholder. Substitution does not cover bodies, query strings, native protocols, or local signing. The allowlist does not restrict allowed API operations or charges. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

### 2. Agent loop (sandbox side, `agent.py`)

The agent runs entirely inside the sandbox and talks to Fireworks through the standard OpenAI client:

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
{"messages": [{"role": "system", ...}, {"role": "assistant", "tool_calls": [...]}, {"role": "tool", ...}, ...]}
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
- Scale out: create hundreds of sandboxes in parallel for batch data generation (see the [RL guides](https://www.daytona.io/docs/en/guides) for the pool pattern)
- Train on the verifiable signal: the `tests.py` exit code used here is exactly the reward a verifier computes in Fireworks' [Agentic RL cookbook](https://docs.fireworks.ai/fine-tuning/training-api/cookbook/agentic-rl) — see also Daytona's [reinforcement learning guides](https://www.daytona.io/docs/en/guides/reinforcement-learning/openenv-finqa)
