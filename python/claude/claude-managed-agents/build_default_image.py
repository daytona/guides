# Copyright Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""
Build the default BYOC sandbox image from Dockerfile.default.

Names the image using host_lib.default_image_name() so the orchestrator and
this builder cannot drift. Daytona returns the existing image when an image
with that name and the same Dockerfile already exists, so rerunning the script
skips the build. Streams build logs.
"""
import sys

import dotenv
import host_lib

from daytona import Daytona
from daytona.v2 import ImageBuilder

dotenv.load_dotenv(override=True)

DOCKERFILE = host_lib.DEFAULT_DOCKERFILE
BUILD_TIMEOUT_SECONDS = 3600


def main() -> int:
    if not DOCKERFILE.is_file():
        print(f"!! {DOCKERFILE} not found", file=sys.stderr)
        return 1

    name = host_lib.default_image_name()

    daytona = Daytona()
    image = daytona.v2.images.build(ImageBuilder.from_dockerfile(DOCKERFILE.read_text()), name=name)
    if image.status == "ready":
        print(f"image {name} already exists (id {image.id}); skipping build")
        return 0

    print(f"building image {name} from {DOCKERFILE} (this is slow)...")
    daytona.v2.images.follow_build_logs(
        image.id, on_logs=lambda chunk: print(chunk, end="", flush=True), timeout=BUILD_TIMEOUT_SECONDS
    )
    image = daytona.v2.images.get(image.id, wait="ready", timeout=BUILD_TIMEOUT_SECONDS)
    if image.status != "ready":
        print(f"\n!! image {name} is {image.status}: {image.error or 'see the build logs above'}", file=sys.stderr)
        return 1
    print(f"\n\ncreated image {image.name} (id {image.id})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
