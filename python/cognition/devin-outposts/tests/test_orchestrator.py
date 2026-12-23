from __future__ import annotations

import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

from devin_outposts.queue import DevinQueue, QueueEntry
from devin_outposts.config import Config
from devin_outposts.orchestrator import Orchestrator
from devin_outposts.worker import (
    UnsupportedPlatformError,
    WorkerHandle,
    start_worker_process,
)
from devin_outposts.queue_shapes import entry_platform
from devin_outposts.sandbox import sandbox_name_for

SESSION_ID = "devin-session-123"


class NotFoundError(Exception):
    status_code: int = 404


class ImmediateEvent(threading.Event):
    """Event whose waits return instantly so tests never sleep."""

    def wait(self, timeout: float | None = None) -> bool:
        return False


class AbsentEntryQueue(DevinQueue):
    """Queue whose entry has disappeared, as happens when a session suspends."""

    def __init__(self) -> None:
        super().__init__("https://example.test/api", "outposts-secret")

    def get(self, session_id: str) -> QueueEntry:
        raise NotFoundError(f"queue entry {session_id} not found")


class FakeSandbox:
    def __init__(self) -> None:
        self.state: str = "started"
        self.labels = {
            "devin.session_id": SESSION_ID,
            "devin.outpost_id": "outpost_env-outpost",
        }
        self.stopped: bool = False
        self.deleted: bool = False

    def refresh_data(self) -> None:
        pass

    def wait(self, until: Any = "started", timeout: float = 60) -> "FakeSandbox":
        return self

    def stop(self, timeout: int | None = None) -> None:
        self.stopped = True
        self.state = "stopped"

    def delete(self, timeout: int | None = None) -> None:
        self.deleted = True
        self.state = "destroyed"


class FakeDaytona:
    """The parts of `Daytona().v2` the orchestrator uses for lookups."""

    def __init__(self, sandboxes: dict[str, FakeSandbox]) -> None:
        self.sandboxes: dict[str, FakeSandbox] = sandboxes

    def find_by_name(self, name: str) -> tuple[FakeSandbox, ...]:
        sandbox = self.sandboxes.get(name)
        return (sandbox,) if sandbox is not None else ()


def make_config(state_dir: Path) -> Config:
    return Config(
        devin_outposts_token="outposts-secret",
        devin_api_url="https://example.test/api",
        outpost_id="outpost_env-outpost",
        image_name="image-name",
        max_concurrent_sessions=1,
        state_dir=state_dir,
        acceptor_id="acceptor-123",
        workdir="/home/daytona/workspace",
        devin_chrome_path="/usr/bin/chromium",
        repos=(),
        git_username=None,
        git_token=None,
        worker_poll_seconds=0.01,
    )


class AbsentQueueEntryTests(unittest.TestCase):
    """Suspended sessions leave the queue entirely, so an absent entry must be
    treated as "still suspended", never "terminated". Deleting the sandbox on
    an absent entry would destroy the disk state that resuming restores."""

    def make_orchestrator(self, sandbox: FakeSandbox) -> Orchestrator:
        state_dir = self.enterContext(tempfile.TemporaryDirectory())
        daytona = FakeDaytona({sandbox_name_for(SESSION_ID): sandbox})
        orchestrator = Orchestrator(
            make_config(Path(state_dir)), AbsentEntryQueue(), SimpleNamespace(v2=daytona)
        )
        orchestrator.stop_event = ImmediateEvent()
        return orchestrator

    def test_supervise_stops_but_keeps_sandbox_when_entry_disappears(self) -> None:
        sandbox = FakeSandbox()
        orchestrator = self.make_orchestrator(sandbox)
        attached, created = orchestrator.ensure_sandbox(SESSION_ID, create_if_missing=False)
        self.assertIs(attached, sandbox)
        self.assertFalse(created)
        worker = WorkerHandle(
            sandbox_name=sandbox_name_for(SESSION_ID),
            pid="4242",
            pid_path="/tmp/worker.pid",
            log_path="/tmp/worker.log",
        )

        with patch("devin_outposts.orchestrator.poll_worker_process", return_value=True):
            final_status = orchestrator.supervise(SESSION_ID, sandbox, worker)
        self.assertEqual(final_status, "suspended")

        orchestrator._teardown_after_release(SESSION_ID, sandbox, final_status, worker_started=True)
        self.assertTrue(sandbox.stopped)
        self.assertFalse(sandbox.deleted)

    def test_wait_for_terminal_status_reports_absent_entry_as_suspended(self) -> None:
        orchestrator = self.make_orchestrator(FakeSandbox())
        self.assertEqual(orchestrator._wait_for_terminal_status(SESSION_ID), "suspended")

    def test_deleted_event_stops_sandbox_instead_of_deleting(self) -> None:
        sandbox = FakeSandbox()
        orchestrator = self.make_orchestrator(sandbox)

        event = {"type": "DELETED", "session_id": SESSION_ID, "cursor": "cursor-1"}
        orchestrator._handle_event(event, None)

        self.assertTrue(sandbox.stopped)
        self.assertFalse(sandbox.deleted)


class PendingListQueue(DevinQueue):
    """Queue that reports one pending entry via list, as the poller sees it."""

    def __init__(self, entry: QueueEntry) -> None:
        super().__init__("https://example.test/api", "outposts-secret")
        self.entry = entry
        self.list_phases: list[str | None] = []

    def list(self, outpost=None, phase=None, acceptor_id=None, cursor=None, first=200):  # type: ignore[override]
        self.list_phases.append(phase)
        from devin_outposts.queue import Page

        return Page(items=[self.entry])


class PendingPollTests(unittest.TestCase):
    """The pending poller bounds claim latency when the watch stream withholds
    events: each sweep must reconcile every pending entry it lists."""

    def test_poll_pending_once_reconciles_listed_entries(self) -> None:
        entry = QueueEntry(
            session_id=SESSION_ID,
            outpost_id="outpost_env-outpost",
            phase="pending",
            session_status="running",
            raw={},
        )
        state_dir = self.enterContext(tempfile.TemporaryDirectory())
        queue = PendingListQueue(entry)
        orchestrator = Orchestrator(
            make_config(Path(state_dir)), queue, SimpleNamespace(v2=FakeDaytona({}))
        )
        orchestrator.stop_event = ImmediateEvent()

        reconciled: list[Any] = []
        with patch.object(orchestrator, "reconcile", side_effect=reconciled.append):
            orchestrator.poll_pending_once()

        self.assertEqual(queue.list_phases, ["pending"])
        self.assertEqual(len(reconciled), 1)
        self.assertIs(reconciled[0], entry)


class FakeExecResponse:
    def __init__(self, exit_code: int = 0, stdout: str = "") -> None:
        self.exit_code: int = exit_code
        self.stdout: str = stdout


class FakeLinuxSandbox:
    """Records `sandbox.exec` calls; the launch command answers with a PID."""

    def __init__(self) -> None:
        self.commands: list[str] = []
        self.envs: list[dict[str, str]] = []

    def exec(
        self, command: str, timeout: float | None = None, env: Any = None
    ) -> FakeExecResponse:
        self.commands.append(command)
        self.envs.append(dict(env or {}))
        return FakeExecResponse(0, "4242\n")


class LinuxWorkerLaunchTests(unittest.TestCase):
    def test_linux_launch_keeps_token_out_of_commands(self) -> None:
        sandbox = FakeLinuxSandbox()
        with tempfile.TemporaryDirectory() as state_dir:
            config = make_config(Path(state_dir))
        entry = QueueEntry(session_id=SESSION_ID, remote_binary_sha="c0ffee1234")
        claim = {
            "status": {
                "gateway_url": "wss://gateway.test",
                "connect_token": "connect-secret",
            }
        }

        with patch(
            "devin_outposts.worker.fetch_remote_checksum", return_value="a" * 64
        ) as checksum:
            worker = start_worker_process(sandbox, config, SESSION_ID, entry, claim)

        self.assertEqual(worker.platform, "linux")
        self.assertEqual(worker.pid, "4242")
        self.assertEqual(worker.remote_sha, "c0ffee1234")
        checksum.assert_called_once_with("devin-remote_c0ffee1234_linux_x64")
        for command in sandbox.commands:
            self.assertNotIn("connect-secret", command)
        self.assertEqual(sandbox.envs[0]["DEVIN_OUTPOST_CONNECT_TOKEN"], "connect-secret")
        self.assertIn("a" * 64, sandbox.commands[0])

    def test_windows_entries_are_refused(self) -> None:
        with tempfile.TemporaryDirectory() as state_dir:
            config = make_config(Path(state_dir))
        entry = QueueEntry(
            session_id=SESSION_ID, platform="windows", remote_binary_sha="c0ffee1234"
        )
        with self.assertRaises(UnsupportedPlatformError):
            start_worker_process(FakeLinuxSandbox(), config, SESSION_ID, entry, {})

    def test_pending_windows_entry_is_not_claimed(self) -> None:
        state_dir = self.enterContext(tempfile.TemporaryDirectory())
        orchestrator = Orchestrator(
            make_config(Path(state_dir)),
            AbsentEntryQueue(),
            SimpleNamespace(v2=FakeDaytona({})),
        )
        entry = QueueEntry(
            session_id=SESSION_ID,
            outpost_id="outpost_env-outpost",
            phase="pending",
            session_status="pending",
            platform="windows",
            raw={},
        )
        with patch.object(orchestrator, "_spawn_serve") as spawn:
            orchestrator.reconcile(entry)
        spawn.assert_not_called()

    def test_claimed_windows_entry_is_not_served(self) -> None:
        state_dir = self.enterContext(tempfile.TemporaryDirectory())
        orchestrator = Orchestrator(
            make_config(Path(state_dir)),
            AbsentEntryQueue(),
            SimpleNamespace(v2=FakeDaytona({})),
        )
        entry = QueueEntry(
            session_id=SESSION_ID,
            outpost_id="outpost_env-outpost",
            phase="claimed",
            acceptor_id="acceptor-123",
            session_status="running",
            platform="windows",
            raw={},
        )
        with patch.object(orchestrator, "_spawn_serve") as spawn:
            orchestrator.reconcile(entry)
            orchestrator.reconcile(entry, already_claimed=True)
        spawn.assert_not_called()

    def test_entry_platform_defaults_to_linux(self) -> None:
        self.assertEqual(entry_platform(QueueEntry(session_id="x")), "linux")
        self.assertEqual(entry_platform({"platform": "Windows"}), "windows")
        self.assertEqual(entry_platform({"spec": {"platform": "windows"}}), "windows")


if __name__ == "__main__":
    unittest.main()
