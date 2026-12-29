# Kimi Coding Agent with Daytona

A headless coding agent powered by [Moonshot AI's Kimi CLI](https://www.kimi.com/code/) running inside secure [Daytona sandboxes](https://www.daytona.io/), streaming its task output back to your terminal in real time.

> Note: Your Kimi API key never enters the sandbox. It is stored as a [Daytona Secret](#kimi-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to Moonshot AI.

## Features

- **Secure sandbox execution:** The Kimi CLI and any code it runs stay inside an isolated Daytona sandbox.
- **Fully headless:** The Kimi settings are set at sandbox creation, so there is no browser login or device flow to complete.
- **Streaming output:** Forwards the CLI's live output straight to your terminal as the agent works.
- **No permission prompts:** Runs each task with `--yolo` so it never blocks waiting for approval.
- **Multi-turn memory:** Turns after the first use `-C`, so the conversation keeps context across prompts.

## Prerequisites

- Node.js 22.15 or newer

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `KIMI_API_KEY`: Your Kimi API key, needed by the Kimi CLI. Get it from the [Kimi API Platform](https://platform.kimi.ai/console/api-keys). It is read only when the `kimi-api-key` Daytona Secret does not exist yet, to create it; once the Secret exists, the key is not sent anywhere and you can remove it from `.env`. Leave it empty if you created the Secret in the Daytona Dashboard

Copy `.env.example` to `.env` and fill in these variables.

## Kimi API key as a Daytona Secret

The Kimi CLI reads `KIMI_API_KEY` inside the sandbox, but any code running there, including the agent itself, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `kimi-api-key`. Only if it does not exist yet, it creates it from `KIMI_API_KEY`, allowed only for `api.moonshot.ai`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `KIMI_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key.
3. The Kimi CLI sends the placeholder in the `Authorization` header of its HTTPS requests to `api.moonshot.ai`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. The allowed domain does not limit Moonshot API operations or charges. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `kimi-api-key` Secret only if its allowed domains are exactly `api.moonshot.ai`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

`KIMI_BASE_URL` (`https://api.moonshot.ai/v1`) carries no credential and stays a plain environment variable in `src/index.ts`. If you point it at a different host, also add that host to the Secret's allowed domains in the [Daytona Dashboard](https://app.daytona.com/dashboard/secrets) and to `ALLOWED_DOMAINS` in `src/secret.ts`; otherwise the example refuses the Secret, or the CLI sends only the placeholder and the request fails.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets) in the project where the example creates its sandbox, create `kimi-api-key` with your Kimi key as its value and `api.moonshot.ai` as its only allowed domain, and leave `KIMI_API_KEY` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard. Changing `KIMI_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `KIMI_API_KEY`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds the raw key or `write:secrets`. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and add your API keys:

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   KIMI_API_KEY=your_kimi_key
   ```

## Run

```bash
npm run start
```

Then type a prompt at the `User:` prompt and watch the agent stream its work. Press Ctrl+C to exit.

## What's happening

The script uses the Daytona v2 API (`daytona.v2`). It first makes sure the `kimi-api-key` Daytona Secret exists, creating it or checking an existing one (see [Kimi API key as a Daytona Secret](#kimi-api-key-as-a-daytona-secret)). It then creates a sandbox from the default Daytona v2 image (Debian with Python 3.12 and pip, which the CLI needs) with the Secret attached as `KIMI_API_KEY`, and `KIMI_BASE_URL` and `KIMI_MODEL_NAME` set as plain environment variables at create time, so the CLI authenticates headlessly - no browser login or device flow. All three are needed: with no config file in the fresh sandbox, the CLI builds its model provider entirely from the environment, and it refuses to run ("LLM not set") if the base URL or model name is missing. The sample points at Moonshot's Open Platform endpoint (`https://api.moonshot.ai/v1`) with the `kimi-k3` model; change either in `src/index.ts` if you need a different endpoint or model (`GET https://api.moonshot.ai/v1/models` lists what your key can use). A different endpoint host also needs the Secret change described in [Kimi API key as a Daytona Secret](#kimi-api-key-as-a-daytona-secret). The sandbox gets a one-hour lifetime (`lifecyclePolicy`), after which Daytona deletes it even if the script never cleans up, and no idle timeout, not even a project default, so a long turn or a pause between prompts cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions. The script then installs the CLI with `pip install --user kimi-cli==1.51.0` and confirms the install by running the binary by its full path with `"$HOME/.local/bin/kimi" --version`. pip's user install (`--user`, also as the sandbox's default root user) always drops the entrypoint at `$HOME/.local/bin/kimi`, but that directory is not always on the sandbox shell's `PATH`, and running by full path skips the `PATH` lookup entirely, so the check works the same regardless of how any given sandbox sets `PATH`. The install pins `kimi-cli` 1.51.0: Moonshot no longer maintains `kimi-cli`, and its final release (1.52.0) only prints a notice pointing to the new [Kimi Code CLI](https://www.kimi.com/code/) instead of running the prompt.

Each turn opens its own PTY with `sandbox.pty.attach()`, passing the Kimi command itself rather than starting an interactive shell. This buys two things. First, the output you see is exactly what Kimi prints, with no shell prompt or echoed command around it, so it looks the same as running Kimi on your own machine. Second, the PTY closes the moment Kimi exits, which is how the script knows the turn has finished. Every PTY starts in the sandbox user's home directory (`/root`), which the script resolves once from `$HOME`.

Every prompt runs `kimi -p "<prompt>" --yolo`: `-p` processes a single prompt and exits, and `--yolo` auto-approves tool calls so the run never blocks on a confirmation. Every turn after the first adds `-C`, which continues the most recent session from the working directory, so context carries across prompts even though each turn is a separate CLI invocation. Kimi persists those sessions inside the sandbox. When the script exits, it deletes the sandbox and everything stored inside it, and waits for the delete to finish: on Ctrl+C, when the input ends (Ctrl+D or the end of piped input, after the current turn), on `SIGTERM` or a closed terminal, and on an error.

## Example Output

> **Note:** The real output is more verbose - the CLI also prints the full contents of the files the agent writes and every verification command it runs while it works. The transcript below is trimmed to the tool summaries, the rendered QR codes, and the agent's responses for readability. Both codes scan: point your phone at them (most scanners handle the light-on-dark inversion of terminal themes automatically).

```
$ npm run start
Created Daytona Secret 'kimi-api-key' for api.moonshot.ai
Creating sandbox...
Installing Kimi CLI...
Starting Kimi CLI...

Agent ready. Press Ctrl+C at any time to exit.

User: Write a Python script qr.py from scratch - standard library only, absolutely no QR or imaging libraries - that encodes the URL https://daytona.io as a real QR code (byte mode, error correction level L, proper data masking with penalty scoring), and prints it to the terminal using '██' (two full blocks) for dark modules and two spaces for light modules, with a 4-module quiet zone. Run it and include the rendered QR code verbatim in your final response, plus one line stating which QR version and mask pattern you used.

• Used WriteFile (qr.py)
  [tool calls trimmed: the agent wrote the encoder, re-derived the Reed-Solomon generator
   polynomial from first principles, fixed a version-capacity bug and a format-info placement
   bug it found itself, and round-tripped all 8 mask patterns before presenting the result]
• Used Shell (cd /root && python3 qr.py)

  Version/mask line: QR Version 2 (25×25), EC level L, mask pattern 3 (penalty score 450).

  Rendered QR code (verbatim output of python3 qr.py):


          ██████████████  ████      ██    ██  ██████████████
          ██          ██            ██    ██  ██          ██
          ██  ██████  ██  ██    ████████  ██  ██  ██████  ██
          ██  ██████  ██  ████  ██            ██  ██████  ██
          ██  ██████  ██  ████████  ████████  ██  ██████  ██
          ██          ██    ██    ██  ██  ██  ██          ██
          ██████████████  ██  ██  ██  ██  ██  ██████████████
                            ██  ██  ████████
          ████████    ██  ██        ██████████    ██████  ██
            ██████████  ██  ██                  ██      ██
          ██    ████  ██              ██  ████    ██
          ██      ████  ██      ████████  ████      ████
            ██  ██  ██████████  ██      ██  ████  ██  ██████
                  ██    ██    ████  ██  ████  ██████      ██
            ████    ████████  ██  ██  ██  ██  ██  ██  ████
          ██    ██████    ██████  ████    ██████████      ██
              ██████  ████████  ██      ████████████████████
                          ██  ██  ████    ██      ██  ██  ██
          ██████████████    ████████      ██  ██  ██  ██████
          ██          ██    ████  ██    ████      ██    ████
          ██  ██████  ██      ████████    ████████████
          ██  ██████  ██  ████    ██████  ██████  ██████████
          ██  ██████  ██  ████  ██████  ████  ██  ██  ████
          ██          ██  ██  ██            ██    ██  ██
          ██████████████  ██  ██  ██  ██      ██████████████


User: Now use the same generator to also encode https://kimi.com/code and include both rendered QR codes verbatim in your final response, each with a text label line above it

• Used StrReplaceFile (qr.py)
• Used Shell (cd /root && python3 qr.py)

• Both QR codes fully verified: bitstream content, Reed-Solomon divisibility, format BCH, and complete matrix round-trips for all 8 masks each. Here is the verbatim output of python3 qr.py:

  https://daytona.io
  Version 2 (25x25), EC level L, mask pattern 3, penalty score 450

  [same https://daytona.io code as shown above]

  https://kimi.com/code
  Version 2 (25x25), EC level L, mask pattern 2, penalty score 511


          ██████████████      ██  ██      ██  ██████████████
          ██          ██  ██  ██    ██  ████  ██          ██
          ██  ██████  ██          ██  ██  ██  ██  ██████  ██
          ██  ██████  ██  ██████  ██████      ██  ██████  ██
          ██  ██████  ██    ██      ██        ██  ██████  ██
          ██          ██  ████  ████████████  ██          ██
          ██████████████  ██  ██  ██  ██  ██  ██████████████
                            ██████    ██████
          ██████████  ████████  ██  ████    ██  ██  ██  ██
            ██  ██        ██  ██  ██      ██    ██      ██
          ████  ██  ██████    ██      ██████    ██████  ████
            ████          ██      ██      ██████  ██      ██
              ██████  ██    ████  ██████    ████  ██  ██████
          ██    ██  ██  ██████            ██    ██  ██  ██
          ██  ██████████      ██████  ████████  ██████  ████
          ██  ████  ██      ██  ██    ██    ████████      ██
          ██  ████  ████        ██      ████████████  ██
                          ██████  ████  ████      ████
          ██████████████  ████      ████  ██  ██  ██  ██████
          ██          ██          ████    ██      ████  ████
          ██  ██████  ██  ██████  ██  ██████████████  ██████
          ██  ██████  ██  ████          ████████  ██████████
          ██  ██████  ██  ██    ████      ██        ████  ██
          ██          ██  ████  ██    ██████    ██████    ██
          ██████████████  ██    ██      ██  ████████████████

  Summary: Both URLs exceed Version 1-L's 152-bit capacity, so both use QR Version 2 (25×25), EC level L — https://daytona.io with mask pattern 3 (penalty 450) and https://kimi.com/code with mask patt
  ern 2 (penalty 511), each selected by the lowest ISO/IEC 18004 penalty score.

User:
```

## References

- [Kimi Code](https://www.kimi.com/code/)
- [Kimi CLI Documentation](https://moonshotai.github.io/kimi-cli/en/)
- [Daytona Documentation](https://www.daytona.com/docs/)
