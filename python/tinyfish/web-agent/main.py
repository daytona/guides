"""Create a Daytona v2 sandbox with a host-scoped TinyFish Secret and run Search, Fetch, and Web Agent.

The real TINYFISH_API_KEY is stored in Daytona Secrets with an explicit host
allowlist and is never written into the sandbox environment, filesystem, or logs.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from daytona import Daytona, DaytonaForbiddenError
from dotenv import load_dotenv

SECRET_NAME = "TINYFISH_API_KEY"
TINYFISH_ALLOWED_DOMAINS = [
    "api.search.tinyfish.ai",
    "api.fetch.tinyfish.ai",
    "agent.tinyfish.ai",
]
SANDBOX_SCRIPT_PATH = "/workspace/sandbox_task.py"
LOCAL_SCRIPT_PATH = Path(__file__).parent / "sandbox_task.py"


def configure_tinyfish_secret(daytona: Daytona, api_key: str) -> None:
    """Create or update the host-scoped TinyFish secret in Daytona."""
    try:
        daytona.v2.secrets.set(
            SECRET_NAME,
            api_key,
            description="TinyFish API key scoped to TinyFish API hosts",
            allowed_domains=TINYFISH_ALLOWED_DOMAINS,
        )
        print(
            f"Configured Daytona secret '{SECRET_NAME}' scoped to: "
            + ", ".join(TINYFISH_ALLOWED_DOMAINS)
        )
    except DaytonaForbiddenError:
        print(
            f"Warning: Your Daytona API key cannot manage secrets.\n"
            f"Create '{SECRET_NAME}' manually in the Daytona Dashboard with allowed domains:\n"
            f"  {', '.join(TINYFISH_ALLOWED_DOMAINS)}\n"
            f"Continuing under the assumption that '{SECRET_NAME}' already exists..."
        )


def run_in_sandbox(daytona: Daytona) -> None:
    """Create a sandbox with the attached secret, upload the task, and run it."""
    sandbox = daytona.v2.create(
        env={
            "TF_CLIENT_NAME": "daytona",
            "TF_CLIENT_VERSION": "0.1.0",
        },
        secrets=[SECRET_NAME],
    )
    print(f"Created Daytona v2 sandbox: {sandbox.id}")

    try:
        # Upload the sandbox script (contains no credentials).
        script_source = LOCAL_SCRIPT_PATH.read_text(encoding="utf-8")
        sandbox.fs.write_text(SANDBOX_SCRIPT_PATH, script_source)

        # Install the TinyFish Python SDK inside the sandbox.
        print("Installing tinyfish SDK inside sandbox...")
        install_res = sandbox.process.run("pip install -q 'tinyfish>=0.11.1'")
        if install_res.exit_code != 0:
            raise RuntimeError(f"pip install failed:\n{install_res.output}")

        # Run the Search, Fetch, and Web Agent workflow inside the sandbox.
        print("Running TinyFish Search, Fetch, and Web Agent inside sandbox...\n")
        run_res = sandbox.process.run(f"python3 {SANDBOX_SCRIPT_PATH}", timeout=300)
        print(run_res.output)
        if run_res.exit_code != 0:
            raise RuntimeError(f"Sandbox script exited with code {run_res.exit_code}")
    finally:
        print(f"Cleaning up sandbox {sandbox.id}...")
        daytona.v2.delete(sandbox)


def main() -> None:
    load_dotenv()

    if not os.environ.get("DAYTONA_API_KEY"):
        print("Error: DAYTONA_API_KEY is required. Copy .env.example to .env and fill it in.", file=sys.stderr)
        sys.exit(1)

    tinyfish_api_key = os.environ.get("TINYFISH_API_KEY")
    if not tinyfish_api_key:
        print(
            "Error: TINYFISH_API_KEY is required. Get one at https://agent.tinyfish.ai/api-keys?ref=daytona",
            file=sys.stderr,
        )
        sys.exit(1)

    daytona = Daytona()
    try:
        configure_tinyfish_secret(daytona, tinyfish_api_key)
        run_in_sandbox(daytona)
    finally:
        daytona.close()


if __name__ == "__main__":
    main()
