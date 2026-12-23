# Copyright 2026 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""Helpers shared by the image builder and both worker modes."""

from __future__ import annotations

import hashlib
import os
import shlex
import time
import uuid
from pathlib import Path
from typing import Any

import dotenv
from daytona import (
    Daytona,
    DaytonaConnectionError,
    DaytonaError,
    DaytonaInternalServerError,
    DaytonaNotFoundError,
    DaytonaServiceUnavailableError,
)
from daytona.v2 import ProcessHandle, Resources, Sandbox
from daytona.v2.errors import SandboxCreateRequestTimeoutError, SandboxTerminalStateError

HERE = Path(__file__).resolve().parent
DOCKERFILE = HERE / "Dockerfile"

# Root for the agent's file tools and working directory for its shell commands.
WORKSPACE = "/workspace"
# Name of the background process that runs the gemini-api worker.
WORKER_PROCESS = "gemini-worker"
# 1 core is 2 vCPUs. Edit to size the worker sandboxes.
RESOURCES = Resources(cpu=1, memory_mib=4096, disk_mib=10240)
# Waits between create attempts after a dropped connection or a 5xx answer.
CREATE_RETRY_DELAYS = (1.0, 3.0)

ENVIRONMENT_ID_LABEL = "gemini.environment_id"
INTERACTION_ID_LABEL = "gemini.interaction_id"
MODE_LABEL = "gemini.mode"


def load_env() -> None:
    """Load .env from this directory, whichever directory the script is started from."""
    dotenv.load_dotenv(HERE / ".env", override=True)


def image_name() -> str:
    """Name the image after the Dockerfile's hash, so editing the Dockerfile builds a new one."""
    override = os.environ.get("IMAGE_NAME")
    if override:
        return override
    digest = hashlib.sha256(DOCKERFILE.read_bytes()).hexdigest()[:8]
    return f"gemini-managed-agents-{digest}"


def _is_transient(error: DaytonaError) -> bool:
    """A create that got no answer, or a 5xx other than 501, may succeed when sent again."""
    if isinstance(error, (DaytonaConnectionError, SandboxCreateRequestTimeoutError)):
        return True
    if isinstance(error, (DaytonaInternalServerError, DaytonaServiceUnavailableError)):
        return getattr(error, "status_code", None) != 501
    return False


def create_sandbox(daytona: Daytona, image: str, *, wait_seconds: int, **options: Any) -> Sandbox:
    """Create a sandbox from `image` within `wait_seconds`, retrying transient failures.

    Every attempt sends the same idempotency key, so a retry returns the sandbox an earlier
    attempt created instead of making a second one. Retries share the `wait_seconds` budget,
    so the whole call stays within it (plus request round trips).
    """
    options = {"idempotency_key": f"gemini-managed-agents-{uuid.uuid4()}", **options}
    deadline = time.monotonic() + wait_seconds
    delays = iter(CREATE_RETRY_DELAYS)
    while True:
        remaining = int(deadline - time.monotonic())
        try:
            return daytona.v2.create(image, resources=RESOURCES, wait_seconds=max(1, remaining), **options)
        except SandboxTerminalStateError as error:
            # That sandbox failed before it started and keeps the key until deleted: delete it
            # and retry with a new key. If the delete fails, stop rather than leave it behind.
            try:
                daytona.v2.delete(error.sandbox_id)
            except DaytonaNotFoundError:
                pass
            options["idempotency_key"] = f"gemini-managed-agents-{uuid.uuid4()}"
            delay = next(delays, None)
            if delay is None:
                raise
        except DaytonaError as error:
            delay = next(delays, None) if _is_transient(error) else None
            if delay is None:
                raise
        if time.monotonic() + delay >= deadline:
            raise TimeoutError(f"creating a sandbox did not succeed within {wait_seconds} seconds")
        time.sleep(delay)


def start_worker(sandbox: Sandbox, *args: str, env: dict[str, str] | None = None) -> ProcessHandle:
    """Start `gemini-api environments <args>` in the background and return its process handle."""
    command = shlex.join(["gemini-api", "environments", *args, "--root-dir", WORKSPACE, "--workdir", WORKSPACE])
    # Keep the record and log until the sandbox is deleted, so they can still be read after the
    # worker exits.
    return sandbox.process.start(command, name=WORKER_PROCESS, cwd=WORKSPACE, env=env, keep_logs="until_cleanup")


def read_log(worker: ProcessHandle, cursor: str | None = None) -> tuple[str, str | None]:
    """Return what the worker logged after `cursor`, and the cursor to continue from."""
    chunks = []
    while True:
        page = worker.logs(cursor=cursor)
        chunks.extend(frame.data for frame in page.items)
        cursor = page.next_cursor
        if not page.items or page.eof:
            return "".join(chunks), cursor


def worker_exit_code(worker: ProcessHandle) -> int | None:
    """Return the worker's exit code, or None while it is still running."""
    info = worker.get()
    if info.state != "terminal":
        return None
    # A worker killed by a signal has no exit code; report it as a failure.
    return info.exit_code if info.exit_code is not None else 1
