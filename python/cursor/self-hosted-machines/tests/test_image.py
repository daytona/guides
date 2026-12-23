from __future__ import annotations

import io
import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from daytona.v2.errors import ImageNameTakenError

from cursor_self_hosted import build_image as image_module
from cursor_self_hosted.build_image import (
    EXIT_COLLISION,
    EXIT_ERROR,
    IMAGE_INPUTS,
    image_name_for,
    main,
)


class ImageNameTests(unittest.TestCase):
    def test_name_is_derived_from_the_dockerfile_and_checkout_hook(self) -> None:
        name = image_name_for()
        changed_dockerfile = image_name_for(
            inputs=(
                SimpleNamespace(name="Dockerfile", read_bytes=lambda: b"changed"),
                SimpleNamespace(name="checkout_repo.sh", read_bytes=image_module.CHECKOUT_HOOK.read_bytes),
            )
        )
        changed_hook = image_name_for(
            inputs=(
                SimpleNamespace(name="Dockerfile", read_bytes=image_module.DOCKERFILE.read_bytes),
                SimpleNamespace(name="checkout_repo.sh", read_bytes=lambda: b"changed"),
            )
        )

        self.assertRegex(name, r"^cursor-self-hosted-linux-[0-9a-f]{8}$")
        self.assertEqual(name, image_name_for())
        self.assertEqual(len({name, changed_dockerfile, changed_hook}), 3)
        self.assertEqual([item.name for item in IMAGE_INPUTS], ["Dockerfile", "checkout_repo.sh"])

    def test_explicit_name_wins(self) -> None:
        self.assertEqual(image_name_for(override="  cursor-worker  "), "cursor-worker")

    def test_dockerfile_copies_the_packaged_checkout_hook(self) -> None:
        dockerfile = image_module.DOCKERFILE.read_text(encoding="utf-8")

        self.assertIn("COPY --chown=root:root --chmod=0755 checkout_repo.sh", dockerfile)
        self.assertIn("USER daytona", dockerfile)


class BuildImageTests(unittest.TestCase):
    def run_main(self, images: Mock, argv: list[str] | None = None) -> tuple[int, str, str]:
        daytona = SimpleNamespace(v2=SimpleNamespace(images=images))
        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            patch.object(image_module, "load_dotenv"),
            patch.object(image_module, "Daytona", return_value=daytona),
            patch.dict("os.environ", {}, clear=True),
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            result = main(argv or ["--name", "cursor-worker"])
        return result, stdout.getvalue(), stderr.getvalue()

    def test_ready_image_is_reused_without_following_logs(self) -> None:
        images = Mock()
        images.build_from_context.return_value = SimpleNamespace(
            id="img_1", name="cursor-worker", status="ready"
        )

        result, stdout, _ = self.run_main(images)

        self.assertEqual(result, 0)
        self.assertEqual(
            json.loads(stdout),
            {"image_name": "cursor-worker", "reused": True, "status": "ready"},
        )
        images.follow_build_logs.assert_not_called()

    def test_new_image_uploads_exactly_the_recipe_files(self) -> None:
        seen: dict[str, bytes] = {}

        def build_from_context(context: str, *, name: str) -> SimpleNamespace:
            for path in Path(context).iterdir():
                seen[path.name] = path.read_bytes()
            self.assertEqual(name, "cursor-worker")
            return SimpleNamespace(id="img_1", name=name, status="building")

        images = Mock()
        images.build_from_context.side_effect = build_from_context
        images.get.return_value = SimpleNamespace(
            id="img_1", name="cursor-worker", status="ready", error=None
        )

        result, stdout, _ = self.run_main(images)

        self.assertEqual(result, 0)
        self.assertEqual(sorted(seen), ["Dockerfile", "checkout_repo.sh"])
        self.assertEqual(seen["Dockerfile"], image_module.DOCKERFILE.read_bytes())
        self.assertEqual(seen["checkout_repo.sh"], image_module.CHECKOUT_HOOK.read_bytes())
        images.follow_build_logs.assert_called_once_with(
            "img_1", on_logs=image_module._stream_build_log, timeout=1800
        )
        images.get.assert_called_once_with("img_1", wait="ready", timeout=1800)
        self.assertEqual(json.loads(stdout)["reused"], False)

    def test_name_taken_by_other_inputs_is_a_collision(self) -> None:
        images = Mock()
        images.build_from_context.side_effect = ImageNameTakenError("taken")

        result, stdout, stderr = self.run_main(images)

        self.assertEqual(result, EXIT_COLLISION)
        self.assertEqual(stdout, "")
        self.assertIn("Image name collision: cursor-worker", stderr)

    def test_failed_build_reports_an_error(self) -> None:
        images = Mock()
        images.build_from_context.return_value = SimpleNamespace(
            id="img_1", name="cursor-worker", status="building"
        )
        images.get.return_value = SimpleNamespace(
            id="img_1", name="cursor-worker", status="failed", error="boom"
        )

        result, stdout, stderr = self.run_main(images)

        self.assertEqual(result, EXIT_ERROR)
        self.assertEqual(stdout, "")
        self.assertIn("Failed to build cursor-worker", stderr)
        self.assertIn("boom", stderr)


if __name__ == "__main__":
    unittest.main()
