"""Create a Daytona v2 sandbox with a host-scoped TinyFish Secret and run TinySearch, TinyFetch, and TinyAgent.

The real TINYFISH_API_KEY is stored in Daytona Secrets with an explicit host
allowlist and never appears in the sandbox environment, filesystem, logs, or snapshots.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from daytona import Daytona, DaytonaForbiddenError, DaytonaNotFoundError
from daytona.v2 import DISABLED
from dotenv import load_dotenv

SECRET_NAME = "TINYFISH_API_KEY"
SANDBOX_IMAGE = "daytona-base"
TINYFISH_ALLOWED_DOMAINS = (
    "api.search.tinyfish.ai",
    "api.fetch.tinyfish.ai",
    "agent.tinyfish.ai",
)
SANDBOX_SCRIPT_PATH = "/workspace/sandbox_task.py"
LOCAL_SCRIPT_PATH = Path(__file__).parent / "sandbox_task.py"
LOCAL_ENV_PATH = Path(__file__).parent / ".env"


def configure_tinyfish_secret(daytona: Daytona, api_key: str) -> None:
    """Create or update the host-scoped TinyFish secret in Daytona.

    If the API key cannot write secrets, verify that an existing secret with
    the exact required host allowlist is present before proceeding. Abort if
    the allowlist cannot be confirmed so an unrestricted secret is never attached.
    """
    expected_domains = set(TINYFISH_ALLOWED_DOMAINS)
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
    except DaytonaForbiddenError as exc:
        try:
            existing = daytona.v2.secrets.get(SECRET_NAME)
        except (DaytonaForbiddenError, DaytonaNotFoundError) as read_exc:
            raise RuntimeError(
                f"Cannot create or verify Daytona secret '{SECRET_NAME}'. "
                f"Grant secret permissions to your DAYTONA_API_KEY or create '{SECRET_NAME}' "
                f"in the Daytona Dashboard with allowed domains exactly "
                f"{list(TINYFISH_ALLOWED_DOMAINS)} and read access to verify it."
            ) from read_exc

        actual_domains = set(existing.allowed_domains)
        if actual_domains != expected_domains:
            raise RuntimeError(
                f"Refusing to attach existing secret '{SECRET_NAME}': "
                f"allowed_domains={sorted(actual_domains)} does not match "
                f"required {sorted(expected_domains)}."
            ) from exc
        print(
            f"Verified existing Daytona secret '{SECRET_NAME}' is scoped to: "
            + ", ".join(sorted(actual_domains))
        )


def run_in_sandbox(daytona: Daytona) -> None:
    """Create a sandbox with the attached secret, upload the task, and run it."""
    sandbox = daytona.v2.create(
        SANDBOX_IMAGE,
        env={
            "TF_CLIENT_NAME": "daytona",
            "TF_CLIENT_VERSION": "0.1.0",
        },
        secrets=[SECRET_NAME],
        # Delete the sandbox after one hour, even if the cleanup below never runs
        # No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
        lifecycle_policy={"timeout_seconds": 60 * 60, "on_timeout": "delete", "idle_expiry_seconds": DISABLED},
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

        # Run the TinySearch, TinyFetch, and TinyAgent workflow inside the sandbox.
        print("Running TinyFish TinySearch, TinyFetch, and TinyAgent inside sandbox...\n")
        run_res = sandbox.process.run(f"python3 {SANDBOX_SCRIPT_PATH}", timeout=300)
        print(run_res.output)
        if run_res.exit_code != 0:
            raise RuntimeError(f"Sandbox script exited with code {run_res.exit_code}")
    finally:
        print(f"Cleaning up sandbox {sandbox.id}...")
        try:
            daytona.v2.delete(sandbox)
        except Exception as cleanup_exc:
            print(
                f"Warning: failed to delete sandbox {sandbox.id}: {cleanup_exc}",
                file=sys.stderr,
            )


def main() -> None:
    # Make this guide's local .env authoritative so stale shell env vars do not silently override it.
    load_dotenv(LOCAL_ENV_PATH, override=True)

    if not os.environ.get("DAYTONA_API_KEY"):
        print("Error: DAYTONA_API_KEY is required. Copy .env.example to .env and fill it in.", file=sys.stderr)
        sys.exit(1)

    tinyfish_api_key = os.environ.get("TINYFISH_API_KEY")
    if not tinyfish_api_key:
        print(
            "Error: TINYFISH_API_KEY is required. Get one at https://agent.tinyfish.ai/sign-up?utm_source=daytona&utm_medium=partner&utm_campaign=daytona_guide&redirect_url=/api-keys",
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
