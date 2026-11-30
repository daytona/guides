from __future__ import annotations

import io
import unittest
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

from daytona_api_client import SnapshotState

from devin_outposts import build_windows_snapshot as snapshot_builder


class WindowsSnapshotLifecycleTests(unittest.TestCase):
    def test_snapshot_lookup_build_and_cleanup_use_v0(self) -> None:
        name = "operator-selected"
        sandbox_timeout = 30
        args = SimpleNamespace(
            env_file=snapshot_builder.DEFAULT_ENV_FILE,
            source_snapshot="windows-medium",
            name=name,
            build_timeout=90,
            sandbox_timeout=sandbox_timeout,
            create_serving_sandbox=False,
        )
        snapshot = SimpleNamespace(name=name, state=SnapshotState.ACTIVE)
        builder = SimpleNamespace(
            id="builder-id",
            fs=SimpleNamespace(upload_file=Mock()),
            stop=Mock(),
            create_snapshot=Mock(),
        )
        verifier = SimpleNamespace(
            id="verifier-id", fs=SimpleNamespace(upload_file=Mock())
        )

        for existing in (True, False):
            with self.subTest(existing=existing):
                list_snapshots = Mock(
                    side_effect=[
                        SimpleNamespace(
                            items=[SimpleNamespace(name="unrelated")], total_pages=2
                        ),
                        SimpleNamespace(
                            items=[snapshot] if existing else [], total_pages=2
                        ),
                    ]
                )
                get_snapshot = Mock(return_value=snapshot)
                delete_sandbox = Mock()
                daytona = SimpleNamespace(
                    v0=SimpleNamespace(
                        snapshot=SimpleNamespace(list=list_snapshots, get=get_snapshot),
                        create=Mock(
                            side_effect=[verifier] if existing else [builder, verifier]
                        ),
                        delete=delete_sandbox,
                    )
                )

                with (
                    patch.object(snapshot_builder, "_parse_args", return_value=args),
                    patch.object(snapshot_builder, "load_dotenv", return_value=False),
                    patch.object(snapshot_builder, "Daytona", return_value=daytona),
                    patch.object(
                        snapshot_builder,
                        "_run_provisioner",
                        return_value=SimpleNamespace(exit_code=0, result=""),
                    ),
                    patch.object(
                        snapshot_builder, "_verify_computer_use", return_value=True
                    ),
                    redirect_stdout(io.StringIO()),
                ):
                    exit_code = snapshot_builder.main()

                self.assertEqual(exit_code, 0)
                self.assertEqual(
                    list_snapshots.call_args_list,
                    [
                        call(page=page, limit=snapshot_builder.SNAPSHOT_PAGE_LIMIT)
                        for page in (1, 2)
                    ],
                )
                expected_deletions = [call(verifier, timeout=sandbox_timeout)]
                if existing:
                    get_snapshot.assert_not_called()
                else:
                    get_snapshot.assert_called_once_with(name)
                    expected_deletions.insert(0, call(builder, timeout=sandbox_timeout))
                self.assertEqual(delete_sandbox.call_args_list, expected_deletions)
