# Run DSPy RLMs on Daytona

## Overview

DSPy's [RLM (Recursive Language Model)](https://dspy.ai/) module gives an LLM a Python REPL. The LLM writes code, executes it, sees the output, and repeats — building up state across iterations until it calls `SUBMIT()` with a final answer. Within that code, the LLM can also call `llm_query()` to invoke sub-LLM reasoning (the "recursive" part), mixing procedural computation with natural-language understanding.

`DaytonaInterpreter` is a `CodeInterpreter` backend that runs all of this inside a Daytona cloud sandbox, so LLM-generated code never executes on the host. It uses the Daytona v2 API (`daytona.v2`) of the `daytona` version this guide pins.

## Features

- **Sandboxed REPL:** LLM-generated code runs in an isolated Daytona sandbox
- **Persistent state:** Variables and imports survive across iterations within a session
- **Sub-LLM calls:** `llm_query()` and `llm_query_batched()` are bridged into the sandbox, letting generated code invoke nested LLM reasoning
- **Custom tools:** Host-side Python functions (database queries, APIs, etc.) can be passed into the sandbox through a broker server
- **Typed SUBMIT:** Output fields can have explicit types so the LLM knows the expected schema
- **Context manager:** `DaytonaInterpreter` supports `with` for automatic cleanup, and the sandbox is deleted after one hour even if cleanup never runs. It has no idle timeout, not even a project default, so a slow model call cannot delete it sooner

## Requirements

- **Python:** Version 3.10 to 3.14 (DSPy 3.2.1 does not support Python 3.15)

## Environment Variables

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`: Required for your LLM provider (depending on which model you use)

## Getting Started

### Setup and Run

1. Create and activate a virtual environment:

```bash
python3.10 -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
```

2. Install dependencies:

```bash
pip install -e .
```

To also run `demo.py` (which plots results with matplotlib), install with the demo extra:

```bash
pip install -e ".[demo]"
```

3. Set your API keys in `.env` (copy from `.env.example`):

```bash
cp .env.example .env
# Edit .env with your DAYTONA_API_KEY and LLM provider key
```

4. Run the example:

```bash
python demo.py
```

## How It Works

### The REPL loop

Each RLM call runs an iterative loop:

1. RLM prompts the LLM with the task inputs and the REPL history so far
2. The LLM responds with reasoning and a Python code snippet
3. The code executes in the Daytona sandbox
4. The output (stdout, errors, or a final result) is appended to the REPL history
5. Steps 1–4 repeat until the code calls `SUBMIT()` or the iteration limit is reached

State persists across iterations — variables, imports, and function definitions all carry over. This lets the LLM explore data incrementally, inspect intermediate results with `print()`, and refine its approach before committing a final answer. The code runs in a Daytona [interpreter context](https://www.daytona.com/docs/code-execution) that the interpreter creates when it starts: Python state of its own that lives until `shutdown()`.

The sandbox boots from the default image (Python 3.12 with the standard library and `pip`), so the generated code can import any standard library module; other packages have to be installed with `pip` first.

```
         ┌──────────────────────────────────┐
         │            DSPy RLM              │
         │                                  │
         │  Prompt LLM (inputs + history)   │
         │         │                        │
         │         ▼                        │
         │  LLM writes Python code          │
         │         │                        │
         │         ▼                        │
         │  Execute in sandbox ─────────────┼──▶ Daytona Sandbox
         │         │                        │    (persistent REPL)
         │         ▼                        │
         │  Append output to history        │
         │         │                        │
         │         ▼                        │
         │  SUBMIT() called? ──no──▶ loop   │
         │         │                        │
         │        yes                       │
         │         ▼                        │
         │  Return final answer             │
         └──────────────────────────────────┘
```

### Sub-LLM calls

The generated code has access to two built-in functions for invoking an LLM from within the REPL:

- `llm_query(prompt)` — send a single prompt, get a string back
- `llm_query_batched(prompts)` — send multiple prompts concurrently

This is what makes RLM "recursive": the LLM can write code that delegates semantic work to another LLM call, then processes the result with Python. For example:

```python
texts = [page1, page2, page3]
summaries = llm_query_batched([f"Summarize: {t}" for t in texts])
combined = "\n".join(summaries)
SUBMIT(answer=combined)
```

These functions execute on the host (they need LLM API access). `DaytonaInterpreter` bridges them into the sandbox through the broker, the same mechanism used for custom tools.

### Custom tools

You can pass host-side functions into the sandbox via the `tools` dict. The interpreter bridges them using a broker server that runs inside the sandbox:

1. Flask is installed in the sandbox, and a Flask server starts inside the sandbox on port 3000 as a background process
2. For each tool, a wrapper function is injected into the sandbox that calls the broker over HTTP
3. The host polls the broker through the port's [preview URL](https://www.daytona.com/docs/preview) (authenticated with the preview token), executes the function, and posts the result back

From the LLM's perspective, these look like regular Python functions.

## Usage Examples

### Basic: Reasoning with RLM

```python
import dspy
from dotenv import load_dotenv
from daytona_interpreter import DaytonaInterpreter

load_dotenv()

# Configure the LLM
lm = dspy.LM("openrouter/anthropic/claude-sonnet-4.6")
dspy.configure(lm=lm)

# Create an RLM with the Daytona interpreter
interpreter = DaytonaInterpreter()

rlm = dspy.RLM(
    signature="question -> answer: str",
    interpreter=interpreter,
    verbose=True,
)

result = rlm(question="What is the sum of the first 10 prime numbers?")
print(result.answer)

interpreter.shutdown()
```

### With Custom Tools

Pass host-side functions into the sandbox so the LLM's generated code can call them:

```python
import json
import dspy
from dotenv import load_dotenv
from daytona_interpreter import DaytonaInterpreter

load_dotenv()

lm = dspy.LM("openrouter/anthropic/claude-sonnet-4.6")
dspy.configure(lm=lm)

# Define tools that run on the host
def search_knowledge_base(query: str) -> str:
    """Search a knowledge base and return relevant results."""
    # Replace with your actual search logic
    return json.dumps({"results": [f"Result for: {query}"]})

# Pass tools to the interpreter
interpreter = DaytonaInterpreter(tools={"search_knowledge_base": search_knowledge_base})

rlm = dspy.RLM(
    signature="question -> answer: str",
    interpreter=interpreter,
    verbose=True,
)

result = rlm(question="Search for information about Python generators and summarize it.")
print(result.answer)

interpreter.shutdown()
```

Inside the sandbox, the LLM can call `search_knowledge_base(...)` like a regular function. The call is routed to the host through the broker. See [Custom tools](#custom-tools) for how this works.

## Key Concepts

### SUBMIT

`SUBMIT()` ends the REPL loop and returns a final answer. Its arguments match the output fields of the DSPy signature:

```python
SUBMIT(answer="The sum is 129")
```

If the signature has typed output fields, `SUBMIT` gets a typed signature in the sandbox so the LLM knows the expected schema:

```python
# Automatically generated:
def SUBMIT(answer: str):
    ...
```

If the LLM never calls `SUBMIT()` within the iteration limit, RLM falls back to extracting an answer from the REPL history.

### Broker

The broker is a small Flask server inside the sandbox that bridges function calls between the sandbox and the host. It handles both RLM's built-in `llm_query` / `llm_query_batched` and any custom tools you provide. It starts automatically when tools are present.

### Sandbox options

`sandbox_params` takes the keyword arguments of `Daytona().v2.create()`, plus an optional `image`. By default, the sandbox is deleted one hour after it is created, even if `shutdown()` never runs, and has no idle timeout, not even a project default. A [`lifecycle_policy`](https://www.daytona.com/docs/lifecycle) you pass replaces that default, so keep `idle_expiry_seconds` set to `DISABLED` when you raise the lifetime for longer runs:

```python
from daytona.v2 import DISABLED

interpreter = DaytonaInterpreter(
    sandbox_params={
        "lifecycle_policy": {"timeout_seconds": 3 * 60 * 60, "on_timeout": "delete", "idle_expiry_seconds": DISABLED},
        "labels": {"project": "dspy-rlms"},
    }
)
```

### Async use

`rlm.acall(...)` works too. The interpreter uses Daytona's synchronous client, which refuses calls from inside a running asyncio event loop, so when it is called from async code it runs its Daytona calls on a worker thread.

### DSPy version

This guide pins `dspy` 3.2.1. DSPy 3.3 replaced `dspy.RLM(interpreter=...)` with `interpreter_factory=` and renamed `max_iterations` to `max_iters`, so the examples here do not run on DSPy 3.3 or newer.

## License

See the main project LICENSE file for details.

## References

- [DSPy](https://dspy.ai/) — The framework for programming with foundation models
- [Daytona](https://www.daytona.com/docs) — Secure and elastic cloud infrastructure built for autonomous agents
- [Recursive Language Models](https://arxiv.org/abs/2512.24601) — Zhang, Kraska, Khattab
