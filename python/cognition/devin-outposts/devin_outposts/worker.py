"""Start, reattach to, and poll the Devin remote in Linux sandboxes.

Secrets pass through ``sandbox.exec(env=...)`` and are never interpolated into
command strings.
"""

from __future__ import annotations

import logging
import os
import re
import shlex
from dataclasses import dataclass, replace
from typing import Any, Mapping

import httpx

from .config import Config
from .queue import QueueEntry
from .queue_shapes import claim_status_value, entry_platform
from .sandbox import sandbox_name_for
from .worker_linux import (
    LINUX_REMOTE_CACHE_DIR,
    linux_remote_filename,
    start_linux_worker_process,
    worker_paths,
)

REMOTE_BASE_URL = "https://static.devin.ai/devin-rs/remote"
LOGGER = logging.getLogger(__name__)
SUPPORTED_PLATFORMS = {"linux"}


class UnsupportedPlatformError(RuntimeError):
    """Raised for queue entries whose platform this orchestrator cannot serve."""


@dataclass(frozen=True)
class WorkerHandle:
    sandbox_name: str
    pid: str
    pid_path: str
    log_path: str
    platform: str = "linux"
    remote_sha: str = ""


def start_worker_process(
    sandbox: Any,
    config: Config,
    session_id: str,
    entry: Any,
    claim: QueueEntry | Mapping[str, Any],
) -> WorkerHandle:
    remote_sha = str(getattr(entry, "remote_binary_sha", "") or "")
    platform = entry_platform(entry)
    if platform not in SUPPORTED_PLATFORMS:
        raise UnsupportedPlatformError(
            f"{platform} outposts are not supported on the Daytona v2 API"
        )
    handle = start_linux_worker_process(sandbox, config, session_id, entry, claim)
    return replace(handle, remote_sha=remote_sha)


def _claim_connection(
    entry: Any, claim: QueueEntry | Mapping[str, Any]
) -> tuple[str, str, str]:
    remote_sha = str(getattr(entry, "remote_binary_sha", "") or "")
    if not remote_sha:
        raise RuntimeError("queue entry has no pinned devin-remote SHA")
    gateway_url = claim_status_value(
        claim, "gateway_url", "gatewayUrl"
    ) or os.environ.get("DEVIN_OUTPOST_GATEWAY_URL", "")
    connect_token = claim_status_value(claim, "connect_token", "connectToken")
    if not gateway_url or not connect_token:
        raise RuntimeError(
            "claim response omitted the gateway URL or connect token; "
            "set DEVIN_OUTPOST_GATEWAY_URL to provide a gateway fallback"
        )
    return remote_sha, gateway_url, connect_token


def attach_worker_process(
    sandbox: Any,
    config: Config,
    session_id: str,
    *,
    platform: str = "linux",
    remote_sha: str | None = None,
) -> WorkerHandle | None:
    if not remote_sha or platform not in SUPPORTED_PLATFORMS:
        return None
    sandbox_name = sandbox_name_for(session_id)
    pid_path, log_path = worker_paths(session_id)
    handle = WorkerHandle(
        sandbox_name=sandbox_name,
        pid="",
        pid_path=pid_path,
        log_path=log_path,
        platform=platform,
        remote_sha=remote_sha,
    )
    worker_state = poll_worker_process(sandbox, config, handle)
    if worker_state is False:
        return None
    if worker_state is None:
        return handle
    try:
        pid = read_worker_pid(sandbox, pid_path)
    except Exception as exc:
        LOGGER.warning(
            "Worker PID read failed for %s: %s", sandbox_name, config.redacted(exc)
        )
        return handle
    return replace(handle, pid=pid or "unknown")


def poll_worker_process(
    sandbox: Any, config: Config, worker: WorkerHandle
) -> bool | None:
    expected_executable = ""
    if worker.remote_sha:
        expected_executable = (
            f"{LINUX_REMOTE_CACHE_DIR}/{linux_remote_filename(worker.remote_sha)}"
        )
    script = (
        f"pid=$(cat {shlex.quote(worker.pid_path)} 2>/dev/null || true); "
        "case \"$pid\" in ''|*[!0-9]*) echo exited;; *) "
        'if ! kill -0 "$pid" 2>/dev/null; then echo exited; '
    )
    if expected_executable:
        script += (
            'else executable=$(readlink -f "/proc/$pid/exe" 2>/dev/null || true); '
            'if [ -z "$executable" ]; then echo unknown; '
            f'elif [ "$executable" = {shlex.quote(expected_executable)} ]; '
            "then echo running; else echo exited; fi; "
        )
    else:
        script += "else echo running; "
    script += "fi;; esac"
    command = f"sh -lc {shlex.quote(script)}"
    try:
        response = sandbox.exec(command, timeout=15)
    except Exception as exc:
        LOGGER.warning(
            "Worker poll failed for %s: %s", worker.sandbox_name, config.redacted(exc)
        )
        return None
    if getattr(response, "exit_code", 1) != 0:
        LOGGER.warning("Worker poll command failed for %s", worker.sandbox_name)
        return None
    state = str(getattr(response, "stdout", "") or "").strip().lower()
    if state == "running":
        return True
    if state == "exited":
        return False
    LOGGER.warning("Worker poll returned an unknown state for %s", worker.sandbox_name)
    return None


def read_worker_pid(sandbox: Any, pid_path: str) -> str | None:
    response = sandbox.exec(f"cat {shlex.quote(pid_path)} 2>/dev/null || true", timeout=10)
    return parse_pid(getattr(response, "stdout", ""))


def fetch_remote_checksum(filename: str) -> str:
    with httpx.Client(timeout=60, follow_redirects=True) as client:
        response = client.get(f"{REMOTE_BASE_URL}/{filename}.sha256")
        response.raise_for_status()
    return parse_sha256(response.text)


def parse_sha256(value: str) -> str:
    match = re.search(r"(?i)\b[0-9a-f]{64}\b", value)
    if not match:
        raise ValueError("checksum response did not contain a SHA-256 digest")
    return match.group(0).lower()


def parse_pid(output: str) -> str | None:
    match = re.search(r"\b(\d+)\b", output)
    return match.group(1) if match else None
