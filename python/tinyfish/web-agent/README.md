# TinyFish Web Agent on Daytona v2

Give your [Daytona](https://www.daytona.io) v2 sandboxes the full live web stack - TinySearch, TinyFetch, and TinyAgent - through a single [TinyFish](https://tinyfish.ai/?utm_source=daytona&utm_medium=partner&utm_campaign=daytona_guide) API key that **never enters the sandbox**.

## Why Daytona v2 + TinyFish

- **One key, full web stack:** Instead of wiring separate vendors for search, page extraction, and managed browsers, one `TINYFISH_API_KEY` covers TinySearch (`api.search.tinyfish.ai`), TinyFetch (`api.fetch.tinyfish.ai`), and TinyAgent (`agent.tinyfish.ai`). TinySearch and TinyFetch are free on the Hobby plan up to a daily allowance with no credit card required.
- **Zero-key-exposure security:** `main.py` stores `TINYFISH_API_KEY` in **Daytona Secrets** scoped strictly to TinyFish's three API hosts. Inside the sandbox, the environment variable holds an opaque placeholder. Daytona's outbound HTTPS proxy substitutes the real `X-API-Key` header only on requests to those three domains - so even if an untrusted webpage attempts prompt injection, the sandbox never sees your real key.
- **Real browser automation on JS-heavy sites:** TinyAgent runs in managed cloud browsers to navigate dynamic sites, complete multi-step flows, and return structured JSON against a schema.

## How it works

1. `main.py` registers `TINYFISH_API_KEY` as a host-scoped Daytona Secret allowed only for:
   - `api.search.tinyfish.ai` (TinySearch)
   - `api.fetch.tinyfish.ai` (TinyFetch)
   - `agent.tinyfish.ai` (TinyAgent)
2. `main.py` creates a Daytona v2 sandbox (`daytona-base`) with that secret attached (`secrets=["TINYFISH_API_KEY"]`).
3. `sandbox_task.py` runs inside the sandbox with the official `tinyfish` Python SDK:
   - **TinySearch:** discovers relevant official documentation pages on the live web.
   - **TinyFetch:** extracts clean markdown from the top page.
   - **TinyAgent:** loads the live page in a managed browser and returns schema-validated JSON.
4. `main.py` prints the structured JSON summary and deletes the sandbox in a `finally` block.

## Prerequisites

- Python 3.11+
- A [Daytona API key](https://app.daytona.io/dashboard/keys)
- A [TinyFish API key](https://agent.tinyfish.ai/sign-up?utm_source=daytona&utm_medium=partner&utm_campaign=daytona_guide&redirect_url=/api-keys) (TinySearch and TinyFetch are free on the Hobby plan up to a daily allowance; see the [TinyFish docs](https://docs.tinyfish.ai/?utm_source=daytona&utm_medium=partner&utm_campaign=daytona_guide))

## Setup

### macOS / Linux

```bash
cd python/tinyfish/web-agent
cp .env.example .env
# Fill in DAYTONA_API_KEY and TINYFISH_API_KEY in .env

python3 -m venv .venv
source .venv/bin/activate
pip install -e .
```

### Windows (PowerShell)

```powershell
cd python\tinyfish\web-agent
Copy-Item .env.example .env
# Fill in DAYTONA_API_KEY and TINYFISH_API_KEY in .env

py -3 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e .
```

## Run

### macOS / Linux

```bash
python3 main.py
```

### Windows (PowerShell)

```powershell
py -3 main.py
```

## Optional: run the TinyFish workflow locally

To verify the TinySearch, TinyFetch, and TinyAgent calls directly outside a sandbox:

### macOS / Linux

```bash
export TINYFISH_API_KEY=your_tinyfish_api_key_here
python3 sandbox_task.py
```

### Windows (PowerShell)

```powershell
$env:TINYFISH_API_KEY="your_tinyfish_api_key_here"
py -3 sandbox_task.py
```
