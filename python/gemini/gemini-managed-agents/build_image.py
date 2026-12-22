# Copyright 2026 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""
Build the worker image from the Dockerfile.

Names the image with sandbox_lib.image_name() so the worker scripts and this
builder cannot drift. Daytona returns the existing image when an image with
that name and the same Dockerfile already exists, so rerunning the script
skips the build. Streams the build logs.
"""

import sys

from daytona import Daytona
from daytona.v2 import ImageBuilder

import sandbox_lib

BUILD_TIMEOUT_SECONDS = 1800


def main() -> int:
    sandbox_lib.load_env()
    name = sandbox_lib.image_name()

    daytona = Daytona()
    image = daytona.v2.images.build(
        ImageBuilder.from_dockerfile(sandbox_lib.DOCKERFILE.read_text()),
        name=name,
    )
    if image.status != "ready":
        print(f"building image {name} from {sandbox_lib.DOCKERFILE}...")
        daytona.v2.images.follow_build_logs(
            image.id, on_logs=lambda chunk: print(chunk, end="", flush=True), timeout=BUILD_TIMEOUT_SECONDS
        )
        image = daytona.v2.images.get(image.id, wait="ready", timeout=BUILD_TIMEOUT_SECONDS)
        print()
    if image.status != "ready":
        print(f"!! image {name} is {image.status}: {image.error or 'see the build logs above'}", file=sys.stderr)
        return 1
    print(f"image {name} is ready ({image.id})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
