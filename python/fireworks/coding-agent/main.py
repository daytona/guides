# Copyright 2026 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""Run a Fireworks-powered coding agent inside a Daytona sandbox (BYOK).

The host never sends the Fireworks key into the sandbox. It stores the key as
a Daytona secret allowed only for api.fireworks.ai, mounts the secret's opaque
placeholder as an environment variable, and lets the sandbox's outbound proxy
substitute the real value on requests to Fireworks. Code inside the sandbox
can use the key but can never read it or exfiltrate it to another host.
"""

import os
import sys

from dotenv import load_dotenv

from daytona import Daytona
from daytona.v2 import DISABLED, DaytonaError, ForbiddenError

SECRET_NAME = "fireworks-api-key"
FIREWORKS_HOSTS = ["api.fireworks.ai"]
DEFAULT_MODEL = "accounts/fireworks/models/kimi-k3"
AGENT_TIMEOUT_SECONDS = 600
# The sandbox deletes itself after this, even if this script is killed
SANDBOX_TIMEOUT_SECONDS = 30 * 60


def upsert_fireworks_secret(daytona: Daytona, value: str) -> None:
    """Create the host-scoped secret, or update its value if it already exists.

    Setting a secret requires the `write:secrets` permission on your API key.
    Attaching an existing secret to a sandbox only requires `write:sandboxes`
    and `read:secrets`, so if your key can't write secrets we continue and
    assume the secret was created in the dashboard.
    """
    try:
        daytona.v2.secrets.set(
            SECRET_NAME,
            value,
            allowed_domains=FIREWORKS_HOSTS,
            description="Fireworks AI API key (BYOK), substituted only for api.fireworks.ai",
        )
        print(f"✓ Set secret '{SECRET_NAME}' allowed for {FIREWORKS_HOSTS}")
    except ForbiddenError:
        print(
            f"! Your API key lacks the 'write:secrets' permission; skipping secret setup.\n"
            f"  Either grant it to the key, or create a secret named '{SECRET_NAME}'\n"
            f"  with allowed domains {FIREWORKS_HOSTS} in the dashboard:\n"
            f"  https://app.daytona.com/dashboard/secrets\n"
            f"  IMPORTANT: this script cannot verify that secret's allowed domains. Make\n"
            f"  sure they are exactly {FIREWORKS_HOSTS} - a secret allowed for more\n"
            f"  hosts can be sent to them by code running in the sandbox.\n"
            f"  Continuing, assuming the secret exists and is correctly scoped..."
        )


def main() -> None:
    # override=True makes .env authoritative over stale shell exports
    load_dotenv(override=True)

    fireworks_key = os.environ.get("FIREWORKS_API_KEY")
    if not fireworks_key:
        sys.exit("Set FIREWORKS_API_KEY (and DAYTONA_API_KEY) in your environment or .env")

    daytona = Daytona()
    upsert_fireworks_secret(daytona, fireworks_key)

    sandbox = None
    try:
        # Attach the secret: the sandbox env var is set to the placeholder,
        # never to the real key.
        sandbox = daytona.v2.create(
            secrets=[{"name": SECRET_NAME, "env": "FIREWORKS_API_KEY"}],
            # No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
            lifecycle_policy={
                "timeout_seconds": SANDBOX_TIMEOUT_SECONDS,
                "on_timeout": "delete",
                "idle_expiry_seconds": DISABLED,
            },
        )
        print(f"✓ Sandbox {sandbox.id} created")

        # What the sandbox actually sees: an opaque placeholder.
        placeholder = sandbox.exec("printenv FIREWORKS_API_KEY")
        print(f"✓ Value inside the sandbox: {placeholder.stdout.strip()} (opaque placeholder)")

        # BYOK sanity check. A 200 proves the proxy substituted the real key,
        # because Fireworks rejects the placeholder with a 401.
        check = sandbox.exec(
            'curl -s -o /dev/null -w "%{http_code}" '
            '-H "Authorization: Bearer $FIREWORKS_API_KEY" '
            "https://api.fireworks.ai/inference/v1/models"
        )
        status = check.stdout.strip()
        if status != "200":
            raise RuntimeError(
                f"Fireworks auth check from the sandbox failed (HTTP {status}). "
                f"Verify that the '{SECRET_NAME}' secret exists, holds a valid key, "
                "and allows api.fireworks.ai."
            )
        print(f"✓ Fireworks auth check from sandbox: HTTP {status}")

        # The default image has Python 3.12 and pip; the agent also needs the OpenAI client.
        install = sandbox.exec('pip install --quiet "openai>=3,<4"', execution_timeout=300)
        if install.exit_code != 0:
            raise RuntimeError(f"Installing the OpenAI client failed: {install.output}")

        # Upload the task and the agent into a work directory in the sandbox
        # user's home, then run the agent there.
        home = sandbox.exec('printf %s "$HOME"').stdout
        work_dir = f"{home}/task"
        sandbox.fs.mkdir(work_dir)
        sandbox.fs.upload_file("tests.py", f"{work_dir}/tests.py")
        sandbox.fs.upload_file("agent.py", f"{work_dir}/agent.py")

        model = os.environ.get("FIREWORKS_MODEL", DEFAULT_MODEL)
        print(f"▶ Running agent with {model} ...")
        run = sandbox.exec(
            "python agent.py",
            cwd=work_dir,
            env={"FIREWORKS_MODEL": model},
            execution_timeout=AGENT_TIMEOUT_SECONDS,
        )
        print(run.output)

        # Pull the trajectory: one JSONL row in the OpenAI messages format,
        # directly usable as a Fireworks supervised fine-tuning dataset.
        try:
            sandbox.fs.download_file(f"{work_dir}/trajectory.jsonl", "trajectory.jsonl")
            print("✓ Saved trajectory.jsonl")
            if run.exit_code == 0:
                print("  Verified run. Fireworks datasets need at least 3 examples, so")
                print("  concatenate a few successful runs, then upload with:")
                print("  firectl dataset create my-agent-trajectories trajectories.jsonl")
            else:
                print("  Tests did not pass - keep this trajectory for debugging, not training.")
        except DaytonaError:
            print("! No trajectory produced (agent crashed before writing one)")

        if run.exit_code != 0:
            sys.exit(f"Agent exited with code {run.exit_code}; see output above.")

    finally:
        if sandbox is not None:
            try:
                sandbox.delete()
                print("✓ Sandbox deleted")
            except DaytonaError as error:
                print(f"! Could not delete sandbox {sandbox.id}: {error}")
                print(
                    "  Your API key may lack the 'delete:sandboxes' permission; "
                    "remove the sandbox in the dashboard instead."
                )


if __name__ == "__main__":
    main()
