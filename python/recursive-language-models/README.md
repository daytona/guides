# Run Recursive Language Models on Daytona

## Overview

This guide demonstrates how to implement a recursive language model (RLM) agent system built on Daytona sandboxes, based on the approach pioneered in [Recursive Language Models](https://arxiv.org/abs/2512.24601) (Zhang, Kraska, Khattab). Unlike traditional single-agent approaches, agents can spawn sub-agents recursively, each in its own isolated sandbox with a fresh clone of the target repository.

The system enables tree-structured problem decomposition: a root agent can delegate subtasks to child agents, which can spawn their own children, creating a hierarchy of specialized workers collaborating on complex software engineering tasks.

> [!NOTE]
> This example uses the Daytona v2 API (`daytona.v2`). The previous version, built on the v0 API, is available [here](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/python/recursive-language-models).

## Features

- **Sandboxed code execution:** Each agent runs in an isolated Daytona sandbox with a fresh repository clone
- **Recursive agent spawning:** Agents spawn sub-agents via `rlm_query()`, each with their own sandbox
- **Parallel sub-agent execution:** `rlm_query_batched()` spawns multiple sub-agents concurrently using thread pools
- **Budget management:** Global sandbox limit (default: 25) shared across the entire agent tree
- **LLM agnostic:** LiteLLM integration enables any provider (OpenRouter, OpenAI, Anthropic, etc.)
- **Git patch output:** Root agents produce git patches as their final output
- **Interactive viewer:** Web-based D3.js visualization of agent execution trees

## Requirements

- **Python:** Version 3.11 or higher

## Environment Variables

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- `LLM_API_KEY`: Required for your LLM provider via [LiteLLM](https://docs.litellm.ai/) (OpenRouter, OpenAI, Anthropic, etc.). It must belong to the provider of `model.name` in `config.yaml`: an [OpenRouter API key](https://openrouter.ai/settings/keys) for the default model

Both keys stay on the machine running `run.py`: every agent's LLM calls are made there, and `rlm_query()` calls inside a sandbox reach the host through a broker, so no key is passed into the sandboxes.

## Getting Started

### Setup and Run

1. Create and activate a virtual environment:

```bash
python3.11 -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
```

2. Install dependencies:

```bash
pip install -e .
```

3. Set your API keys in `.env` (copy from `.env.example`):

```bash
cp .env.example .env
# Edit .env with your DAYTONA_API_KEY and LLM_API_KEY
```

4. Run the agent:

```bash
python run.py https://github.com/user/repo --prompt "Fix the bug in auth.py"
```

### CLI Options

- `repo` - GitHub repository URL (required, positional)
- `-p, --prompt` - Task prompt for the agent (required)
- `-b, --branch` - Branch name (optional)
- `--commit` - Specific commit SHA (optional)
- `-c, --config` - Path to YAML configuration file (default: `config.yaml`)
- `-o, --output` - Output file for the patch (default: stdout)
- `--verbose / --quiet` - Enable verbose output (default: verbose)

## Configuration

The script has several configurable parameters in `config.yaml`:

### Sandbox Settings

- `max_sandboxes`: Maximum total sandboxes that can be created over the entire run (default: 50)
- `global_timeout`: Total timeout in seconds for the entire run (default: 1800 = 30 minutes). Every sandbox is also deleted automatically `global_timeout` + 15 minutes after it was created, 24 hours at most (`lifecycle_policy`), even if the script is killed before its cleanup. The policy sets no idle timeout, not even a project default, so a slow model call between code runs cannot delete a sandbox sooner

### Model Settings

- `model.name`: The LLM model to use in LiteLLM format (default: `openrouter/google/gemini-3-flash-preview`)

### Agent Settings

- `max_iterations`: Maximum iterations per agent before timeout (default: 50)
- `result_truncation_limit`: Maximum characters for sub-agent results (default: 20000)

## Scaling

### Sandbox Budget

- Increase `max_sandboxes` to allow more total child agents over the lifetime of the rollout
- The sandbox budget tracks total sandboxes created over the lifetime of the rollout
- Sub-agent sandboxes are deleted immediately after completion
- Transient failures of a sandbox create (a dropped connection, a 5xx answer) are retried with the same idempotency key, so a retry never creates a second sandbox

### Parallel Execution

`rlm_query_batched(tasks)` uses up to 10 concurrent workers per batch, with additional tasks queued. This cap is set by `ThreadPoolExecutor(max_workers=min(len(tasks), 10))` in [`rlm/agent.py`](rlm/agent.py), not by `max_sandboxes` or a separate YAML setting. Increasing concurrency beyond 10 workers per batch requires changing that cap. Nested agents can each start their own batch, so this is not a global concurrency limit. The full batch is also checked against the remaining lifetime sandbox budget before it is submitted.

### Inference Capacity

Parallel agents increase demand on the model endpoint as well as on Daytona sandboxes. Before increasing the sandbox budget, check your inference provider's request and token limits, and measure model response time separately from code execution time.

For sustained workloads, providers such as Morph offer [dedicated inference capacity](https://www.morphllm.com/dedicated-inference) to serve LLMs on reserved compute. The LLMs generate code and interpret results, while Daytona sandboxes execute the generated code. Evaluate reserved capacity against your actual usage, including idle periods; it is not required to run this example.

## How It Works

The system runs a recursive agent architecture where each agent operates in its own sandbox.

1. **Initialization:** Load config and create root agent (depth=0) with a Daytona sandbox containing a fresh clone of the target repository in `/workspace`. Sandboxes run a Python 3.12 image with `git`, `flask`, `requests`, and `dill`, defined in code with `ImageBuilder` (`rlm/sandbox.py`); the first run builds the image, and later sandboxes and runs reuse it while Daytona keeps it (an anonymous image that goes unused for a while is removed, and the next run builds it again)
2. **Iteration loop:** The agent runs an iteration loop: LLM call → extract Python code blocks → execute in REPL. Each sandbox runs a small broker server (a background process on port 8080) that the host polls through the port's private [preview URL](https://www.daytona.com/docs/preview), authenticated with the preview token
3. **Sub-agent spawning:** When code calls `rlm_query(task)`, a new sub-agent is created with its own sandbox
4. **Recursive delegation:** Sub-agents can spawn their own sub-agents (unlimited depth)
5. **Result propagation:** Results flow back up the tree as sub-agents complete
6. **Completion:** Root agent calls `FINAL()` or times out, producing a git patch of all changes
7. **Cleanup:** Sandboxes are deleted and results are logged to JSON

## Agent Hierarchy Example

```
Root Agent (depth=0)
├── Sub-Agent A (depth=1)
│   ├── Sub-Agent A1 (depth=2)
│   └── Sub-Agent A2 (depth=2)
└── Sub-Agent B (depth=1)
    ├── Sub-Agent B1 (depth=2)
    └── Sub-Agent B2 (depth=2)
```

## Key Functions Available in Agent Code

| Function | Description |
| -------- | ----------- |
| `rlm_query(task)` | Spawn a single sub-agent with the given task, returns result string |
| `rlm_query_batched(tasks)` | Spawn multiple sub-agents in parallel, returns list of result strings |
| `FINAL(answer)` | Submit final result (root agent: triggers git patch extraction) |
| `FINAL_VAR(var_name)` | Submit the value of a variable as the result |
| `edit_file(path, old, new)` | Edit a file with syntax validation |

Variables and imports persist between iterations within the same agent.

## Viewer

Start a local server and open the viewer to visualize agent execution:

```bash
python -m http.server 8000
# Open http://localhost:8000/viewer/
```

The viewer provides:

- Interactive tree visualization of the agent hierarchy
- Iteration details with code and output for each agent

## Output

After running, results are saved in the `results/` directory:

- `{run_id}.detail.json`: Full agent tree with all iterations, code blocks, and outputs
- `index.json`: Index of all runs for the viewer
- Final output: Git patch printed to stdout (or saved to `-o` file)

## License

See the main project LICENSE file for details.

## References

- [Recursive Language Models](https://arxiv.org/abs/2512.24601) - Zhang, Kraska, Khattab
- [LiteLLM](https://docs.litellm.ai/)
