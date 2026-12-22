from __future__ import annotations

"""Application-managed: run an OpenAI Agents API session in a Daytona sandbox.

One process owns the whole session: it creates the session, starts a sandbox
running `codex exec-server`, submits a task, streams the result, and deletes the
sandbox and session when done. Best for short, interactive runs.
"""

import os
import shlex
import time
from pathlib import Path

from daytona import Daytona
from daytona.v2 import DISABLED, ImageBuilder, Sandbox
from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()

WORKSPACE = "/root/workspace"
EXEC_SERVER = "codex-exec-server"
BRIEF_FILE = Path(__file__).parent / "brief.txt"
TASK = "Read brief.txt and produce a five-step migration plan."
# The sandbox is deleted this long after it starts, even if a run is interrupted.
SANDBOX_LIFETIME_SECONDS = 3600
# How long the executor must stay up after launch before the turn is sent.
EXECUTOR_STARTUP_SECONDS = 5


def build_image() -> ImageBuilder:
    return ImageBuilder.debian_slim("3.13").run_commands(
        "apt-get update && apt-get install -y --no-install-recommends "
        "ca-certificates curl file git nodejs npm poppler-utils ripgrep",
        "npm install --global @openai/codex@alpha",
    )


def start_sandbox(
    daytona: Daytona,
    executor_api_key: str,
    environment_id: str,
    remote_url: str,
) -> Sandbox:
    """Create a sandbox, seed the workspace, and start the executor inside it."""
    # The first run builds the image (a few minutes); later runs can reuse the
    # cached build.
    sandbox = daytona.v2.create_from_build(
        build_image(),
        labels={"agents-api-environment-id": environment_id},
        # A lifetime that counts from the start, whatever the sandbox does, and no
        # idle timeout (not even a project default): the executor's quiet, outbound
        # WebSocket cannot get it deleted mid-turn, and an interrupted run cannot
        # leave it running.
        lifecycle_policy={
            "timeout_seconds": SANDBOX_LIFETIME_SECONDS,
            "on_timeout": "delete",
            "idle_expiry_seconds": DISABLED,
        },
    )

    try:
        # The sandbox runs as root, so the workspace under /root needs no
        # permission setup. Upload the task file from disk.
        sandbox.fs.mkdir(WORKSPACE)
        sandbox.fs.upload_file(BRIEF_FILE, f"{WORKSPACE}/brief.txt")

        # Launch the executor with the environment ID and remote URL returned by
        # the API. Pass the remote URL through unchanged.
        command = shlex.join(
            [
                "codex",
                "exec-server",
                "--remote",
                remote_url,
                "--environment-id",
                environment_id,
            ]
        )
        # A background process: it keeps running after this call returns. Only
        # the restricted executor key enters the sandbox, and only in this
        # process's environment. Agent-generated code can still read it, so it is
        # a restricted environment key that can only connect environments. The
        # application key never leaves your machine.
        executor = sandbox.process.start(
            f"exec {command}",
            name=EXEC_SERVER,
            cwd=WORKSPACE,
            env={"CODEX_API_KEY": executor_api_key},
            keep_logs="until_cleanup",
        )
        # If the executor exits right away, for example because the executor key
        # lacks a permission, the turn would wait for a connection that never
        # comes. Report its output instead.
        time.sleep(EXECUTOR_STARTUP_SECONDS)
        if executor.get().state == "terminal":
            output = "".join(frame.data for frame in executor.logs().items)
            raise RuntimeError(f"codex exec-server exited:\n{output}")
        return sandbox
    except BaseException:
        sandbox.delete()
        raise


def main() -> None:
    # Application key: session and inference. Never enters the sandbox. Grant it
    # api.agents.read, api.agents.write, and api.responses.write.
    application_api_key = os.environ["OPENAI_API_KEY"]
    # Executor key: the only credential passed into the sandbox. Create it as a
    # restricted environment key on the Agents tab.
    executor_api_key = os.environ["OPENAI_EXECUTOR_API_KEY"]

    with OpenAI(api_key=application_api_key) as client:
        daytona = Daytona()

        session = client.beta.agents.sessions.create(
            agent={
                "model": "gpt-6-astra",
                "instructions": f"Work from files in {WORKSPACE} and answer concisely.",
            },
            environment={"type": "self_hosted", "workspace_directory": WORKSPACE},
        )
        print(f"created session {session.id}")

        sandbox = None
        try:
            # Start the sandbox before submitting input. The turn waits for the
            # environment to connect, reported by agent.session.environment.connected.
            sandbox = start_sandbox(
                daytona,
                executor_api_key,
                session.environment.id,
                session.environment.remote_url,
            )
            print(f"started sandbox {sandbox.id}\n")

            # Subscribe to the event stream, then send input on the same session.
            with client.beta.agents.sessions.events.stream(session.id) as events:
                client.beta.agents.sessions.events.create(
                    session.id,
                    events=[
                        {
                            "type": "agent.session.input.message",
                            "input": [
                                {
                                    "role": "user",
                                    "content": [{"type": "input_text", "text": TASK}],
                                }
                            ],
                        }
                    ],
                )
                for event in events:
                    if event.type == "agent.session.turn.output_text.delta":
                        print(event.delta, end="", flush=True)
                    elif event.type == "agent.session.environment.failed":
                        raise RuntimeError(f"environment failed: {event}")
                    elif event.type in (
                        "agent.session.turn.failed",
                        "agent.session.turn.cancelled",
                    ):
                        raise RuntimeError(event.type)
                    elif (
                        event.type == "agent.session.turn.completed"
                        and event.turn.subagent_id is None
                    ):
                        # Stop on the root agent's turn; ignore subagent turns.
                        break
            print()
        finally:
            # Delete the session while its environment is still connected, then
            # remove the sandbox. The inner try/finally guarantees the sandbox is
            # deleted even if session deletion raises.
            try:
                client.beta.agents.sessions.delete(session.id)
            finally:
                if sandbox is not None:
                    sandbox.delete()


if __name__ == "__main__":
    main()
