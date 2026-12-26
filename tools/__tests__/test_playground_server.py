#!/usr/bin/env python3
"""The playground server tool serves the portal over HTTP and keeps its files across restarts.

Three properties are checked against a real listening socket: the capability map and upload API answer
from the committed ledger and the built decoders, an approval ask survives a process restart so a
decision can be recorded after the server that asked it has exited, and a browser card replica syncs
into the server replica and survives a restart. The approval routes are also framed as AG-UI SSE:
one JSON event per `data:` line, closed after the terminal event.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "playground-server.mjs"
URL_LINE = re.compile(r"playground listening on (http://127\.0\.0\.1:\d+)")


def start(queue: Path, *extra: str, cwd: Path | None = None) -> tuple[subprocess.Popen[str], str, str]:
    env = dict(os.environ, CORTEX_APPROVAL_KEY="test-key")
    args = ["node", str(TOOL), "--port", "0", *extra]
    if queue is not None:
        args.extend(["--queue", str(queue)])
    proc = subprocess.Popen(
        args,
        cwd=str(cwd or REPO),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    assert proc.stdout is not None
    line = proc.stdout.readline()
    match = URL_LINE.search(line)
    if match is None:
        proc.kill()
        raise AssertionError(f"server did not print its URL: {line!r} {proc.stderr.read() if proc.stderr else ''}")
    return proc, match.group(1), line


def stop(proc: subprocess.Popen[str]) -> None:
    proc.terminate()
    assert proc.wait(timeout=15) == 0


def call(url: str, payload: object | None = None) -> tuple[int, str, str]:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=data,
        method="POST" if data is not None else "GET",
        headers={"content-type": "application/json"} if data is not None else {},
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        return response.status, response.headers.get("content-type", ""), response.read().decode("utf-8")


def sse_events(text: str) -> list[dict]:
    lines = text.split("\n")
    assert lines[-1] == "" and lines[-2] == "", "frames must end with a blank line"
    events = []
    for line in lines:
        if line == "":
            continue
        assert line.startswith("data: "), line
        events.append(json.loads(line[len("data: ") :]))
    return events


def ask(interrupt_id: str = "ask-1") -> dict:
    return {
        "interruptId": interrupt_id,
        "threadId": "thread-1",
        "runId": "run-1",
        "changeSetHash": "a" * 64,
        "reason": "merge the change set",
        "openedAt": "2026-12-26T00:00:00Z",
    }


def test_the_server_serves_capabilities_pauses_and_persists_decisions(tmp_path: Path) -> None:
    queue = tmp_path / "queue.json"
    proc, url, line = start(queue)
    try:
        assert "44 tiles" in line and "demo key" not in line

        status, content_type, body = call(f"{url}/api/capabilities")
        assert status == 200 and content_type.startswith("application/json")
        assert len(json.loads(body)["tiles"]) == 44

        status, content_type, page = call(f"{url}/")
        assert status == 200 and content_type == "text/html; charset=utf-8"
        assert "Cortex capability map" in page

        status, content_type, stream = call(f"{url}/api/approvals", ask())
        assert status == 200 and content_type == "text/event-stream; charset=utf-8"
        events = sse_events(stream)
        assert [event["type"] for event in events] == [
            "RUN_STARTED",
            "STATE_SNAPSHOT",
            "RUN_FINISHED",
        ]
        interrupt = events[2]["outcome"]["interrupts"][0]
        assert interrupt["id"] == "ask-1" and interrupt["reason"] == "cortex:approval"
    finally:
        stop(proc)

    persisted = json.loads(queue.read_text(encoding="utf-8"))
    assert persisted["entries"][0]["status"] == "pending"
    assert persisted["state"]["applied"] == []

    proc, url, _ = start(queue)
    try:
        status, _, body = call(f"{url}/api/approvals")
        assert status == 200
        entries = json.loads(body)["entries"]
        assert [entry["interruptId"] for entry in entries] == ["ask-1"]

        decision = {"decision": "approve", "actor": "reviewer", "reason": "checked the diff"}
        status, _, stream = call(f"{url}/api/approvals/ask-1/decisions", decision)
        assert status == 200
        events = sse_events(stream)
        assert [event["type"] for event in events] == [
            "RUN_STARTED",
            "STEP_STARTED",
            "STEP_FINISHED",
            "STATE_SNAPSHOT",
            "RUN_FINISHED",
        ]
        assert events[3]["snapshot"] == {
            "changeSetHash": "a" * 64,
            "approvalId": "ask-1",
            "decision": "approve",
            "replay": False,
            "applied": 1,
        }

        status, _, replay = call(f"{url}/api/approvals/ask-1/decisions", decision)
        assert status == 200
        assert sse_events(replay)[3]["snapshot"]["replay"] is True
        assert sse_events(replay)[3]["snapshot"]["applied"] == 1
    finally:
        stop(proc)

    final = json.loads(queue.read_text(encoding="utf-8"))
    assert final["entries"][0]["status"] == "resolved"
    assert final["entries"][0]["decision"] == "approve"
    assert len(final["state"]["applied"]) == 1


def test_the_default_queue_lives_under_the_working_directory(tmp_path: Path) -> None:
    proc, url, line = start(None, cwd=tmp_path)  # type: ignore[arg-type]
    try:
        expected = tmp_path / ".cortex-playground" / "queue.json"
        assert str(expected) in line
        status, _, stream = call(f"{url}/api/approvals", ask("ask-2"))
        assert status == 200 and len(sse_events(stream)) == 3
    finally:
        stop(proc)
    assert (tmp_path / ".cortex-playground" / "queue.json").exists()


def test_cards_sync_across_a_browser_replica_and_survive_a_restart(tmp_path: Path) -> None:
    queue = tmp_path / "queue.json"
    cards = tmp_path / "cards.json"
    browser = {
        "version": 1,
        "replica": "browser",
        "cards": [
            {
                "id": "b1",
                "text": "from the browser",
                "tags": ["local"],
                "createdAt": "2026-12-26T00:00:00Z",
                "updatedAt": "2026-12-26T00:00:00Z",
                "stamp": {"counter": 1, "replica": "browser"},
                "seen": {"browser": 1},
                "deleted": False,
            }
        ],
    }
    proc, url, line = start(queue, "--cards", str(cards))
    try:
        assert str(cards) in line
        status, _, body = call(f"{url}/api/cards")
        assert status == 200 and json.loads(body)["replica"]["cards"] == []

        status, _, body = call(f"{url}/api/cards", {"id": "s1", "text": "from the server", "tags": []})
        assert status == 200 and json.loads(body)["card"]["stamp"] == {"counter": 1, "replica": "portal"}

        status, _, body = call(f"{url}/api/cards/sync", browser)
        assert status == 200
        synced = json.loads(body)
        assert [card["id"] for card in synced["server"]["cards"]] == ["b1", "s1"]
        assert synced["client"]["cards"] == synced["server"]["cards"]
        assert synced["report"]["appliedToLocal"] == ["b1"]
        assert synced["report"]["appliedToRemote"] == ["s1"]
    finally:
        stop(proc)

    proc, url, _ = start(queue, "--cards", str(cards))
    try:
        status, _, body = call(f"{url}/api/cards")
        assert status == 200
        assert [card["id"] for card in json.loads(body)["replica"]["cards"]] == ["b1", "s1"]
        status, _, page = call(f"{url}/cards")
        assert status == 200 and "from the browser" in page and "from the server" in page
    finally:
        stop(proc)


def test_bad_arguments_exit_2_with_usage() -> None:
    for argv in [["--port"], ["--port", "abc"], ["--port", "70000"], ["--queue"], ["--cards"], ["--nope"]]:
        result = subprocess.run(
            ["node", str(TOOL), *argv], cwd=REPO, capture_output=True, text=True, timeout=60
        )
        assert result.returncode == 2, (argv, result.stdout, result.stderr)
        assert "usage: node tools/playground-server.mjs" in result.stderr


def main() -> int:
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
