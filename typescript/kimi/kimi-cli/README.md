# Kimi Coding Agent with Daytona

A headless coding agent powered by [Moonshot AI's Kimi CLI](https://www.kimi.com/code/) running inside secure [Daytona sandboxes](https://www.daytona.io/), streaming its task output back to your terminal in real time.

> **Legacy CLI compatibility:** The companion installs Python `kimi-cli`.
> [Moonshot has archived that CLI](https://github.com/MoonshotAI/kimi-cli) and warns that existing installations will stop working.
> The adaptation below changes credential placement, not the executable. It does not establish compatibility with the replacement Kimi Code CLI.

## Features

- **Secure sandbox execution:** The Kimi CLI and any code it runs stay inside an isolated Daytona sandbox.
- **Headless authentication:** After the local adaptation below, a named Kimi secret is mounted at sandbox creation instead of a raw key.
- **Streaming output:** Forwards the CLI's live output straight to your terminal as the agent works.
- **No permission prompts:** Runs each task with `--yolo` so it never blocks waiting for approval.
- **Multi-turn memory:** Turns after the first use `-C`, so the conversation keeps context across prompts.

## Prerequisites

- Node.js 22.15 or newer
- A Daytona API key from [Daytona Dashboard](https://app.daytona.io/dashboard/keys)
- A Kimi API key from the [Kimi API Platform](https://platform.kimi.ai/console/api-keys)

## Recommended Setup: Daytona Secrets

The unmodified source passes a raw Kimi key into the sandbox. Apply this local adaptation before running the legacy example.
The example pins `@daytona/sdk` 2.1.0, which exposes sandbox creation through `daytona.v0`.

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env`. Remove `SANDBOX_KIMI_API_KEY` and keep only the host's Daytona credential:

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   ```

   Keep `DAYTONA_API_KEY` on the trusted host; never pass it into the sandbox.

3. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), select the organization that will own the sandbox.
   Create `kimi-api-key` with a Moonshot Open Platform key authorized for `api.moonshot.ai`.
   Set **Allowed Hosts** to exactly `api.moonshot.ai`; omitting hosts leaves the secret unrestricted.
   A Kimi Code subscription credential is not interchangeable with an Open Platform key.

   v0 secrets are organization-scoped. Provisioning requires `manage:secrets`.
   The runtime Daytona key needs `write:sandboxes` to mount an existing secret and `delete:sandboxes` for cleanup, not `manage:secrets`.

4. In `src/index.ts`, delete this entire startup validator:

   ```typescript
   if (!process.env.SANDBOX_KIMI_API_KEY) {
     console.error('Error: SANDBOX_KIMI_API_KEY environment variable is not set')
     console.error('Get a Kimi API key from https://platform.kimi.ai/console/api-keys')
     process.exit(1)
   }
   ```

   Keep the `DAYTONA_API_KEY` validator.

5. Replace the sandbox creation call in `src/index.ts` with:

   ```typescript
   sandbox = await daytona.v0.create({
     envVars: {
       KIMI_BASE_URL: 'https://api.moonshot.ai/v1',
       KIMI_MODEL_NAME: 'kimi-k3',
     },
     secrets: { KIMI_API_KEY: 'kimi-api-key' },
   })
   ```

   The mapping is **sandbox environment variable → stored secret name**.
   Keep `KIMI_BASE_URL` and `KIMI_MODEL_NAME` as non-sensitive configuration; the legacy CLI requires all three variables.

## Run

```bash
npm run start
```

Then type a prompt at the `User:` prompt and watch the agent stream its work. Press Ctrl+C to exit.

## What's happening

After the local adaptation, the script mounts a named secret as `KIMI_API_KEY` and supplies `KIMI_BASE_URL` and `KIMI_MODEL_NAME` through `envVars`. The legacy CLI builds its provider from all three variables in a fresh sandbox; without the base URL or model, it reports "LLM not set". This example uses `https://api.moonshot.ai/v1` and `kimi-k3`. If you change the endpoint in `src/index.ts`, update the secret's exact allowed host too. `GET https://api.moonshot.ai/v1/models` lists models available to your Open Platform key. The script installs `kimi-cli` with pip and confirms the binary with `"$HOME/.local/bin/kimi" --version`; this does not establish compatibility with the replacement CLI.

Each turn opens a PTY in the sandbox. Rather than run Kimi as a child of that shell, the script tells the shell to `exec` Kimi, which makes Kimi take over the shell's process. This buys two things. First, the output you see is exactly what Kimi prints, with no shell prompt or echoed command around it, so it looks the same as running Kimi on your own machine. Second, because Kimi replaced the shell, the PTY closes the moment Kimi exits, which is how the script knows the turn has finished. A short readiness marker is printed right before `exec`; the script hides everything up to that marker (the shell's echoed launch line) and streams every byte after it.

Every prompt runs `kimi -p "<prompt>" --yolo`: `-p` processes a single prompt and exits, and `--yolo` auto-approves tool calls so the run never blocks on a confirmation. Every turn after the first adds `-C`, which continues the most recent session from the working directory, so context carries across prompts even though each turn is a separate CLI invocation. Kimi persists those sessions inside the sandbox. Ctrl+C or a caught error attempts sandbox deletion. Confirm deletion in the Daytona Dashboard after another exit path or failed cleanup.

## Credential Boundaries

After the local adaptation, Kimi receives a placeholder as `KIMI_API_KEY`.
Daytona substitutes the literal placeholder only in outbound HTTPS request headers to `api.moonshot.ai`, not bodies or query strings.
The host allowlist does not restrict API actions or charges; sandbox code can still use the allowed Moonshot service.
Use provider-side permissions and spending limits. The secret name is not a permission boundary.
See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets/#substitution-scope).

## Example Output

> **Note:** The real output is more verbose - the CLI also prints the full contents of the files the agent writes and every verification command it runs while it works. The transcript below is trimmed to the tool summaries, the rendered QR codes, and the agent's responses for readability. Both codes scan: point your phone at them (most scanners handle the light-on-dark inversion of terminal themes automatically).

```
$ npm run start
Creating sandbox...
Installing Kimi CLI...
Starting Kimi CLI...

Agent ready. Press Ctrl+C at any time to exit.

User: Write a Python script qr.py from scratch - standard library only, absolutely no QR or imaging libraries - that encodes the URL https://daytona.io as a real QR code (byte mode, error correction level L, proper data masking with penalty scoring), and prints it to the terminal using '██' (two full blocks) for dark modules and two spaces for light modules, with a 4-module quiet zone. Run it and include the rendered QR code verbatim in your final response, plus one line stating which QR version and mask pattern you used.

• Used WriteFile (qr.py)
  [tool calls trimmed: the agent wrote the encoder, re-derived the Reed-Solomon generator
   polynomial from first principles, fixed a version-capacity bug and a format-info placement
   bug it found itself, and round-tripped all 8 mask patterns before presenting the result]
• Used Shell (cd /home/daytona && python3 qr.py)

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
• Used Shell (cd /home/daytona && python3 qr.py)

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
- [Daytona Documentation](https://www.daytona.io/docs/)
