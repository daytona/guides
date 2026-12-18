# Amp Code Coding Agent with Daytona

A coding agent powered by the [Amp Code CLI](https://ampcode.com/) running inside secure [Daytona sandboxes](https://www.daytona.io/).

## Prerequisites

- Node.js 22.15 or newer
- A Daytona API key from [Daytona Dashboard](https://app.daytona.io/dashboard/keys)
- An Amp access token from [Amp Security Settings](https://ampcode.com/settings/security#access-token), not a short-lived login session token
- **Amp paid credits** - Execute mode requires paid credits. [Add credits here](https://ampcode.com/pay)

## Recommended Setup: Daytona Secrets

The unmodified source passes a raw Amp key into the sandbox. Apply this local adaptation before running it.
The example pins `@daytona/sdk` 2.1.0, which exposes sandbox creation through `daytona.v0`.

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env`. Remove `SANDBOX_AMP_API_KEY` and keep only the host's Daytona credential:

   ```bash
   DAYTONA_API_KEY=your_daytona_key
   ```

   Keep `DAYTONA_API_KEY` on the trusted host; never pass it into the sandbox.

3. In the [Daytona Dashboard](https://app.daytona.io/dashboard/secrets), select the organization that will own the sandbox.
   Create `amp-api-key` with your Amp access token as its value. Set **Allowed Hosts** to exactly `ampcode.com`.
   Omitting hosts leaves the secret unrestricted.

   v0 secrets are organization-scoped. Provisioning requires `manage:secrets`.
   The runtime Daytona key needs `write:sandboxes` to mount an existing secret and `delete:sandboxes` for cleanup, not `manage:secrets`.

4. In `src/index.ts`, delete the `// Check for Amp API key` comment and this entire startup validator:

   ```typescript
   if (!process.env.SANDBOX_AMP_API_KEY) {
     console.error('Error: SANDBOX_AMP_API_KEY environment variable is not set')
     console.error('Please create a .env file with your Amp API key')
     console.error('')
     console.error('Note: Amp execute mode requires paid credits.')
     console.error('Add credits at https://ampcode.com/pay before running this example.')
     process.exit(1)
   }
   ```

   Keep the `DAYTONA_API_KEY` validator.

5. Replace the sandbox creation call in `src/index.ts` with:

   ```typescript
   sandbox = await daytona.v0.create({
     secrets: { AMP_API_KEY: 'amp-api-key' },
   })
   ```

   The mapping is **sandbox environment variable → stored secret name**, not the raw key.

## Usage

Run the agent:

```bash
npm run start
```

The agent gets a Daytona-aware system prompt: sandbox context, the preview URL pattern, and instructions to write server startup commands to `/home/daytona/start.sh` instead of executing them directly in Amp.

The agent will:

1. Create a Daytona sandbox
2. Install the Amp CLI in the sandbox
3. Start an interactive prompt loop using CLI-per-turn mode with thread continuity
4. If `/home/daytona/start.sh` exists after a turn, run it via a Daytona process session command

Example session:

```
$ npm run start
Creating sandbox...
Installing Amp CLI...
Starting Amp Code...
Thinking...
Got it! I'm ready to help. What would you like to build or work on?

Agent ready. Press Ctrl+C at any time to exit.

User: say hello
Thinking...
Hello! 👋 How can I help you today?

User:
```

## Features

- Secure, isolated execution in Daytona sandboxes
- Amp CLI with streaming JSON output for real-time updates
- Thread-based session continuity across multiple turns
- Sandbox deletion on Ctrl+C or a caught error; confirm deletion in the Daytona Dashboard after another exit path or failed cleanup

## How It Works

This example uses a PTY (pseudo-terminal) to stream output from Amp CLI, running one command per user turn with thread-based session continuity:

1. A PTY is created for streaming output from Amp commands
2. First prompt: Run `amp --dangerously-allow-all --stream-json -m smart -x "prompt"` and capture the thread ID from the streaming JSON init message
3. Follow-up prompts: Run `amp --dangerously-allow-all --stream-json -m smart -x "prompt" threads continue <thread-id>`
4. If the thread ID isn't captured from the stream, fall back to parsing `amp threads list` text output
5. Each command streams JSON output for real-time display of assistant messages and tool usage

## Credential Boundaries

After the local adaptation, Amp receives a placeholder as `AMP_API_KEY`.
Daytona substitutes the literal placeholder only in outbound HTTPS request headers to `ampcode.com`, not bodies or query strings.
The host allowlist does not restrict API actions or charges; sandbox code can still use the allowed Amp service.
Use provider-side permissions and spending limits. The secret name is not a permission boundary.
See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets/#substitution-scope).

## Learn More

- [Amp Manual - CLI](https://ampcode.com/manual#cli)
- [Amp Manual - Streaming JSON](https://ampcode.com/manual#cli-streaming-json)
- [Daytona Documentation](https://www.daytona.io/docs)
