# Goose CLI Coding Agent with Daytona

A headless coding agent powered by the open source [Goose](https://goose-docs.ai/) CLI running inside secure [Daytona sandboxes](https://www.daytona.io/), streaming its task output back to your terminal in real time.

> Note: Your OpenAI API key never enters the sandbox. It is stored as a [Daytona Secret](#openai-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to OpenAI.

## Features

- **Secure sandbox execution:** The Goose CLI and any code it runs stay inside an isolated Daytona sandbox.
- **Fully headless:** Runs non-interactively with a fixed provider/model and auto-approved tool calls - no setup wizard, no permission prompts.
- **Streaming output:** Parses the CLI's `stream-json` events for real-time message and tool activity.
- **Session continuity:** Once a turn completes, later prompts resume Goose's most recent session (`--resume`) for multi-turn context.
- **Preview URLs for servers:** A Daytona-aware system prompt tells Goose to write server-start commands to a script instead of running them, so they can be started outside the turn and exposed via a [Daytona preview URL](https://www.daytona.com/docs/preview).

## Prerequisites

- Node.js 22.15 or newer

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `OPENAI_API_KEY`: Your OpenAI API key, used as Goose's model provider. Get it from [OpenAI Platform](https://platform.openai.com/api-keys). It is read only when the `openai-api-key` Daytona Secret does not exist yet, to create it; once the Secret exists, the key is not sent anywhere and you can remove it from `.env`. Leave it empty if you created the Secret in the Daytona Dashboard

## OpenAI API key as a Daytona Secret

Goose reads `OPENAI_API_KEY` inside the sandbox, but any code running there, including the agent itself, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `openai-api-key`. Only if it does not exist yet, it creates it from `OPENAI_API_KEY`, allowed only for `api.openai.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `OPENAI_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key. The `GOOSE_*` variables carry no credentials and stay plain environment variables.
3. Goose sends the placeholder in the `Authorization` header of its HTTPS requests to `api.openai.com`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. The allowed domain does not limit OpenAI API operations or charges. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `openai-api-key` Secret only if its allowed domains are exactly `api.openai.com`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets), create `openai-api-key` in the project where the example creates its sandbox, with your OpenAI key as its value and `api.openai.com` as its only allowed domain, and leave `OPENAI_API_KEY` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard. Changing `OPENAI_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `OPENAI_API_KEY`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds the raw key or `write:secrets`. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and add your API keys (see [Environment Variables](#environment-variables)):

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   OPENAI_API_KEY=your_openai_key
   ```

## Run

```bash
npm run start
```

Then type a prompt at the `User:` prompt and watch the agent stream its work. Press Ctrl+C to exit.

## What's happening

The script uses the Daytona v2 API (`daytona.v2`). It first creates the `openai-api-key` Daytona Secret, or checks an existing one (see [OpenAI API key as a Daytona Secret](#openai-api-key-as-a-daytona-secret)). The Goose installer unpacks a `.tar.bz2` archive and the default Daytona v2 sandbox image has no `bzip2`, so the script first registers the official `node:22-bookworm` image with `daytona.v2.images.pull()` (pulling the same reference again returns the image already registered); the image also gives the agent Python and Node.js. It creates a sandbox from that image with the Secret attached as `OPENAI_API_KEY`, and `GOOSE_PROVIDER=openai` and `GOOSE_MODEL=gpt-4o` set at create time, so Goose has a provider configured without ever running its interactive `goose configure` wizard. `GOOSE_MODE=auto` auto-approves tool calls so a turn never blocks on a confirmation prompt, and `GOOSE_DISABLE_KEYRING=1` makes Goose use file-based secret storage instead of a desktop keyring that doesn't exist in the sandbox. The sandbox gets a one-hour lifetime (`lifecyclePolicy`), after which Daytona deletes it even if the script never cleans up, and no idle timeout, not even a project default, so a long turn or a pause between prompts cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions.

It installs Goose with the official install script, passing `CONFIGURE=false` so the installer skips its trailing interactive `goose configure` step (which would otherwise try to read from a controlling terminal that doesn't exist in the sandbox's exec environment and fail), and checks `goose --version` so a failed download stops the setup instead of hanging the first prompt. It then opens a single PTY for the whole conversation, running a shell in the sandbox user's home directory (`/root`), and runs `goose run --output-format stream-json --text "<prompt>"` for each turn, adding `--resume` once a turn has completed so Goose continues its most recent session. Each turn prints `Thinking...` while Goose starts up and reaches the model. `--output-format stream-json` emits newline-delimited JSON events that are parsed and printed live: assistant text streams as it arrives, tool calls (`toolRequest` blocks in assistant messages) print as `[tool] <name>: <argument>` the moment Goose makes them (the command for `shell`, the file path for file tools, or the relevant argument of other tools), and failed tool results (`toolResponse` blocks, which come back in user messages) print as `[tool error] ...`. Goose reports a turn's outcome with a `complete` event, or with an `error` event when the provider rejects the request (bad key, quota, etc.), which prints as `Failed: ...`. Each command is followed by a `printf` that reports Goose's exit code as one more JSON line, so a turn also ends when Goose exits without either event, for example on a setup error it prints as plain text. When the script exits, it deletes the sandbox and waits for the delete to finish: on Ctrl+C, when the input ends (Ctrl+D or the end of piped input, after the current turn), on `SIGTERM` or a closed terminal, and on an error.

Before the first turn, a Daytona-aware system prompt is sent via Goose's native `--system` flag (only once - Goose carries it forward as part of the session `--resume` continues). It tells Goose the preview URL pattern for the sandbox and, critically, not to run servers directly: `goose run` is a one-shot command that blocks until it exits, so a foreground dev server started inside a turn would never let that turn (or the whole prompt loop) complete. Instead, Goose is told to run servers on a port between 3000 and 9999, bound to `0.0.0.0` and accepting any `Host` header (preview requests arrive with an internal one, so for Vite that means `server.allowedHosts: true`, added to the project's existing Vite config), and to write the server-start command to `$HOME/start.sh` (`/root/start.sh`). After every turn, the script moves that file out of the way (so each server starts once, not again after every later turn) and, if there was one, starts it as a background process with `sandbox.process.start()` - outside Goose entirely - so the server keeps running while the conversation continues. Once the server listens, the script exposes its port as a private preview URL: the link Goose shares opens in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default). Deleting the sandbox on exit also stops those servers.

## Example Output

````
$ npm run start
Created Daytona Secret 'openai-api-key' for api.openai.com
Creating sandbox...
Installing Goose CLI...
Starting Goose CLI...

Agent ready. Press Ctrl+C at any time to exit.

User: Write a Python script fib.py that prints the first 10 Fibonacci numbers on one line, run it, and show me the output
Thinking...
[tool] write: /root/fib.py
[tool] shell: python3 /root/fib.py
Here is the output of the first 10 Fibonacci numbers on one line:

```
0 1 1 2 3 5 8 13 21 34
```
User: What was the last number fib.py printed? Answer in one short sentence.
Thinking...
The last number printed by `fib.py` was 34.
User: Create an index.html that says Hello from Goose on Daytona and serve the current directory with Python's http.server on port 8000
Thinking...
[tool] write: /root/index.html
[tool] write: /root/start.sh
The `index.html` file has been created, and the server is set to run on port 8000. You can view it [here](https://8000-<sandbox-id>.<region>.daytonaproxy03.net).
Running `python3 -m http.server 8000` in the background...
User:
````

In the last turn, Goose writes the server's start command to `/root/start.sh` instead of running it; the script then starts that command as a background process and exposes its port, and the preview URL serves the page.

## References

- [Goose Documentation](https://goose-docs.ai/docs/)
- [Goose CLI Reference](https://goose-docs.ai/docs/guides/goose-cli-commands)
- [Daytona Documentation](https://www.daytona.com/docs/)
