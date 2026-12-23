"""Build or reuse the pinned Cursor worker image."""

from __future__ import annotations

import argparse
import hashlib
import importlib.resources as resources
import json
import os
import sys
import tempfile
from importlib.resources.abc import Traversable
from pathlib import Path
from typing import Any

from daytona import Daytona
from daytona.v2.errors import ImageNameTakenError
from dotenv import load_dotenv

DOCKERFILE = resources.files("cursor_self_hosted").joinpath("Dockerfile")
CHECKOUT_HOOK = resources.files("cursor_self_hosted").joinpath("checkout_repo.sh")
IMAGE_INPUTS: tuple[Traversable, ...] = (DOCKERFILE, CHECKOUT_HOOK)
EXIT_ERROR = 1
EXIT_COLLISION = 4


class ImageCollisionError(RuntimeError):
    """An image has the requested name but cannot be reused."""


def _positive_int(value: str) -> int:
    parsed = int(value)
    if parsed <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return parsed


def image_name_for(
    inputs: tuple[Traversable, ...] = IMAGE_INPUTS,
    override: str | None = None,
) -> str:
    """Return an explicit name or one derived from the exact image inputs."""
    explicit_name = (override or "").strip()
    if explicit_name:
        return explicit_name

    digest = hashlib.sha256()
    for image_input in inputs:
        digest.update(image_input.name.encode("utf-8"))
        digest.update(b"\0")
        digest.update(image_input.read_bytes())
        digest.update(b"\0")
    return f"cursor-self-hosted-linux-{digest.hexdigest()[:8]}"


def _stream_build_log(chunk: str) -> None:
    if not chunk:
        return
    sys.stderr.write(chunk)
    if not chunk.endswith("\n"):
        sys.stderr.write("\n")
    sys.stderr.flush()


def build_image(daytona: Any, name: str, *, build_timeout: int) -> tuple[Any, bool]:
    """Build the image from the Dockerfile and checkout hook, or reuse it.

    Daytona returns the existing image when an image with this name was built from
    the same context, and refuses a name that another context already uses.
    """
    with tempfile.TemporaryDirectory(prefix="cursor-self-hosted-image-") as context:
        for image_input in IMAGE_INPUTS:
            (Path(context) / image_input.name).write_bytes(image_input.read_bytes())
        try:
            image = daytona.v2.images.build_from_context(context, name=name)
        except ImageNameTakenError as error:
            raise ImageCollisionError(
                f"Image name collision: {name} already exists for different inputs"
            ) from error

    if image.status == "ready":
        return image, True
    daytona.v2.images.follow_build_logs(image.id, on_logs=_stream_build_log, timeout=build_timeout)
    image = daytona.v2.images.get(image.id, wait="ready", timeout=build_timeout)
    if image.status != "ready":
        raise RuntimeError(f"image build ended with status {image.status}: {image.error or 'see the build logs'}")
    return image, False


def main(argv: list[str] | None = None) -> int:
    """Build the configured image without prompts."""
    parser = argparse.ArgumentParser(
        prog="build-cursor-self-hosted-image",
        description="Build or reuse the Cursor worker image.",
        epilog=(
            "Examples:\n"
            "  build-cursor-self-hosted-image\n"
            "  build-cursor-self-hosted-image --name cursor-worker"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--name",
        help="image name (default: IMAGE_NAME or content-derived name)",
    )
    parser.add_argument(
        "--build-timeout",
        type=_positive_int,
        default=1800,
        help="seconds allowed for the image build (default: 1800)",
    )
    args = parser.parse_args(argv)
    load_dotenv(Path(".env"), override=False)
    name = image_name_for(override=args.name or os.environ.get("IMAGE_NAME"))

    try:
        daytona = Daytona()
        image, reused = build_image(daytona, name, build_timeout=args.build_timeout)
    except ImageCollisionError as error:
        print(f"{error}. Choose another image name.", file=sys.stderr)
        return EXIT_COLLISION
    except Exception as error:
        print(f"Failed to build {name}: {error}", file=sys.stderr)
        return EXIT_ERROR

    print(
        json.dumps(
            {
                "image_name": getattr(image, "name", None) or name,
                "reused": reused,
                "status": image.status,
            },
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
