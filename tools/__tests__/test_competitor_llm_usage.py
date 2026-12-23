"""What the reading stage was billed, read back from the provider's own usage block.

## The gap this file closes

`tools/competitor-harness.mjs` reads every arm through one shared reader and one judge. Those calls are made in
process by `@agentix-e/cortex-ai`, which records every response's `usage` block in a process-wide ledger
(`llmUsage()`), but the competitor artifact carried no snapshot of it. The consequence showed up in the MemOS
pilot (run `51258688932`): 40 reader calls and 40 judge calls were paid for and the artifact's only cost field was
the system-under-test meter, which read `calls: 0` because a pure-embedding driver makes no model calls. A
reconciliation then had no measured number to quote -- only a projection -- for a bill the provider had already
reported on every request.

So the harness now snapshots the ledger before and after `measureRetrieval` and writes the delta into the
artifact as `llmUsage`. The tests pin three things that make the field usable rather than decorative:

* a reading run records the calls the provider actually reported, and the total agrees with the requests a stub
  endpoint received;
* a retrieval-only run records no `llmUsage` at all -- "no model ran" and "a model ran and reported zero" must not
  be the same bytes;
* a response without a `usage` block is counted as an unpriced call, never as free.

## Why a stub server and not a mocked client

The ledger is populated inside `OpenAICompatibleLLM` from the HTTP response body. Replacing `fetch` or the client
would skip the one layer whose agreement with the provider is the measurement, so the stub is a real socket on
127.0.0.1 and `DEEPSEEK_BASE_URL` points the factory at it -- the same declaration a dispatch uses.
"""

from __future__ import annotations

import contextlib
import json
import os
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "competitor-harness.mjs"
COST_TOOL = REPO / "tools" / "sut-cost-report.mjs"
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "longmemeval-sample.json"

USAGE = {"prompt_tokens": 120, "completion_tokens": 8, "total_tokens": 128}


class _StubHandler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:  # noqa: N802 - the base class names this
        length = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        self.server.recorded.append(json.loads(raw))
        body = {"choices": [{"message": {"content": "YES"}, "finish_reason": "stop"}]}
        if self.server.usage is not None:
            body["usage"] = self.server.usage
        payload = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args: object) -> None:
        """Silence the per-request line; the recorded bodies are the assertion."""


@contextlib.contextmanager
def fake_provider(usage: dict | None):
    server = ThreadingHTTPServer(("127.0.0.1", 0), _StubHandler)
    server.recorded = []
    server.usage = usage
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}/v1", server.recorded
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=10)


def reading_env(base_url: str) -> dict[str, str]:
    env = {
        **os.environ,
        "DEEPSEEK_BASE_URL": base_url,
        "DEEPSEEK_API_KEY": "stub-key-not-a-credential",
    }
    for absent in ("CORTEX_READER_BASE_URL", "DEEPSEEK_THINKING", "CORTEX_JUDGE_MODEL"):
        env.pop(absent, None)
    return env


def run_harness(tmp_path: Path, env: dict[str, str], *args: str) -> dict:
    json_out = tmp_path / "competitor-read.json"
    completed = subprocess.run(
        [
            "node",
            str(TOOL),
            "--data",
            str(FIXTURE),
            "--questions",
            "1",
            "--read-arms",
            "cortex-session",
            "--json-out",
            str(json_out),
            *args,
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
        env=env,
    )
    assert completed.returncode == 0, f"{completed.stdout}\n{completed.stderr}"
    return json.loads(json_out.read_text())


def test_a_reading_run_records_what_the_provider_billed(tmp_path: Path) -> None:
    with fake_provider(USAGE) as (base_url, recorded):
        payload = run_harness(tmp_path, reading_env(base_url), "--read")
    usage = payload["llmUsage"]
    # One question, one shared reader call and one judge call.
    assert usage["calls"] == len(recorded) == 2, (usage, len(recorded))
    assert usage["promptTokens"] == 2 * USAGE["prompt_tokens"]
    assert usage["completionTokens"] == 2 * USAGE["completion_tokens"]
    assert usage["unpricedCalls"] == 0


def test_a_retrieval_only_run_records_no_usage_at_all(tmp_path: Path) -> None:
    payload = run_harness(tmp_path, reading_env("http://127.0.0.1:1/v1"))
    assert "llmUsage" not in payload
    # And the reading path is the only one that can add it: the payload stays the two documented keys.
    assert set(payload) == {"config", "scores"}


def test_a_response_without_usage_is_unpriced_not_free(tmp_path: Path) -> None:
    with fake_provider(None) as (base_url, recorded):
        payload = run_harness(tmp_path, reading_env(base_url), "--read")
    usage = payload["llmUsage"]
    assert usage["calls"] == len(recorded) == 2
    assert usage["unpricedCalls"] == 2
    assert usage["promptTokens"] == 0
    assert usage["completionTokens"] == 0


def test_the_reading_stdout_says_what_the_reader_and_judge_spent(tmp_path: Path) -> None:
    with fake_provider(USAGE) as (base_url, _):
        completed = subprocess.run(
            [
                "node",
                str(TOOL),
                "--data",
                str(FIXTURE),
                "--questions",
                "1",
                "--read-arms",
                "cortex-session",
                "--read",
            ],
            cwd=REPO,
            capture_output=True,
            text=True,
            timeout=180,
            env=reading_env(base_url),
        )
    assert completed.returncode == 0, completed.stderr
    assert "model usage in this process: 2 call(s), 240 prompt token(s), 16 completion token(s)" in completed.stdout


def cost_report(tmp_path: Path, payload: dict) -> str:
    path = tmp_path / "competitor-read.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    completed = subprocess.run(
        ["node", str(COST_TOOL), "--read", str(path)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert completed.returncode == 0, completed.stderr
    return completed.stdout


def score() -> dict:
    return {
        "provider": "cortex-session",
        "answerer": "shared",
        "accuracy": 0.75,
        "measured": 20,
        "read": 20,
        "meanContextChars": 134_224,
        "usage": None,
    }


def test_the_cost_report_prices_the_measured_reader_and_judge_bill(tmp_path: Path) -> None:
    out = cost_report(
        tmp_path,
        {
            "scores": [score()],
            "llmUsage": {
                "calls": 80,
                "unpricedCalls": 0,
                "promptTokens": 700_000,
                "completionTokens": 10_000,
                "cacheHitPromptTokens": 0,
            },
        },
    )
    # 0.7M prompt at ¥2/M plus 0.01M completion at ¥8/M = ¥1.48.
    assert "process model usage in the artifact: 80 call(s), 700000 prompt token(s), 10000 completion token(s)" in out
    assert "¥1.4800" in out


def test_an_artifact_without_the_snapshot_says_not_measured_not_zero(tmp_path: Path) -> None:
    out = cost_report(tmp_path, {"scores": [score()]})
    assert "process model usage: not recorded in this artifact" in out
    assert "¥0.0000" not in out.split("process model usage")[1].splitlines()[0]


def test_the_cost_report_prices_recorded_embedding_usage(tmp_path: Path) -> None:
    """Embedding tokens come from the endpoint's own usage block, through the cache's shutdown counters.

    The embedding provider is billed per token and the artifact used to carry no token count for it, so a pilot's
    embedding bill could only be projected. The row now carries `embedCache`; the report prices it at the Zhipu
    embedding-3 list price (¥0.5/M tokens) and prints the upstream call count and the cache reuse bound beside it.
    """
    row = {
        **score(),
        "embedCache": {
            "cacheHits": 7,
            "embedderCalls": 3,
            "served": 10,
            "reuseRate": 0.7,
            "stored": 3,
            "upstreamCalls": 3,
            "promptTokens": 2_000_000,
            "unpricedCalls": 0,
        },
    }
    out = cost_report(tmp_path, {"scores": [row]})
    assert (
        "embedding usage in the artifact (cortex-session): 3 upstream call(s), 2000000 prompt token(s)" in out
    )
    assert "cache-hit 7 of 10 served, 0 unpriced" in out
    # 2M tokens at ¥0.5/M = ¥1.0000.
    assert "→ ¥1.0000" in out


def test_an_artifact_without_embedding_counters_says_not_recorded(tmp_path: Path) -> None:
    out = cost_report(tmp_path, {"scores": [score()]})
    assert "embedding usage: not recorded in this artifact" in out
