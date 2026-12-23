"""The Hindsight driver against a stub embedding endpoint and, where installed, the real server.

## Why a stub endpoint and not a vendor key

The facts this driver is responsible for are its own: that the embedding request carries the width the index
was built for, that `chunks` extraction mode never calls an LLM (the writer's retain `usage` is zero and the
stub LLM endpoint receives no request), that `reset` empties the store, and that the manifest declares the arm's
cost class. None of those needs Zhipu, a corpus or a model call, so the tests run against local endpoints whose
vectors are computed from the text.

The end-to-end test starts the vendor's server, which needs `hindsight-api-slim[embedded-db]` (installed by the
competitor workflow, not by the unit toolchain) and an unprivileged user (embedded `initdb` refuses root). Where
either is unavailable the test skips and the workflow's manifest smoke covers the installed tree -- the same
arrangement `test_memos_driver.py` uses.

## The contamination bug the unique bank id prevents

The embedded Postgres persists under the home directory across server restarts. With a fixed bank name, a
second run of the driver saw the previous run's memories in its first search, because the first `reset` happens
before the server exists and therefore cannot delete anything. The bank id now carries the process id and a
timestamp; `test_two_runs_do_not_see_each_others_store` pins it.
"""

from __future__ import annotations

import contextlib
import importlib.util
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
DRIVER = REPO / "tools" / "competitor-sut" / "hindsight_driver.py"


def load_driver():
    spec = importlib.util.spec_from_file_location("hindsight_driver_under_test", DRIVER)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


driver = load_driver()


def have_stack() -> bool:
    if os.geteuid() == 0:
        # pg0 runs `initdb`, which refuses root; the workflow's runner is unprivileged.
        return False
    try:
        import hindsight_api  # noqa: F401
    except Exception:
        return False
    return bool(driver.shutil.which("hindsight-api"))


needs_stack = pytest.mark.skipif(
    not have_stack(),
    reason="hindsight-api-slim[embedded-db] is installed by the competitor workflow, and pg0 refuses root",
)


def vector(text: str, dimensions: int) -> list[float]:
    values = [0.0] * dimensions
    for index, byte in enumerate(text.lower().encode("utf-8")):
        values[(index + byte) % dimensions] += 1.0
    norm = sum(value * value for value in values) ** 0.5 or 1.0
    return [value / norm for value in values]


class StubEmbeddings:
    def __init__(self, dimensions: int = 1024) -> None:
        self.dimensions = dimensions
        self.requests: list[dict] = []
        self.server: ThreadingHTTPServer | None = None

    def start(self) -> str:
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802 - the stdlib's spelling
                length = int(self.headers.get("content-length") or 0)
                payload = json.loads(self.rfile.read(length) or b"{}")
                stub.requests.append(payload)
                raw = payload.get("input")
                texts = [raw] if isinstance(raw, str) else list(raw or [])
                body = json.dumps(
                    {
                        "object": "list",
                        "model": payload.get("model"),
                        "data": [
                            {
                                "object": "embedding",
                                "index": index,
                                "embedding": vector(str(text), stub.dimensions),
                            }
                            for index, text in enumerate(texts)
                        ],
                        "usage": {"prompt_tokens": 0},
                    }
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        host, port = self.server.server_address[:2]
        return f"http://{host}:{port}/v1"

    def stop(self) -> None:
        if self.server is not None:
            self.server.shutdown()
            self.server.server_close()


class StubLlm:
    """A model endpoint that records every call; the chunks arm must never reach it."""

    def __init__(self) -> None:
        self.calls = 0
        self.server: ThreadingHTTPServer | None = None

    def start(self) -> str:
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802 - the stdlib's spelling
                stub.calls += 1
                length = int(self.headers.get("content-length") or 0)
                self.rfile.read(length)
                body = json.dumps(
                    {"choices": [{"message": {"content": "not called"}, "finish_reason": "stop"}]}
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        host, port = self.server.server_address[:2]
        return f"http://{host}:{port}/v1"

    def stop(self) -> None:
        if self.server is not None:
            self.server.shutdown()
            self.server.server_close()


@contextlib.contextmanager
def stubs(dimensions: int = 1024):
    embeddings = StubEmbeddings(dimensions)
    llm = StubLlm()
    try:
        yield embeddings, embeddings.start(), llm, llm.start()
    finally:
        embeddings.stop()
        llm.stop()


def run_driver(requests: list[dict], env: dict[str, str]) -> list[dict]:
    payload = "".join(json.dumps(request) + "\n" for request in requests)
    completed = subprocess.run(
        [sys.executable, str(DRIVER)],
        input=payload,
        capture_output=True,
        text=True,
        timeout=300,
        env={**os.environ, **env},
    )
    assert completed.returncode == 0, completed.stderr
    return [json.loads(line) for line in completed.stdout.splitlines() if line.strip()]


# ---- the pure layer, which needs neither package ----------------------------------------------------------------


def test_the_workflow_pins_the_hindsight_distribution_with_the_embedded_database() -> None:
    """A bare `pip install hindsight-api-slim` has no embedded Postgres extra; the arm needs `[embedded-db]`
    at the version this driver was written against."""
    workflow = (REPO / ".github" / "workflows" / "competitor-retrieval.yml").read_text(encoding="utf-8")
    install = [line for line in workflow.splitlines() if 'pip install "hindsight-api-slim' in line]
    assert len(install) == 1
    assert "hindsight-api-slim[embedded-db]==1.4.1" in install[0]


def test_build_embedder_reads_the_width_and_model_from_the_environment(monkeypatch) -> None:
    for name in ("HINDSIGHT_EMBEDDER", "HINDSIGHT_EMBEDDER_BASE_URL", "HINDSIGHT_EMBEDDING_DIMS", "HINDSIGHT_EMBEDDER_MODEL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HINDSIGHT_EMBEDDER", "openai")
    monkeypatch.setenv("HINDSIGHT_EMBEDDER_BASE_URL", "http://127.0.0.1:9/v1")
    monkeypatch.setenv("HINDSIGHT_EMBEDDING_DIMS", "1024")
    monkeypatch.setenv("HINDSIGHT_EMBEDDER_MODEL", "embedding-3")
    config = driver.build_embedder()
    assert config["dimensions"] == 1024
    assert config["model"] == "embedding-3"
    assert config["base_url"] == "http://127.0.0.1:9/v1"
    assert config["notes"]["mode"] == "openai"


def test_build_embedder_refuses_an_unknown_mode(monkeypatch) -> None:
    monkeypatch.setenv("HINDSIGHT_EMBEDDER", "not-a-mode")
    with pytest.raises(ValueError, match="not one of 'openai-cached' or 'openai'"):
        driver.build_embedder()


def test_the_source_declares_the_cost_class_and_no_llm_verification_call() -> None:
    source = DRIVER.read_text(encoding="utf-8")
    assert '"build": "embedding"' in source
    assert '"name": "hindsight"' in source
    # The config parser compares against "true"; "1" left verification on and made one LLM call at startup.
    assert '"HINDSIGHT_API_SKIP_LLM_VERIFICATION": "true"' in source
    assert '"HINDSIGHT_API_RETAIN_EXTRACTION_MODE": "chunks"' in source


def test_hits_keep_text_score_and_timestamp_and_are_capped_at_the_limit() -> None:
    results = [
        {"text": "I moved to Berlin in March.", "scores": {"final": 0.75}, "mentioned_at": "2024-01-15T10:30:00+00:00"},
        {"text": "The cat sat on the mat", "scores": {"final": "not-a-number"}},
        {"text": ""},
        "not a dict",
        {"text": "third", "scores": None},
    ]
    hits = driver.hits_from_results(results, 2)
    assert hits == [
        {"text": "I moved to Berlin in March.", "score": 0.75, "at": 1705314600000},
        {"text": "The cat sat on the mat"},
    ]


def test_the_artifact_uploads_the_hindsight_manifest() -> None:
    workflow = (REPO / ".github" / "workflows" / "competitor-retrieval.yml").read_text(encoding="utf-8")
    upload = workflow.split("uses: actions/upload-artifact@v4", 1)[1]
    assert "hindsight-manifest.json" in upload, "the Hindsight manifest is not in the artifact upload path list"


# ---- the installed stack, exercised end to end through the protocol ----------------------------------------------


@needs_stack
def test_the_protocol_round_trip_and_no_model_call(tmp_path: Path) -> None:
    dimensions = 16
    with stubs(dimensions) as (embeddings, embed_url, llm, llm_url):
        env = {
            "HINDSIGHT_EMBEDDER": "openai",
            "HINDSIGHT_EMBEDDER_BASE_URL": embed_url,
            "HINDSIGHT_EMBEDDING_DIMS": str(dimensions),
            "HINDSIGHT_EMBEDDER_MODEL": "embedding-3",
            "HINDSIGHT_LLM_BASE_URL": llm_url,
            "ZHIPU_API_KEY": "stub-key",
            "HOME": str(tmp_path),
        }
        responses = run_driver(
            [
                {"op": "manifest"},
                {"op": "reset"},
                {
                    "op": "ingest",
                    "sessions": [
                        {
                            "id": "s1",
                            "at": 1685000000000,
                            "turns": [
                                {"role": "user", "content": "I moved to Berlin in March."},
                                {"role": "user", "content": "My landlord is called Anke."},
                            ],
                        },
                        {"id": "s2", "turns": [{"role": "user", "content": "The invoice was paid late again."}]},
                    ],
                },
                {"op": "search", "query": "where do I live", "limit": 2},
                {"op": "reset"},
                {"op": "search", "query": "where do I live", "limit": 2},
                {"op": "shutdown"},
            ],
            env,
        )
    manifest, reset, ingest, search, reset2, after_reset, shutdown = responses
    assert manifest["ok"] is True
    assert manifest["name"] == "hindsight"
    assert manifest["build"] == "embedding"
    notes = json.loads(manifest["notes"])
    assert notes["dims"] == dimensions and notes["model"] == "embedding-3"
    assert notes["extraction"].startswith("chunks")
    assert ingest["ok"] is True and ingest["turns"] == 3 and ingest["sessions"] == 2
    assert search["ok"] is True
    assert 0 < len(search["hits"]) <= 2
    assert all("text" in hit and "score" in hit for hit in search["hits"])
    assert any(hit.get("at") == 1685000000000 for hit in search["hits"])
    assert reset == {"ok": True} and reset2 == {"ok": True}
    assert after_reset["ok"] is True and after_reset["hits"] == []
    assert shutdown["ok"] is True
    assert embeddings.requests, "the vendor's embedder never reached the endpoint"
    assert llm.calls == 0, "chunks mode is the arm with no LLM call; a call at ingest or search changes its class"


@needs_stack
def test_two_runs_do_not_see_each_others_store(tmp_path: Path) -> None:
    """The embedded Postgres persists across runs; a fixed bank id carried the earlier haystack into the next
    run's first search because the initial reset runs before any server exists."""
    dimensions = 16
    with stubs(dimensions) as (_embeddings, embed_url, _llm, llm_url):
        env = {
            "HINDSIGHT_EMBEDDER": "openai",
            "HINDSIGHT_EMBEDDER_BASE_URL": embed_url,
            "HINDSIGHT_EMBEDDING_DIMS": str(dimensions),
            "HINDSIGHT_EMBEDDER_MODEL": "embedding-3",
            "HINDSIGHT_LLM_BASE_URL": llm_url,
            "ZHIPU_API_KEY": "stub-key",
            "HOME": str(tmp_path),
        }
        first = run_driver(
            [
                {"op": "manifest"},
                {
                    "op": "ingest",
                    "sessions": [{"id": "old", "turns": [{"role": "user", "content": "The old secret is amber."}]}],
                },
                {"op": "shutdown"},
            ],
            env,
        )
        second = run_driver(
            [
                {"op": "manifest"},
                {"op": "reset"},
                {"op": "search", "query": "old secret amber", "limit": 5},
                {"op": "shutdown"},
            ],
            env,
        )
    assert first[1]["ok"] is True
    after_reset = second[2]
    assert after_reset["ok"] is True and after_reset["hits"] == []
