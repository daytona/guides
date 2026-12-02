# OpenCode Agent

## Overview

This example runs [OpenCode](https://opencode.ai/), an open source coding agent, inside a Daytona sandbox. You can interact with OpenCode via a web interface to run automations, build apps, and launch web apps or services using [Daytona preview links](https://www.daytona.io/docs/en/preview-and-authentication/#fetching-a-preview-link).

## Features

- **Secure sandbox execution:** The agent operates within a controlled environment, along with code or commands run by the agent.
- **75+ LLM providers:** OpenCode supports over 75 different LLM providers, giving you flexibility in choosing your AI model.
- **Custom Daytona-aware agent:** Preconfigured with a system prompt that understands Daytona sandbox paths and preview links.
- **Preview deployed apps:** Use Daytona preview links to view and interact with your deployed applications.

## Prerequisites

- **Node.js:** Version 22.15 or higher is required

## Environment Variables

To run this example, you need to set the following environment variable:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.io/dashboard/keys)

Create a `.env` file in the project directory with this variable.

### Optional Paid Provider: Mount a Named Secret

OpenCode selects a free provider by default; it needs no personal model key. For a paid provider, mount a named Secret before startup instead of entering a raw key in the sandbox web interface.

For Anthropic:

1. In [Daytona Secrets](https://app.daytona.io/dashboard/secrets), create `anthropic-api-key` in the organization that will own the sandbox. Store your Anthropic API key there.
2. Set allowed hosts to exactly `api.anthropic.com`. Omitting hosts leaves the secret unrestricted.
3. Before `npm run start`, replace the sandbox creation call in `src/index.ts`:

   ```typescript
   sandbox = await daytona.v0.create({
     secrets: { ANTHROPIC_API_KEY: 'anthropic-api-key' },
   })
   ```

4. After startup, select an Anthropic model from the model menu without entering a raw key.

The checked-in source pins `@daytona/sdk` 2.1.0 and does not mount provider Secrets until you apply this edit. There is no provider-key startup validator to remove. Keep `DAYTONA_API_KEY` in the host's `.env`; do not add the Anthropic key there or in the sandbox. Model calls run in the sandbox's OpenCode server.

Provisioning requires `manage:secrets`; mounting an existing organization-scoped secret requires `write:sandboxes`. OpenCode sends the placeholder in the HTTPS `x-api-key` header to `api.anthropic.com`. The allowlist does not restrict API actions or charges.

For another provider, use its exact API hostname and confirm it sends the credential unchanged in HTTPS headers. Bodies, query strings, WebSocket messages, and local signing are unsupported. See [Secrets substitution scope](https://www.daytona.io/docs/en/secrets#substitution-scope).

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
2. OpenCode AI is installed inside the sandbox.
3. A [custom agent](https://opencode.ai/docs/agents/) is configured with Daytona-specific instructions.
4. The [OpenCode web server](https://opencode.ai/docs/cli/#web) starts inside the sandbox.
5. You can interact with the agent through the web interface.
6. When the script is terminated, the sandbox is deleted.

## Example Output

```
Creating sandbox...
Installing OpenCode...
Starting OpenCode web server...
Press Ctrl+C to stop.


             ▄
█▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀█
█░░█ █░░█ █▀▀▀ █░░█ █░░░ █░░█ █░░█ █▀▀▀
▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀  ▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀

  Web interface:      https://3000-1e0f775c-c01b-40e7-8c64-062fd3dadd75.proxy.daytona.works/
```

Open the provided URL in your browser to interact with the OpenCode agent and start building applications within the sandbox.

## License

See the main project LICENSE file for details.

## References

- [OpenCode Documentation](https://opencode.ai/docs)
- [OpenCode GitHub Repository](https://github.com/anomalyco/opencode)
- [Daytona Documentation](https://www.daytona.io/docs)
