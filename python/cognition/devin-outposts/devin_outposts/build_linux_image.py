"""Build the Linux image with the Devin remote's prerequisites baked in.

The default image name is derived from the packaged Dockerfile recipe hash.
"""

from __future__ import annotations

import hashlib
import importlib.resources as resources
import logging
import os
import sys
from pathlib import Path

from daytona import Daytona
from daytona.v2 import ImageBuilder
from daytona.v2.errors import ImageNameTakenError
from dotenv import load_dotenv

LOGGER = logging.getLogger(__name__)

DOCKERFILE = resources.files("devin_outposts").joinpath("Dockerfile.default")
DEFAULT_IMAGE_PREFIX = "devin-outposts-default"
BUILD_TIMEOUT_SECONDS = 3600
EXIT_COLLISION = 4


def load_env_file(path: Path = Path(".env")) -> None:
    """Load `.env` when present. Existing process env values take precedence."""
    load_dotenv(path, override=False)


def dockerfile_sha8(path: Path = DOCKERFILE) -> str:
    """Make image names deterministic for the exact Dockerfile contents."""
    return hashlib.sha256(path.read_bytes()).hexdigest()[:8]


def image_name(sha8: str) -> str:
    """Use an explicit name when provided, otherwise derive one from the image recipe."""
    override = os.environ.get("IMAGE_NAME", "").strip()
    return override or f"{DEFAULT_IMAGE_PREFIX}-{sha8}"


def stream_log(chunk: str) -> None:
    """Forward Daytona build logs without buffering the whole image build."""
    if not chunk:
        return
    sys.stdout.write(chunk)
    if not chunk.endswith("\n"):
        sys.stdout.write("\n")
    sys.stdout.flush()


def main() -> int:
    load_env_file()

    sha8 = dockerfile_sha8()
    name = image_name(sha8)
    print(f"Dockerfile SHA-256 prefix: {sha8}")
    print(f"Image name: {name}")

    daytona = Daytona()
    builder = ImageBuilder.from_dockerfile(DOCKERFILE.read_text(encoding="utf-8"))
    try:
        # An image with this name and the same Dockerfile is returned as it is.
        image = daytona.v2.images.build(builder, name=name)
    except ImageNameTakenError:
        print(
            f"Image name collision: {name} already exists for a different Dockerfile",
            file=sys.stderr,
        )
        return EXIT_COLLISION

    if image.status == "ready":
        print(f"Reusing image: {name} status={image.status}")
        return 0

    daytona.v2.images.follow_build_logs(image.id, on_logs=stream_log, timeout=BUILD_TIMEOUT_SECONDS)
    image = daytona.v2.images.get(image.id, wait="ready", timeout=BUILD_TIMEOUT_SECONDS)
    if image.status != "ready":
        print(f"Image build failed: {name} status={image.status} {image.error or ''}", file=sys.stderr)
        return 1
    print(f"Image ready: {image.name} status={image.status}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
