"""Create one Daytona sandbox for a claimed Cursor request."""

from __future__ import annotations

import argparse
import base64
import json
import os
import shlex
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from daytona import Daytona
from daytona.v2 import Resources

from .config import (
    WORKER_DIRECTORY,
    Config,
    primary_origin_url,
    redact,
    sandbox_labels,
    sandbox_name_for,
    worker_command,
    worker_environment,
)
_CURSOR_API_BASE = "https://api.cursor.com"
_PROC_ROOT = "/proc"
_WORKER_PID_PATH = "/tmp/cursor-self-hosted/worker.pid"
_WORKER_LOG_PATH = "/tmp/cursor-self-hosted/worker.log"
_WORKER_STARTUP_DELAY_SECONDS = 0.1
_SANDBOX_DELETION_POLL_SECONDS = 0.5
# 1 core is 2 vCPUs. Each active worker runs one sandbox of this size.
SANDBOX_RESOURCES = Resources(cpu=1, memory_mib=8192, disk_mib=10240)
# The sandbox is deleted this long after it starts even if its worker still runs;
# 24 hours is the longest lifetime a sandbox can have.
SANDBOX_LIFETIME_SECONDS = 86400
# Daytona's minimum idle timeout.
_MIN_IDLE_SECONDS = 60


@dataclass(frozen=True)
class SpawnResult:
    """Identifiers for a started Cursor worker."""

    sandbox_id: str
    sandbox_name: str
    worker_id: str
    request_id: str


def _worker_launch_command(config: Config) -> str:
    command = shlex.join(worker_command(config))
    pid_path = shlex.quote(_WORKER_PID_PATH)
    proc_root = shlex.quote(_PROC_ROOT)
    steps: list[str] = ["mkdir -p /tmp/cursor-self-hosted"]
    origin = primary_origin_url(config)
    if origin is not None:
        workspace = shlex.quote(WORKER_DIRECTORY)
        steps.extend(
            (
                f"git -C {workspace} init -q",
                f"git -C {workspace} remote add origin {shlex.quote(origin)}",
            )
        )
    steps.extend(
        (
            (
                f"(nohup {command} > {shlex.quote(_WORKER_LOG_PATH)} 2>&1 "
                f"< /dev/null & echo $! > {pid_path})"
            ),
            f"sleep {_WORKER_STARTUP_DELAY_SECONDS}",
            f"pid=$(cat {pid_path})",
            'case "$pid" in ""|*[!0-9]*) exit 1;; esac',
            'test "$pid" -gt 0',
            'kill -0 "$pid" 2>/dev/null',
            f'stat=$(cat {proc_root}/"$pid"/stat 2>/dev/null)',
            'fields=${stat##*) }',
            'state=${fields%% *}',
            'test "$state" != Z',
            'printf \'%s\\n\' "$pid"',
        )
    )
    return f"sh -c {shlex.quote(' && '.join(steps))}"


def _parse_worker_pid(value: object) -> str:
    pid = str(value).strip()
    if not pid.isdigit() or int(pid) <= 0:
        raise RuntimeError("Cursor worker launch did not return a numeric process ID")
    return pid


def _cursor_api_base(config: Config) -> str:
    for candidate in (config.cursor_api_url, config.cursor_api_endpoint):
        if candidate:
            parsed = urllib.parse.urlsplit(candidate)
            if parsed.scheme and parsed.netloc:
                return candidate.rstrip("/")
    return _CURSOR_API_BASE


def release_claim(config: Config, request_id: str) -> None:
    """Release one Cursor claim after its Daytona worker failed to start."""

    encoded_request_id = urllib.parse.quote(request_id, safe="")
    url = (
        f"{_cursor_api_base(config)}/v0/private-workers/claims/"
        f"{encoded_request_id}/release"
    )
    credentials = base64.b64encode(
        f"{config.cursor_api_key}:".encode("utf-8")
    ).decode("ascii")
    request = urllib.request.Request(
        url,
        # No body: urllib would label an empty body as a form (HTTP 415).
        data=None,
        method="POST",
        headers={"Authorization": f"Basic {credentials}"},
    )
    with urllib.request.urlopen(request, timeout=30):
        pass


def start_monitor(
    config: Config,
    sandbox_id: str,
    worker_pid: str,
) -> None:
    """Start the host cleanup monitor without forwarding Cursor credentials."""

    monitor_environment = {
        "DAYTONA_API_KEY": config.daytona_api_key,
        "SANDBOX_ID": sandbox_id,
        "WORKER_PID": worker_pid,
        "MONITOR_POLL_SECONDS": str(config.monitor_poll_seconds),
    }
    subprocess.Popen(
        [sys.executable, "-m", "cursor_self_hosted.monitor"],
        env=monitor_environment,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        close_fds=True,
    )


def spawn_worker(
    config: Config,
    daytona: Any,
    *,
    release_claim: Callable[[str], None],
    start_monitor: Callable[[Config, str, str], None],
) -> SpawnResult:
    """Replace the deterministic sandbox, then launch its Cursor worker."""

    sandbox_name = sandbox_name_for(config.cursor_agent_worker_id)
    sandbox_to_cleanup: Any | None = None

    try:
        existing_sandboxes = daytona.v2.find_by_name(sandbox_name)
        if existing_sandboxes:
            for existing_sandbox in existing_sandboxes:
                existing_sandbox.delete(timeout=config.sandbox_create_timeout_seconds)
            deadline = time.monotonic() + config.sandbox_create_timeout_seconds
            # Search leaves destroyed sandboxes out, after a short lag.
            while daytona.v2.find_by_name(sandbox_name):
                if time.monotonic() >= deadline:
                    raise TimeoutError(
                        f"Timed out waiting for deleted sandbox {sandbox_name!r} "
                        "to become absent before creating its replacement"
                    )
                time.sleep(_SANDBOX_DELETION_POLL_SECONDS)

        sandbox = daytona.v2.create(
            config.image_name,
            name=sandbox_name,
            labels=sandbox_labels(config),
            resources=SANDBOX_RESOURCES,
            # The monitor's checks count as activity. If the monitor dies, the
            # sandbox is deleted once it has been idle for the worker's idle
            # release timeout, and after SANDBOX_LIFETIME_SECONDS at the latest.
            lifecycle_policy={
                "timeout_seconds": SANDBOX_LIFETIME_SECONDS,
                "on_timeout": "delete",
                "idle_expiry_seconds": max(
                    _MIN_IDLE_SECONDS, config.idle_release_timeout_seconds
                ),
                "on_idle_timeout": "delete",
            },
            # One key per claimed request: a retried spawn for the same request
            # gets the same sandbox back instead of a second one.
            idempotency_key=f"cursor-self-hosted-{config.cursor_request_id}",
            wait_seconds=config.sandbox_create_timeout_seconds,
        )
        sandbox_to_cleanup = sandbox

        response = sandbox.exec(
            _worker_launch_command(config),
            cwd=WORKER_DIRECTORY,
            env=worker_environment(config),
            timeout=config.sandbox_launch_timeout_seconds,
        )
        if getattr(response, "exit_code", 1) != 0:
            raise RuntimeError("Cursor worker process failed to launch")
        worker_pid = _parse_worker_pid(getattr(response, "stdout", ""))
        start_monitor(config, str(sandbox.id), worker_pid)
    except Exception:
        try:
            release_claim(config.cursor_request_id)
        except Exception as cleanup_error:
            print(
                "warning: failed to release Cursor request claim: "
                f"{_error_message(cleanup_error, config)}",
                file=sys.stderr,
            )
        if sandbox_to_cleanup is not None:
            try:
                sandbox_to_cleanup.delete(
                    timeout=config.sandbox_create_timeout_seconds
                )
            except Exception as cleanup_error:
                print(
                    "warning: failed to delete fresh Daytona sandbox: "
                    f"{_error_message(cleanup_error, config)}",
                    file=sys.stderr,
                )
        raise

    return SpawnResult(
        sandbox_id=str(sandbox.id),
        sandbox_name=sandbox_name,
        worker_id=config.cursor_agent_worker_id,
        request_id=config.cursor_request_id,
    )


def _error_message(error: BaseException, config: Config | None) -> str:
    secrets: tuple[str, ...] = ()
    if config is not None:
        secrets = (config.daytona_api_key, config.cursor_api_key)
    return redact(str(error), secrets)


_DETACHED_FLAG = "CURSOR_SELF_HOSTED_SPAWN_DETACHED"


def main(argv: list[str] | None = None) -> int:
    """Run the non-interactive worker spawn command."""

    parser = argparse.ArgumentParser(
        prog="spawn-cursor-self-hosted-worker",
        description="Start or reuse a Cursor worker in a Daytona sandbox.",
        epilog=(
            "Example value for the controller --spawn option:\n"
            "  spawn-cursor-self-hosted-worker"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.parse_args(argv)

    if os.environ.get(_DETACHED_FLAG) != "1":
        # The Cursor controller SIGKILLs the spawn hook's process group after
        # 60 seconds, and replacing a sandbox plus creating a new one can take
        # longer. Provision in a detached copy that shares this stderr/stdout,
        # and relay its exit status only if it finishes inside the window.
        child = subprocess.Popen(
            [sys.executable, "-m", "cursor_self_hosted.spawn"],
            env={**os.environ, _DETACHED_FLAG: "1"},
            stdin=subprocess.DEVNULL,
            start_new_session=True,
            close_fds=True,
        )
        try:
            return child.wait(timeout=45)
        except subprocess.TimeoutExpired:
            print(
                f"spawn-cursor-self-hosted-worker: still provisioning as PID {child.pid}",
                file=sys.stderr,
            )
            return 0

    config: Config | None = None
    try:
        parsed_config = Config.from_env(os.environ)
        config = parsed_config
        # The client reads DAYTONA_API_KEY from the environment.
        daytona = Daytona()
        result = spawn_worker(
            parsed_config,
            daytona,
            release_claim=lambda request_id: release_claim(
                parsed_config, request_id
            ),
            start_monitor=start_monitor,
        )
    except Exception as error:
        print(
            "spawn-cursor-self-hosted-worker: failed to start worker: "
            f"{_error_message(error, config)}",
            file=sys.stderr,
        )
        return 1

    print(
        json.dumps(
            {
                "sandbox_id": result.sandbox_id,
                "sandbox_name": result.sandbox_name,
                "worker_id": result.worker_id,
                "request_id": result.request_id,
            },
            separators=(",", ":"),
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
