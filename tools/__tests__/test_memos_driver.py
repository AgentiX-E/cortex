"""The MemOS driver against a stub embedding endpoint and, where installed, the real package.

## Why a stub endpoint and not a vendor key

The three facts this driver is responsible for are its own: that the embedding request carries the width the index
was built for, that the manifest declares the arm's cost class and the corpus is reached only through the
vendor's own search, and that the protocol's hit list drops what the vendor API drops (the numeric score). None
of those needs Zhipu, a corpus or a model call, so the tests run against a local endpoint whose vectors are
computed from the text.

The end-to-end test imports `memos`, which is installed by the competitor workflow and not by the unit-test
toolchain. Where it is absent the test skips and the workflow's manifest smoke covers the installed tree -- the
same arrangement `test_langmem_driver.py` uses.
"""

from __future__ import annotations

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
DRIVER = REPO / "tools" / "competitor-sut" / "memos_driver.py"


def load_driver():
    spec = importlib.util.spec_from_file_location("memos_driver_under_test", DRIVER)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


driver = load_driver()


def have_stack() -> bool:
    try:
        import memos  # noqa: F401
    except Exception:
        return False
    return True


needs_stack = pytest.mark.skipif(
    not have_stack(), reason="memos is installed by the competitor workflow, not the unit toolchain"
)


def vector(text: str, dimensions: int) -> list[float]:
    values = [0.0] * dimensions
    for index, byte in enumerate(text.lower().encode("utf-8")):
        values[(index + byte) % dimensions] += 1.0
    norm = sum(value * value for value in values) ** 0.5 or 1.0
    return [value / norm for value in values]


class StubEmbeddings:
    """A local OpenAI-compatible `/embeddings` endpoint that records what it was asked."""

    def __init__(self, dimensions: int = 4, honor_dimensions: bool = True) -> None:
        self.dimensions = dimensions
        self.honor_dimensions = honor_dimensions
        self.requests: list[dict] = []
        self.server: ThreadingHTTPServer | None = None
        self.thread: threading.Thread | None = None

    def start(self) -> str:
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802 - the stdlib's spelling
                length = int(self.headers.get("content-length") or 0)
                payload = json.loads(self.rfile.read(length) or b"{}")
                stub.requests.append(payload)
                raw = payload.get("input")
                texts = [raw] if isinstance(raw, str) else list(raw or [])
                width = int(payload.get("dimensions") or stub.dimensions) if stub.honor_dimensions else stub.dimensions
                body = json.dumps(
                    {
                        "object": "list",
                        "model": payload.get("model"),
                        "data": [
                            {"object": "embedding", "index": index, "embedding": vector(str(text), width)}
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
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        host, port = self.server.server_address[:2]
        return f"http://{host}:{port}/v1"

    def stop(self) -> None:
        if self.server is not None:
            self.server.shutdown()
            self.server.server_close()


@pytest.fixture()
def stub():
    server = StubEmbeddings()
    base_url = server.start()
    yield server, base_url
    server.stop()


def run_driver(requests: list[dict], env: dict[str, str]) -> list[dict]:
    payload = "".join(json.dumps(request) + "\n" for request in requests)
    completed = subprocess.run(
        [sys.executable, str(DRIVER)],
        input=payload,
        capture_output=True,
        text=True,
        timeout=180,
        env={**os.environ, **env},
    )
    assert completed.returncode == 0, completed.stderr
    return [json.loads(line) for line in completed.stdout.splitlines() if line.strip()]


def base_env(base_url: str, **extra: str) -> dict[str, str]:
    env = {
        "MEMOS_EMBEDDER": "openai",
        "MEMOS_EMBEDDER_BASE_URL": base_url,
        "MEMOS_EMBEDDING_DIMS": "4",
        "MEMOS_EMBEDDER_MODEL": "embedding-3",
        "MEMOS_EMBED_BATCH": "32",
    }
    env.update(extra)
    return env


# ---- the pure layer, which needs neither package ----------------------------------------------------------------


def test_the_workflow_pins_the_memos_distribution_and_its_qdrant_client() -> None:
    """A bare `pip install MemoryOS` resolves to whatever the latest release is, and the arm's numbers belong to
    the version this driver was written against. The workflow pins both the distribution and `qdrant-client`,
    because `GeneralTextMemory` imports the Qdrant backend at construction."""
    workflow = (REPO / ".github" / "workflows" / "competitor-retrieval.yml").read_text(encoding="utf-8")
    install = [line for line in workflow.splitlines() if 'pip install "MemoryOS==' in line]
    assert len(install) == 1
    assert "MemoryOS==2.0.33" in install[0]
    assert "qdrant-client" in install[0]


def test_the_embedding_request_carries_the_width_the_index_was_built_for(stub) -> None:
    server, base_url = stub
    client = driver.EmbeddingClient(base_url, "key", "embedding-3", 4)
    vectors = client.embed(["alpha", "beta"])
    assert len(vectors) == 2
    assert all(len(vector) == 4 for vector in vectors)
    assert server.requests[0]["dimensions"] == 4
    assert server.requests[0]["model"] == "embedding-3"
    assert client.requests == 1 and client.texts == 2


def test_a_vector_of_the_wrong_width_is_refused_rather_than_indexed() -> None:
    narrow = StubEmbeddings(dimensions=4, honor_dimensions=False)
    base_url = narrow.start()
    try:
        client = driver.EmbeddingClient(base_url, "key", "embedding-3", 8)
        with pytest.raises(ValueError, match="width 4"):
            client.embed(["alpha"])
    finally:
        narrow.stop()


def test_an_empty_request_does_not_spend_a_call(stub) -> None:
    server, base_url = stub
    client = driver.EmbeddingClient(base_url, "key", "embedding-3", 4)
    assert client.embed([]) == []
    assert server.requests == []


def test_the_manifest_declares_embedding_build_and_no_carried_score() -> None:
    """The notes that make a number quotable: which model and width the index was built in, that no extraction
    ran, and that the vendor's search drops the numeric score."""
    source = DRIVER.read_text(encoding="utf-8")
    assert '"build": "embedding"' in source
    assert '"name": "memos"' in source
    assert "drops the numeric score" in source
    assert '"max_tokens": None' in source, (
        "MemOS truncates texts at 8192 characters by default; the other arms do not, so the driver must disable it"
    )


def test_build_embedder_reads_the_width_and_model_from_the_environment(monkeypatch) -> None:
    monkeypatch.setenv("MEMOS_EMBEDDER", "openai")
    monkeypatch.setenv("MEMOS_EMBEDDER_BASE_URL", "http://127.0.0.1:9/v1")
    monkeypatch.setenv("MEMOS_EMBEDDING_DIMS", "1024")
    monkeypatch.setenv("MEMOS_EMBEDDER_MODEL", "embedding-3")
    monkeypatch.delenv("MEMOS_EMBED_CACHE_PATH", raising=False)
    config = driver.build_embedder()
    assert config["dimensions"] == 1024
    assert config["model"] == "embedding-3"
    assert config["base_url"] == "http://127.0.0.1:9/v1"
    assert config["notes"]["mode"] == "openai"
    assert config["batch"] == 32


def test_build_embedder_refuses_an_unknown_mode(monkeypatch) -> None:
    monkeypatch.setenv("MEMOS_EMBEDDER", "not-a-mode")
    with pytest.raises(ValueError, match="not one of 'openai-cached' or 'openai'"):
        driver.build_embedder()


class _Item:
    def __init__(self, memory: str, info: dict | None = None) -> None:
        self.memory = memory
        self.metadata = type("M", (), {"info": info})()


def test_hits_keep_text_and_timestamp_and_omit_the_score() -> None:
    hits = driver.hits_from_items(
        [
            _Item("I moved to Berlin in March.", {"at": 1685000000000}),
            _Item("The cat sat on the mat"),
            _Item(""),
            type("X", (), {"memory": 5})(),
        ]
    )
    assert hits == [
        {"text": "I moved to Berlin in March.", "at": 1685000000000},
        {"text": "The cat sat on the mat"},
    ]


# ---- the installed stack, exercised end to end through the protocol ----------------------------------------------


@needs_stack
def test_the_protocol_round_trip_ingests_searches_and_resets(stub) -> None:
    server, base_url = stub
    responses = run_driver(
        [
            {"op": "manifest"},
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
        base_env(base_url),
    )
    manifest, ingest, search, reset, after_reset, shutdown = responses
    assert manifest["ok"] is True
    assert manifest["name"] == "memos"
    assert manifest["build"] == "embedding"
    notes = json.loads(manifest["notes"])
    assert notes["dims"] == 4 and notes["model"] == "embedding-3"
    assert notes["extraction"].startswith("none")
    assert ingest["ok"] is True and ingest["turns"] == 3 and ingest["sessions"] == 2
    assert search["ok"] is True
    assert 0 < len(search["hits"]) <= 2
    assert all("text" in hit and "score" not in hit for hit in search["hits"])
    assert any(hit.get("at") == 1685000000000 for hit in search["hits"])
    assert reset == {"ok": True}
    assert after_reset["ok"] is True and after_reset["hits"] == []
    assert shutdown["ok"] is True
    assert server.requests, "the vendor's embedder never reached the endpoint"


def test_the_artifact_uploads_the_memos_manifest() -> None:
    """Run 51258688932 passed its smoke step and the manifest printed into read.txt, but the uploaded artifact
    omitted `memos-manifest.json`: the upload path list names mastra/memcog/langmem manifests and was not given
    the new arm's, so a reader who downloads the artifact cannot check the manifest's own bytes."""
    workflow = (REPO / ".github" / "workflows" / "competitor-retrieval.yml").read_text(encoding="utf-8")
    assert "mastra-manifest.json" in workflow
    upload = workflow.split("uses: actions/upload-artifact@v4", 1)[1]
    assert "memos-manifest.json" in upload, "the MemOS manifest is not in the artifact upload path list"
