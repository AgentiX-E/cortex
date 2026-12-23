"""The LangMem driver against a stub embedding endpoint and, where installed, the real packages.

## Why a stub endpoint and not a vendor key

The three facts this driver is responsible for are its own: that the embedding request carries the width the index
was built for, that ingest batches instead of paying one round trip per turn, and that a search returns the
tool's own hits with the protocol's ceiling respected. None of those needs Zhipu, a corpus or a model call, so the
tests run against a local endpoint whose vectors are computed from the text.

The end-to-end tests import `langmem` and `langgraph`, which are installed by the competitor workflow and not by
the unit-test toolchain. Where they are absent the tests skip and the workflow's manifest smoke covers the
installed tree -- the same arrangement `test_memcog_driver.py` and the Mastra tests use.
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
DRIVER = REPO / "tools" / "competitor-sut" / "langmem_driver.py"


def load_driver():
    spec = importlib.util.spec_from_file_location("langmem_driver_under_test", DRIVER)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


driver = load_driver()


def have_stack() -> bool:
    for name in ("langmem", "langgraph"):
        try:
            importlib.import_module(name)
        except Exception:
            return False
    return True


needs_stack = pytest.mark.skipif(
    not have_stack(), reason="langmem/langgraph are installed by the competitor workflow, not the unit toolchain"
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
        # A vendor that answers its own default width regardless of the `dimensions` field is the failure
        # `EmbeddingClient` exists to refuse; the flag lets the test model it without a second handler.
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
        "LANGMEM_EMBEDDER": "openai",
        "LANGMEM_EMBEDDER_BASE_URL": base_url,
        "LANGMEM_EMBEDDING_DIMS": "4",
        "LANGMEM_EMBEDDER_MODEL": "embedding-3",
        "LANGMEM_EMBED_BATCH": "32",
    }
    env.update(extra)
    return env


# ---- the pure layer, which needs neither package ----------------------------------------------------------------


def test_the_workflow_installs_the_undeclared_orjson_langmem_imports() -> None:
    """Run 51234442667 passed pip and failed on `import langmem`: its `utils.py` imports orjson, and the wheel's
    METADATA declares no such requirement. The install line has to pin it next to the package, or the import
    check after it means different things on a clean runner and on a machine where something else brought it in.
    """
    workflow = (REPO / ".github" / "workflows" / "competitor-retrieval.yml").read_text(encoding="utf-8")
    install = [line for line in workflow.splitlines() if 'pip install "langmem==' in line]
    assert len(install) == 1
    assert "orjson" in install[0]
    assert "langmem==0.0.30" in install[0]


def test_normalise_hits_keeps_text_score_and_instant_from_the_tools_json() -> None:
    payload = json.dumps(
        [
            {
                "namespace": ["longmemeval"],
                "key": "s1#0",
                "value": {"content": "I graduated with Business Administration", "at": 1685000000000},
                "score": 0.91,
            },
            {"key": "s1#1", "value": {"content": "The cat sat on the mat"}},
        ]
    )
    hits = driver.normalise_hits(payload)
    assert hits == [
        {"text": "I graduated with Business Administration", "score": 0.91, "at": 1685000000000},
        {"text": "The cat sat on the mat"},
    ]


def test_normalise_hits_drops_entries_that_never_became_hits() -> None:
    payload = [
        "not a dict",
        {"key": "x", "value": "not a mapping"},
        {"key": "y", "value": {"content": ""}},
        {"key": "z", "value": {"content": "real"}},
    ]
    assert driver.normalise_hits(payload) == [{"text": "real"}]


def test_a_search_payload_that_is_not_a_list_is_a_refusal_not_an_empty_answer() -> None:
    with pytest.raises(ValueError, match="not a list"):
        driver.normalise_hits({"hits": []})
    with pytest.raises(json.JSONDecodeError):
        driver.normalise_hits("not json")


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
    # An endpoint that ignores `dimensions` and answers at its own width is the failure this client refuses:
    # the vector would enter an index built for a different width and the store would report a failed put
    # instead of a width mismatch.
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


def test_the_batched_prefill_turns_one_put_per_turn_into_one_request_per_batch(stub) -> None:
    server, base_url = stub
    client = driver.EmbeddingClient(base_url, "key", "embedding-3", 4)
    embedder = driver.BatchEmbedder(client, batch=2)
    texts = ["one", "two", "three", "two"]
    embedder.prefetch(texts)
    # Three distinct texts at a batch of two is two requests, not four.
    assert len(server.requests) == 2
    assert [request["input"] for request in server.requests] == [["one", "two"], ["three"]]
    assert embedder.batched == 3
    # The callable is a memo lookup afterwards, so no further request is made.
    assert embedder(["one", "two", "three"]) == [embedder.memo[text] for text in texts[:3]]
    assert len(server.requests) == 2
    assert embedder.single == 0


def test_a_callable_miss_embeds_once_and_is_remembered(stub) -> None:
    server, base_url = stub
    client = driver.EmbeddingClient(base_url, "key", "embedding-3", 4)
    embedder = driver.BatchEmbedder(client, batch=32)
    assert embedder(["late"]) == [embedder.memo["late"]]
    assert embedder(["late"]) == [embedder.memo["late"]]
    assert len(server.requests) == 1
    assert embedder.single == 1


def test_the_embedder_reads_the_names_the_workflow_sets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LANGMEM_EMBEDDER", raising=False)
    monkeypatch.delenv("LANGMEM_EMBEDDING_DIMS", raising=False)
    monkeypatch.delenv("LANGMEM_EMBEDDER_MODEL", raising=False)
    monkeypatch.delenv("LANGMEM_EMBEDDER_BASE_URL", raising=False)
    monkeypatch.setenv("ZHIPU_EMBED_DIMENSIONS", "1024")
    monkeypatch.setenv("ZHIPU_EMBED_MODEL", "embedding-3")
    monkeypatch.setenv("ZHIPU_API_KEY", "key")
    monkeypatch.setenv("LANGMEM_EMBEDDER", "openai")
    notes, client, _embedder = driver.build_embedder()
    assert notes["dims"] == 1024 and notes["model"] == "embedding-3"
    assert client.dimensions == 1024
    assert notes["base_url"] == "https://open.bigmodel.cn/api/paas/v4"


def test_a_mode_that_is_neither_the_cache_nor_the_control_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LANGMEM_EMBEDDER", "deterministic")
    with pytest.raises(ValueError, match="openai-cached"):
        driver.build_embedder()


# ---- the protocol over a real subprocess ---------------------------------------------------------------------


@needs_stack
def test_the_manifest_is_the_first_answer_and_declares_an_embedding_build(stub) -> None:
    _, base_url = stub
    answers = run_driver([{"op": "manifest"}, {"op": "shutdown"}], base_env(base_url))
    manifest = answers[0]
    assert manifest["ok"] is True
    assert manifest["name"] == "langmem"
    assert manifest["build"] == "embedding"
    assert manifest["version"] == driver.VERSION
    notes = json.loads(manifest["notes"])
    assert notes["dims"] == 4 and notes["model"] == "embedding-3"
    assert notes["extraction"].startswith("none")
    assert manifest.get("answers") is not True


@needs_stack
def test_ingest_stores_one_item_per_turn_and_reports_what_it_could_not_take(stub) -> None:
    _, base_url = stub
    sessions = [
        {"id": "s1", "at": 1685000000000, "turns": [{"role": "user", "content": "alpha"}, {"role": "user", "content": "beta"}]},
        {"id": "s2", "turns": [{"role": "user", "content": "gamma"}]},
        {"id": "s3", "turns": []},
    ]
    answers = run_driver(
        [{"op": "ingest", "sessions": sessions}, {"op": "shutdown"}],
        base_env(base_url),
    )
    stored = answers[0]
    assert stored["ok"] is True
    assert stored["sessions"] == 2 and stored["turns"] == 3
    assert any("had no turns" in note for note in stored["skipped"])


@needs_stack
def test_search_returns_the_stores_hits_in_score_order_and_reset_clears_them(stub) -> None:
    _, base_url = stub
    sessions = [
        {
            "id": "s1",
            "at": 1685000000000,
            "turns": [
                {"role": "user", "content": "I graduated with Business Administration"},
                {"role": "user", "content": "The cat sat on the mat"},
            ],
        }
    ]
    answers = run_driver(
        [
            {"op": "ingest", "sessions": sessions},
            {"op": "search", "query": "What degree did I graduate with?", "limit": 2},
            {"op": "search", "query": "What degree did I graduate with?", "limit": 1},
            {"op": "reset"},
            {"op": "search", "query": "What degree did I graduate with?", "limit": 2},
            {"op": "shutdown"},
        ],
        base_env(base_url),
    )
    ingest = answers[0]
    assert ingest["turns"] == 2
    hits = answers[1]["hits"]
    assert [hit["text"] for hit in hits] == [
        "I graduated with Business Administration",
        "The cat sat on the mat",
    ]
    assert hits[0]["score"] > hits[1]["score"]
    assert hits[0]["at"] == 1685000000000
    assert len(answers[2]["hits"]) == 1
    assert answers[4]["hits"] == []


@needs_stack
def test_the_cached_embedder_returns_the_same_vectors_and_serves_the_second_ingest(stub, tmp_path: Path) -> None:
    server, base_url = stub
    cache_path = str(tmp_path / "langmem-embed.sqlite")
    session = {"id": "s1", "turns": [{"role": "user", "content": "alpha beta"}]}
    answers = run_driver(
        [
            {"op": "ingest", "sessions": [session]},
            {"op": "reset"},
            {"op": "ingest", "sessions": [session]},
            {"op": "search", "query": "alpha", "limit": 1},
            {"op": "shutdown"},
        ],
        base_env(base_url, LANGMEM_EMBEDDER="openai-cached", LANGMEM_EMBED_CACHE_PATH=cache_path),
    )
    assert answers[0]["turns"] == 1 and answers[2]["turns"] == 1
    # One upstream call for "alpha beta" (ingest), one for "alpha" (query); the second ingest is all cache.
    texts = [request["input"] for request in server.requests]
    assert ["alpha beta"] in texts and ["alpha"] in texts
    assert sum(len(entry) for entry in texts) == 2
    assert answers[3]["hits"][0]["text"] == "alpha beta"
    stats = answers[4]["embedCache"]
    assert stats["cacheHits"] == 1 and stats["embedderCalls"] == 2


@needs_stack
def test_a_store_that_took_nothing_is_a_refusal_rather_than_a_zero(stub, monkeypatch: pytest.MonkeyPatch) -> None:
    _, base_url = stub
    for key, value in base_env(base_url).items():
        monkeypatch.setenv(key, value)
    instance = driver.Driver()

    class Refuses:
        def put(self, *_args, **_kwargs):
            raise RuntimeError("index rejected every vector")

    instance.store = Refuses()
    answer = instance.ingest([{"id": "s1", "turns": [{"role": "user", "content": "alpha"}]}])
    assert answer["ok"] is False
    assert "every one of 1 turn(s) was refused" in answer["error"]
    assert answer["sessions"] == 0 and answer["turns"] == 0


@needs_stack
def test_a_search_before_any_ingest_answers_an_empty_list(stub) -> None:
    _, base_url = stub
    answers = run_driver([{"op": "search", "query": "anything", "limit": 3}, {"op": "shutdown"}], base_env(base_url))
    assert answers[0] == {"ok": True, "hits": []}


@needs_stack
def test_a_zero_limit_is_a_refusal_and_an_unknown_operation_is_named(stub) -> None:
    _, base_url = stub
    answers = run_driver(
        [
            {"op": "search", "query": "anything", "limit": 0},
            {"op": "teleport"},
            {"op": "shutdown"},
        ],
        base_env(base_url),
    )
    assert answers[0]["ok"] is False and "positive limit" in answers[0]["error"]
    assert answers[1]["ok"] is False and "teleport" in answers[1]["error"]
