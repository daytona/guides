# TinyFish Web Agent on Daytona v2

Give your [Daytona](https://www.daytona.io) v2 sandboxes the full live web stack - Search, Fetch, and real browser automation - through a single [TinyFish](https://tinyfish.ai/?ref=daytona) API key that **never enters the sandbox**.

## Why Daytona v2 + TinyFish

- **One key, full web stack:** Instead of wiring separate vendors for search, page extraction, and headless browsers, one `TINYFISH_API_KEY` covers TinyFish Search (`api.search.tinyfish.ai`), Fetch (`api.fetch.tinyfish.ai`), and Web Agent (`agent.tinyfish.ai`).
- **Zero-key-exposure security:** `main.py` stores `TINYFISH_API_KEY` in **Daytona Secrets** scoped strictly to TinyFish's three API hosts. Inside the sandbox, the environment variable holds an opaque placeholder. Daytona's outbound HTTPS proxy substitutes the real `X-API-Key` header only on requests to those three domains - so even if an untrusted webpage attempts prompt injection, the sandbox never sees your real key.
- **Real browser automation on JS-heavy sites:** TinyFish Web Agent runs in managed cloud browsers to navigate dynamic sites, complete multi-step flows, and return structured JSON (89.9% on Online-Mind2Web), rather than breaking on static HTML scrapers.

## How it works

1. `main.py` registers `TINYFISH_API_KEY` as a host-scoped Daytona Secret allowed only for:
   - `api.search.tinyfish.ai` (Search)
   - `api.fetch.tinyfish.ai` (Fetch)
   - `agent.tinyfish.ai` (Web Agent)
2. `main.py` creates a Daytona v2 sandbox with that secret attached (`secrets=["TINYFISH_API_KEY"]`).
3. `sandbox_task.py` runs inside the sandbox with the official `tinyfish` Python SDK:
   - **Search:** discovers relevant documentation pages on the live web.
   - **Fetch:** extracts clean markdown from the top page.
   - **Web Agent:** loads the live page in a managed browser and returns structured JSON.
4. `main.py` prints the structured JSON summary and deletes the sandbox in a `finally` block.

## Prerequisites

- Python 3.11+
- A [Daytona API key](https://app.daytona.io/dashboard/keys)
- A [TinyFish API key](https://agent.tinyfish.ai/api-keys?ref=daytona) (Search and Fetch include a free tier; see the [TinyFish docs](https://docs.tinyfish.ai/?ref=daytona))

## Setup

```bash
cd python/tinyfish/web-agent
cp .env.example .env
# Fill in DAYTONA_API_KEY and TINYFISH_API_KEY in .env
```

Install dependencies:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
```

## Run

```bash
python3 main.py
```

## Optional: run the TinyFish workflow locally

To verify the TinyFish Search, Fetch, and Web Agent calls directly outside a sandbox:

```bash
export TINYFISH_API_KEY=your_tinyfish_api_key_here
python3 sandbox_task.py
```
