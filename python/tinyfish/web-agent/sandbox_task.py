"""Run inside a Daytona v2 sandbox to call TinyFish TinySearch, TinyFetch, and TinyAgent.

Inside the sandbox, TINYFISH_API_KEY holds an opaque Daytona secret placeholder
rather than the real credential. The real key never appears in the sandbox's
environment, files, logs, or snapshots. Daytona's outbound HTTPS proxy replaces
the placeholder anywhere in an HTTPS request (URL, headers, or body) sent to
the allowed TinyFish API hosts, so the real key is only ever sent to:
  - api.search.tinyfish.ai
  - api.fetch.tinyfish.ai
  - agent.tinyfish.ai
"""

from __future__ import annotations

import json
import os
import sys
from urllib.parse import urlparse

from tinyfish import TinyFish

ALLOWED_DOC_HOSTS = frozenset({
    "daytona.io",
    "www.daytona.io",
    "daytona.com",
    "www.daytona.com",
})
DEFAULT_DOC_URL = "https://www.daytona.com/docs/secrets"
AGENT_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "summary": {"type": "string"},
        "key_benefit": {"type": "string"},
        "outcome": {"type": "string", "enum": ["success", "failed"]},
        "failure_reason": {"type": "string"},
    },
    "required": ["title", "summary", "key_benefit", "outcome"],
}


def pick_official_doc_url(results: list[dict[str, str]]) -> str:
    """Pick the first Search result hosted on an official Daytona documentation domain."""
    for item in results:
        parsed = urlparse(item["url"])
        host = (parsed.hostname or "").lower()
        if parsed.scheme == "https" and host in ALLOWED_DOC_HOSTS and "secrets" in parsed.path.lower():
            return item["url"]
    return DEFAULT_DOC_URL


def main() -> None:
    if not os.environ.get("TINYFISH_API_KEY"):
        print("Error: TINYFISH_API_KEY is not set in the sandbox environment.", file=sys.stderr)
        sys.exit(1)

    # TinyFish() reads TINYFISH_API_KEY, TF_CLIENT_NAME, and TF_CLIENT_VERSION
    # from the environment and sends the API key in the X-API-Key header.
    client = TinyFish()

    # 1. TinySearch (api.search.tinyfish.ai)
    print("1/3 Searching the live web with TinyFish TinySearch...")
    search_resp = client.search.query(
        query="Daytona sandbox secrets documentation",
        purpose="Find official Daytona documentation explaining how Secrets work",
    )
    top_results = [
        {"title": r.title, "url": r.url}
        for r in search_resp.results[:3]
    ]
    print(f"    Found {len(search_resp.results)} results.")
    for item in top_results:
        print(f"    - {item['title']}: {item['url']}")

    target_url = pick_official_doc_url(top_results)

    # 2. TinyFetch (api.fetch.tinyfish.ai)
    print(f"\n2/3 Fetching clean markdown from {target_url} with TinyFish TinyFetch...")
    fetch_resp = client.fetch.get_contents(
        urls=[target_url],
        format="markdown",
        purpose="Extract documentation on Daytona Secrets substitution scope",
    )
    if not fetch_resp.results:
        raise RuntimeError(f"TinyFetch returned no results: {fetch_resp.errors}")
    fetched = fetch_resp.results[0]
    fetched_text = fetched.text or ""
    print(f"    Fetched {len(fetched_text):,} characters of markdown.")

    # 3. TinyAgent (agent.tinyfish.ai)
    print(f"\n3/3 Extracting structured JSON from {target_url} with TinyFish TinyAgent...")
    agent_resp = client.agent.run(
        url=target_url,
        goal=(
            "Return JSON with keys 'title', 'summary' (one sentence), and "
            "'key_benefit' (one sentence) explaining how Daytona Secrets protects API keys, "
            "plus 'outcome' and 'failure_reason'. Set 'outcome' to 'success' only if this page "
            "itself loaded and the requested fields were extracted from it; otherwise set it to "
            "'failed' and explain why in 'failure_reason' (for example a blocked, login, error, "
            "or unreachable page). Do not answer from other pages or from web search."
        ),
        output_schema=AGENT_OUTPUT_SCHEMA,
    )
    print(f"    Agent run {agent_resp.run_id} finished with status: {agent_resp.status}")
    if agent_resp.status != "COMPLETED":
        raise RuntimeError(
            f"TinyAgent run {agent_resp.run_id} failed with status {agent_resp.status}: {agent_resp.error}"
        )
    # COMPLETED only means the run finished, not that TinyAgent met the goal
    # (a blocked or login page can still return COMPLETED with placeholder data).
    agent_result = agent_resp.result if isinstance(agent_resp.result, dict) else {}
    if agent_result.get("outcome") != "success":
        raise RuntimeError(
            f"TinyAgent run {agent_resp.run_id} completed but did not meet the goal: "
            f"{agent_result.get('failure_reason') or 'no success outcome reported'}"
        )

    summary = {
        "search_count": len(search_resp.results),
        "top_results": top_results,
        "fetched_url": fetched.url,
        "fetched_chars": len(fetched_text),
        "agent_run_id": agent_resp.run_id,
        "agent_status": agent_resp.status,
        "agent_result": agent_resp.result,
    }
    print("\n--- Summary JSON ---")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
