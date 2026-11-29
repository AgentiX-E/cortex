#!/usr/bin/env python3
"""Dispatch the LongMemEval-M benchmark by hand (never on a commit).

    python3 tools/dispatch-longmemeval-m.py --dry-run
    python3 tools/dispatch-longmemeval-m.py

LongMemEval-M is the same 500 questions as S with ~10x longer haystacks. This
dispatch prices long-context retrieval reach -- it is explicitly NOT the
431-question wider population, which needs a held-out dataset that does not
exist in the repository yet.
"""

from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO = "AgentiX-E/cortex"
WORKFLOW = "benchmark-longmemeval-m.yml"
BRANCH = "master"

INPUTS = {
    "capability": "MR",
    "limit": "121",
    "ablation_runs": "4",
    "corpus_sha256": "",
}

_TOKEN: str | None = None


def token() -> str:
    global _TOKEN
    if _TOKEN is None:
        try:
            config = Path(".git/config").read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            sys.exit("no .git/config: run this from the repository root")
        for line in config:
            if "oauth2:" in line:
                _TOKEN = line.split("oauth2:", 1)[1].split("@", 1)[0]
                return _TOKEN
        sys.exit("no oauth2 token in .git/config")
    return _TOKEN


def req(method: str, path: str, payload=None, allow_empty: bool = False):
    body = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(f"https://api.github.com{path}", data=body, method=method)
    request.add_header("Authorization", f"Bearer {token()}")
    request.add_header("Accept", "application/vnd.github+json")
    if body:
        request.add_header("Content-Type", "application/json")
    for attempt in range(6):
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                raw = response.read()
                if allow_empty and not raw.strip():
                    return None
                return json.loads(raw)
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")
            if error.code in (500, 502, 503, 504) and attempt < 5:
                time.sleep(2 * (attempt + 1))
                continue
            sys.exit(f"{method} {path} -> {error.code}\n{detail}")
        except Exception as error:  # noqa: BLE001 - network layer, retried uniformly
            if attempt < 5:
                time.sleep(2 * (attempt + 1))
                continue
            sys.exit(f"{method} {path} -> {error}")


def main(argv: list[str]) -> int:
    dry_run = False
    wait = 0
    inputs = dict(INPUTS)
    index = 1
    while index < len(argv):
        arg = argv[index]
        if arg == "--dry-run":
            dry_run = True
        elif arg == "--wait" and index + 1 < len(argv):
            wait = int(argv[index + 1])
            index += 1
        elif arg in ("--capability", "--limit", "--ablation_runs", "--corpus_sha256") and index + 1 < len(argv):
            inputs[arg[2:]] = argv[index + 1]
            index += 1
        else:
            sys.exit(f"unknown or incomplete argument: {arg}")
        index += 1

    print(f"dispatch {WORKFLOW} @ {BRANCH}")
    print(json.dumps(inputs, indent=2, sort_keys=True))
    if dry_run:
        print("dry run: nothing dispatched")
        return 0

    req(
        "POST",
        f"/repos/{REPO}/actions/workflows/{WORKFLOW}/dispatches",
        {"ref": BRANCH, "inputs": inputs},
        allow_empty=True,
    )
    print("dispatch accepted (HTTP 204)")
    if wait > 0:
        deadline = time.time() + wait
        while time.time() < deadline:
            runs = req("GET", f"/repos/{REPO}/actions/workflows/{WORKFLOW}/runs?per_page=1")
            run = (runs or {}).get("workflow_runs", [None])[0]
            if run:
                print(f"run {run['id']}: {run['status']} {run.get('conclusion') or ''}")
                if run["status"] == "completed":
                    return 0 if run.get("conclusion") == "success" else 1
            time.sleep(30)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
