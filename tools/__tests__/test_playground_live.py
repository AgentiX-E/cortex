#!/usr/bin/env python3
"""The live dual-store page tool: one hash-pinned page whose script is the built package modules.

Three properties are checked: the page names its inlined script by its SHA-256 digest in the
Content Security Policy and permits the network only to its own origin; the page carries the card
controls a person drives (add form, card list, sync button, status and report, ask form with
answer and citations) plus the link to the
server's `/cards` workspace; and the playground server tool serves that page at `/live` on the same
origin as `/api/cards` when started with `--live`. The browser half of the flow — IndexedDB across a
restart and convergence with the server — is measured in real Chromium by
`packages/cortex-playground/test/browser/live-probe.mjs`.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import subprocess
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "playground-live.mjs"
SERVER = REPO / "tools" / "playground-server.mjs"
URL_LINE = re.compile(r"playground listening on (http://127\.0\.0\.1:\d+)")


def build_page(tmp_path: Path) -> tuple[Path, str]:
    target = tmp_path / "live.html"
    result = subprocess.run(
        ["node", str(TOOL), "--out", str(target)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert result.returncode == 0, result.stderr
    return target, result.stdout


def test_the_live_page_pins_its_script_and_keeps_network_same_origin(tmp_path: Path) -> None:
    page, stdout = build_page(tmp_path)
    html = page.read_text(encoding="utf-8")
    assert "wrote" in stdout and "script bytes, SHA-256" in stdout

    lowered = html.lower()
    assert lowered.count("<script>") == 1 and lowered.count("</script>") == 1
    script = html[html.index("<script>") + len("<script>") : html.rindex("</script>")]
    assert "</script" not in script.lower()
    digest = base64.b64encode(hashlib.sha256(script.encode("utf-8")).digest()).decode("ascii")
    csp = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)">', html)
    assert csp is not None
    policy = csp.group(1)
    assert f"script-src 'sha256-{digest}'" in policy
    assert policy.startswith("default-src 'none'")
    assert "connect-src 'self'" in policy
    assert "form-action 'none'" in policy
    assert "unsafe-eval" not in policy

    for element in (
        'id="card-form"',
        'id="card-id"',
        'id="card-text"',
        'id="card-tags"',
        'id="add"',
        'id="cards"',
        'id="sync"',
        'id="status"',
        'id="report"',
        'id="import-form"',
        'id="import-file"',
        'id="import"',
        'id="import-status"',
        'id="ask-form"',
        'id="ask-question"',
        'id="ask"',
        'id="answer"',
        'id="citations"',
        'href="/cards"',
    ):
        assert element in html, element
    # The page names the sync route it uses, its import form, its question-answering panel and
    # where the replicas live.
    assert "/api/cards/sync" in html
    assert "Import file" in html
    assert "Ask the memory" in html
    assert "IndexedDB" in html


def test_the_live_page_tool_refuses_a_missing_output() -> None:
    result = subprocess.run(
        ["node", str(TOOL)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 2
    assert "usage: node tools/playground-live.mjs --out FILE" in result.stderr


def test_the_server_tool_serves_the_live_page_alongside_the_card_api(tmp_path: Path) -> None:
    page, _ = build_page(tmp_path)
    expected = page.read_text(encoding="utf-8")
    env = dict(os.environ, CORTEX_APPROVAL_KEY="live-test-key")
    proc = subprocess.Popen(
        [
            "node",
            str(SERVER),
            "--port",
            "0",
            "--queue",
            str(tmp_path / "queue.json"),
            "--cards",
            str(tmp_path / "cards.json"),
            "--live",
            str(page),
        ],
        cwd=str(REPO),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    try:
        assert proc.stdout is not None
        match = URL_LINE.search(proc.stdout.readline())
        assert match is not None
        base = match.group(1)

        with urllib.request.urlopen(f"{base}/live", timeout=10) as response:
            assert response.status == 200
            assert response.headers.get("content-type", "").startswith("text/html")
            assert response.read().decode("utf-8") == expected

        with urllib.request.urlopen(f"{base}/api/cards", timeout=10) as response:
            body = json.loads(response.read().decode("utf-8"))
        assert body["replica"]["replica"] != "browser"
        assert body["replica"]["cards"] == []

        # A path the page does not name still reaches the portal handler, not the page.
        with urllib.request.urlopen(f"{base}/api/formats", timeout=10) as response:
            formats = json.loads(response.read().decode("utf-8"))
        assert isinstance(formats, (dict, list))
    finally:
        proc.terminate()
        assert proc.wait(timeout=15) == 0
