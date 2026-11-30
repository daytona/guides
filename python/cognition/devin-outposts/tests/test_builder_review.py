from __future__ import annotations

import io
import unittest
from contextlib import redirect_stderr, redirect_stdout
from importlib.resources import as_file
from types import SimpleNamespace
from unittest.mock import Mock, patch

from daytona.v0 import CreateSnapshotParams, Image, Resources
from daytona_api_client import SnapshotState

from devin_outposts import build_linux_snapshot as snapshot_builder
from devin_outposts.build_linux_snapshot import EXIT_COLLISION, main


class LinuxSnapshotReuseTests(unittest.TestCase):
    def run_with_existing_snapshot(
        self, state: SnapshotState
    ) -> tuple[int, str, str, Mock]:
        snapshot = SimpleNamespace(name="review-snapshot", state=state)
        daytona = Mock(spec_set=["v0"])
        daytona.v0.snapshot.list.return_value = SimpleNamespace(
            items=[snapshot], total_pages=1
        )
        stdout = io.StringIO()
        stderr = io.StringIO()

        with (
            patch("devin_outposts.build_linux_snapshot.load_env_file"),
            patch(
                "devin_outposts.build_linux_snapshot.dockerfile_sha8",
                return_value="12345678",
            ),
            patch(
                "devin_outposts.build_linux_snapshot.snapshot_name",
                return_value="review-snapshot",
            ),
            patch("devin_outposts.build_linux_snapshot.Daytona", return_value=daytona),
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            result = main()

        return result, stdout.getvalue(), stderr.getvalue(), daytona.v0

    def test_active_existing_snapshot_is_reused(self) -> None:
        result, stdout, stderr, v0 = self.run_with_existing_snapshot(
            SnapshotState.ACTIVE
        )

        self.assertEqual(result, 0)
        self.assertIn("Reusing snapshot: review-snapshot state=active", stdout)
        self.assertEqual(stderr, "")
        v0.snapshot.create.assert_not_called()

    def test_unusable_existing_snapshot_is_a_collision(self) -> None:
        for state in (
            SnapshotState.BUILD_FAILED,
            SnapshotState.ERROR,
            SnapshotState.INACTIVE,
        ):
            with self.subTest(state=state):
                result, stdout, stderr, v0 = self.run_with_existing_snapshot(state)

                self.assertEqual(result, EXIT_COLLISION)
                self.assertIn("Snapshot name: review-snapshot", stdout)
                self.assertEqual(
                    stderr,
                    "Snapshot name collision: review-snapshot "
                    f"state={state.value}; expected active\n",
                )
                v0.snapshot.create.assert_not_called()


class LinuxSnapshotCreationTests(unittest.TestCase):
    def test_missing_snapshot_is_created_via_v0(self) -> None:
        name = "review-snapshot"
        daytona = Mock(spec_set=["v0"])
        create_snapshot = Mock(
            return_value=SimpleNamespace(name=name, state=SnapshotState.ACTIVE)
        )
        daytona.v0 = SimpleNamespace(
            snapshot=SimpleNamespace(
                list=Mock(return_value=SimpleNamespace(items=[], total_pages=1)),
                create=create_snapshot,
            )
        )
        with as_file(snapshot_builder.DOCKERFILE) as dockerfile_path:
            expected_image = Image.from_dockerfile(dockerfile_path)
        expected_params = CreateSnapshotParams(
            name=name,
            image=expected_image,
            resources=Resources(
                cpu=snapshot_builder.DEFAULT_CPU,
                memory=snapshot_builder.DEFAULT_MEMORY_GB,
                disk=snapshot_builder.DEFAULT_DISK_GB,
            ),
        )

        with (
            patch("devin_outposts.build_linux_snapshot.load_env_file"),
            patch("devin_outposts.build_linux_snapshot.snapshot_name", return_value=name),
            patch("devin_outposts.build_linux_snapshot.Daytona", return_value=daytona),
            redirect_stdout(io.StringIO()),
        ):
            result = main()

        self.assertEqual(result, 0)
        create_snapshot.assert_called_once_with(
            expected_params, on_logs=snapshot_builder.stream_log, timeout=0
        )


if __name__ == "__main__":
    unittest.main()
