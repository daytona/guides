# Copyright 2025 Daytona Platforms Inc.
# SPDX-License-Identifier: Apache-2.0

"""Daytona sandbox management for deeper-rlm."""

import logging
import time
import uuid
from dataclasses import dataclass
from typing import Any

from rlm.budget import SandboxBudget

from daytona import Daytona, DaytonaConfig
from daytona.v2 import DISABLED, ImageBuilder, Sandbox
from daytona.v2.errors import (
    DaytonaError,
    LimitExceededError,
    NotSupportedError,
    RateLimitError,
    SandboxCreateConnectionError,
    SandboxCreateRequestTimeoutError,
    ServiceUnavailableError,
)

logger = logging.getLogger(__name__)

# Image for every agent sandbox: Python with git (needed for the agent to produce diffs) and the
# packages the REPL broker uses. The first run builds it; later sandboxes and runs reuse it.
SANDBOX_IMAGE = (
    ImageBuilder.debian_slim("3.12")
    .run_commands("apt-get update && apt-get install -y git && rm -rf /var/lib/apt/lists/*")
    .pip_install("flask", "requests", "dill")
    .workdir("/workspace")
)

CREATE_ATTEMPTS = 4


def _is_retryable_create_error(error: Exception) -> bool:
    """Transient failures of a sandbox create: a lost connection, a timeout, or a 5xx/429 answer."""
    if isinstance(error, (LimitExceededError, NotSupportedError)):
        return False
    if isinstance(
        error,
        (SandboxCreateConnectionError, SandboxCreateRequestTimeoutError, RateLimitError, ServiceUnavailableError),
    ):
        return True
    return isinstance(error, DaytonaError) and error.status_code in (500, 502, 503, 504)


@dataclass
class SandboxInfo:
    """Information about a sandbox."""

    sandbox_id: str
    instance_id: str


class SandboxManager:
    """
    Manages Daytona sandboxes for RLM agents.

    Handles:
    - Sandbox creation from GitHub repos
    - Budget tracking
    - Sandbox cleanup
    """

    def __init__(
        self,
        api_key: str,
        budget: SandboxBudget,
        lifetime_seconds: int = 3600,
    ):
        """
        Initialize the sandbox manager.

        Args:
            api_key: Daytona API key
            budget: Shared sandbox budget tracker
            lifetime_seconds: Delete each sandbox after this many seconds, even if cleanup never runs
        """
        self.budget = budget
        self.lifetime_seconds = lifetime_seconds

        # Initialize Daytona client
        daytona_config = DaytonaConfig(api_key=api_key)
        self.daytona = Daytona(daytona_config)

        # Track active sandboxes
        self._active_sandboxes: dict[str, Sandbox] = {}

    def _create_sandbox(self) -> Sandbox:
        """Create a sandbox, retrying transient failures with one idempotency key (never a second sandbox)."""
        idempotency_key = uuid.uuid4().hex
        for attempt in range(1, CREATE_ATTEMPTS + 1):
            try:
                return self.daytona.v2.create_from_build(
                    SANDBOX_IMAGE,
                    idempotency_key=idempotency_key,
                    # Delete the sandbox after the run's time budget, even if cleanup never runs
                    # No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
                    lifecycle_policy={
                        "timeout_seconds": self.lifetime_seconds,
                        "on_timeout": "delete",
                        "idle_expiry_seconds": DISABLED,
                    },
                )
            except Exception as e:
                if attempt == CREATE_ATTEMPTS or not _is_retryable_create_error(e):
                    raise
                delay = min(getattr(e, "retry_after_seconds", None) or 2**attempt, 30)
                logger.warning(f"Sandbox create failed ({e}), retrying in {delay}s ({attempt}/{CREATE_ATTEMPTS})")
                time.sleep(delay)
        raise AssertionError("unreachable")

    def create_sandbox_from_repo(
        self,
        repo_url: str,
        branch: str | None = None,
        commit: str | None = None,
    ) -> tuple[Sandbox, SandboxInfo]:
        """
        Create a sandbox from a GitHub repository.

        Args:
            repo_url: GitHub repository URL
            branch: Optional branch name (default: repo's default branch)
            commit: Optional commit SHA to checkout

        Returns:
            Tuple of (Sandbox, SandboxInfo)

        Raises:
            RuntimeError: If budget exhausted or sandbox creation fails
        """
        # Check budget
        if not self.budget.try_acquire():
            raise RuntimeError(
                f"Cannot create sandbox - budget exhausted " f"({self.budget.status.created}/{self.budget.max} used)"
            )

        sandbox = None
        try:
            logger.info(f"Creating sandbox for repo: {repo_url}")
            sandbox = self._create_sandbox()

            # Clone the repository (and check out a specific commit if provided)
            logger.info(f"Cloning repository: {repo_url}")
            sandbox.git.clone(repo_url, "/workspace", branch=branch, commit_id=commit)

            # Extract repo name for info
            repo_name = repo_url.rstrip("/").split("/")[-1].replace(".git", "")

            info = SandboxInfo(
                sandbox_id=sandbox.id,
                instance_id=repo_name,
            )

            self._active_sandboxes[sandbox.id] = sandbox
            logger.info(f"Sandbox created: {sandbox.id}")

            return sandbox, info

        except Exception as e:
            # Delete a sandbox that was created but could not be set up, and release budget
            if sandbox is not None:
                try:
                    sandbox.delete()
                except Exception as delete_error:
                    logger.warning(f"Error deleting sandbox {sandbox.id}: {delete_error}")
            self.budget.release()
            raise RuntimeError(f"Failed to create sandbox from repo: {e}") from e

    def delete_sandbox(self, sandbox_id: str) -> None:
        """
        Delete a sandbox and release budget.

        Args:
            sandbox_id: ID of sandbox to delete
        """
        sandbox = self._active_sandboxes.pop(sandbox_id, None)
        if sandbox is not None:
            try:
                sandbox.delete()
                logger.info(f"Sandbox deleted: {sandbox_id}")
            except Exception as e:
                logger.warning(f"Error deleting sandbox {sandbox_id}: {e}")
            finally:
                self.budget.release()

    def get_sandbox(self, sandbox_id: str) -> Sandbox | None:
        """Get an active sandbox by ID."""
        return self._active_sandboxes.get(sandbox_id)

    def cleanup_all(self) -> None:
        """Clean up all active sandboxes."""
        sandbox_ids = list(self._active_sandboxes.keys())
        for sandbox_id in sandbox_ids:
            self.delete_sandbox(sandbox_id)


class SandboxExecutor:
    """
    Executes commands in a Daytona sandbox.

    Optionally wraps commands with conda environment activation.
    """

    def __init__(self, sandbox: Sandbox, cwd: str = "/workspace", conda_env: str | None = None):
        """
        Initialize the executor.

        Args:
            sandbox: Daytona sandbox instance
            cwd: Default working directory
            conda_env: Conda environment to activate (None: run the command directly)
        """
        self.sandbox = sandbox
        self.cwd = cwd
        self.conda_env = conda_env

    def execute(
        self,
        command: str,
        cwd: str | None = None,
        timeout: int = 120,
    ) -> dict[str, Any]:
        """
        Execute a command in the sandbox.

        Args:
            command: Shell command to execute
            cwd: Working directory (defaults to self.cwd)
            timeout: Timeout in seconds

        Returns:
            Dict with 'output' and 'returncode'
        """
        effective_cwd = cwd or self.cwd
        wrapped_command = self._wrap_command(command)

        logger.debug(f"Executing: {command}")
        logger.debug(f"Wrapped: {wrapped_command}")

        try:
            response = self.sandbox.exec(
                wrapped_command,
                cwd=effective_cwd,
                execution_timeout=timeout,
            )

            return {
                "output": response.output,
                "returncode": response.exit_code,
            }
        except Exception as e:
            logger.error(f"Command execution error: {e}")
            return {
                "output": str(e),
                "returncode": 1,
            }

    def _wrap_command(self, command: str) -> str:
        """Wrap command with conda environment activation, if one is set."""
        if not self.conda_env:
            return command
        quoted = self._shell_quote(command)
        return f"conda run -n {self.conda_env} --no-capture-output bash -c {quoted}"

    def _shell_quote(self, s: str) -> str:
        """Safely quote a string for shell execution."""
        return "'" + s.replace("'", "'\"'\"'") + "'"
