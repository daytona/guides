# Copyright Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""In-sandbox SDK EnvironmentWorker wrapper."""
from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import signal

from anthropic import AsyncAnthropic

WORKDIR = "/mnt/session"


def runner_max_idle_seconds() -> float:
    return float(os.environ.get("RUNNER_MAX_IDLE_SECONDS", "300"))


async def main() -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))

    # The client needs no credential of its own: handle_item() authenticates every call
    # with the session token in the work item's secret (ANTHROPIC_WORK_SECRET).
    async with AsyncAnthropic() as client:
        worker = client.beta.environments.work.worker(
            workdir=WORKDIR,
            max_idle=runner_max_idle_seconds(),
        )
        task = asyncio.create_task(worker.handle_item())
        # Cancelling on SIGTERM lets the worker upload changed memory files and stop the
        # work item before it exits.
        loop = asyncio.get_running_loop()
        for signum in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(signum, task.cancel)
        with contextlib.suppress(asyncio.CancelledError):
            await task


if __name__ == "__main__":
    asyncio.run(main())
