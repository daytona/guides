# Copyright 2026 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""
Run one long-lived Gemini Managed Agents worker in a Daytona sandbox.

Creates a sandbox from the worker image, starts
`gemini-api environments connect` inside it, and prints the worker's log until
you stop it with Ctrl-C. The worker leases the environment's interactions and
runs their tool calls in /workspace. The sandbox is deleted on exit.
"""

import os
import signal
import sys
import time

from daytona import Daytona, DaytonaError, DaytonaNotFoundError
from daytona.v2 import ProcessHandle

import sandbox_lib

POLL_SECONDS = 2
RETRY_SECONDS = 10
# The sandbox is deleted after this many seconds even while the worker runs (24 hours is the
# longest lifetime a sandbox can have); start worker.py again to get a fresh one.
SANDBOX_LIFETIME_SECONDS = 86400
# Reading the worker log below counts as sandbox activity. If this script dies, the sandbox is
# deleted after 15 minutes without activity.
SANDBOX_IDLE_SECONDS = 900
# How long creating the sandbox may take, retries included.
CREATE_WAIT_SECONDS = 180


def follow(worker: ProcessHandle) -> int:
    """Print the worker's log as it grows and return its exit code once it stops."""
    cursor = None
    while True:
        try:
            exit_code = sandbox_lib.worker_exit_code(worker)
            log, cursor = sandbox_lib.read_log(worker, cursor)
        except DaytonaNotFoundError:
            raise
        except DaytonaError as e:
            # The worker keeps running in the sandbox; only reading its log failed. Retry rather
            # than end this script, which would delete the sandbox and its files.
            print(f"!! reading the worker log failed, retrying in {RETRY_SECONDS}s: {e}", file=sys.stderr, flush=True)
            time.sleep(RETRY_SECONDS)
            continue
        print(log, end="", flush=True)
        if exit_code is not None:
            return exit_code
        time.sleep(POLL_SECONDS)


def raise_keyboard_interrupt(_signum, _frame) -> None:
    raise KeyboardInterrupt


def main() -> int:
    sandbox_lib.load_env()
    environment_id = os.environ["GEMINI_ENVIRONMENT_ID"]
    signal.signal(signal.SIGTERM, raise_keyboard_interrupt)

    daytona = Daytona()
    sandbox = sandbox_lib.create_sandbox(
        daytona,
        sandbox_lib.image_name(),
        labels={sandbox_lib.ENVIRONMENT_ID_LABEL: environment_id, sandbox_lib.MODE_LABEL: "connect"},
        lifecycle_policy={
            "timeout_seconds": SANDBOX_LIFETIME_SECONDS,
            "on_timeout": "delete",
            "idle_expiry_seconds": SANDBOX_IDLE_SECONDS,
            "on_idle_timeout": "delete",
        },
        wait_seconds=CREATE_WAIT_SECONDS,
    )
    print(f"sandbox {sandbox.id} is up; connecting a worker to environment {environment_id}", flush=True)
    exit_code = 0
    try:
        # The worker authenticates with the environment-scoped key, never with GEMINI_API_KEY.
        worker = sandbox_lib.start_worker(
            sandbox, "connect", env={"GEMINI_ENVIRONMENT_KEY": os.environ["GEMINI_ENVIRONMENT_KEY"]}
        )
        exit_code = follow(worker)
        print(f"worker exited with code {exit_code}")
    except KeyboardInterrupt:
        print("\nstopping the worker")
    finally:
        sandbox.delete()
        print(f"deleted sandbox {sandbox.id}")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
