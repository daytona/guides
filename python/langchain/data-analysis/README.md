# LangChain Data Analysis Example (LangChain + Daytona)

## Overview

This example demonstrates how to build a [LangChain](https://www.langchain.com/) agent that performs secure data analysis using [Daytona](https://www.daytona.com) sandboxes. The agent uses the `DaytonaDataAnalysisTool` from [`langchain-daytona-data-analysis`](https://pypi.org/project/langchain-daytona-data-analysis/) to execute Python code in an isolated environment, enabling automated data analysis workflows with natural language prompts.

In this example, the agent analyzes a vehicle valuations dataset to understand how vehicle prices vary by manufacturing year and generates a line chart showing average price per year.

## Features

- **Secure sandbox execution:** All Python code runs in an isolated Daytona sandbox, not on your machine
- **Natural language interface:** Describe your analysis task in plain English
- **Automatic chart handling:** Charts are passed to your result handler and saved as PNG files; the model sees only a one-line summary of each chart
- **Multi-step reasoning:** The agent can run several analysis steps; files written in the sandbox carry over between them
- **File management:** Upload datasets, download results, and manage sandbox files
- **Custom result handlers:** Process each execution result (charts, printed output) as needed

## Requirements

- **Python:** Version 3.11 or higher

> [!TIP]
> It's recommended to use a virtual environment (`venv` or `poetry`) to isolate project dependencies.

## Environment Variables

To run this example, you need to set the following environment variables:

- `DAYTONA_API_KEY`: Required for access to Daytona sandboxes. Get it from [Daytona Dashboard](https://app.daytona.com/dashboard/keys)
- `MODEL` (optional): The model in `provider:model` format. Defaults to `anthropic:claude-sonnet-4-6`
- The API key matching your chosen provider:
  - `ANTHROPIC_API_KEY`: Required if using Anthropic models (default)
  - `FIREWORKS_API_KEY`: Required if using Fireworks AI models
  - `OPENAI_API_KEY`: Required if using OpenAI models

See the `.env.example` file for the exact structure. Copy `.env.example` to `.env` and fill in your API keys before running.

Both keys stay in this Python process: LangChain calls the model provider from your machine, and only the generated Python code and the uploaded dataset reach the sandbox. The analysis needs no credentials inside the sandbox.

## Getting Started

### Setup and Run

1. Clone the repository and navigate to this example:

   ```bash
   git clone https://github.com/daytona/guides.git
   cd guides/python/langchain/data-analysis
   ```

2. Create and activate a virtual environment:

   ```bash
   python3 -m venv venv  # Python 3.11 or higher
   source venv/bin/activate  # On Windows: venv\Scripts\activate
   ```

3. Install dependencies:

   ```bash
   pip install -U langchain langchain-anthropic "langchain-daytona-data-analysis==2.0.0" "daytona==2.18.0" python-dotenv
   ```

4. Copy the environment template and set your API keys in `.env`:

   ```bash
   cp .env.example .env
   ```

5. Download the dataset:

   ```bash
   curl -o dataset.csv https://download.daytona.io/dataset.csv
   ```

   Or download manually from [https://download.daytona.io/dataset.csv](https://download.daytona.io/dataset.csv) and save as `dataset.csv`

6. Run the example:

   ```bash
   python data_analysis.py
   ```

This example needs `langchain-daytona-data-analysis` 2.x, which runs on the [Daytona v2 API](https://www.daytona.com/docs/sandboxes). To keep using the Daytona v0 API, use the [previous version of this example](https://github.com/daytona/guides/tree/f8e258c/python/langchain/data-analysis) with `langchain-daytona-data-analysis<2` (set `MODEL` there: its default model has been retired); the package's [migration notes](https://github.com/daytona/integrations/tree/main/packages/langchain-data-analysis#migrating-from-1x) list what changed.

## Configuration

- **LLM Provider:** The model is set via the `MODEL` environment variable in `provider:model` format and works with any [provider supported by LangChain](https://docs.langchain.com/oss/python/integrations/chat). Install the provider's integration package and set its API key. For example, to use [Fireworks AI](https://fireworks.ai/):

  ```bash
  pip install -U langchain-fireworks
  ```

  ```env
  MODEL=fireworks:accounts/fireworks/models/kimi-k2p6
  FIREWORKS_API_KEY=your-fireworks-api-key
  ```

- **Analysis Prompt:** The main prompt is the `request` passed to `agent.stream()` inside `data_analysis.py`. You can modify this prompt to analyze different aspects of the data or try different visualization types.

- **Dataset Description:** When uploading the dataset, provide a clear description of the columns and data cleaning instructions to help the agent understand how to process the data.

- **Result Handler:** The `process_data_analysis_result()` function receives the `daytona.v2.InterpreterResult` of each successful run. It saves every chart (`result.results` entries with `data["image/png"]`); printed output is in `result.logs.stdout`.

- **Sandbox Options:** `DaytonaDataAnalysisTool` also accepts `image`, `max_lifetime_seconds`, `labels`, `code_timeout_seconds`, and `max_output_chars`. See the [package README](https://github.com/daytona/integrations/tree/main/packages/langchain-data-analysis#instantiation).

## How It Works

When you run the example, the agent follows this workflow:

1. **Sandbox Creation:** Creating `DaytonaDataAnalysisTool` creates a Daytona sandbox from a Python 3.12 image with `pandas`, `numpy`, `scipy`, `matplotlib`, `seaborn`, `scikit-learn`, and `requests`. Daytona builds the image the first time a project uses it (up to a minute) and reuses it for later sandboxes
2. **Dataset Upload:** The CSV file is uploaded to the sandbox user's home directory (`/root/dataset.csv`), and its path and description are added to the tool description
3. **Agent Reasoning:** The agent receives your natural language request and plans the analysis steps
4. **Code Generation:** The agent generates Python code to explore, clean, and analyze the data
5. **Sandbox Execution:** Each run executes in a fresh Python process in the sandbox. Files carry over between runs; variables do not
6. **Result Processing:** The model receives the printed output and a one-line summary of each chart; the full result, chart images included, goes to your result handler
7. **Cleanup:** `close()` in the `finally` block deletes the sandbox. If the script never reaches it, Daytona deletes the sandbox one hour after it was created (`max_lifetime_seconds`)

You provide the data and describe what insights you need - the agent handles the rest.

## Example Output

The script prints each step as the agent takes it. In this run, the agent analyzed the data in a single code execution (styling lines of the generated plotting code are omitted here):

```
[Agent]
Sure! Let me analyze the vehicle price data by manufacturing year and create a line chart right away.

[Code]
import pandas as pd
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
import numpy as np

# ── 1. Load & clean ──────────────────────────────────────────────────────────
df = pd.read_csv('/root/dataset.csv')

# Keep only numeric year and price
df['year']          = pd.to_numeric(df['year'],          errors='coerce')
df['price_in_euro'] = pd.to_numeric(df['price_in_euro'], errors='coerce')
df.dropna(subset=['year', 'price_in_euro'], inplace=True)
df['year'] = df['year'].astype(int)

# Remove price outliers with IQR method
Q1, Q3 = df['price_in_euro'].quantile([0.25, 0.75])
IQR     = Q3 - Q1
df = df[(df['price_in_euro'] >= Q1 - 1.5 * IQR) &
        (df['price_in_euro'] <= Q3 + 1.5 * IQR)]

# Keep years that have enough data points (≥ 10)
year_counts = df['year'].value_counts()
valid_years = year_counts[year_counts >= 10].index
df = df[df['year'].isin(valid_years)]

# ── 2. Aggregate ─────────────────────────────────────────────────────────────
agg = (df.groupby('year')['price_in_euro']
         .agg(avg_price='mean', count='count')
         .reset_index()
         .sort_values('year'))

print("=== Average Vehicle Price by Manufacturing Year ===\n")
print(f"{'Year':<8}{'Avg Price (€)':>15}{'# Listings':>12}")
print("-" * 36)
for _, row in agg.iterrows():
    print(f"{int(row['year']):<8}€{row['avg_price']:>13,.0f}{int(row['count']):>12,}")

print(f"\nYear range  : {agg['year'].min()} – {agg['year'].max()}")
print(f"Lowest avg  : €{agg['avg_price'].min():,.0f}  (year {int(agg.loc[agg['avg_price'].idxmin(), 'year'])})")
print(f"Highest avg : €{agg['avg_price'].max():,.0f}  (year {int(agg.loc[agg['avg_price'].idxmax(), 'year'])})")

# ── 3. Plot ───────────────────────────────────────────────────────────────────
fig, ax = plt.subplots(figsize=(14, 6))
years      = agg['year'].values
avg_prices = agg['avg_price'].values
ax.plot(years, avg_prices, color='#38BDF8', linewidth=2.5,
        zorder=2, label='Avg Price')
ax.set_title('Average Vehicle Price by Manufacturing Year',
             color='white', fontsize=15, fontweight='bold', pad=18)
plt.tight_layout()
plt.savefig('avg_price_by_year.png', dpi=150, bbox_inches='tight',
            facecolor=fig.get_facecolor())
plt.show()
print("\nChart saved to avg_price_by_year.png")

Chart saved to chart-0.png

[Sandbox output]
=== Average Vehicle Price by Manufacturing Year ===

Year      Avg Price (€)  # Listings
------------------------------------
1995    €       16,062          22
1996    €       10,529          32
...
2004    €        5,637         913
2005    €        5,968       1,102
...
2020    €       29,347       6,766
2021    €       30,664       5,043
2022    €       33,755       6,056
2023    €       33,042       7,070

Year range  : 1995 – 2023
Lowest avg  : €5,637  (year 2004)
Highest avg : €33,755  (year 2022)

Chart saved to avg_price_by_year.png

Generated 1 chart(s). The image data was passed to the application and is not included here:
- Figure size 1400x600 with 2 Axes

[Agent]
## 🚗 Vehicle Price by Manufacturing Year — Key Findings
...
1. **1995–2004 (Decline Phase):** Prices fell steadily from ~€16,062 (1995) down to a **trough of €5,637 in 2004**. Older used vehicles with high mileage naturally command lower resale values.
...
3. **2020–2022 (Acceleration):** Prices jumped sharply — from €29,347 (2020) to a **peak of €33,755 in 2022** — likely reflecting **global supply chain disruptions** and semiconductor shortages that pushed up both new and used car prices.

4. **2022–2023 (Slight Dip):** A minor pullback to €33,042 suggests the market is **beginning to normalize** after the pandemic-era price surge.
```

The chart is saved as `chart-0.png` in your project directory. Model responses vary between runs: the agent may explore the data in several steps, and the generated code and chart style differ.

## API Reference

`DaytonaDataAnalysisTool` creates its sandbox when you construct it:

```python
DaytonaDataAnalysisTool(
    daytona_api_key: str | None = None,
    on_result: Callable[[InterpreterResult], Any] | None = None,
    image: str | ImageBuilder | None = None,
    max_lifetime_seconds: int = 3600,
    labels: dict[str, str] | None = None,
    code_timeout_seconds: float | None = None,
    max_output_chars: int = 20000,
)
```

`image` takes the name or `img_` id of an image registered in your Daytona project, or a `daytona.v2.ImageBuilder` declaration; it defaults to `default_image()`. Daytona deletes the sandbox `max_lifetime_seconds` after it is created, whether or not it is still in use. For example:

```python
from langchain_daytona_data_analysis import DaytonaDataAnalysisTool, default_image

# The default image plus polars, deleted after two hours at the latest
tool = DaytonaDataAnalysisTool(
    image=default_image().pip_install("polars"),
    max_lifetime_seconds=7200,
)
```

### download_file

```python
def download_file(remote_path: str) -> bytes
```

Downloads a file from the sandbox by its remote path. A relative path is resolved against the sandbox user's home directory (`/root`).

```python
# Download a file the code wrote to its working directory
file_bytes = tool.download_file("results.csv")
```

### upload_file

```python
def upload_file(file: IO, description: str) -> SandboxUploadedFile
```

Uploads a file to the sandbox user's home directory (`/root`) with a description of its structure and contents, and adds its path to the tool description so the model can find it.

```python
with open("sales_q3_2025.csv", "rb") as f:
    uploaded = tool.upload_file(
        f,
        "CSV file containing Q3 2025 retail sales transactions. Columns: transaction_id, date, product, quantity, revenue."
    )
uploaded.remote_path  # '/root/sales_q3_2025.csv'
```

### remove_uploaded_file

```python
def remove_uploaded_file(uploaded_file: SandboxUploadedFile) -> None
```

Removes a previously uploaded file from the sandbox.

```python
# Remove an uploaded file
tool.remove_uploaded_file(uploaded)
```

### get_sandbox

```python
def get_sandbox() -> Sandbox
```

Returns the tool's `daytona.v2.Sandbox`.

```python
sandbox = tool.get_sandbox()
sandbox.lifecycle_policy.timeout_at  # When Daytona deletes the sandbox
```

### install_python_packages

```python
def install_python_packages(package_names: str | list[str]) -> None
```

Installs Python packages in the sandbox using pip. Raises `RuntimeError` when pip fails.

```python
# Install a single package
tool.install_python_packages("polars")

# Install multiple packages
tool.install_python_packages(["pyarrow", "statsmodels"])
```

### close

```python
def close() -> None
```

Closes and deletes the sandbox environment. Always call this when finished to clean up resources.

```python
# Close the sandbox and clean up
tool.close()
```

For details on every method and the data structures, see the [documentation](https://www.daytona.com/docs/guides/langchain/langchain-data-analysis#10-api-reference) and the [package README](https://github.com/daytona/integrations/tree/main/packages/langchain-data-analysis#api-reference).

## License

See the main project LICENSE file for details.

## References

- [LangChain](https://docs.langchain.com/)
- [langchain-daytona-data-analysis](https://github.com/daytona/integrations/tree/main/packages/langchain-data-analysis)
- [Daytona](https://www.daytona.com/docs)
