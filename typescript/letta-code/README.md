# Letta Code Agent

## Overview

This example runs a Letta Code agent inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview URLs](https://www.daytona.com/docs/preview).

> Note: Your Letta API key never enters the sandbox. It is stored as a [Daytona Secret](#letta-api-key-as-a-daytona-secret), and the sandbox only gets a placeholder that Daytona replaces with the real key on requests to Letta.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Letta Code integration:** Includes the full capabilities of Letta Code, including reading and editing code files, running shell commands, and persistent memory.
- **Stateful Agents:** Letta Code uses stateful agents under the hood (with the Letta API), which have built-in memory that carries across the turns of a session. While the script runs, the agent can also be viewed in Letta's [Agent Development Environment](https://app.letta.com/); the script deletes it on exit.
- **Preview deployed apps:** Use Daytona preview URLs to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required
- **Letta account:** Letta Cloud runs the agent and its model calls. On the Free plan, model calls need credits or a connected model provider key (BYOK), and an organization can keep at most 3 agents. The script creates one agent per run and deletes it on exit.

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys). It needs the `write:sandboxes`, `delete:sandboxes` and `read:secrets` permissions, plus `write:secrets` if the example should create the Secret for you
- `LETTA_API_KEY`: Required. Your Letta API key. Get it from [Letta Platform](https://app.letta.com/api-keys). The script uses it on your machine to delete the Letta agent on exit, so keep it in `.env` even after the Secret exists. It is sent to Daytona only when the `letta-api-key` Daytona Secret does not exist yet, to create it, and it never enters the sandbox. If you created the Secret in the Daytona Dashboard, use a key from the same Letta organization
- `LETTA_MODEL` (optional): The model handle the agent runs on. Defaults to `openai/gpt-5.4-mini`; any model your Letta organization can use works (`GET https://api.letta.com/v1/models/` lists their handles).

Copy `.env.example` to `.env` and fill in these variables.

## Letta API key as a Daytona Secret

Letta Code reads `LETTA_API_KEY` inside the sandbox, but any code running there, including the agent itself, could read a real key passed as a plain environment variable. Instead, the example stores the key as a [Daytona Secret](https://www.daytona.com/docs/secrets) and attaches it to the sandbox by name:

1. Before creating the sandbox, `src/secret.ts` looks up the project Secret `letta-api-key`. Only if it does not exist yet, it creates it from `LETTA_API_KEY`, allowed only for `api.letta.com`. An existing Secret is never overwritten.
2. The sandbox gets the Secret as `LETTA_API_KEY`, which holds an opaque placeholder (`dtns_...`), not the key.
3. Letta Code sends the placeholder in the `Authorization` header of its HTTPS requests to `api.letta.com`, and Daytona's outbound proxy swaps in the real key. A request to any other host never receives the real key. See [substitution scope](https://www.daytona.com/docs/secrets#substitution-scope).

The example attaches an existing `letta-api-key` Secret only if its allowed domains are exactly `api.letta.com`, and stops otherwise, so the key can never reach a host that code in the sandbox controls.

The script on your machine still uses the raw key for one request: on exit, it deletes the Letta agent with `DELETE https://api.letta.com/v1/agents/{id}`. That request goes from your machine straight to Letta, so the key still never enters the sandbox.

To create the Secret yourself instead, for example with a `DAYTONA_API_KEY` that lacks `write:secrets`, open [Daytona Secrets](https://app.daytona.com/dashboard/secrets) in the project where the example creates its sandbox (Secrets are project-scoped) and create `letta-api-key` with your Letta key as its value and `api.letta.com` as its only allowed domain. Keep `LETTA_API_KEY` in `.env`: the script needs it to delete the agent, and does not send it to Daytona while the Secret exists. A `DAYTONA_API_KEY` without `read:secrets` gets a `403` when the example looks up the Secret, before any sandbox is created (attaching the Secret needs that permission too); key permissions cannot change after creation, so create a new key in the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

To rotate the key, update the Secret's value in the dashboard and `LETTA_API_KEY` in `.env`. Changing `LETTA_API_KEY` in `.env` does not update an existing Secret. With a key that has `delete:secrets` and `write:secrets`, you can also [delete the Secret](https://www.daytona.com/docs/secrets#delete-a-secret) after the example's sandbox is gone and run the example again with the new `LETTA_API_KEY`; without them, recreate the Secret in the dashboard instead.

In a production app, create the Secret once (dashboard, `daytona secret set`, or an admin script) and let the service only attach it by name, so it never holds `write:secrets` or sends the raw key to Daytona. Secret names are not an access boundary: a key with `write:sandboxes` and `read:secrets` can attach any Secret in the project, so keep Secrets that only some services may use in a separate project. This example creates it inline to keep the quickstart to one command.

## Getting Started

### Setup and Run

1. Install dependencies:

   ```bash
   npm install
   ```

2. Run the example:

   ```bash
   npm run start
   ```

## How It Works

When this example is run, the agent follows the following workflow:

1. The `letta-api-key` Daytona Secret is created, or an existing one is checked (see [Letta API key as a Daytona Secret](#letta-api-key-as-a-daytona-secret)).
2. A new Daytona sandbox is created from the official `node:22-bookworm` image, because Letta Code is an npm package and the default Daytona v2 image has no Node.js, with the Secret attached as `LETTA_API_KEY`. Its lifecycle policy (`lifecyclePolicy`) deletes it one hour after creation, even if the script never cleans up, and sets no idle timeout, not even a project default, so a long turn or a pause between prompts cannot delete it sooner; raise `timeoutSeconds` in `src/index.ts` for longer sessions.
3. Letta Code `0.34.110` is installed in the sandbox. The sandbox sets `DISABLE_AUTOUPDATER=1`, because Letta Code otherwise updates itself to the latest release every time it starts.
4. Letta Code is launched in [bidirectional headless mode](https://docs.letta.com/letta-code/headless#bidirectional-mode) in a PTY that runs it from the sandbox user's home directory (`/root`). `--new-agent` creates a new agent on the chosen model (`-m`) with a Daytona-specific system prompt (`--system-custom`), and `--yolo` approves its tool calls. The system prompt asks the agent to create new projects in their own folder without a git repository (Letta Code otherwise asks for one), gives it the preview URL pattern, and asks it to run servers on a port between 3000 and 9999, bound to `0.0.0.0` and accepting any `Host` header (preview requests arrive with an internal one, so for Vite that means `server.allowedHosts: true`, added to the project's existing Vite config). If Letta Code exits, for example because it cannot authenticate, the script prints its output and deletes the sandbox.
5. User queries are passed to the agent as JSON. Every query goes to the same agent and conversation, so the agent remembers earlier turns. The JSON responses are parsed: each tool call is shown as it starts, and the agent's final response is displayed when the turn ends. An error, such as a model the organization cannot use or missing credits, is shown and also ends the turn.
6. After each query, every port between 3000 and 9999 that a service listens on is exposed as a private preview URL. The links the agent shares open in your browser after you sign in to Daytona. To share a preview with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a [signed preview URL](https://www.daytona.com/docs/preview#create-signed-preview-urls) with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed URLs expire after 60 seconds by default).
7. When the script exits, it deletes the sandbox, then deletes the Letta agent through the Letta API from your machine, so repeated runs don't hit the plan's agent limit, and waits for both deletes to finish: on Ctrl+C, when the input ends (Ctrl+D or the end of piped input, after the current prompt), on `SIGTERM` or a closed terminal, after Letta Code exits, and after an error. If the script is killed in a way it cannot handle, for example with `SIGKILL`, the lifecycle policy still deletes the sandbox, but the Letta agent stays in your organization; delete it in the [Agent Development Environment](https://app.letta.com/).

## Example Output

```
Created Daytona Secret 'letta-api-key' for api.letta.com
Creating sandbox...
Installing Letta Code...
Starting Letta Code...
Initializing agent...
Agent initialized. Press Ctrl+C at any time to exit.

User: Remember this codeword for later: LYNX-9. Create a tiny Python web server at /root/app/server.py (standard library only) on port 3000 that answers GET / with the plain text 'hello from letta'. Start it in the background so it keeps running after your turn, check that it responds, and give me the preview URL.
Thinking...

🔧 Create and start the Python web server
🔧 Create and start the Python web server
🔧 Verify the server responds
Done — server is running.

Preview URL: https://3000-<sandbox-id>.ash-1.daytonaproxy03.net/

Codeword noted: LYNX-9

User: What codeword did I give you in my first message, and which port is your server listening on? Answer from memory without running any tools.
Thinking...

LYNX-9, port 3000.

User: ^C
Cleaning up...
```

## License

See the main project LICENSE file for details.

## References

- [Letta Code Documentation](https://docs.letta.com/letta-code/)
- [Letta Code CLI Reference](https://docs.letta.com/letta-code/cli-reference)
- [Daytona Documentation](https://www.daytona.com/docs)
