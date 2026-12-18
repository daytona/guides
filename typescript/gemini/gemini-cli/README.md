# Gemini CLI Coding Agent with Daytona

A headless coding agent powered by the [Gemini CLI](https://geminicli.com/) running inside secure [Daytona sandboxes](https://www.daytona.io/), streaming its task output back to your terminal in real time.

## Features

- **Secure sandbox execution:** The Gemini CLI and any code it runs stay inside an isolated Daytona sandbox.
- **Fully headless:** Runs non-interactively with no browser OAuth and no permission prompts.
- **Streaming output:** Parses the CLI's `stream-json` events for real-time tool and message activity.
- **Session continuity:** Reuses the Gemini session across prompts (`-r`) for multi-turn context.

## Prerequisites

- Node.js 22.15 or newer
- A Daytona API key from [Daytona Dashboard](https://app.daytona.io/dashboard/keys)
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env`. Keep only the host's Daytona credential for runtime; remove `SANDBOX_GEMINI_API_KEY`:

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   ```

3. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), create the organization Secret `gemini-api-key` with your Gemini key. Set allowed hosts to exactly `generativelanguage.googleapis.com`. Omitting hosts leaves the Secret unrestricted.

   Provisioning requires `manage:secrets`. The runtime Daytona key needs `write:sandboxes` to mount an existing Secret and `delete:sandboxes` for cleanup, not `manage:secrets`.

4. Apply these local edits **before running**. The checked-in executable still passes a raw key and validates it at startup.

   Delete this entire block from `src/index.ts`:

   ```typescript
   if (!process.env.SANDBOX_GEMINI_API_KEY) {
     console.error('Error: SANDBOX_GEMINI_API_KEY environment variable is not set')
     console.error('Get a free Gemini API key from https://aistudio.google.com/apikey')
     process.exit(1)
   }
   ```

   Keep the `DAYTONA_API_KEY` validation. Replace the three-line comment starting `// Inject the Gemini API key` with `// Mount GEMINI_API_KEY from a named Secret for headless authentication.` Keep the workspace-trust comments.

   Replace the sandbox creation call with this SDK 2.1.0 `v0` call:

   ```typescript
   sandbox = await daytona.v0.create({
     envVars: { GEMINI_CLI_TRUST_WORKSPACE: 'true' },
     secrets: { GEMINI_API_KEY: 'gemini-api-key' },
   })
   ```

   The mapping is **sandbox environment variable → stored Secret name**. Workspace trust is ordinary configuration, not a credential.

The CLI receives a placeholder as `GEMINI_API_KEY`. This guide's v0 flow substitutes it in the outbound HTTPS `x-goog-api-key` header to `generativelanguage.googleapis.com`, not bodies or `key=` query parameters. Sandbox code can still call the allowed Gemini service and incur charges; the host allowlist does not restrict API actions. Keep `DAYTONA_API_KEY` on the host. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

## Run

```bash
npm run start
```

Then type a prompt at the `User:` prompt and watch the agent stream its work. Press Ctrl+C to exit.

## What's happening

After the local edits above, the script creates a Daytona sandbox with the named Secret mounted as `GEMINI_API_KEY` and plain `GEMINI_CLI_TRUST_WORKSPACE=true` configuration. The CLI authenticates headlessly and bypasses the workspace-trust prompt that would otherwise block a fresh directory. It installs `@google/gemini-cli` in the sandbox, then opens a PTY and runs `gemini -p "<prompt>" --yolo --output-format stream-json` for each turn. `--yolo` auto-approves tool calls. The session ID from the `init` event is reused with `-r` for multi-turn continuity, and normal cleanup deletes the sandbox.


## Example Output

```
$ npm run start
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
- [Daytona Documentation](https://www.daytona.io/docs/)
