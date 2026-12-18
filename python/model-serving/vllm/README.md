# Serving vLLM on GPU Sandboxes (vLLM + Daytona)

## Overview

This guide demonstrates how to serve an open-weights model with [vLLM](https://github.com/vllm-project/vllm) on a Daytona GPU sandbox and query it from anywhere through a token-authenticated preview URL. The server speaks the OpenAI-compatible API, so any OpenAI client works against it unchanged.

`serve_vllm.py` creates the sandbox, starts `vllm serve`, streams the startup logs, and prints the endpoint once the server is healthy. Three query examples are included: raw `curl` (`query.sh`), the OpenAI SDK with chat, streaming, and tool calling (`query_openai.py`), and LiteLLM (`query_litellm.py`).

## Features

- **GPU sandbox from the stock vLLM image:** No custom image build, the official `vllm/vllm-openai` image runs as-is
- **GPU type preference:** `gpu_type` requests an H100 first, falling back to an RTX PRO 6000
- **OpenAI-compatible endpoint:** Works with `curl`, the OpenAI SDK, LiteLLM, or anything else that speaks the OpenAI API
- **Token-authenticated preview URL:** The endpoint is reachable from anywhere; requests authenticate with the `x-daytona-preview-token` header
- **Live boot logs and fail-fast startup:** Server logs stream to your terminal while the model loads; if `vllm serve` dies, the script exits immediately with the full log saved locally
- **Tool calling and reasoning enabled:** The server is started with vLLM's tool-call and reasoning parsers for the served model family

## Requirements

- **Python:** 3.10 or higher
- **Daytona:** GPU sandboxes are currently experimental, make sure your organization has access to GPUs

> [!TIP]
> No local GPU is needed; the model runs entirely inside the sandbox.

## Environment Variables

- `DAYTONA_API_KEY`: Required by the host script for Daytona sandbox access. Get it from [Daytona Dashboard](https://app.daytona.io/dashboard/keys). Do not forward it into the sandbox.
- The default model needs no Hugging Face token. Leave `HF_TOKEN` out of `.env`.

## Unverified adaptation: authenticated downloads with a Daytona Secret

Skip this section for public, unauthenticated downloads. Authenticated Hugging Face downloads have not been tested with this adaptation. Validate the complete download for your model before relying on it. The checked-in script still forwards a raw `HF_TOKEN`.

1. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), create the organization-scoped secret `hf-token`. Set its value to your Hugging Face read token and allowed hosts to exactly `huggingface.co`. Omitting hosts leaves the secret unrestricted. The token's account must have access to gated models.
2. Use `manage:secrets` for provisioning. The host's runtime Daytona key needs `write:sandboxes` to mount the existing secret and `delete:sandboxes` for manual cleanup, not `manage:secrets`.
3. In `serve_vllm.py`, delete this assignment:

   ```diff
   -env_vars = {"HF_TOKEN": os.environ["HF_TOKEN"]} if os.environ.get("HF_TOKEN") else {}
   ```

4. Replace the sandbox creation call with:

   ```python
   sb = daytona.v0.create(
       CreateSandboxFromImageParams(
           image=Image.base(VLLM_IMAGE),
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

The mapping is sandbox environment variable → stored secret name. `HF_TOKEN` contains a placeholder inside the sandbox. The proxy substitutes it only in HTTPS request headers sent to the allowed host.

The non-sensitive setting `HF_HUB_DISABLE_XET=1` disables the optional native Xet downloader. The intended `huggingface_hub` HTTPS path sends the placeholder in the `Authorization` header to `huggingface.co`; the egress proxy substitutes the real token. This authenticated route and its redirect behavior remain unverified here. Start with only `huggingface.co` allowed. Do not add CDN hosts merely because a download redirects; first establish which host requires an authorization header.

Secrets do not replace credentials used in request bodies, query strings, raw TCP, or local signing. An allowed host does not restrict API actions or token permissions. Use a least-privilege token; sandbox code can still make authenticated requests to that host. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).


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

4. Start the server (model download and loading can take several minutes):

```bash
python serve_vllm.py
```

5. When the server is healthy, the script prints paste-ready exports:

```bash
export ENDPOINT=https://8000-{sandboxId}.{daytonaProxyDomain}
export TOKEN={previewToken}
```

6. Paste them into your shell, then query the endpoint:

```bash
./query.sh                # raw curl
python query_openai.py    # OpenAI SDK: chat, streaming, tool calling
python query_litellm.py   # LiteLLM
```

The endpoint authenticates via the token header. Two alternatives: `sb.create_signed_preview_url(PORT, expires_in_seconds=3600)` returns a URL with the token embedded (for clients that can't set headers), and `public=True` at sandbox creation drops proxy auth entirely. Independently, vLLM's `--api-key` flag adds the server's own key check; combined with a public preview, the endpoint takes the standard OpenAI shape of base URL plus `api_key`.

A vLLM `--api-key` (or `VLLM_API_KEY`) is an inbound credential verified by the server inside the sandbox. Use a real server key on both sides, not a Daytona Secret placeholder. Local clients also need that key when enabled. The vLLM key does not protect every server route; keep preview authentication for untrusted access.

### Querying from inside the sandbox

Code running inside the sandbox can skip the preview URL and token and talk to `http://localhost:8000` directly. The vLLM image ships the `openai` package, so the SDK works there as-is:

```python
from daytona import Daytona

sb = Daytona().v0.get("SANDBOX_ID")
print(sb.process.code_run("""
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8000/v1", api_key="EMPTY")
resp = client.chat.completions.create(
    model="gemma-4-moe",
    messages=[{"role": "user", "content": "Write a haiku about code that never leaves its sandbox."}],
    max_tokens=64,
)
print(resp.choices[0].message.content)
""").result)
```

Useful for colocated workloads, like batch inference over data uploaded into the sandbox.

### Cleanup

The sandbox stays up after `serve_vllm.py` exits, so the endpoint keeps working on success and the downloaded weights aren't lost on failure. Delete it when you're done:

```bash
python -c "from daytona import Daytona; Daytona().v0.get('SANDBOX_ID').delete()"
```

The sandbox ID is printed by `serve_vllm.py`.

## Configuration

Constants at the top of `serve_vllm.py`:

- `MODEL`: Hugging Face model ID to serve (default: `google/gemma-4-26B-A4B-it`)
- `SERVED_AS`: model name exposed by the API, what clients pass as `model` (default: `gemma-4-moe`)
- `VLLM_IMAGE`: vLLM Docker image (default: `vllm/vllm-openai:v0.22.1`)
- `PORT`: port the server listens on (default: `8000`)
- `BOOT_TIMEOUT`: seconds to wait for the server to become healthy (default: `900`)

When changing `MODEL`, also update the `--tool-call-parser` and `--reasoning-parser` flags: parser names must match the model family and your vLLM version, or `vllm serve` won't start.

GPU sandboxes take up to 8 GPUs. For a model that doesn't fit on one, raise `gpu` in `Resources` and add `--tensor-parallel-size` with the same number to the `vllm serve` command.

## How It Works

1. **Create sandbox:** Spin up an ephemeral GPU sandbox from the official vLLM image
2. **Start the server:** Run `vllm serve` as a background session command; the model downloads from Hugging Face and loads onto the GPU
3. **Wait for health:** Poll `/health` through the preview URL while streaming server logs; if the server process exits, save the log locally and fail fast
4. **Hand off:** Print `export ENDPOINT=... TOKEN=...` lines for the query scripts
5. **Query:** Clients hit the OpenAI-compatible API through the preview URL, authenticating with the `x-daytona-preview-token` header

## License

See the main project LICENSE file for details.

## References

- [vLLM](https://docs.vllm.ai/en/stable/): High-throughput LLM inference engine
- [vLLM OpenAI-compatible server](https://docs.vllm.ai/en/stable/serving/openai_compatible_server.html)
- [Daytona](https://daytona.io)
- [LiteLLM](https://docs.litellm.ai/)
