# Gemini CLI Coding Agent with Daytona

A headless coding agent powered by the [Gemini CLI](https://geminicli.com/) running inside secure [Daytona sandboxes](https://www.daytona.io/), streaming its task output back to your terminal in real time.

> Note: Your Gemini API key never enters the sandbox. It is stored as a [Daytona Secret](#gemini-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to the Gemini API.

## Features

- **Secure sandbox execution:** The Gemini CLI and any code it runs stay inside an isolated Daytona sandbox.
- **Fully headless:** Runs non-interactively with no browser OAuth and no permission prompts.
- **Streaming output:** Parses the CLI's `stream-json` events for real-time tool and message activity.
- **Session continuity:** Reuses the Gemini session across prompts (`-r`) for multi-turn context.

## Prerequisites

- Node.js 22.15 or newer
- A Daytona API key from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `GEMINI_API_KEY`: Your Gemini API key, needed by the Gemini CLI. Get a free one from [Google AI Studio](https://aistudio.google.com/apikey). It is read only when the `gemini-api-key` Daytona Secret does not exist yet, to create it; once the Secret exists, the key is not sent anywhere and you can remove it from `.env`. Leave it empty if you created the Secret in the Daytona Dashboard

## Gemini API key as a Daytona Secret

The Gemini CLI reads `GEMINI_API_KEY` inside the sandbox, but any code running there, including the agent itself, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `gemini-api-key`. Only if it does not exist yet, it creates it from `GEMINI_API_KEY`, allowed only for `generativelanguage.googleapis.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `GEMINI_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key.
3. The Gemini CLI sends the placeholder in the `x-goog-api-key` header of its HTTPS requests to `generativelanguage.googleapis.com`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. The allowed domain does not limit what the key can do at the Gemini API. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `gemini-api-key` Secret only if its allowed domains are exactly `generativelanguage.googleapis.com`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets) in the project where the example creates its sandbox, create `gemini-api-key` with your Gemini key as its value and `generativelanguage.googleapis.com` as its only allowed domain, and leave `GEMINI_API_KEY` empty. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard. Changing `GEMINI_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `GEMINI_API_KEY`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds the raw key or `write:secrets`. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and add your API keys:

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   GEMINI_API_KEY=your_gemini_key
   ```

## Run

```bash
npm run start
```

Then type a prompt at the `User:` prompt and watch the agent stream its work. Press Ctrl+C to exit.

## What's happening

The script uses the Daytona v2 API (`daytona.v2`). It first creates the `gemini-api-key` Daytona Secret, or checks an existing one (see [Gemini API key as a Daytona Secret](#gemini-api-key-as-a-daytona-secret)). The default Daytona v2 sandbox image has no Node.js, so the script then registers the official `node:22-bookworm` image with `daytona.v2.images.pull()` (pulling the same reference again returns the image already registered). It creates a sandbox from that image with the Secret attached as `GEMINI_API_KEY` and `GEMINI_CLI_TRUST_WORKSPACE=true` set at create time, so the Gemini CLI authenticates headlessly (skipping browser OAuth) and bypasses the workspace-trust prompt that would otherwise block runs in a fresh directory. The sandbox gets a one-hour lifetime (`lifecyclePolicy`), after which Daytona deletes it even if the script never cleans up, and no idle timeout, not even a project default, so a long turn or a pause between prompts cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions. The script installs `@google/gemini-cli` in the sandbox, then opens a PTY running a shell in the sandbox user's home directory (`/root`) and runs `gemini -p "<prompt>" --yolo --output-format stream-json` for each turn. `--yolo` auto-approves tool calls so the run never blocks on a permission prompt, and `--output-format stream-json` emits newline-delimited JSON events that are parsed and printed live. Once a turn succeeds, the session ID from its `init` event is reused with `-r` for multi-turn continuity. After each command the script prints Gemini's exit code as one more JSON line, so a turn also ends when the CLI exits without a `result` event (for example when it cannot resume a session) and the CLI's plain-text error is shown. When the script exits, it deletes the sandbox and waits for the delete to finish: on Ctrl+C, when the input ends (Ctrl+D or the end of piped input, after the current turn), on `SIGTERM` or a closed terminal, and on an error.

## Example Output

```
$ npm run start
Created Daytona Secret 'gemini-api-key' for generativelanguage.googleapis.com
Creating sandbox...
Installing Gemini CLI...
Starting Gemini CLI...

Agent ready. Press Ctrl+C at any time to exit.

User: Write a Python script mandelbrot.py that renders the Mandelbrot set as ASCII art roughly 40 columns by 20 rows, then run it and show the rendered output
[tool] write_file
[tool] run_shell_command
[tool] replace
[tool] run_shell_command
I have successfully created and executed the Python script mandelbrot.py to render the Mandelbrot set as ASCII art.

               ......-:@...
                .......:%+:....
              ........:*@@*:....
             .....+-:--=@@-:::::.
           .......:@%@@@@@@@@=#+..
        .........==@@@@@@@@@@@+:..
     .....-::::::%@@@@@@@@@@@@@%:..
  .......:-@*@%--@@@@@@@@@@@@@@%:..
 .......::%@@@@@+@@@@@@@@@@@@@@#...
 ..-:.::+@@@@@@@@@@@@@@@@@@@@@@:...
 ..-:.::+@@@@@@@@@@@@@@@@@@@@@@:...
 .......::%@@@@@+@@@@@@@@@@@@@@#...
  .......:-@*@%--@@@@@@@@@@@@@@%:..
     .....-::::::%@@@@@@@@@@@@@%:..
        .........==@@@@@@@@@@@+:..
           .......:@%@@@@@@@@=#+..
             .....+-:--=@@-:::::.
              ........:*@@*:....
                .......:%+:....
                  ......-:@...

User:
```

> **Why the extra steps?** The agent wrote `mandelbrot.py` and ran it, then made a small `replace` edit and ran it again to refine the rendering. A single `write_file` plus `run_shell_command` already satisfies the prompt; the extra edit-and-rerun is the agent choosing to improve its own output.

## References

- [Gemini CLI Documentation](https://geminicli.com/docs/)
- [Daytona Documentation](https://www.daytona.com/docs/)
