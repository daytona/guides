# Goose CLI Coding Agent with Daytona

A headless coding agent powered by the open source [Goose](https://goose-docs.ai/) CLI running inside secure [Daytona sandboxes](https://www.daytona.io/), streaming its task output back to your terminal in real time.

## Features

- **Secure sandbox execution:** The Goose CLI and any code it runs stay inside an isolated Daytona sandbox.
- **Fully headless:** Runs non-interactively with a fixed provider/model and auto-approved tool calls - no setup wizard, no permission prompts.
- **Streaming output:** Parses the CLI's `stream-json` events for real-time message and tool activity.
- **Session continuity:** Once a turn completes, later prompts resume Goose's most recent session (`--resume`) for multi-turn context.
- **Preview URLs for servers:** A Daytona-aware system prompt tells Goose to write server-start commands to a script instead of running them, so they can be started outside the turn and exposed via a Daytona preview URL.

## Prerequisites

- Node.js 22.15 or newer
- A Daytona API key from [Daytona Dashboard](https://app.daytona.io/dashboard/keys)
- An OpenAI API key from [OpenAI Platform](https://platform.openai.com/api-keys)

## Recommended Setup: Daytona Secrets

The unmodified source passes a raw OpenAI key into the sandbox. Apply this local adaptation before running it.
This adaptation targets the `daytona.v0` API available in `@daytona/sdk` 2.1.0. `package.json` declares `^2.1.0`, not an exact pin; a fresh install can select a newer compatible 2.x release. Check the resolved version before applying it.

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env`. Remove `SANDBOX_OPENAI_API_KEY` and keep only the host's Daytona credential:

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   ```

   Keep `DAYTONA_API_KEY` on the trusted host; never pass it into the sandbox.

3. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), select the organization that will own the sandbox.
   Create `openai-api-key` with your OpenAI key as its value. Set **Allowed Hosts** to exactly `api.openai.com`.
   Omitting hosts leaves the secret unrestricted.

   v0 secrets are organization-scoped. Provisioning requires `manage:secrets`.
   The runtime Daytona key needs `write:sandboxes` to mount an existing secret and `delete:sandboxes` for cleanup, not `manage:secrets`.

4. In `src/index.ts`, delete this entire startup validator:

   ```typescript
   if (!process.env.SANDBOX_OPENAI_API_KEY) {
     console.error('Error: SANDBOX_OPENAI_API_KEY environment variable is not set')
     console.error('Get an OpenAI API key from https://platform.openai.com/api-keys')
     process.exit(1)
   }
   ```

   Keep the `DAYTONA_API_KEY` validator.

5. Replace the three-line comment starting `// Inject the OpenAI key` with `// Mount the OpenAI Secret alongside ordinary headless provider configuration.` Keep the comments explaining `GOOSE_MODE` and `GOOSE_DISABLE_KEYRING`.

   Replace the sandbox creation call in `src/index.ts` with:

   ```typescript
   sandbox = await daytona.v0.create({
     envVars: {
       GOOSE_PROVIDER: 'openai',
       GOOSE_MODEL: 'gpt-4o',
       GOOSE_MODE: 'auto',
       GOOSE_DISABLE_KEYRING: '1',
     },
     secrets: { OPENAI_API_KEY: 'openai-api-key' },
   })
   ```

   The mapping is **sandbox environment variable → stored secret name**.
   Keep all four `GOOSE_*` variables: they are non-sensitive configuration for headless execution.

## Run

```bash
npm run start
```

Then type a prompt at the `User:` prompt and watch the agent stream its work. Press Ctrl+C to exit.

## What's happening

After the local adaptation, the script mounts the named secret as `OPENAI_API_KEY` alongside `GOOSE_PROVIDER=openai` and `GOOSE_MODEL=gpt-4o`. Goose has a provider configured without running its interactive `goose configure` wizard. `GOOSE_MODE=auto` auto-approves tool calls, and `GOOSE_DISABLE_KEYRING=1` avoids a desktop keyring that does not exist in the sandbox.

It installs Goose with the official install script, passing `CONFIGURE=false` so the installer skips its trailing interactive `goose configure` step (which would otherwise try to read from a controlling terminal that doesn't exist in the sandbox's exec environment and fail), and checks `goose --version` so a failed download stops the setup instead of hanging the first prompt. It then opens a single PTY for the whole conversation and runs `goose run --output-format stream-json --text "<prompt>"` for each turn, adding `--resume` once a turn has completed so Goose continues its most recent session. Each turn prints `Thinking...` while Goose starts up and reaches the model. `--output-format stream-json` emits newline-delimited JSON events that are parsed and printed live: assistant text streams as it arrives, tool calls (`toolRequest` blocks in assistant messages) print as `[tool] <name>: <argument>` the moment Goose makes them (the command for `shell`, the file path for file tools, or the relevant argument of other tools), and failed tool results (`toolResponse` blocks, which come back in user messages) print as `[tool error] ...`. Goose reports a turn's outcome with a `complete` event, or with an `error` event when the provider rejects the request (bad key, quota, etc.), which prints as `Failed: ...`. Each command is followed by a `printf` that reports Goose's exit code as one more JSON line, so a turn also ends when Goose exits without either event, for example on a setup error it prints as plain text. Ctrl+C or a caught error attempts sandbox deletion. Confirm deletion in the Daytona Dashboard after another exit path or failed cleanup.

Before the first turn, a Daytona-aware system prompt is sent via Goose's native `--system` flag (only once - Goose carries it forward as part of the session `--resume` continues). It tells Goose the preview URL pattern for the sandbox and, critically, not to run servers directly: `goose run` is a one-shot command that blocks until it exits, so a foreground dev server started inside a turn would never let that turn (or the whole prompt loop) complete. Instead, Goose is told to write the server-start command to `/home/daytona/start.sh`. After every turn, the script moves that file out of the way (so each server starts once, not again after every later turn) and, if there was one, runs it in a separate Daytona session with `runAsync: true` - outside Goose entirely - so the server keeps running in the background while the conversation continues. Those server sessions are cleaned up alongside the sandbox on exit.

## Credential Boundaries

After the local adaptation, Goose receives a placeholder as `OPENAI_API_KEY`.
This v0 adaptation substitutes the literal placeholder in the outbound HTTPS `Authorization` header to `api.openai.com`, not bodies or query strings.
The host allowlist does not restrict API actions or charges; sandbox code can still use the allowed OpenAI service.
Use provider-side permissions and spending limits. The secret name is not a permission boundary.
See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets/#substitution-scope).

## Example Output

````
$ npm run start
Creating sandbox...
Installing Goose CLI...
Starting Goose CLI...

Agent ready. Press Ctrl+C at any time to exit.

User: Write a Python script fib.py that prints the first 10 Fibonacci numbers on one line, run it, and show me the output
Thinking...
[tool] write: /home/daytona/fib.py
[tool] shell: python3 /home/daytona/fib.py
Here is the output of the first 10 Fibonacci numbers on one line:

```
0 1 1 2 3 5 8 13 21 34
```
User: What was the last number fib.py printed? Answer in one short sentence.
Thinking...
The last number printed by `fib.py` was 34.
User: Create an index.html that says Hello from Goose on Daytona and serve the current directory with Python's http.server on port 8000
Thinking...
[tool] write: /home/daytona/index.html
[tool] write: /home/daytona/start.sh
The `index.html` file has been created, and the server is set to run on port 8000. You can view it [here](https://8000-<sandbox-id>.daytonaproxy01.net).
Running `python3 -m http.server 8000` via session command...
User:
````

In the last turn, Goose writes the server's start command to `/home/daytona/start.sh` instead of running it; the script then starts that command in its own Daytona session, and the preview URL serves the page.

## References

- [Goose Documentation](https://goose-docs.ai/docs/)
- [Goose CLI Reference](https://goose-docs.ai/docs/guides/goose-cli-commands)
- [Daytona Documentation](https://www.daytona.io/docs/)
