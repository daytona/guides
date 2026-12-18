# OpenCode Server

## Overview

This example runs an [OpenCode](https://opencode.ai/docs/sdk/) coding agent inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview links](https://www.daytona.io/docs/en/preview-and-authentication/#fetching-a-preview-link).

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **OpenCode integration:** The OpenCode server runs in the sandbox while the host attaches via the SDK, enabling full agent capabilities including reading and editing code files, and running shell commands.
- **Preview deployed apps:** Use Daytona preview links to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.io/dashboard/keys)

Create a `.env` file in the project directory with these variables.

### Optional Paid Provider: Mount a Named Secret

The default OpenCode provider offers free models without a personal provider key. No provider Secret is required for that path. Model calls run in the sandbox's OpenCode server, not the host SDK client.

For Anthropic, apply these local edits before running:

1. In [Daytona Secrets](https://app.daytona.io/dashboard/secrets), create `anthropic-api-key` in the organization that will own the sandbox. Store your Anthropic API key there.
2. Set allowed hosts to exactly `api.anthropic.com`. Omitting hosts leaves the secret unrestricted.
3. In `src/index.ts`, replace the sandbox creation call:

   ```typescript
   sandbox = await daytona.v0.create({
     public: true,
     secrets: { ANTHROPIC_API_KEY: 'anthropic-api-key' },
   })
   ```

4. In `src/server.ts`, replace `opencodeConfig` with:

   ```typescript
   const opencodeConfig = JSON.stringify({
     $schema: 'https://opencode.ai/config.json',
     model: 'anthropic/claude-sonnet-4-5',
     default_agent: 'daytona',
     agent: {
       daytona: {
         description: 'Daytona sandbox-aware coding agent',
         mode: 'primary',
         prompt: systemPrompt,
       },
     },
   })
   ```

The checked-in source pins `@daytona/sdk` 2.1.0 and does not mount provider Secrets until you apply these edits. There is no provider-key startup validator to remove. Keep `DAYTONA_API_KEY` in the host's `.env`; do not put the Anthropic key there or in a sandbox prompt.

Provisioning requires `manage:secrets`; the runtime key needs `write:sandboxes` to mount an existing organization-scoped secret and `delete:sandboxes` for cleanup, not `manage:secrets`. OpenCode sends the placeholder in the HTTPS `x-api-key` header to `api.anthropic.com`. The allowlist does not restrict API actions or charges. Other providers require their exact API hosts and unchanged header-based credentials; see [substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

**Public-server limitation:** The companion creates a public sandbox without OpenCode server authentication; the adaptation preserves that behavior. Anyone with access to its preview endpoint can submit prompts and use the mounted credential. Use a restricted demo key, protect access before using production credentials, and delete the sandbox after use.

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

1. A new Daytona sandbox is created (public so preview links are reachable).
2. OpenCode is installed in the sandbox and the server is started.
3. The host attaches via the OpenCode SDK and enters an interactive loop.
4. User queries are passed to the agent, tool events are streamed, and the result is displayed.
5. Ctrl+C or a caught error attempts sandbox deletion. Confirm deletion in the Daytona Dashboard after another exit path or failed cleanup.

## Example Output

```
Creating sandbox...
Installing OpenCode in sandbox...
Press Ctrl+C at any time to exit.
User: make a lunar lander web app
Thinking...
📝 Add /home/daytona/index.html
📝 Add /home/daytona/style.css
🔨 ✓ Run: ...
Built a playable lunar lander experience...

User:
Cleaning up...
```

## License

See the main project LICENSE file for details.

## References

- [OpenCode SDK](https://opencode.ai/docs/sdk/)
- [Daytona Documentation](https://www.daytona.io/docs)
