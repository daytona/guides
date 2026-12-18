# Serving gpt-oss on GPU Sandboxes (SGLang + Daytona)

## Overview

This guide demonstrates how to serve [gpt-oss-20b](https://huggingface.co/openai/gpt-oss-20b), OpenAI's open-weights reasoning model, with [SGLang](https://github.com/sgl-project/sglang) on a Daytona GPU sandbox and query it from anywhere through a token-authenticated preview URL. The server speaks the OpenAI-compatible API, so any OpenAI client works against it unchanged.

`serve_sglang.py` creates the sandbox, starts `sglang.launch_server`, streams the startup logs, and prints the endpoint once the server is healthy. Four query examples are included: raw `curl` (`query.sh`), the OpenAI SDK with chat, streaming, structured output, reasoning, tool calling, and a prefix-cache demo (`query_openai.py`), LiteLLM (`query_litellm.py`), and a concurrent classification workload over classic-book passages (`classify_passages.py`).

## Features

- **GPU sandbox from the stock SGLang image:** No custom image build, the official `lmsysorg/sglang` image runs as-is
- **GPU type preference:** `gpu_type` requests an H100 first, falling back to an RTX PRO 6000
- **OpenAI-compatible endpoint:** Works with `curl`, the OpenAI SDK, LiteLLM, or anything else that speaks the OpenAI API
- **Token-authenticated preview URL:** The endpoint is reachable from anywhere; requests authenticate with the `x-daytona-preview-token` header
- **Live boot logs and fail-fast startup:** Server logs stream to your terminal while the model loads; if the server dies, the script exits immediately with the full log saved locally
- **Reasoning with effort control:** gpt-oss thinks before it answers; `reasoning_effort` adjusts it per request and the parsed trace comes back in `reasoning_content`
- **Structured output:** `response_format` with a JSON schema constrains decoding, so replies are guaranteed to parse
- **Prefix caching:** RadixAttention is on by default; the `--enable-cache-report` flag exposes per-request cache hits in the usage stats
- **Batched workload:** `classify_passages.py` classifies 273 passages from thirteen classic books by author in one concurrent batch (~825k tokens), scores the result against ground truth, then asks a second question (indoors vs outdoors) over the same passages that reuses the prefix cache

## Requirements

- **Python:** 3.10 or higher
- **Daytona:** Make sure your organization has access to GPU sandboxes

> [!TIP]
> No local GPU is needed; the model runs entirely inside the sandbox.

## Environment Variables

- `DAYTONA_API_KEY`: Required by the host script for Daytona sandbox access. Get it from [Daytona Dashboard](https://app.daytona.io/dashboard/keys). Do not forward it into the sandbox.
- The default public `openai/gpt-oss-20b` model needs no Hugging Face token. Leave `HF_TOKEN` out of `.env`.

## Unverified adaptation: authenticated downloads with a Daytona Secret

Skip this section for public, unauthenticated downloads. Authenticated Hugging Face downloads have not been tested with this adaptation. Validate the complete download for your model before relying on it. The checked-in script still forwards a raw `HF_TOKEN`.

1. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), create the organization-scoped secret `hf-token`. Set its value to your Hugging Face read token and allowed hosts to exactly `huggingface.co`. Omitting hosts leaves the secret unrestricted. The token's account must have access to gated models.
2. Use `manage:secrets` for provisioning. The host's runtime Daytona key needs `write:sandboxes` to mount the existing secret and `delete:sandboxes` for manual cleanup, not `manage:secrets`.
3. In `serve_sglang.py`, delete this assignment:

   ```diff
   -env_vars = {"HF_TOKEN": os.environ["HF_TOKEN"]} if os.environ.get("HF_TOKEN") else {}
   ```

4. Replace the sandbox creation call with:

   ```python
   sb = daytona.v0.create(
       CreateSandboxFromImageParams(
           image=Image.base(SGLANG_IMAGE),
           resources=Resources(
               gpu=1,
               gpu_type=[GpuType.H100, GpuType.RTX_PRO_6000],
           ),
           auto_stop_interval=0,
           ephemeral=True,
           env_vars={"HF_HUB_DISABLE_XET": "1"},
           secrets={"HF_TOKEN": "hf-token"},
       ),
       timeout=600,
   )
   ```

   Keep the existing root `Daytona` import and parameter imports from `daytona.v0`. This guide pins `daytona[v0-sdk]==2.1.0`.
5. Remove `HF_TOKEN` from `.env`, if present. There is no token startup validator to remove.

The mapping is sandbox environment variable → stored secret name. `HF_TOKEN` contains a placeholder inside the sandbox. This guide uses v0's HTTPS-header substitution to send the real token only to an allowed host.

The non-sensitive setting `HF_HUB_DISABLE_XET=1` disables the optional native Xet downloader. The intended `huggingface_hub` HTTPS path sends the placeholder in the `Authorization` header to `huggingface.co`; the egress proxy substitutes the real token. This authenticated route and its redirect behavior remain unverified here. Start with only `huggingface.co` allowed. Do not add CDN hosts merely because a download redirects; first establish which host requires an authorization header.

v0 Secrets do not replace credentials used in request bodies, query strings, raw TCP, or local signing. An allowed host does not restrict API actions or token permissions. Use a least-privilege token; sandbox code can still make authenticated requests to that host. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).


## Getting Started

1. Create and activate a virtual environment:

```bash
python3.10 -m venv venv
source venv/bin/activate
```

2. Install dependencies:

```bash
pip install -e .
```

3. Set your Daytona API key:

```bash
cp .env.example .env
# edit .env with your API key
```

4. Start the server (image pull and model download take a few minutes):

```bash
python serve_sglang.py
```

5. When the server is healthy, the script prints paste-ready exports:

```bash
export ENDPOINT=https://8000-{sandboxId}.{daytonaProxyDomain}
export TOKEN={previewToken}
```

6. Paste them into your shell, then query the endpoint:

```bash
./query.sh                   # raw curl
python query_openai.py       # OpenAI SDK: chat, streaming, structured output, reasoning, tools, prefix cache
python query_litellm.py      # LiteLLM
python classify_passages.py  # concurrent author + setting classification over Gutenberg passages
```

The endpoint authenticates via the token header. Two alternatives: `sb.create_signed_preview_url(PORT, expires_in_seconds=3600)` returns a URL with the token embedded (for clients that can't set headers), and `public=True` at sandbox creation drops proxy auth entirely. Independently, SGLang's `--api-key` flag adds the server's own key check; combined with a public preview, the endpoint takes the standard OpenAI shape of base URL plus `api_key`.

An SGLang `--api-key` is an inbound credential verified by the server inside the sandbox. Use a real server key on both sides, not a Daytona Secret placeholder. Local clients also need that key when enabled.

### Budget for thinking

gpt-oss reasons before it answers, and `max_tokens` covers reasoning plus answer combined. If thinking exhausts the budget, the response has `finish_reason: "length"` and `content: null`, which looks like the model returned nothing. Thinking length varies a lot between identical runs, so the examples use generous budgets and turn `reasoning_effort` down to `"low"` for simple or high-volume tasks.

### Querying from inside the sandbox

Code running inside the sandbox can skip the preview URL and token and talk to `http://localhost:8000` directly. The SGLang image ships the `openai` package, so the SDK works there as-is:

```python
from daytona import Daytona, DaytonaConfig

sb = Daytona(DaytonaConfig(target="us-east-1")).v0.get("SANDBOX_ID")
print(sb.process.code_run("""
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8000/v1", api_key="EMPTY")
resp = client.chat.completions.create(
    model="gpt-oss-20b",
    messages=[{"role": "user", "content": "Write a haiku about code that never leaves its sandbox."}],
    max_tokens=4096,
)
print(resp.choices[0].message.content)
""").result)
```

Useful for colocated workloads, like batch inference over data uploaded into the sandbox.

### Cleanup

The sandbox stays up after `serve_sglang.py` exits, so the endpoint keeps working on success and the downloaded weights aren't lost on failure. Delete it when you're done:

```bash
python -c "from daytona import Daytona; Daytona().v0.get('SANDBOX_ID').delete()"
```

The sandbox ID is printed by `serve_sglang.py`.

## Configuration

Constants at the top of `serve_sglang.py`:

- `MODEL`: Hugging Face model ID to serve (default: `openai/gpt-oss-20b`)
- `SERVED_AS`: model name exposed by the API, what clients pass as `model` (default: `gpt-oss-20b`)
- `SGLANG_IMAGE`: SGLang Docker image (default: `lmsysorg/sglang:v0.5.12.post1-cu130`)
- `PORT`: port the server listens on (default: `8000`)
- `TARGET`: Daytona region; `us-east-1` is currently the region for GPU sandboxes
- `BOOT_TIMEOUT`: seconds to wait for the server to become healthy (default: `900`)

When changing `MODEL`, also update the `--tool-call-parser` and `--reasoning-parser` flags: parser names must match the model family and your SGLang version, or tool calls and reasoning come back unparsed in `content`. Both flags also accept `auto` to detect the parser from the model's chat template.

GPU sandboxes are currently capped at 1 GPU each. The larger gpt-oss-120b also fits on a single H100 with extra memory flags; see the guide's "Scaling up" section for the flags and the capacity trade-off.

## How It Works

1. **Create sandbox:** Spin up an ephemeral GPU sandbox in `us-east-1` from the official SGLang image
2. **Start the server:** Run `sglang.launch_server` as a background session command; the model downloads from Hugging Face and loads onto the GPU
3. **Wait for health:** Poll `/health_generate` (a real forward pass, not just a liveness check) through the preview URL while streaming server logs; if the server process exits, save the log locally and fail fast
4. **Hand off:** Print `export ENDPOINT=... TOKEN=...` lines for the query scripts
5. **Query:** Clients hit the OpenAI-compatible API through the preview URL, authenticating with the `x-daytona-preview-token` header

## License

See the main project LICENSE file for details.

## References

- [SGLang](https://docs.sglang.ai/): Fast serving framework for LLMs and VLMs
- [SGLang OpenAI-compatible API](https://docs.sglang.ai/basic_usage/openai_api.html)
- [SGLang structured outputs](https://docs.sglang.ai/advanced_features/structured_outputs.html)
- [gpt-oss-20b](https://huggingface.co/openai/gpt-oss-20b)
- [Daytona](https://daytona.io)
- [LiteLLM](https://docs.litellm.ai/)
