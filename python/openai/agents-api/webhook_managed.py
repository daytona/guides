from __future__ import annotations

"""Webhook-managed: provision Daytona sandboxes for Agents API sessions on demand.

Deploy this as a public HTTPS endpoint and register the URL as an OpenAI webhook,
subscribing to `agent.session.action_required`, `agent.session.idle`, and
`agent.session.failed`. When a session needs its environment connected, OpenAI
calls this handler; it starts or reconnects the session's Daytona sandbox and
(re)launches the executor. When the session goes idle it stops the sandbox to
release compute, and on failure it deletes the sandbox.

Stopping on idle is what saves compute between turns: the next input raises an
`environment_connection` action, the webhook fires, and the handler wakes the
sandbox. The sandboxes are persistent, so Daytona's stop/start preserves the
sandbox filesystem across turns.

The handler is intentionally single-process and minimal. For production, add a
durable work queue, idempotent and retried provisioning, and an idle grace period
before stopping. See OpenAI's webhook-managed guidance:
https://developers.openai.com/api/docs/guides/agents-api/environments/lifecycle

Run it with: uvicorn webhook_managed:app --host 0.0.0.0 --port 8000
Extra dependencies: fastapi, uvicorn, openai
"""

import asyncio
import hashlib
import json
import os
import shlex

from daytona import AsyncDaytona
from daytona.v2 import DISABLED, ImageBuilder
from daytona.v2.errors import SandboxTerminalStateError
from dotenv import load_dotenv
from fastapi import FastAPI, Request, Response
from openai import AsyncOpenAI, InvalidWebhookSignatureError, OpenAI

load_dotenv()

WORKSPACE = "/root/workspace"
EXEC_SERVER = "codex-exec-server"
# A running sandbox is stopped (not deleted) this long after each start, so a
# missed idle webhook cannot keep it running; the next turn starts it again.
SANDBOX_RUN_SECONDS = 3600
# How long the executor must stay up after launch before the delivery succeeds.
EXECUTOR_STARTUP_SECONDS = 5
# flock's exit code when another executor already holds the lock.
EXECUTOR_RUNNING_EXIT_CODE = 75

app = FastAPI()


def sandbox_name(session_id: str) -> str:
    """Deterministic name so a session always maps to the same sandbox."""
    return f"agents-api-{hashlib.sha256(session_id.encode()).hexdigest()[:24]}"


def build_image() -> ImageBuilder:
    return ImageBuilder.debian_slim("3.13").run_commands(
        "apt-get update && apt-get install -y --no-install-recommends "
        "ca-certificates curl file git nodejs npm poppler-utils ripgrep",
        "npm install --global @openai/codex@alpha",
    )


async def connect_worker(
    daytona: AsyncDaytona, session_id: str, environment_id: str, remote_url: str
) -> None:
    """Start or reconnect the session's sandbox and (re)launch the executor.

    A retried delivery reuses the same named sandbox, and `flock` prevents a
    duplicate executor. A sandbox becomes searchable shortly after its create;
    a create with the same name in that window gets the same sandbox back, not
    a second one. Concurrent deliveries can still race the start and the
    launch; serialize those with the durable work queue noted above.
    """
    # Read the key first, so a missing one fails before any sandbox is touched.
    executor_api_key = os.environ["OPENAI_EXECUTOR_API_KEY"]
    name = sandbox_name(session_id)
    found = await daytona.v2.find_by_name(name)
    if found:
        sandbox = found[0]
    else:
        options = {
            "name": name,
            "labels": {"agents-api-session-id": session_id},
            # Persistent, so a stopped sandbox keeps its filesystem for the next turn.
            "persistent": True,
            # No idle timeout (not even a project default): idle webhooks decide.
            "lifecycle_policy": {
                "timeout_seconds": SANDBOX_RUN_SECONDS,
                "on_timeout": "stop",
                "idle_expiry_seconds": DISABLED,
            },
        }
        try:
            sandbox = await daytona.v2.create_from_build(build_image(), **options)
        except SandboxTerminalStateError as error:
            # That sandbox failed before it started, and its name stays taken until
            # it is deleted: delete it and create again.
            await daytona.v2.delete(error.sandbox_id)
            sandbox = await daytona.v2.create_from_build(build_image(), **options)

    # Search results and state reads can lag behind a stop, so wait until the
    # sandbox has settled as started or stopped before deciding.
    await sandbox.wait(until=["started", "stopped"], timeout=120)
    if sandbox.state != "started":
        # Stopped between turns: bring it back. The filesystem is preserved.
        await sandbox.start()

    await sandbox.fs.mkdir(WORKSPACE)
    # Launch the executor with the environment ID and remote URL from the session.
    # Reuse the remote URL unchanged, including on reconnect. `flock --nonblock`
    # makes provisioning idempotent: a retried or concurrent webhook cannot start
    # a second executor while one is already running.
    command = shlex.join(
        [
            "flock",
            "--nonblock",
            "--conflict-exit-code",
            str(EXECUTOR_RUNNING_EXIT_CODE),
            "/tmp/codex-exec-server.lock",
            "codex",
            "exec-server",
            "--remote",
            remote_url,
            "--environment-id",
            environment_id,
        ]
    )
    # Only the restricted executor key enters the sandbox, and only in this
    # process's environment.
    executor = await sandbox.process.start(
        f"exec {command}",
        name=EXEC_SERVER,
        cwd=WORKSPACE,
        env={"CODEX_API_KEY": executor_api_key},
        keep_logs="until_cleanup",
    )
    # An executor that exits right away (for example a key without the connect
    # permission) fails the delivery, so OpenAI retries it; the flock conflict
    # code means an executor is already running, which is fine.
    await asyncio.sleep(EXECUTOR_STARTUP_SECONDS)
    info = await executor.get()
    if info.state == "terminal" and info.exit_code != EXECUTOR_RUNNING_EXIT_CODE:
        output = "".join(frame.data for frame in (await executor.logs()).items)
        raise RuntimeError(f"codex exec-server exited:\n{output}")


async def delete_worker(daytona: AsyncDaytona, session_id: str) -> None:
    for sandbox in await daytona.v2.find_by_name(sandbox_name(session_id)):
        await sandbox.delete()


async def stop_worker(daytona: AsyncDaytona, session_id: str) -> None:
    """Stop the session's sandbox to release compute; the filesystem is preserved."""
    for sandbox in await daytona.v2.find_by_name(sandbox_name(session_id)):
        # Search results and state reads can lag behind a start, so wait until
        # the sandbox has settled as started or stopped before deciding.
        await sandbox.wait(until=["started", "stopped"], timeout=120)
        if sandbox.state == "started":
            await sandbox.stop()


async def reconcile(session_id: str) -> None:
    """Fetch the session, then provision or release its sandbox accordingly.

    The webhook carries no environment details, so retrieve the session to read
    its status, environment, and required actions.
    """
    async with (
        AsyncOpenAI(api_key=os.environ["OPENAI_API_KEY"]) as client,
        AsyncDaytona() as daytona,
    ):
        session = await client.beta.agents.sessions.retrieve(session_id)
        if session.environment.type != "self_hosted":
            return
        if session.status == "failed":
            await delete_worker(daytona, session_id)
            return
        # Provision only while an environment_connection action is present.
        # Other actions (function_call) belong to your application's tool handler.
        action = next(
            (a for a in session.required_actions if a.type == "environment_connection"),
            None,
        )
        if action is None:
            return
        await connect_worker(
            daytona,
            session_id,
            session.environment.id,
            session.environment.remote_url,
        )


async def release(session_id: str) -> None:
    """Stop the sandbox when the session is still idle, to release compute.

    Best-effort. Re-checking the status keeps a delayed idle delivery from
    stopping a sandbox a newer turn just started, and transient errors are
    swallowed so an idle webhook never becomes a retry loop. A small residual
    race remains between the status check and the stop; close it entirely by
    serializing lifecycle events per session with the durable work queue above.
    """
    async with (
        AsyncOpenAI(api_key=os.environ["OPENAI_API_KEY"]) as client,
        AsyncDaytona() as daytona,
    ):
        try:
            session = await client.beta.agents.sessions.retrieve(session_id)
        except Exception:  # noqa: BLE001 - idle is best-effort; never force a retry
            return
        if session.status == "idle":
            await stop_worker(daytona, session_id)


@app.post("/webhooks/openai")
async def webhook(request: Request) -> Response:
    body = await request.body()
    client = OpenAI(webhook_secret=os.environ["OPENAI_WEBHOOK_SECRET"])
    try:
        client.webhooks.verify_signature(payload=body, headers=request.headers)
    except (InvalidWebhookSignatureError, ValueError):
        return Response(status_code=400)

    event = json.loads(body)
    event_type = event["type"]
    session_id = event["data"]["id"]

    if event_type == "agent.session.failed" or (
        event_type == "agent.session.action_required"
        and event["data"]["required_action"]["type"] == "environment_connection"
    ):
        await reconcile(session_id)
    elif event_type == "agent.session.idle":
        # Release compute between turns; the next input reconnects the sandbox.
        await release(session_id)

    return Response(status_code=200)
