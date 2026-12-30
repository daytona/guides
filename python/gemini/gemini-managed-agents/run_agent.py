# Copyright 2026 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""
Send a prompt to a Gemini managed agent whose tools run in your Daytona sandboxes.

Streams the interaction: the agent's tool calls as it makes them (stderr) and
its reply (stdout). Start a worker first, with worker.py or with
`gemini-api environments poll` and provision_sandbox.py.

After a tool call that runs for more than a few seconds, the event stream can stop
delivering events while the interaction goes on and finishes. Whenever the stream has
been quiet for QUIET_CHECK_SECONDS, the script checks the interaction's status. Once the
interaction has ended, it replays the interaction's events with
`interactions.get(stream=True)` and prints the steps it has not printed yet.
"""

import argparse
import json
import os
import queue
import sys
import threading
from typing import Any

from google import genai
from google.genai.interactions import Interaction

import sandbox_lib

DEFAULT_AGENT = "antigravity-preview-09-2026"
# Results of execute_bash arrive as code_execution_result steps, other tools as function_result.
RESULT_STEPS = ("function_result", "code_execution_result")
# How long the stream may go without an event before the script checks the interaction's
# status. Tool calls can legitimately run for minutes without an event.
QUIET_CHECK_SECONDS = 30
# Most times one run opens a new stream for the same interaction.
MAX_RECONNECTS = 5

_STREAM_END = object()


def pump(stream: Any, items: queue.Queue, stream_number: int) -> None:
    """Put the stream's events on `items`, tagged with `stream_number`, then _STREAM_END."""
    try:
        for event in stream:
            items.put((stream_number, event))
    except Exception as e:
        # The main thread reopens the stream, or raises the error. A stream it closed itself
        # also ends here, and is ignored because it has an old stream number.
        items.put((stream_number, e))
    items.put((stream_number, _STREAM_END))


def check_status(client: genai.Client, interaction_id: str, items: queue.Queue) -> None:
    """Put the interaction's status on `items`, or None if the request failed."""
    try:
        status = client.interactions.get(id=interaction_id, api_version="v1beta").status
    except Exception:
        # While a tool call runs, the API can answer 504 after a minute; check again later.
        status = None
    items.put(("status", status))


class Printer:
    """Print an interaction's events once each, even when a replayed stream repeats them."""

    def __init__(self) -> None:
        self.interaction_id: str | None = None
        self.status: str | None = None
        # Tool names by call id, so results can be labelled; open tool steps by step index.
        self.tool_names: dict[str, str] = {}
        self.open_steps: dict[int, dict[str, Any]] = {}
        # A replayed stream starts again from the first step: finished steps are skipped,
        # and of a reply that was cut off only the part not printed yet is printed.
        self.finished_steps: set[int] = set()
        self.text_printed: dict[int, int] = {}
        self.text_seen: dict[int, int] = {}

    def new_stream(self) -> None:
        self.open_steps.clear()
        self.text_seen.clear()

    def handle(self, data: dict[str, Any]) -> None:
        kind = data.get("event_type")
        index = data.get("index", -1)
        if kind == "interaction.created":
            if self.interaction_id is None:
                self.interaction_id = data["interaction"]["id"]
                print(f"interaction {self.interaction_id}", file=sys.stderr, flush=True)
        elif index in self.finished_steps:
            return
        elif kind == "step.start":
            step = data.get("step", {})
            if step.get("type") == "function_call":
                self.tool_names[step.get("id", "")] = step.get("name", "")
                self.open_steps[index] = {"call": True, "name": step.get("name"), "arguments": ""}
            elif step.get("type") in RESULT_STEPS:
                name = step.get("name") or self.tool_names.get(step.get("call_id", ""), "tool")
                self.open_steps[index] = {"call": False, "name": name, "is_error": step.get("is_error", False)}
        elif kind == "step.delta":
            delta = data.get("delta", {})
            step = self.open_steps.get(index)
            if delta.get("type") == "text":
                text = delta.get("text", "")
                start = self.text_seen.get(index, 0)
                self.text_seen[index] = start + len(text)
                new_text = text[max(0, self.text_printed.get(index, 0) - start) :]
                if new_text:
                    print(new_text, end="", flush=True)
                    self.text_printed[index] = self.text_seen[index]
            elif step and delta.get("type") == "arguments_delta":
                step["arguments"] += delta.get("arguments", "")
            elif step and delta.get("type") in RESULT_STEPS:
                step["is_error"] = delta.get("is_error", step["is_error"])
        elif kind == "step.stop":
            self.finished_steps.add(index)
            step = self.open_steps.pop(index, None)
            if step and step["call"]:
                print(f"→ {step['name']} {step['arguments']}", file=sys.stderr, flush=True)
            elif step:
                print(f"← {step['name']} ({'error' if step['is_error'] else 'ok'})", file=sys.stderr, flush=True)
        elif kind == "interaction.completed":
            self.status = data["interaction"].get("status", "completed")


def main() -> int:
    parser = argparse.ArgumentParser(description="Run a Gemini managed agent against your self-hosted environment.")
    parser.add_argument("prompt", help="task for the agent")
    args = parser.parse_args()
    sandbox_lib.load_env()

    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])
    stream = client.interactions.create(
        agent=os.environ.get("GEMINI_AGENT", DEFAULT_AGENT),
        input=args.prompt,
        # The bare environment id returned by create_environment.py.
        environment=os.environ["GEMINI_ENVIRONMENT_ID"],
        stream=True,
        # `environment` is only accepted on v1beta, and google-genai 3.1 does not default to it.
        api_version="v1beta",
    )
    if isinstance(stream, Interaction):
        # create() returns a finished Interaction only when stream=False.
        raise TypeError("expected an event stream from interactions.create(stream=True)")

    # The SDK skips the keep-alive comments that hold a quiet stream open, so the stream is
    # read in a thread and the main thread notices when no event arrives for a while.
    items: queue.Queue = queue.Queue()
    stream_number = 0
    threading.Thread(target=pump, args=(stream, items, stream_number), daemon=True).start()
    printer = Printer()
    checking_status = False
    reconnects = 0
    while True:
        try:
            source, item = items.get(timeout=QUIET_CHECK_SECONDS)
        except queue.Empty:
            if printer.status is not None:
                # The final event arrived but the stream stayed open.
                break
            if printer.interaction_id and not checking_status:
                checking_status = True
                threading.Thread(target=check_status, args=(client, printer.interaction_id, items), daemon=True).start()
            continue

        if source == "status":
            checking_status = False
            if item in (None, "in_progress") or printer.status is not None:
                continue
            # The interaction has ended, but its final event has not arrived.
        elif source != stream_number:
            # An event from a stream this script already replaced.
            continue
        elif item is _STREAM_END:
            if printer.status is not None or printer.interaction_id is None:
                break
            # The stream ended before the interaction's final event.
        elif isinstance(item, Exception):
            if printer.status is not None:
                break
            if printer.interaction_id is None or reconnects == MAX_RECONNECTS:
                raise item
            # Reading the stream failed before the interaction's final event.
        else:
            data = item.model_dump(mode="json", by_alias=True, exclude_none=True)
            if data.get("event_type") == "error":
                print(f"error: {json.dumps(data.get('error'))}", file=sys.stderr)
                return 1
            printer.handle(data)
            continue

        if reconnects == MAX_RECONNECTS:
            break
        reconnects += 1
        print("(the event stream stopped early; reading the interaction's events again)", file=sys.stderr, flush=True)
        # Stream.close() only closes the HTTP response; the old pump thread's read then ends.
        stream.close()
        stream = client.interactions.get(id=printer.interaction_id, stream=True, api_version="v1beta")
        stream_number += 1
        printer.new_stream()
        threading.Thread(target=pump, args=(stream, items, stream_number), daemon=True).start()

    print()
    status = printer.status or "incomplete"
    print(f"interaction {status}", file=sys.stderr)
    return 0 if status == "completed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
