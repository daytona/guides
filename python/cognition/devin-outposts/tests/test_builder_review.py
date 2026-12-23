import io
import unittest
from contextlib import redirect_stderr, redirect_stdout
from types import SimpleNamespace
from unittest.mock import Mock, patch

from daytona.v2 import ImageBuilder
from daytona.v2.errors import ImageNameTakenError

from devin_outposts import build_linux_image as image_builder
from devin_outposts.build_linux_image import EXIT_COLLISION, main


class ImageBuilderTests(unittest.TestCase):
    def run_main(self, images: Mock) -> tuple[int, str, str]:
        daytona = SimpleNamespace(v2=SimpleNamespace(images=images))
        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            patch("devin_outposts.build_linux_image.load_env_file"),
            patch("devin_outposts.build_linux_image.dockerfile_sha8", return_value="abcd1234"),
            patch("devin_outposts.build_linux_image.image_name", return_value="review-image"),
            patch("devin_outposts.build_linux_image.Daytona", return_value=daytona),
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            result = main()
        return result, stdout.getvalue(), stderr.getvalue()

    def test_ready_existing_image_is_reused(self) -> None:
        images = Mock()
        images.build.return_value = SimpleNamespace(id="img_1", name="review-image", status="ready")

        result, stdout, _ = self.run_main(images)

        self.assertEqual(result, 0)
        self.assertIn("Reusing image: review-image status=ready", stdout)
        images.follow_build_logs.assert_not_called()

    def test_name_taken_by_other_dockerfile_is_a_collision(self) -> None:
        images = Mock()
        images.build.side_effect = ImageNameTakenError("image name taken")

        result, stdout, stderr = self.run_main(images)

        self.assertEqual(result, EXIT_COLLISION)
        self.assertIn("Image name: review-image", stdout)
        self.assertIn("Image name collision: review-image", stderr)

    def test_new_image_is_built_from_the_packaged_dockerfile(self) -> None:
        images = Mock()
        images.build.return_value = SimpleNamespace(id="img_1", name="review-image", status="building")
        images.get.return_value = SimpleNamespace(id="img_1", name="review-image", status="ready", error=None)

        result, stdout, _ = self.run_main(images)

        self.assertEqual(result, 0)
        builder, = images.build.call_args.args
        self.assertIsInstance(builder, ImageBuilder)
        self.assertEqual(images.build.call_args.kwargs, {"name": "review-image"})
        dockerfile = image_builder.DOCKERFILE.read_text(encoding="utf-8")
        self.assertEqual(builder.to_dockerfile().strip(), dockerfile.strip())
        images.follow_build_logs.assert_called_once_with(
            "img_1",
            on_logs=image_builder.stream_log,
            timeout=image_builder.BUILD_TIMEOUT_SECONDS,
        )
        images.get.assert_called_once_with("img_1", wait="ready", timeout=image_builder.BUILD_TIMEOUT_SECONDS)
        self.assertIn("Image ready: review-image status=ready", stdout)

    def test_failed_build_is_reported(self) -> None:
        images = Mock()
        images.build.return_value = SimpleNamespace(id="img_1", name="review-image", status="building")
        images.get.return_value = SimpleNamespace(id="img_1", name="review-image", status="failed", error="boom")

        result, _, stderr = self.run_main(images)

        self.assertEqual(result, 1)
        self.assertIn("Image build failed: review-image status=failed boom", stderr)


if __name__ == "__main__":
    unittest.main()
