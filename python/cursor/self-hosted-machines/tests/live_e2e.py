#!/usr/bin/env python3
"""Run one real Cursor request through one Daytona Linux sandbox."""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import secrets
import shutil
import shlex
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

from daytona import Daytona

from cursor_self_hosted.config import WORKER_DIRECTORY, Config, worker_environment
from cursor_self_hosted.spawn import _parse_worker_pid, start_monitor

TERMINAL_RUN_STATES = {"FINISHED", "ERROR", "CANCELLED", "EXPIRED"}
LINUX_MARKER_PATH = f"{WORKER_DIRECTORY}/.cursor-self-hosted-live-marker.txt"
LINUX_PID_PATH = "/tmp/cursor-self-hosted/worker.pid"
LINUX_WORKER_LOG_PATH = "/tmp/cursor-self-hosted/worker.log"
DEFAULT_REPO_URL = "https://github.com/daytona/guides"
DEFAULT_REPO_REF = "main"
POLL_SECONDS = 3.0
# Cursor checks repository access with GitHub before it answers this call.
# Retrying it could create duplicate agents, so allow a slow answer instead.
AGENT_CREATE_TIMEOUT_SECONDS = 120.0


def positive_int(value: str) -> int:
    parsed = int(value)
    if parsed <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return parsed


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        description="Run one real Cursor request in one Daytona Linux sandbox.",
        epilog=(
            "Example:\n"
            "  python tests/live_e2e.py --image cursor-self-hosted-linux-abcd1234"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    result.add_argument("--image", required=True)
    result.add_argument(
        "--cursor-mode",
        choices=("machine", "team-pool"),
        default="machine",
        help=(
            "personal My Machines worker or Enterprise team pool "
            "(default: machine)"
        ),
    )
    result.add_argument(
        "--timeout",
        type=positive_int,
        default=1200,
        help="total seconds allowed for the Cursor run (default: 1200)",
    )
    result.add_argument(
        "--agent",
        default=shutil.which("agent"),
        help="Cursor Agent CLI path (default: agent from PATH)",
    )
    result.add_argument(
        "--spawn",
        default=str(
            Path(__file__).resolve().parents[1]
            / ".venv/bin/spawn-cursor-self-hosted-worker"
        ),
        help="spawn-cursor-self-hosted-worker path",
    )
    result.add_argument(
        "--any-repo",
        action="store_true",
        help=(
            "team-pool only: omit repos from the Cursor request so the pool "
            "serves it as an any-repo request"
        ),
    )
    result.add_argument(
        "--repo-url",
        default=DEFAULT_REPO_URL,
        help=f"HTTPS GitHub repository for the request (default: {DEFAULT_REPO_URL})",
    )
    result.add_argument(
        "--repo-ref",
        default=DEFAULT_REPO_REF,
        help=f"branch or commit to start from (default: {DEFAULT_REPO_REF})",
    )
    result.add_argument(
        "--keep-sandbox-on-failure",
        action="store_true",
        help=(
            "leave the worker sandbox running when the run fails so it can be "
            "inspected; the sandbox id is printed to stderr"
        ),
    )
    return result


def required_secret(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"{name} is required")
    return value


def cursor_request(
    api_key: str,
    method: str,
    path: str,
    payload: object | None = None,
    *,
    timeout: float = 30,
) -> object:
    body = None
    headers = {
        "Authorization": "Basic "
        + base64.b64encode(f"{api_key}:".encode()).decode(),
    }
    if payload is not None:
        body = json.dumps(payload, separators=(",", ":")).encode()
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(
        "https://api.cursor.com" + path,
        data=body,
        method=method,
        headers=headers,
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            content = response.read()
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")[-2000:]
        raise RuntimeError(
            f"Cursor {method} {path} returned HTTP {error.code}: {detail}"
        ) from error
    if not content:
        return {}
    return json.loads(content)


def cancel_cursor_run(api_key: str, agent_id: str, run_id: str) -> None:
    try:
        cursor_request(
            api_key,
            "POST",
            f"/v1/agents/{urllib.parse.quote(agent_id)}/runs/"
            f"{urllib.parse.quote(run_id)}/cancel",
        )
    except RuntimeError as error:
        if "run_not_cancellable" in str(error):
            return
        raise


def deregister_cursor_pool(api_key: str, pool_name: str) -> None:
    """Deregister a team pool with the identity Cursor recorded for it.

    The DELETE endpoint answers 200 with ``{"deregistered": false}`` when the
    identity does not match, so the pool is looked up first and the response
    body is checked instead of trusting the status code.
    """
    listing = cursor_request(api_key, "GET", "/v0/private-workers/pools?scope=team_pool")
    pools = listing.get("pools", []) if isinstance(listing, dict) else []
    matching = [pool for pool in pools if pool.get("poolName") == pool_name]
    if not matching:
        return
    for pool in matching:
        identity = {"scope": "team", "pool_name": pool_name}
        if pool.get("repoOwner"):
            identity.update(repo_owner=pool["repoOwner"], repo_name=pool["repoName"])
        response = cursor_request(
            api_key,
            "DELETE",
            f"/v0/private-workers/pools?{urllib.parse.urlencode(identity)}",
        )
        if not (isinstance(response, dict) and response.get("deregistered") is True):
            raise RuntimeError(
                f"Cursor did not deregister pool {pool_name!r} "
                f"with identity {identity!r}: {response!r}"
            )


def cursor_run_conversation(api_key: str, agent_id: str, run_id: str) -> str:
    """Return the agent conversation as compact text; never raise."""
    try:
        payload = cursor_request(
            api_key,
            "GET",
            f"/v0/agents/{urllib.parse.quote(agent_id)}/conversation",
        )
    except Exception as error:  # diagnostics only
        return f"<unavailable: {error}>"
    if not isinstance(payload, dict):
        return json.dumps(payload)[-3000:]
    messages = payload.get("messages")
    if not isinstance(messages, list):
        return json.dumps(payload, sort_keys=True)[-3000:]
    lines = [
        f"{message.get('type', '?')}: {str(message.get('text', ''))[:600]}"
        for message in messages
        if isinstance(message, dict)
    ]
    return f"run {run_id}: " + " | ".join(lines)[-3000:]


def _error_status_codes(error: BaseException) -> set[int]:
    codes: set[int] = set()
    current: BaseException | None = error
    while current is not None:
        for status_code in (
            getattr(current, "status_code", None),
            getattr(getattr(current, "response", None), "status_code", None),
        ):
            try:
                if status_code is not None:
                    codes.add(int(status_code))
            except (TypeError, ValueError):
                pass
        for match in re.finditer(r"(?:HTTP |error ')(\d{3})\b", str(current)):
            codes.add(int(match.group(1)))
        current = current.__cause__ or current.__context__
    return codes


def is_not_found(error: BaseException) -> bool:
    return 404 in _error_status_codes(error)


def is_sandbox_unreachable(error: BaseException) -> bool:
    """The Daytona toolbox proxy can answer 502-504 while a new sandbox boots."""
    return bool({502, 503, 504} & _error_status_codes(error))


def decode_text(content: object) -> str:
    if isinstance(content, bytes):
        if content[:2] in (b"\xff\xfe", b"\xfe\xff"):
            return content.decode("utf-16", errors="replace")
        return content.decode("utf-8", errors="replace")
    return str(content or "")


def find_sandbox(daytona: Daytona, route_name: str) -> Any | None:
    # Search can lag behind a new sandbox; the caller polls.
    sandboxes = list(
        daytona.v2.search_iter(
            labels={"cursor.pool": route_name},
            states=["creating", "starting", "started"],
        )
    )
    if not sandboxes:
        return None
    if len(sandboxes) != 1:
        names = sorted(str(item.name) for item in sandboxes)
        raise RuntimeError(f"Pool {route_name} has multiple sandboxes: {names}")
    return sandboxes[0]


def read_marker(sandbox: Any, *, sandbox_may_be_booting: bool = False) -> str | None:
    try:
        return decode_text(sandbox.fs.read_bytes(LINUX_MARKER_PATH)).strip()
    except Exception as error:
        if is_not_found(error) or isinstance(error, FileNotFoundError):
            return None
        if sandbox_may_be_booting and is_sandbox_unreachable(error):
            return None
        raise


def read_pid(sandbox: Any) -> str:
    value = decode_text(sandbox.fs.read_bytes(LINUX_PID_PATH)).strip()
    if not value.isdigit() or int(value) <= 0:
        raise RuntimeError(f"Worker PID file contains {value!r}")
    return value


def worker_is_live(sandbox: Any, pid: str) -> bool:
    inner = (
        f"pid={pid}; "
        'kill -0 "$pid" 2>/dev/null; '
        'stat=$(cat "/proc/$pid/stat" 2>/dev/null); '
        "fields=${stat##*) }; "
        "state=${fields%% *}; "
        'test "$state" != Z'
    )
    command = f"sh -c {shlex.quote(inner)}"
    response = sandbox.exec(command, timeout=30)
    return getattr(response, "exit_code", 1) == 0


def stop_worker(sandbox: Any, pid: str) -> None:
    response = sandbox.exec(f"sh -c 'kill {pid}'", timeout=30)
    if getattr(response, "exit_code", 1) != 0:
        raise RuntimeError(f"Failed to stop worker PID {pid}")


def wait_for_deletion(daytona: Daytona, sandbox_id: str, deadline: float) -> None:
    while time.monotonic() < deadline:
        try:
            sandbox = daytona.v2.get(sandbox_id)
        except Exception as error:
            if is_not_found(error):
                return
            raise
        if str(sandbox.state) in {"destroying", "destroyed"}:
            return
        time.sleep(POLL_SECONDS)
    raise TimeoutError(f"Sandbox {sandbox_id} was not deleted after worker exit")


def terminate_process(process: subprocess.Popen[str] | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=15)


def cleanup_with_retries(
    description: str,
    action: Callable[[], object],
    failures: list[str],
    secrets_to_redact: tuple[str, ...],
) -> None:
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            action()
            return
        except Exception as error:
            if is_not_found(error):
                return
            last_error = error
            if attempt < 2:
                time.sleep(POLL_SECONDS)
    message = f"{description}: {last_error}"
    for secret_value in secrets_to_redact:
        message = message.replace(secret_value, "<redacted>")
    failures.append(message)


def delete_sandbox_and_wait(daytona: Daytona, sandbox: Any) -> None:
    sandbox_id = str(sandbox.id)
    try:
        daytona.v2.delete(sandbox, timeout=300)
    except Exception as error:
        if is_not_found(error):
            return
        raise
    wait_for_deletion(
        daytona,
        sandbox_id,
        time.monotonic() + 60,
    )


def machine_worker_command(config: Config, route_name: str) -> list[str]:
    command = ["/usr/local/bin/agent", "worker"]
    command.extend(
        (
            "--worker-dir",
            WORKER_DIRECTORY,
            "--management-addr",
            "0.0.0.0:8080",
            "--name",
            route_name,
            "--idle-release-timeout",
            str(config.idle_release_timeout_seconds),
            "start",
        )
    )
    return command


def linux_machine_launch_command(command: list[str]) -> str:
    worker = shlex.join(command)
    pid_path = shlex.quote(LINUX_PID_PATH)
    log_path = shlex.quote(LINUX_WORKER_LOG_PATH)
    inner = " && ".join(
        (
            "mkdir -p /tmp/cursor-self-hosted",
            f"rm -f {pid_path}",
            f"(nohup {worker} > {log_path} 2>&1 < /dev/null & echo $! > {pid_path})",
            "sleep 1",
            f"pid=$(cat {pid_path})",
            'case "$pid" in ""|*[!0-9]*) exit 1;; esac',
            'test "$pid" -gt 0',
            'kill -0 "$pid" 2>/dev/null',
            'printf \'%s\n\' "$pid"',
        )
    )
    return f"sh -c {shlex.quote(inner)}"


def worker_diagnostics(sandbox: Any, secrets_to_redact: tuple[str, ...]) -> str:
    paths = (LINUX_WORKER_LOG_PATH, "/tmp/cursor-self-hosted/checkout.log")
    tails: list[str] = []
    for path in paths:
        try:
            candidate = decode_text(sandbox.fs.read_bytes(path))
        except Exception:
            continue
        if candidate.strip():
            tails.append(f"--- {path} ---\n{candidate[-4000:]}")
    output = "\n".join(tails) or "worker produced no readable log"
    for secret_value in secrets_to_redact:
        output = output.replace(secret_value, "<redacted>")
    return output


def cloned_repository_origins(sandbox: Any) -> list[str]:
    """Return credential-free origin URLs of checked-out repositories.

    Only repositories with a resolvable HEAD count: the spawn command seeds
    `origin` before the worker starts, so an origin alone does not prove that
    the sessionStart hook fetched and checked out the requested ref.
    """
    listing = (
        f"for d in {WORKER_DIRECTORY} {WORKER_DIRECTORY}/*/; do "
        'git -C "$d" rev-parse --verify --quiet HEAD >/dev/null 2>&1 '
        '&& git -C "$d" remote get-url origin; done; true'
    )
    response = sandbox.exec(f"sh -c {shlex.quote(listing)}", timeout=60)
    if getattr(response, "exit_code", 1) != 0:
        detail = str(getattr(response, "output", ""))[-2000:]
        raise RuntimeError(f"Failed to list cloned repositories: {detail}")
    return sorted(
        strip_url_credentials(line.strip())
        for line in decode_text(getattr(response, "stdout", "")).splitlines()
        if line.strip()
    )


def strip_url_credentials(url: str) -> str:
    """Drop userinfo and a trailing .git so origin URLs compare to request URLs."""
    parts = urllib.parse.urlsplit(url)
    if parts.hostname:
        netloc = parts.hostname + (f":{parts.port}" if parts.port else "")
        url = urllib.parse.urlunsplit(
            (parts.scheme, netloc, parts.path, parts.query, parts.fragment)
        )
    return url.removesuffix(".git").rstrip("/")


def prepare_machine_workspace(sandbox: Any, *, repo_url: str, repo_ref: str) -> None:
    clone = shlex.join(
        [
            "git",
            "clone",
            "--depth",
            "1",
            "--branch",
            repo_ref,
            repo_url,
            ".",
        ]
    )
    exclude_command = (
        f"printf '%s\\n' {shlex.quote('.cursor-self-hosted-live-marker.txt')} "
        ">> .git/info/exclude"
    )
    response = sandbox.exec(
        f"sh -c {shlex.quote(f'{clone} && {exclude_command}')}",
        cwd=WORKER_DIRECTORY,
        timeout=180,
    )
    if getattr(response, "exit_code", 1) != 0:
        detail = str(getattr(response, "output", ""))[-2000:]
        raise RuntimeError(f"Failed to prepare the machine workspace: {detail}")


def start_machine_worker_process(sandbox: Any, config: Config, route_name: str) -> str:
    command = machine_worker_command(config, route_name)
    response = sandbox.exec(
        linux_machine_launch_command(command),
        cwd=WORKER_DIRECTORY,
        env=worker_environment(config),
        timeout=config.sandbox_launch_timeout_seconds,
    )
    if getattr(response, "exit_code", 1) != 0:
        raise RuntimeError("Linux machine worker failed to launch")
    pid = _parse_worker_pid(getattr(response, "stdout", ""))

    deadline = time.monotonic() + config.sandbox_launch_timeout_seconds
    while time.monotonic() < deadline:
        try:
            if worker_is_live(sandbox, pid):
                return pid
        except Exception:
            pass
        time.sleep(1)
    diagnostics = worker_diagnostics(
        sandbox,
        (config.daytona_api_key, config.cursor_api_key),
    )
    raise RuntimeError(f"Machine worker exited during startup: {diagnostics}")


def start_direct_worker(
    daytona: Daytona,
    *,
    daytona_key: str,
    cursor_key: str,
    route_name: str,
    image: str,
    repo_url: str,
    repo_ref: str,
) -> tuple[Any, Config]:
    config = Config(
        daytona_api_key=daytona_key,
        image_name=image,
        cursor_api_key=cursor_key,
        cursor_agent_worker_id="",
        cursor_pool=route_name,
        cursor_request_id="",
        cursor_repo_url=None,
        cursor_repo_urls=(),
        cursor_worker_name=route_name,
        cursor_api_url=None,
        cursor_api_endpoint=None,
        idle_release_timeout_seconds=600,
        monitor_poll_seconds=2.0,
        sandbox_create_timeout_seconds=300,
        sandbox_launch_timeout_seconds=180,
    )
    sandbox = daytona.v2.create(
        image,
        name=f"cursor-live-{secrets.token_hex(4)}",
        labels={
            "cursor.machine": route_name,
            "cursor.live_e2e": "true",
        },
        # The run's polling keeps the sandbox active; a stray one is deleted after
        # 10 idle minutes and after two hours at the latest.
        lifecycle_policy={
            "timeout_seconds": 7200,
            "on_timeout": "delete",
            "idle_expiry_seconds": 600,
            "on_idle_timeout": "delete",
        },
        wait_seconds=300,
    )
    stage = "machine workspace preparation"
    try:
        prepare_machine_workspace(
            sandbox,
            repo_url=repo_url,
            repo_ref=repo_ref,
        )
        stage = "machine worker launch"
        start_machine_worker_process(sandbox, config, route_name)
    except Exception as error:
        diagnostics = worker_diagnostics(sandbox, (daytona_key, cursor_key))
        cleanup_failures: list[str] = []
        cleanup_with_retries(
            "Daytona sandbox cleanup",
            lambda: delete_sandbox_and_wait(daytona, sandbox),
            cleanup_failures,
            (daytona_key, cursor_key),
        )
        cleanup_detail = (
            f"; {'; '.join(cleanup_failures)}" if cleanup_failures else ""
        )
        raise RuntimeError(
            f"{stage} failed: {error}; {diagnostics}{cleanup_detail}"
        ) from error
    return sandbox, config


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    if args.cursor_mode == "team-pool":
        if not args.agent or not Path(args.agent).is_file():
            parser().error("--agent must name the Cursor Agent executable")
        if not Path(args.spawn).is_file():
            parser().error("--spawn must name spawn-cursor-self-hosted-worker")
    elif args.any_repo:
        parser().error("--any-repo requires --cursor-mode team-pool")

    daytona_key = required_secret("DAYTONA_API_KEY")
    cursor_key = required_secret("CURSOR_API_KEY")
    token = secrets.token_hex(16)
    route_name = f"daytona-linux-{token[:8]}"
    agent_id: str | None = None
    run_id: str | None = None
    sandbox: Any | None = None
    machine_config: Config | None = None
    controller: subprocess.Popen[str] | None = None
    run_payload: dict[str, Any] | None = None
    cleanup_failures: list[str] = []
    result_payload: dict[str, object] | None = None
    exit_status = 1
    deadline = time.monotonic() + args.timeout

    with tempfile.TemporaryDirectory(prefix="cursor-self-hosted-live-") as temp_dir:
        stdout_path = Path(temp_dir, "controller.stdout.log")
        stderr_path = Path(temp_dir, "controller.stderr.log")
        stdout_file = stdout_path.open("w")
        stderr_file = stderr_path.open("w")
        # The client reads DAYTONA_API_KEY from the environment.
        daytona = Daytona()
        try:
            if args.cursor_mode == "machine":
                sandbox, machine_config = start_direct_worker(
                    daytona,
                    daytona_key=daytona_key,
                    cursor_key=cursor_key,
                    route_name=route_name,
                    image=args.image,
                    repo_url=args.repo_url,
                    repo_ref=args.repo_ref,
                )
            else:
                cursor_request(
                    cursor_key,
                    "POST",
                    "/v0/private-workers/pools",
                    {"scope": "team", "poolName": route_name},
                )
                controller_env = {
                    **os.environ,
                    "CURSOR_API_KEY": cursor_key,
                    "DAYTONA_API_KEY": daytona_key,
                    "IMAGE_NAME": args.image,
                    "CURSOR_WORKER_IDLE_RELEASE_TIMEOUT": "600",
                    "MONITOR_POLL_SECONDS": "2",
                    "SANDBOX_CREATE_TIMEOUT_SECONDS": "300",
                    "SANDBOX_LAUNCH_TIMEOUT_SECONDS": "180",
                }
                controller = subprocess.Popen(
                    [
                        args.agent,
                        "worker",
                        "controller",
                        "--spawn",
                        args.spawn,
                        "--pool",
                        route_name,
                    ],
                    env=controller_env,
                    stdin=subprocess.DEVNULL,
                    stdout=stdout_file,
                    stderr=stderr_file,
                    text=True,
                    start_new_session=True,
                )
            agent_request: dict[str, Any] = {
                "name": "Daytona Linux live E2E",
                "prompt": {
                    "text": (
                        f"Create {LINUX_MARKER_PATH} with the exact "
                        f"text {token} and no trailing newline. Read the file back. "
                        "Do not change any other file."
                    )
                },
                "env": {
                    "type": (
                        "machine"
                        if args.cursor_mode == "machine"
                        else "pool"
                    ),
                    "name": route_name,
                },
            }
            if not args.any_repo:
                agent_request["repos"] = [
                    {"url": args.repo_url, "startingRef": args.repo_ref}
                ]
            if args.cursor_mode == "machine":
                agent_request["workOnCurrentBranch"] = True
            route_deadline = min(deadline, time.monotonic() + 120)
            while True:
                try:
                    created = cursor_request(
                        cursor_key,
                        "POST",
                        "/v1/agents",
                        agent_request,
                        timeout=AGENT_CREATE_TIMEOUT_SECONDS,
                    )
                    break
                except RuntimeError as error:
                    route_is_starting = (
                        args.cursor_mode == "machine"
                        and "Repo-less private-worker requests require"
                        in str(error)
                    )
                    if not route_is_starting or time.monotonic() >= route_deadline:
                        raise
                    if sandbox is not None:
                        pid = read_pid(sandbox)
                        if not worker_is_live(sandbox, pid):
                            diagnostics = worker_diagnostics(
                                sandbox,
                                (daytona_key, cursor_key),
                            )
                            raise RuntimeError(
                                f"Machine worker exited before registration: {diagnostics}"
                            ) from error
                    time.sleep(POLL_SECONDS)
            if not isinstance(created, dict):
                raise RuntimeError("Cursor create-agent response is not an object")
            agent_id = str(created["agent"]["id"])
            run_id = str(created["run"]["id"])

            marker_value: str | None = None
            while time.monotonic() < deadline:
                if controller is not None and controller.poll() is not None:
                    raise RuntimeError(
                        f"Controller exited with status {controller.returncode}"
                    )
                try:
                    run = cursor_request(
                        cursor_key,
                        "GET",
                        f"/v1/agents/{urllib.parse.quote(agent_id)}/runs/"
                        f"{urllib.parse.quote(run_id)}",
                    )
                except (TimeoutError, urllib.error.URLError) as error:
                    # Cursor's API occasionally stalls a poll; the deadline bounds retries.
                    print(f"cursor poll retry: {error}", file=sys.stderr)
                    time.sleep(POLL_SECONDS)
                    continue
                if not isinstance(run, dict):
                    raise RuntimeError("Cursor run response is not an object")
                run_payload = run
                sandbox = sandbox or find_sandbox(daytona, route_name)
                if sandbox is not None:
                    marker_value = read_marker(sandbox, sandbox_may_be_booting=True)
                status = str(run.get("status", ""))
                if status in TERMINAL_RUN_STATES:
                    if status != "FINISHED":
                        detail = json.dumps(run, sort_keys=True)[-3000:]
                        conversation = cursor_run_conversation(
                            cursor_key, agent_id, run_id
                        )
                        raise RuntimeError(
                            f"Cursor run ended with {status}: {detail}\n"
                            f"conversation: {conversation}"
                        )
                    if marker_value == token:
                        break
                time.sleep(POLL_SECONDS)
            else:
                raise TimeoutError("Cursor run did not finish before the deadline")

            if sandbox is None:
                raise RuntimeError("Cursor run created no Daytona sandbox")
            if read_marker(sandbox) != token:
                raise RuntimeError("Cursor run did not write the exact marker token")
            cloned: list[str] = []
            if args.cursor_mode == "team-pool" and not args.any_repo:
                cloned = cloned_repository_origins(sandbox)
                if strip_url_credentials(args.repo_url) not in cloned:
                    raise RuntimeError(
                        "The worker did not clone the requested repository "
                        f"{args.repo_url} into the workspace; found {cloned}"
                    )

            pid = read_pid(sandbox)
            worker_check_deadline = min(deadline, time.monotonic() + 30)
            while time.monotonic() < worker_check_deadline:
                try:
                    if worker_is_live(sandbox, pid):
                        break
                except Exception:
                    pass
                time.sleep(1)
            else:
                raise RuntimeError(f"Worker PID {pid} is not live after the run")
            if machine_config is not None:
                start_monitor(machine_config, str(sandbox.id), pid)
            sandbox_id = str(sandbox.id)
            stop_worker(sandbox, pid)
            wait_for_deletion(
                daytona,
                sandbox_id,
                min(deadline, time.monotonic() + 180),
            )
            sandbox = None

            result_payload = {
                "agent_id": agent_id,
                "cloned_repositories": cloned,
                "cursor_mode": args.cursor_mode,
                "repo_url": None if args.any_repo else args.repo_url,
                "route_name": route_name,
                "run_id": run_id,
                "run_status": run_payload["status"] if run_payload else None,
                "image_name": args.image,
                "worker_cleanup": "deleted",
            }
            exit_status = 0
        except Exception as error:
            stdout_file.flush()
            stderr_file.flush()
            controller_logs = (
                stdout_path.read_text(errors="replace")
                + "\n"
                + stderr_path.read_text(errors="replace")
            )
            for secret_value in (daytona_key, cursor_key):
                controller_logs = controller_logs.replace(
                    secret_value, "<redacted>"
                )
            print(f"live E2E failed: {error}", file=sys.stderr)
            if controller_logs.strip():
                print(controller_logs[-8000:], file=sys.stderr)
            if sandbox is not None:
                diagnostics = worker_diagnostics(sandbox, (daytona_key, cursor_key))
                if diagnostics.strip():
                    print(diagnostics, file=sys.stderr)
            exit_status = 1
        finally:
            terminate_process(controller)
            if sandbox is not None and exit_status != 0 and args.keep_sandbox_on_failure:
                print(
                    f"kept sandbox {sandbox.id} for inspection; delete it manually",
                    file=sys.stderr,
                )
            elif sandbox is not None:
                cleanup_with_retries(
                    "Daytona sandbox cleanup",
                    lambda: delete_sandbox_and_wait(daytona, sandbox),
                    cleanup_failures,
                    (daytona_key, cursor_key),
                )
            if agent_id is not None and run_id is not None:
                cleanup_with_retries(
                    "Cursor run cancellation",
                    lambda: cancel_cursor_run(
                        cursor_key,
                        agent_id,
                        run_id,
                    ),
                    cleanup_failures,
                    (daytona_key, cursor_key),
                )
            if agent_id is not None:
                cleanup_with_retries(
                    "Cursor agent deletion",
                    lambda: cursor_request(
                        cursor_key,
                        "DELETE",
                        f"/v1/agents/{urllib.parse.quote(agent_id)}",
                    ),
                    cleanup_failures,
                    (daytona_key, cursor_key),
                )
            if args.cursor_mode == "team-pool":
                cleanup_with_retries(
                    "Cursor pool deletion",
                    lambda: deregister_cursor_pool(cursor_key, route_name),
                    cleanup_failures,
                    (daytona_key, cursor_key),
                )
            stdout_file.close()
            stderr_file.close()
        if cleanup_failures:
            exit_status = 1
            for cleanup_failure in cleanup_failures:
                print(f"cleanup failed: {cleanup_failure}", file=sys.stderr)
        if result_payload is not None and exit_status == 0:
            print(json.dumps(result_payload, sort_keys=True))
        return exit_status


if __name__ == "__main__":
    raise SystemExit(main())
