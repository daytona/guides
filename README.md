# Daytona Guides

Runnable, self-contained examples showing how to build AI agents, data analysts, model-serving endpoints, and reinforcement-learning workflows on [Daytona](https://www.daytona.io) sandboxes.

Each guide lives in its own folder with its own README, dependencies, and `.env.example`. Most guides also have a step-by-step walkthrough in the [Daytona docs](https://www.daytona.io/docs/en/guides).

## Prerequisites

- A **Daytona account** and **API key** — create one in the [Daytona Dashboard](https://app.daytona.io/dashboard/keys).
- The runtime the guide uses — **Python** or **Node.js**. Minimum versions vary by guide (baseline Python 3.10+ / Node.js 18+, though some need newer, e.g. Python 3.12 or Node.js 22), so check the guide's own README.
- Any provider API keys a given guide needs (OpenAI, Anthropic, Gemini, etc.) — see that guide's README.

## Getting started

```bash
git clone https://github.com/daytona/guides.git
cd guides/typescript/openai/codex-sdk  # or choose another guide below

cp .env.example .env           # configure the host application as the guide directs
```

Then follow the guide's own README to install dependencies and run it.

Keep `DAYTONA_API_KEY` and model keys used only by the host application on that host. Do not copy the host's `.env` into a sandbox. When a guide runs authenticated provider calls inside a sandbox, follow its recommended Secrets setup or explicit local adaptation before running it. [Daytona Secrets](https://www.daytona.io/docs/en/secrets) are not a drop-in replacement for local signing, SSH, native database authentication, or every managed worker protocol; use the guide's platform-specific instructions.

The Secrets adaptations here target the **v0 platform**, not v2. Most companions pin SDK 2.1.0 and call `daytona.v0`; some older guides use SDK 0.x directly. Follow each guide's manifest and [v0 Secrets documentation](https://www.daytona.io/docs/en/secrets/). The [v2 Secrets documentation](https://www.daytona.com/docs/en/secrets/) describes a different API; its request-substitution behavior is not a compatibility guarantee for these v0 examples.

## Python guides

| Guide | Description |
| --- | --- |
| [AG2 Bug Fixer](python/ag2/bug-fixer-agent) | Two AG2 agents that iteratively fix broken code, running each attempt in a sandbox. |
| [Anakin Research Agent](python/anakin/research-agent) | Research agent that reads the live web with Anakin and analyzes it in a sandbox with no keys or outbound network, producing a cited report with charts. |
| [Data Analyst](python/ai-data-analyst) | Natural-language data analysis with LiteLLM (works with any LLM provider), executing Python in a sandbox. |
| [Claude Managed Agents](python/claude/claude-managed-agents) | Self-host Claude Managed Agents inside Daytona sandboxes. |
| [Cursor Self-Hosted Machines](python/cursor/self-hosted-machines) | Run Cursor Cloud Agent pool workers on demand in Daytona sandboxes. |
| [Claude Draws](python/computer-use/claude-draws) | Claude drawing on a browser sketchpad in a sandbox desktop, via the Anthropic computer toolset. |
| [OpenAI Computer-Use Helpers](python/computer-use/openai-computer-use) | OpenAI model clicking through a browser on a sandbox desktop, via the OpenAI SDK's ComputerToolset. |
| [Windows Computer-Use Evals](python/computer-use/windows-evals) | Windows GUI computer-use eval suite driven by Claude Code / Codex via MCP. |
| [DSPy RLMs](python/dspy-rlms) | Run DSPy's Recursive Language Model (REPL-in-a-loop) module on Daytona. |
| [Fireworks Coding Agent](python/fireworks/coding-agent) | Coding agent on Fireworks open models with BYOK scoped secrets, exporting trajectories as fine-tuning data. |
| [Gemini Managed Agents](python/gemini/gemini-managed-agents) | Run Gemini Managed Agents' tool calls in Daytona sandboxes, with one sandbox per interaction or one long-lived worker. |
| [Google ADK Code Generator](python/google-adk/code-generator-agent) | Google ADK agent that generates and verifies code with the Daytona plugin. |
| [LangChain Data Analysis](python/langchain/data-analysis) | LangChain agent doing secure data analysis via the Daytona data-analysis tool. |
| [LangGraph Plan-and-Execute](python/langgraph/plan-and-execute-data-agent) | Plan-and-execute ETL + analytical-SQL agent wired as a six-node state machine. |
| [Model Serving (SGLang)](python/model-serving/sglang) | Serve gpt-oss-20b with SGLang on a GPU sandbox behind a preview URL. |
| [Model Serving (vLLM)](python/model-serving/vllm) | Serve an open-weights model with vLLM on a GPU sandbox behind a preview URL. |
| [Notte Browser Testing](python/notte/browser-testing) | Serve a web app from a sandbox and test it with a Notte cloud browser, via Playwright over CDP and the Notte CLI. |
| [Pydantic AI Coding Agent](python/pydantic-ai/coding-agent) | Generate and test Python code with the native Daytona workspace, then reattach for a follow-up run. |
| [Recursive Language Models](python/recursive-language-models) | Recursive-LM agents that spawn sub-agents, each in its own sandbox. |
| [OpenEnv (FinQA)](python/reinforcement-learning/openenv) | Evaluate and train models on FinQA with OpenEnv and Daytona sandboxes. |
| [TRL RL Rollouts](python/reinforcement-learning/trl) | Run TRL RL rollouts, executing generated code in parallel sandboxes. |
| [veRL ReTool Benchmark](python/reinforcement-learning/verl-retool) | Benchmark script for veRL's ReTool sandbox execution backend. |

## TypeScript guides

| Guide | Description |
| --- | --- |
| [Inngest AgentKit Coding Agent](typescript/agentkit-inngest/coding-agent) | Autonomous coding agent built with Inngest AgentKit. |
| [Data Analyst (OpenAI)](typescript/ai-data-analyst) | Natural-language data analysis with the OpenAI API, executing code in a sandbox. |
| [Amp Code Coding Agent](typescript/amp/amp-sdk) | Coding agent powered by the Amp Code CLI. |
| [Anchor Cloud Browser](typescript/anchor/cloud-browser) | Run code in a Daytona sandbox and drive an Anchor cloud browser over HTTPS and CDP. |
| [Claude Two-Agent System](typescript/anthropic/multi-agent-claude-sdk) | Two-agent Claude system coordinating work across sandboxes. |
| [Claude Coding Agent](typescript/anthropic/single-claude-agent-sdk) | Single Claude Code agent you drive from the CLI. |
| [Claude Draws](typescript/computer-use/claude-draws) | Claude drawing on a browser sketchpad in a sandbox desktop, via the Anthropic computer toolset. |
| [Brainbase Universal Harness API](typescript/brainbase/universal-harness-api) | Background coding agent on any harness via Brainbase's Universal Harness API, running in Daytona sandboxes. |
| [Devin CLI Coding Agent](typescript/cognition/devin-cli) | Coding agent powered by Cognition's Devin CLI. |
| [Convex AI App Builder](typescript/convex/ai-app-builder) | AI app builder on the Daytona Convex component — LLM-generated apps run in sandboxes with live build state and iframe previews. |
| [CopilotKit Generative-UI Agent](typescript/copilotkit/generative-ui-coding-agent) | CopilotKit agent that streams every tool call as generative UI. |
| [Flue Bug-Fix Agent](typescript/flue) | Autonomous GitHub-issue bug-fix agent built with Flue. |
| [Gemini CLI Coding Agent](typescript/gemini/gemini-cli) | Headless coding agent powered by the Gemini CLI. |
| [Goose CLI Coding Agent](typescript/goose/goose-cli) | Headless coding agent powered by the open source Goose CLI. |
| [Kiro CLI Coding Agent](typescript/kiro/kiro-cli) | Coding agent powered by AWS Kiro's CLI. |
| [Letta Code Agent](typescript/letta-code) | Letta Code agent driven from the CLI. |
| [Mastra Code Execution Agent](typescript/mastra/coding-agent) | Mastra agent that plans, writes, executes, and iterates on code. |
| [Omnara Managed Agents](typescript/omnara/managed-agents) | Run agents on Omnara, the open-source managed agent platform, with sandboxes in your own Daytona account. |
| [OpenAI Codex Agent](typescript/openai/codex-sdk) | OpenAI Codex agent driven from the CLI. |
| [OpenClaw Assistant](typescript/openclaw) | OpenClaw general-purpose AI assistant with a web Control UI. |
| [OpenCode Server](typescript/opencode/opencode-sdk) | OpenCode coding-agent server driven from the CLI. |
| [OpenCode Web](typescript/opencode/opencode-web) | OpenCode agent with a web interface. |
| [Vercel AI SDK Benchmark Agent](typescript/vercel-ai-sdk/multi-language-benchmark-agent) | Vercel AI SDK agent that benchmarks Python vs TypeScript and plots the results. |

## Contributing

Each guide is self-contained — keep changes scoped to a single guide's folder, include a clear README, and provide a `.env.example` for any required keys. Every commit needs a [DCO](https://developercertificate.org/) sign-off (`git commit -s`), and first-time contributors sign the [CLA](CLA.md). See [CONTRIBUTING.md](CONTRIBUTING.md) for the full process.

## Security

Security policy and vulnerability reporting are maintained in the organization-wide [Daytona security policy](https://github.com/daytona/.github/blob/main/SECURITY.md). Please report vulnerabilities through the channels described there — not through public issues.

## License

[Apache-2.0](LICENSE) © Daytona Platforms Inc.
