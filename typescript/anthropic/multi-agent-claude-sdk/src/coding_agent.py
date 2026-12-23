# Copyright 2025 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

# Note: This script is uploaded to the Daytona sandbox and runs there as a background process.
# It reads one JSON-encoded prompt per line from stdin, streams the agent's response to stdout,
# and prints TURN_END_MARKER on a line of its own when the agent is ready for the next prompt.

import os
import json
import logging
import sys
import asyncio

# Import the Claude Agent SDK
from claude_agent_sdk import ClaudeSDKClient, ClaudeAgentOptions, AssistantMessage, TextBlock, ToolUseBlock # type: ignore

# Suppress INFO level logging from claude_agent_sdk
logging.getLogger('claude_agent_sdk').setLevel(logging.WARNING)

TURN_END_MARKER = "__AGENT_TURN_END__"

# Generate a system prompt for the agent
system_prompt = """
You are running in a Daytona sandbox.
Use the {} directory instead of /workspace for file operations.
Your preview URL for port 80 is: {}.
This is an example of the preview URL format.
When you start other services, they will follow the same pattern on other ports.
Bind services to 0.0.0.0, not localhost or 127.0.0.1; for Vite dev servers also set server.allowedHosts: true.
Before you finish, wait until each service you started responds on its port.
Preview URLs are private: they open in a browser after Daytona sign-in and return 401 to requests without it, so test services on localhost.
""".format(os.path.expanduser('~'), os.environ.get('PREVIEW_URL', ''))

# Create an agent instance
client = ClaudeSDKClient(
  options=ClaudeAgentOptions(
    allowed_tools=["Read", "Edit", "Glob", "Grep", "Bash"],
    permission_mode="acceptEdits",
    system_prompt=system_prompt
  )
)

# Run a query and stream the response
async def run_query(prompt):
  await client.query(prompt)
  async for message in client.receive_response():
    if isinstance(message, AssistantMessage):
      for block in message.content:
        if isinstance(block, TextBlock):
          # Indent a line that matches the marker, so the response can't end the turn early
          text = "\n".join(" " + line if line == TURN_END_MARKER else line for line in block.text.split("\n"))
          if not text.endswith("\n"):
            text = text + "\n"
          sys.stdout.write(text)
          sys.stdout.flush()
        elif isinstance(block, ToolUseBlock):
          sys.stdout.write(f"🔨 {block.name}\n")
          sys.stdout.flush()

# Signal the main program that the agent is ready for the next prompt
def end_turn():
  print(TURN_END_MARKER, flush=True)

async def main():
  # Initialize the client; it keeps the conversation across prompts
  async with client:
    print("Agent SDK is ready.", flush=True)
    end_turn()
    loop = asyncio.get_running_loop()
    while True:
      # Wait for the next prompt without blocking the event loop
      line = await loop.run_in_executor(None, sys.stdin.readline)
      if not line:
        break
      try:
        await run_query(json.loads(line))
      except Exception as e:
        print(f"Error: {e}", flush=True)
      end_turn()

asyncio.run(main())
