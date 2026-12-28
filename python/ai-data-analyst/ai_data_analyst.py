# Copyright 2025 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

import base64
import re
from pathlib import Path

# pylint: disable=import-error
from dotenv import load_dotenv
from litellm import completion

from daytona import Daytona
from daytona.v2 import DISABLED, ImageBuilder, InterpreterResult

CODING_MODEL = "anthropic/claude-sonnet-4-6"
SUMMARY_MODEL = "anthropic/claude-haiku-4-5"

# The sandbox image: Python with the packages the generated code uses. ipykernel lets
# Daytona's code interpreter run on this Python directly. The first run builds the image
# (under a minute); later runs reuse it.
SANDBOX_IMAGE = ImageBuilder.debian_slim("3.12").pip_install("ipykernel", "pandas", "numpy", "matplotlib")


# Helper function to extract Python code from a given string
def extract_python(text: str) -> str:
    match = re.search(r"```python([\s\S]*?)```", text)
    return match.group(1).strip() if match else ""


# Helper function to describe a code run for the LLM: output, plus the error if the run failed
def describe_run(result: InterpreterResult) -> str:
    output = result.logs.stdout
    # Text of displayed values (e.g. a bare expression on the last line); charts are saved separately
    for value in result.results:
        if value.text and not value.png:
            output += f"\n{value.text}"
    if result.error is not None:
        output += f"\n{result.error.name}: {result.error.value}\n" + "\n".join(result.error.traceback)
    elif result.process.reason != "exited" or result.process.exit_code not in (0, None):
        output += f"\nRun failed ({result.process.reason}, exit code {result.process.exit_code}):\n"
        output += result.logs.stderr[-2000:]
    return output.strip()


# Make sure you have the DAYTONA_API_KEY environment variable set
def main() -> None:
    load_dotenv()
    daytona = Daytona()
    sandbox = None

    try:
        # Create a sandbox from the Python image
        sandbox = daytona.v2.create_from_build(
            SANDBOX_IMAGE,
            # Delete the sandbox after one hour, even if the cleanup below never runs
            # No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
            lifecycle_policy={"timeout_seconds": 60 * 60, "on_timeout": "delete", "idle_expiry_seconds": DISABLED},
        )

        # Upload the CSV file to the home directory of the sandbox user (root: /root)
        csv_path = "cafe_sales_data.csv"
        home = sandbox.exec('printf %s "$HOME"').stdout
        sandbox_csv_path = f"{home}/{csv_path}"
        sandbox.fs.upload_file(csv_path, sandbox_csv_path)

        # Generate the system prompt with the first few rows of data for context
        with Path(csv_path).open("r", encoding="utf-8") as f:
            csv_sample = "".join(f.readlines()[:3]).strip()

        # Define the user prompt
        user_prompt = "Give the three highest revenue products for the month of January and show them as a bar chart."
        print("Prompt:", user_prompt)

        system_prompt = (
            "\nYou are a helpful assistant that analyzes data.\n"
            "To run Python code in a sandbox, output a single block of code.\n"
            "The sandbox:\n - has pandas, numpy and matplotlib installed.\n"
            f" - contains {sandbox_csv_path}.\n"
            "Plot any charts that you create and show them with plt.show().\n"
            f"The first few rows of {sandbox_csv_path} are:\n"
            f"{csv_sample}\n"
            "After seeing the results of the code, answer the user's query."
        )

        # Generate the Python code with the LLM
        print("Generating code...")
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]

        # LiteLLM supports a variety of model providers
        # Make sure to have the right environment variables set
        llm_output = completion(
            model=CODING_MODEL,
            messages=messages,
        )

        first_message = llm_output.choices[0].message
        messages.append({"role": first_message.role, "content": first_message.content})

        # Extract and execute Python code from the LLM's response
        print("Running code...")
        code = extract_python(first_message.content or "")
        result = sandbox.run_code(code, timeout=180)

        messages.append(
            {
                "role": "user",
                "content": f"Code execution result:\n{describe_run(result)}.",
            },
        )

        # Save the charts the code displayed as PNG files
        charts = [output.png for output in result.results if output.png]
        for index, png_data in enumerate(charts):
            filename = f"chart-{index}.png"
            Path(filename).write_bytes(base64.b64decode(png_data))
            print(f"✓ Chart saved to {filename}")

        # Generate the final response with the LLM
        summary = completion(
            model=SUMMARY_MODEL,
            messages=messages,
        )

        print("Response:", summary.choices[0].message.content)

    finally:
        if sandbox is not None:
            try:
                sandbox.delete()
            except Exception as e:  # noqa: BLE001
                # Keep the original error; the lifecycle policy deletes the sandbox later anyway
                print(f"Failed to delete the sandbox {sandbox.id}: {e}")


if __name__ == "__main__":
    main()
