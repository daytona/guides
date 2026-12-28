# TinyFish Web Agent on Daytona v2

Give your [Daytona](https://www.daytona.io) v2 sandboxes the full live web stack - TinySearch, TinyFetch, and TinyAgent - through a single [TinyFish](https://tinyfish.ai/?utm_source=daytona&utm_medium=partner&utm_campaign=daytona_guide) API key whose **real value never appears inside the sandbox**.

## Why Daytona v2 + TinyFish

- **One key, full web stack:** Instead of wiring separate vendors for search, page extraction, and managed browsers, one `TINYFISH_API_KEY` covers TinySearch (`api.search.tinyfish.ai`), TinyFetch (`api.fetch.tinyfish.ai`), and TinyAgent (`agent.tinyfish.ai`). TinySearch and TinyFetch are free on the Hobby plan up to a daily allowance with no credit card required.
- **Key kept out of the sandbox:** `main.py` stores `TINYFISH_API_KEY` in **Daytona Secrets** scoped to TinyFish's three API hosts. Inside the sandbox, the environment variable holds an opaque placeholder, so the real key never appears in the sandbox's environment, files, logs, or snapshots. Daytona's outbound HTTPS proxy substitutes the real key anywhere in an HTTPS request (URL, headers, or body) only when that request goes to one of those three hosts, so the real key is only ever sent to TinyFish. Because TinyFetch and TinyAgent fetch URLs supplied in the request, use a dedicated TinyFish key with wallet auto-reload turned off, or set an org spend cap, to limit the damage if an agent is hijacked. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project.
- **Real browser automation on JS-heavy sites:** TinyAgent runs in managed cloud browsers to navigate dynamic sites, complete multi-step flows, and return structured JSON against a schema.

## How it works

1. `main.py` registers `TINYFISH_API_KEY` as a host-scoped Daytona Secret allowed only for:
   - `api.search.tinyfish.ai` (TinySearch)
   - `api.fetch.tinyfish.ai` (TinyFetch)
   - `agent.tinyfish.ai` (TinyAgent)
2. `main.py` creates a Daytona v2 sandbox (`daytona-base`) with that secret attached (`secrets=["TINYFISH_API_KEY"]`). Its `lifecycle_policy` deletes the sandbox after one hour even if the script never reaches its cleanup, and sets no idle timeout, not even a project default. Without a policy, the sandbox would get the project's default lifetime, or 5 minutes, which a run with the 5-minute script timeout can exceed.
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
