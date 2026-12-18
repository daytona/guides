# Codex Agent

## Overview

This example runs an [OpenAI Codex](https://chatgpt.com/features/codex) agent inside a Daytona sandbox. You can interact with the agent via the CLI to run automations, build apps, and launch web apps or services using [Daytona preview links](https://www.daytona.io/docs/en/preview-and-authentication/#fetching-a-preview-link).

The unmodified example passes a raw OpenAI key into the sandbox. Apply the recommended local Secret adaptation below before running.

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **Codex integration:** Includes the full abilities of the Codex SDK, including reading and editing code files, and running shell commands.
- **Preview deployed apps:** Use Daytona preview links to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Recommended: Configure a Daytona Secret

1. Create `openai-api-key` in the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), using your [OpenAI API key](https://platform.openai.com/api-keys) as its value.
2. Set allowed hosts to exactly `api.openai.com`. Omitting hosts leaves the Secret unrestricted.
3. Copy `.env.example` to `.env`, remove `SANDBOX_OPENAI_API_KEY`, and keep only:

   ```bash
   DAYTONA_API_KEY=your_daytona_runtime_key
   ```

Secrets are organization-scoped. Provisioning requires `manage:secrets`; the runtime key needs `write:sandboxes` to mount the existing Secret and `delete:sandboxes` for cleanup, not `manage:secrets`. Keep the Daytona credential on the host. Restrict organization access and the OpenAI key's permissions and quota.

**Apply these local edits before running.** The public executable still uses a raw environment variable. Its pinned `@daytona/sdk` 2.1.0 uses `daytona.v0`.

In `src/index.ts`, delete the `// Check for OpenAI API key for the sandbox` comment and this entire startup validation block:

```typescript
if (!process.env.SANDBOX_OPENAI_API_KEY) {
  console.error('Error: SANDBOX_OPENAI_API_KEY environment variable is not set')
  console.error('Please create a .env file with your OpenAI API key')
  process.exit(1)
}
```

Keep the `DAYTONA_API_KEY` validation. Replace the sandbox creation call with:

```typescript
sandbox = await daytona.v0.create({
  secrets: { OPENAI_API_KEY: 'openai-api-key' },
})
```

The mapping is **sandbox environment variable → stored Secret name**. Codex receives a placeholder as `OPENAI_API_KEY`. Daytona substitutes it only in outbound HTTPS headers to `api.openai.com`, not bodies or query strings. The host allowlist does not limit API operations or charges. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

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

1. A new Daytona sandbox is created.
2. The coding agent is installed and launched inside the sandbox.
3. User queries are passed to the agent, and the result is displayed to the user.
4. Ctrl+C or a caught error attempts sandbox deletion. Confirm deletion in the Daytona Dashboard after another exit path or failed cleanup.

## Example Output

```
Creating sandbox...
Installing Codex agent in sandbox...
Press Ctrl+C at any time to exit.
User: make a lunar lander web app
Thinking...
🔨 ✓ Run: /bin/sh -lc ls
🔨 ✓ Run: /bin/sh -lc pwd
🔨 ✓ Run: /bin/sh -lc '/bin/ls -a'
🔨 ✓ Run: /bin/sh -lc '/bin/ls -a .daytona'
📝 Add /home/daytona/index.html
📝 Add /home/daytona/style.css
📝 Add /home/daytona/main.js
📝 Update /home/daytona/main.js
📝 Update /home/daytona/main.js
Built a playable lunar lander experience with stylized cockpit UI and physics-driven canvas gameplay.
- index.html: Hero copy, control pill, stat bar, canvas playfield with mission brief sidebar and reset control wired for keyboard/onscreen use.
- style.css: Bold dark-space treatment with gradients, neon accent palette, pill stats, responsive two-column → single-column layout, and hover states.
- main.js: Physics loop with gravity/thrust/side-thrust, fuel burn, tilt stabilization, landing pad detection, win/lose overlays, HUD updates, and keyboard handling (arrows/WASD/space, R to reset).
Usage Summary: Cached: 49152, Input: 105923, Output: 11037
User: run the server
Thinking...
🔨 ✓ Run: /bin/sh -lc 'cd /home/daytona && nohup python -m http.server 8000 >/home/daytona/server.log 2>&1 & echo $!'
Server running on port 8000 (PID 343). Open https://8000-583a999c-64f7-4ef7-9f04-b533afe4a61e.proxy.daytona.works to play. Check logs at /home/daytona/server.log if needed; stop with kill 343.
Usage Summary: Cached: 8192, Input: 24947, Output: 266
User:
Cleaning up...
```

## License

See the main project LICENSE file for details.

## References

- [Codex SDK](https://developers.openai.com/codex/sdk/)
- [Codex SDK README](https://github.com/openai/codex/blob/main/sdk/typescript/README.md)
- [Daytona Documentation](https://www.daytona.io/docs)
