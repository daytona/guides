# Letta Code Agent

## Overview

This example runs a Letta Code agent inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview links](https://www.daytona.io/docs/en/preview-and-authentication/#fetching-a-preview-link).

The recommended setup below mounts a named Daytona Secret. The unmodified source still passes a raw Letta key into the sandbox.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Letta Code integration:** Includes the full capabilities of Letta Code, including reading and editing code files, running shell commands, and persistent memory.
- **Stateful Agents:** Letta Code uses stateful agents under the hood (with the Letta API), which have built-in memory and can be resumed across sandbox sessions. Agents can also be viewed in Letta's [Agent Development Environment](https://app.letta.com/).
- **Preview deployed apps:** Use Daytona preview links to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Recommended Setup: Daytona Secrets

Apply this local adaptation before running the example.
The example pins `@daytona/sdk` 2.1.0, which exposes sandbox creation through `daytona.v0`.

1. Copy `.env.example` to `.env`. Remove `SANDBOX_LETTA_API_KEY` and keep only the host's Daytona credential:

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   ```

   Get the Daytona key from the [Daytona Dashboard](https://app.daytona.io/dashboard/keys).
   Keep `DAYTONA_API_KEY` on the trusted host; never pass it into the sandbox.

2. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), select the organization that will own the sandbox.
   Create `letta-api-key` with your [Letta API key](https://app.letta.com/api-keys) as its value.
   Set **Allowed Hosts** to exactly `api.letta.com`; omitting hosts leaves the secret unrestricted.

   v0 secrets are organization-scoped. Provisioning requires `manage:secrets`.
   The runtime Daytona key needs `write:sandboxes` to mount an existing secret and `delete:sandboxes` for cleanup, not `manage:secrets`.

3. In `src/index.ts`, delete the `// Check for Letta API key` comment and this entire startup validator:

   ```typescript
   if (!process.env.SANDBOX_LETTA_API_KEY) {
     console.error('Error: SANDBOX_LETTA_API_KEY environment variable is not set')
     console.error('Please create a .env file with your Letta API key')
     process.exit(1)
   }
   ```

   Keep the `DAYTONA_API_KEY` validator.

4. Replace the sandbox creation call in `src/index.ts` with:

   ```typescript
   sandbox = await daytona.v0.create({
     secrets: { LETTA_API_KEY: 'letta-api-key' },
   })
   ```

   The mapping is **sandbox environment variable → stored secret name**, not the raw key.

## Run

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

1. A new Daytona sandbox is created.
2. Letta Code is installed in the sandbox.
3. Letta code is launched in [bidirectional headless mode](https://docs.letta.com/letta-code/headless#bidirectional-mode) with a Daytona-specific system prompt.
4. User queries are passed to the agent as JSON, and JSON responses are parsed and displayed to the user.
5. Ctrl+C or a caught error attempts sandbox deletion. Confirm deletion in the Daytona Dashboard after another exit path or failed cleanup.

## Credential Boundaries

After the local adaptation, Letta Code receives a placeholder as `LETTA_API_KEY`.
Daytona substitutes the literal placeholder only in the outbound HTTPS `Authorization` header to `api.letta.com`, not bodies or query strings.
The host allowlist does not restrict API actions or charges; sandbox code can still use the allowed Letta service.
Use provider-side permissions and spending limits. The secret name is not a permission boundary.
See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets/#substitution-scope).

## Example Output

```
Creating sandbox...
Installing Letta Code...
Starting Letta Code...
Initializing agent...
Agent initialized. Press Ctrl+C at any time to exit.

You: make and run a lunar lander web server
Thinking...

🔧 TodoWrite
🔧 Write /home/daytona/workspace/index.html
🔧 TodoWrite
🔧 Start HTTP server on port 8000
🔧 BashOutput
🔧 TodoWrite
Perfect! 🚀 Your Lunar Lander game is now running!

Play the game here: https://8000-1a1ebb4b-e521-4881-87bf-494777570a8a.proxy.daytona.works

## How to Play:
- ↑ / W - Fire main thruster (slow descent)
- ← / A - Fire left thruster (move right)
- → / D - Fire right thruster (move left)

## Objective:
Land on the green landing pad with:
- Vertical speed < 2 m/s
- Horizontal speed < 1 m/s

Watch your fuel! You start with 1000 units and each thruster burns fuel. The lander starts with some horizontal drift to make it challenging. Good luck, astronaut! 🌙
```

## License

See the main project LICENSE file for details.

## References

- [Letta Code Documentation](https://docs.letta.com/letta-code/)
- [Letta Code CLI Reference](https://docs.letta.com/letta-code/cli-reference)
- [Daytona Documentation](https://www.daytona.io/docs)
