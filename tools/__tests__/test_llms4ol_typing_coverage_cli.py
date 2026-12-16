#!/usr/bin/env python3
"""The focused term-typing pass asks once more for the terms a short answer left unplaced.

A model that answers a 30-term typing prompt with 4 triples is a coverage failure the parser cannot
see: every triple it returned is valid JSON, so only comparing the answer with the requested terms
detects it. The pass retries at most once with the still-unplaced terms, budgets the extra call,
and merges the second answer into the first. This test drives the real CLI against a local
OpenAI-compatible stub whose first reply places one of three terms and whose second places the
remaining two.
"""

from __future__ import annotations

import contextlib
import json
import os
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "llms4ol-bench.mjs"


class _StubHandler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        self.server.recorded.append(body)
        reply = self.server.replies[min(len(self.server.recorded) - 1, len(self.server.replies) - 1)]
        payload = json.dumps(
            {
                "choices": [{"message": {"content": reply}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 30, "completion_tokens": 10, "total_tokens": 40},
            }
        ).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args: object) -> None:
        """Silence the per-request line; the recorded bodies are the record."""


@contextlib.contextmanager
def stub(replies: list[str]):
    server = ThreadingHTTPServer(("127.0.0.1", 0), _StubHandler)
    server.recorded = []
    server.replies = replies
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}/v1", server.recorded
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=10)


def test_a_short_typing_answer_triggers_one_bounded_follow_up_for_the_rest() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset = directory / "dataset.json"
        dataset.write_text(
            json.dumps(
                [
                    {
                        "id": "c1",
                        "context": "The passage names two kinds, Category A and Category B.",
                        "terms": ["alpha", "beta", "gamma"],
                        "types": ["Category A", "Category B"],
                        "initial-primitive-ontology-triples": [],
                        "extended-primitive-ontology-triples": [
                            ["alpha", "instance-of", "Category A"],
                            ["beta", "instance-of", "Category A"],
                            ["gamma", "instance-of", "Category B"],
                        ],
                    }
                ]
            ),
            encoding="utf-8",
        )
        predictions = directory / "predictions.json"
        predictions.write_text(json.dumps({"c1": []}), encoding="utf-8")
        out = directory / "report.json"
        replies = [
            '[["alpha", "instance-of", "Category A"]]',
            '[["beta", "instance-of", "Category A"], ["gamma", "instance-of", "Category B"]]',
        ]
        with stub(replies) as (base_url, recorded):
            env = dict(os.environ)
            env.update(
                {
                    "DEEPSEEK_API_KEY": "stub-key",
                    "DEEPSEEK_BASE_URL": base_url,
                }
            )
            proc = subprocess.run(
                [
                    "node",
                    str(CLI),
                    "--task",
                    "b",
                    "--input",
                    str(dataset),
                    "--predictions",
                    str(predictions),
                    "--type-terms",
                    "--limit",
                    "0",
                    "--budget-cny",
                    "1",
                    "--out",
                    str(out),
                ],
                capture_output=True,
                text=True,
                cwd=REPO,
                timeout=120,
                env=env,
                check=False,
            )
        assert proc.returncode == 0, proc.stderr
        report = json.loads(out.read_text(encoding="utf-8"))
        assert len(recorded) == 2
        first = recorded[0]["messages"][-1]["content"]
        second = recorded[1]["messages"][-1]["content"]
        assert "alpha | beta | gamma" in first
        assert "beta | gamma" in second
        assert "| alpha |" not in second
        assert report["meta"]["termTypingPass"] == {"cases": 1, "calls": 2, "forced": 0}
        assert report["predictions"]["c1"] == [
            ["alpha", "instance-of", "category a"],
            ["beta", "instance-of", "category a"],
            ["gamma", "instance-of", "category b"],
        ]
        group = report["report"]["totals"]["microGroups"]["term-typing"]
        assert group["tp"] == 3 and group["predicted"] == 3 and group["reference"] == 3
