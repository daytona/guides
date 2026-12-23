# Coding Agent Example (AgentKit + Daytona)

## Overview

This project demonstrates a fully autonomous coding agent capable of performing software development tasks in a [Daytona](https://www.daytona.com) sandbox environment. The agent is built using [AgentKit](https://agentkit.inngest.com/) and leverages Daytona sandboxes for secure, isolated execution. The agent can create simple web apps, run tests, execute scripts, and more - all by reasoning about the user's request and automating the necessary steps.

This guide uses the Daytona v2 API (`daytona.v2`). The previous version of this example, which uses the v0 API (`daytona.v0`), is available [at commit f8e258c](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/typescript/agentkit-inngest/coding-agent).

## Features

- **Multi-language support:** The agent can use any language supported by Daytona sandboxes
- **Web app creation:** Automatically scaffolds and builds simple web applications.
- **Dev server orchestration:** Detects when a development server is needed, starts it, and generates a preview link for live app inspection.
- **File and directory management:** Creates, uploads, reads, and deletes files and directories as needed.
- **Script and test execution:** Runs arbitrary scripts and test suites.
- **Automated reasoning:** Plans and executes multi-step development workflows based on user prompts.
- **Debug logging:** Detailed agent flow tracking, enabled by setting `enableDebugLogs` to `true` in `src/utils.ts`.

## Requirements

- **Node.js:** Version 22.15 or higher is required.

## Environment Variables

To run the coding agent, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- `ANTHROPIC_API_KEY`: Because Anthropic is the default model provider, you must set `ANTHROPIC_API_KEY` in your environment. By default the agent uses the `claude-haiku-4-5` model with a preset token limit of 8192. Newer Claude models (such as Claude Sonnet 5) can return `thinking` content blocks, which `@inngest/agent-kit` 0.13.2 cannot parse (the run fails with `TypeError: acc is not iterable`), and AgentKit does not forward a `thinking` setting to turn them off. Keep `claude-haiku-4-5` until AgentKit supports them.

> [!Note]
> You can change the token setting and the model (see all available Anthropic models at [AgentKit Supported Models](https://agentkit.inngest.com/concepts/models#list-of-supported-models)). To use a different model provider, follow the instructions at [AgentKit Model Setup](https://agentkit.inngest.com/concepts/models#create-a-model-instance).

See the `.env.example` file for the exact structure and variable names. Copy `.env.example` to `.env` and fill in your API keys before running the agent.

## Getting Started

Before proceeding with either Local or Docker setup, complete the following steps:

1. Navigate to this directory in your terminal
2. Copy `.env.example` to `.env` and add your API keys

Both keys stay in the process that runs AgentKit: the model runs there, and the Daytona sandbox is created without either key.

### 1. Local Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Run the agent:

   ```bash
   npm run start
   ```

### 2. Docker Setup

> [!Note]
> Your `.env` file is excluded from the image (via `.dockerignore`), so your API keys are never baked into the build. They are passed at runtime with `--env-file` instead (see the run command below).

1. Build the Docker image:

   ```bash
   docker buildx build . -t coding-agent
   ```

2. Run the container (API keys are passed at runtime from your `.env`):

   ```bash
   docker run --rm -it --env-file .env coding-agent
   ```

## Configuration

- **Prompt Setting:** The main prompt for the agent is configured in the `network.run(...)` call inside [`src/index.ts`](src/index.ts). You can edit this prompt to change the agent's task or try different app ideas and workflows.

- **Debug Logs:** Detailed agent flow tracking is enabled by setting `enableDebugLogs` to `true` in `logDebug()` in [`src/utils.ts`](src/utils.ts). This will log all agent iterations and tool actions for transparency and troubleshooting.

## Sandbox Behavior

- **Image:** The default Daytona image has no Node.js, so the sandbox runs from the official `node:22-bookworm` image plus `python3-venv`, which the Python code interpreter needs. The image is defined in `src/utils.ts` with `ImageBuilder`; the first run builds it (about a minute), and later runs reuse it. If Daytona has removed the unused image in the meantime, the next run builds it again.
- **Lifecycle:** The sandbox is created with a lifecycle policy: Daytona deletes it one hour after creation, or after 15 minutes without activity (tool calls or preview requests), whichever comes first. When the agent finishes without reporting a dev server port (`DEV_SERVER_PORT=<port>` in its output), the script deletes the sandbox right away. When it reports one, the sandbox stays up for the preview until one of these limits deletes it. Change the limits in `createSandbox()` in `src/utils.ts`.
- **Workspace:** The agent works in the sandbox user's home directory (`/root`). Relative paths in the file tools are resolved against it, and shell commands, code runs, and the dev server start in it.
- **Code runs:** Each `codeRunTool` call runs in a fresh, isolated interpreter (`python` by default, or `typescript`/`javascript`), with a 300-second limit. Shell commands are stopped after 600 seconds.
- **Dev server:** The dev server runs as a background process named `start-dev-server`. Starting it again stops the previous one first, and the health check reports whether the process is still running together with its output. The preview link reaches only servers that listen on all interfaces (`0.0.0.0`), and Vite also needs `server.allowedHosts: true`, because preview requests arrive with a host name it doesn't know; the agent's system prompt tells it to do both, adding the Vite settings to the app's existing Vite config.
- **Preview link:** The printed [preview link](https://www.daytona.com/docs/preview) is private. Open it in a browser signed in to your Daytona account, or send the `X-Daytona-Preview-Token` header from `sandbox.ports.previewLink(port)`. To share the app with someone without a Daytona account, expose the port publicly with `sandbox.ports.expose(port, { public: true })` or create a signed link with `sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })` (signed links expire after 60 seconds by default).

## Example Usage

To showcase the agent, try running the default prompt in `src/index.ts`:

```typescript
const result = await network.run(
  `Create a minimal React app called "Notes" that lets users add, view, and delete notes. Each note should have a title and content. Use Create React App or Vite for setup. Include a simple UI with a form to add notes and a list to display them.`,
)
```

The agent will:

- Scaffold the app
- Install dependencies
- Start the dev server
- Generate a preview link for you to view the app

You can inspect the terminal logs to monitor what the agent is doing, observe its evolution, and see how it corrects mistakes from errors during the process.

When the agent finishes, you should see terminal output like:

> ✔️ App is ready!
> Preview: https://5173-3a828150-1573-42e3-bf9f-9793a2c2c0c2.ash-1.daytonaproxy03.net/

You can view the app on the given preview link above. The image below shows the result generated in this run:

![Notes App Demo](./assets/inngest-agentkit-notes-app.gif)

## License

See the main project LICENSE file for details.

## References

- [AgentKit](https://agentkit.inngest.com/)
- [Daytona Documentation](https://www.daytona.com/docs)
