# AI Data Analyst (LiteLLM + Daytona)

## Overview

This example demonstrates how to build a data analysis tool using [LiteLLM](https://litellm.ai/) and [Daytona](https://www.daytona.com) sandboxes. The script executes Python code in an isolated environment to analyze cafe sales data, enabling automated data analysis workflows with natural language prompts.

In this example, the agent analyzes a cafe sales dataset to find the three highest revenue products for January and visualizes the results in a bar chart.

> [!NOTE]
> This example uses the Daytona v2 API (`daytona.v2`). The previous version, built on the v0 API, is available [here](https://github.com/daytona/guides/tree/f8e258c25bb30a223f9e431663bdb45c522804dd/python/ai-data-analyst).

## Features

- **Multiple LLM Providers:** Easily switch between different LLM providers including Anthropic, OpenAI, Mistral, and more through LiteLLM
- **Secure sandbox execution:** All Python code runs in isolated Daytona sandboxes
- **Natural language interface:** Describe your analysis task in plain English
- **Automatic chart generation:** Visualizations are automatically saved as PNG files
- **File handling:** Upload datasets and process results within the sandbox

## Requirements

- **Python:** Version 3.11 or higher is required

> [!TIP]
> It's recommended to use a virtual environment (`venv` or `poetry`) to isolate project dependencies.

## Environment Variables

To run this example, you need to set the following environment variables:

### Required

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)

### LLM Provider API Keys (choose one based on your provider)

- `ANTHROPIC_API_KEY`: Required if using Anthropic models (default)
- `OPENAI_API_KEY`: Required if using OpenAI models
- `FIREWORKS_AI_API_KEY`: Required if using Fireworks AI models
- `MISTRAL_API_KEY`: Required if using Mistral AI models
- `DEEPSEEK_API_KEY`: Required if using DeepSeek models
- `OPENROUTER_API_KEY`: Required if using OpenRouter models
- See [Providers](https://docs.litellm.ai/docs/providers) for a complete list of providers and required API keys.

Copy `.env.example` to `.env` in the project directory and fill in the variables for your chosen provider.

The LLM calls run on your machine, so the provider key stays there: the sandbox only receives the dataset and the generated code.

## Getting Started

### Setup and Run

1. Create and activate a virtual environment:

   ```bash
   python3.11 -m venv venv
   source venv/bin/activate  # On Windows: venv\Scripts\activate
   ```

2. Install dependencies:

   ```bash
   pip install -e .
   ```

3. Run the example:

   ```bash
   python ai_data_analyst.py
   ```

## How It Works

1. A new Daytona sandbox is created from a Python 3.12 image with `ipykernel`, `pandas`, `numpy`, and `matplotlib`, defined in code with `ImageBuilder`. The first run builds the image (under a minute); later runs reuse it. A `lifecycle_policy` deletes the sandbox after one hour even if the script never reaches its cleanup, and sets no idle timeout, not even a project default, so a slow model call between code runs cannot delete it sooner
2. The data file is uploaded to the home directory of the sandbox user (`/root`)
3. An LLM call generates Python code based on the data format and prompt
4. The Python code is executed in the sandbox with `sandbox.run_code()`
5. The charts the code displays are returned as PNG images and saved as `chart-<n>.png` files
6. A second LLM call summarizes the code execution results (the output, or the error if the code failed)
7. The sandbox is deleted

## Configuration

### Analysis Customization

The main prompt is configured in the `user_prompt` variable in `ai_data_analyst.py`:

```python
user_prompt = "Give the three highest revenue products for the month of January and show them as a bar chart."
```

You can modify this to analyze different aspects of the data or try different visualization types.

The example uses `cafe_sales_data.csv`. To use your own dataset, replace this file and update the filename in the script if needed.

### LLM Provider Configuration

By default, the example uses the following models, as specified in `ai_data_analyst.py`:

```python
CODING_MODEL = "anthropic/claude-sonnet-4-6"
SUMMARY_MODEL = "anthropic/claude-haiku-4-5"
```

The coding model is used for high accuracy code generation, and the summary model is used for fast summarization.

Other suggested models include:

- `openai/gpt-5.1`
- `fireworks_ai/accounts/fireworks/models/kimi-k2p6`
- `mistral/mistral-large-latest`
- `deepseek/deepseek-chat`
- `openrouter/moonshotai/kimi-k2`

See [Providers](https://docs.litellm.ai/docs/providers) for all supported models

## Example Output

When the script completes, you'll see output similar to:

```
Prompt: Give the three highest revenue products for the month of January and show them as a bar chart.
Generating code...
Running code...
✓ Chart saved to chart-0.png
Response: Great! It looks like you successfully executed the code and identified the top three revenue-generating products for January:

1. **Matcha Espresso Fusion** with a total revenue of \$2,603.81.
2. **Oat Milk Latte** with a total revenue of \$2,548.65.
3. **Nitro Cold Brew** with a total revenue of \$2,242.41.
```

The chart will be saved as `chart-0.png` in your project directory, showing a bar chart of the top three revenue-generating products for January.

## License

See the main project LICENSE file for details.

## References

- [LiteLLM Documentation](https://docs.litellm.ai/docs/)
- [LiteLLM Providers](https://docs.litellm.ai/docs/providers)
- [Daytona Documentation](https://www.daytona.com/docs)
