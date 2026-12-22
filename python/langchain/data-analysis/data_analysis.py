# Copyright 2025 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""LangChain data analysis example using Daytona sandboxes."""

import base64
import os

from daytona.v2 import InterpreterResult
from dotenv import load_dotenv
from langchain.agents import create_agent
from langchain.chat_models import init_chat_model
from langchain_daytona_data_analysis import DaytonaDataAnalysisTool

load_dotenv()

# "provider:model" string, e.g. "fireworks:accounts/fireworks/models/kimi-k2p6".
# See the README for supported providers and their API keys.
MODEL = os.environ.get("MODEL", "anthropic:claude-sonnet-4-6")

model = init_chat_model(MODEL, max_retries=2)


def process_data_analysis_result(result: InterpreterResult):
    # Charts are rich outputs with a base64-encoded PNG under "image/png"
    result_idx = 0
    for output in result.results:
        if "image/png" in output.data:
            with open(f"chart-{result_idx}.png", "wb") as f:
                f.write(base64.b64decode(output.data["image/png"]))
            print(f"Chart saved to chart-{result_idx}.png")
            result_idx += 1


def print_message(message):
    if message.type == "tool":
        print(f"\n[Sandbox output]\n{message.text}")
        return
    if message.text:
        print(f"\n[Agent]\n{message.text}")
    for tool_call in message.tool_calls:
        print(f"\n[Code]\n{tool_call['args']['data_analysis_python_code']}")


def main():
    data_analysis_tool = DaytonaDataAnalysisTool(on_result=process_data_analysis_result)

    try:
        with open("./dataset.csv", "rb") as f:
            data_analysis_tool.upload_file(
                f,
                description=(
                    "This is a CSV file containing vehicle valuations. "
                    "Relevant columns:\n"
                    "- 'year': integer, the manufacturing year of the vehicle\n"
                    "- 'price_in_euro': float, the listed price "
                    "of the vehicle in Euros\n"
                    "Drop rows where 'year' or 'price_in_euro' is missing, "
                    "non-numeric, or an outlier."
                ),
            )

        agent = create_agent(model, tools=[data_analysis_tool])

        request = {
            "messages": [
                {
                    "role": "user",
                    "content": "Analyze how vehicles price varies by "
                    "manufacturing year. Create a line chart showing "
                    "average price per year.",
                }
            ]
        }
        # Print each step as the agent takes it: its messages, the Python code it runs in
        # the sandbox, and the output that code printed
        for update in agent.stream(request, stream_mode="updates"):
            for step in update.values():
                for message in step["messages"]:
                    print_message(message)
    finally:
        data_analysis_tool.close()


if __name__ == "__main__":
    main()
