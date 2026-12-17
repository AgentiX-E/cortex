#!/usr/bin/env python3
"""The competitor driver keeps the pinned pipeline and honours the worst-case budget guard.

The real competitor modules and the real MiniLM retriever are exercised on a GitHub Runner; this
file pins the seam the workflow depends on: deterministic `id` ordering and `--limit`, the budget
check happening before a request is sent, the exact request payload DeepSeek receives, the
predictions map keyed by case id, and the ledger meta the workflow reads to decide whether a
partial run may be scored on both sides.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "llms4ol-competitor.py"


def write_module(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")


def build_fixture(directory: Path) -> tuple[Path, Path, Path, Path]:
    competitor = directory / "competitor"
    competitor.mkdir()
    write_module(
        competitor / "START_HERE.py",
        "import json\n"
        "def parse_triples(raw):\n"
        "    return [list(t) for t in json.loads(raw)]\n"
        "def constrain_b(triples, sample):\n"
        "    return [list(t) for t in triples]\n",
    )
    write_module(
        competitor / "task_b_reuse.py",
        "MAX_NEW_TOKENS = 200\n"
        "def build_prompt_b(sample, examples):\n"
        "    return [{'role': 'user', 'content': f\"{sample['id']}:{len(examples)}\"}]\n"
        "def pattern_type_terms(sample):\n"
        "    return []\n",
    )
    stub = directory / "stubs"
    stub.mkdir()
    write_module(
        stub / "sentence_transformers.py",
        "class SentenceTransformer:\n"
        "    def __init__(self, name, device=None):\n"
        "        self.name = name\n"
        "        self.device = device\n"
        "    def encode(self, texts, **kwargs):\n"
        "        return [[float(len(text) % 7), 1.0] for text in texts]\n",
    )
    dataset = directory / "test.json"
    dataset.write_text(
        json.dumps(
            [
                {"id": "z9", "context": "first", "terms": [], "types": []},
                {"id": "a1", "context": "second", "terms": ["bronze"], "types": ["metal"]},
            ]
        ),
        encoding="utf-8",
    )
    train = directory / "train.json"
    train.write_text(
        json.dumps(
            [
                {"id": "t1", "context": "alpha", "extended-primitive-ontology-triples": []},
                {"id": "t2", "context": "beta", "extended-primitive-ontology-triples": []},
            ]
        ),
        encoding="utf-8",
    )
    return dataset, train, competitor, stub


class StubDeepSeek(BaseHTTPRequestHandler):
    requests: list[dict] = []
    answer = '[["bronze", "is-a", "metal"]]'

    def log_message(self, format: str, *args: object) -> None:
        return

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode())
        StubDeepSeek.requests.append(
            {"path": self.path, "auth": self.headers.get("Authorization"), "body": body}
        )
        payload = {
            "choices": [{"message": {"content": StubDeepSeek.answer}}],
            "usage": {"prompt_tokens": 300, "completion_tokens": 40},
        }
        raw = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def start_server() -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), StubDeepSeek)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


def run_driver(
    directory: Path,
    dataset: Path,
    train: Path,
    competitor: Path,
    stub: Path,
    base_url: str,
    *extra: str,
    with_key: bool = True,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(stub)
    env["DEEPSEEK_BASE_URL"] = base_url
    if with_key:
        env["DEEPSEEK_API_KEY"] = "test-key"
    else:
        env.pop("DEEPSEEK_API_KEY", None)
    return subprocess.run(
        [
            sys.executable,
            str(CLI),
            "--input",
            str(dataset),
            "--train",
            str(train),
            "--competitor-dir",
            str(competitor),
            "--out",
            str(directory / "predictions.json"),
            "--meta-out",
            str(directory / "meta.json"),
            *extra,
        ],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )


def test_driver_orders_by_id_sends_the_contract_and_records_the_ledger() -> None:
    StubDeepSeek.requests = []
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, train, competitor, stub = build_fixture(directory)
            proc = run_driver(
                directory,
                dataset,
                train,
                competitor,
                stub,
                base_url,
                "--model",
                "deepseek-chat",
                "--limit",
                "1",
                "--budget-cny",
                "1",
            )
            assert proc.returncode == 0, proc.stderr
            predictions = json.loads((directory / "predictions.json").read_text())
            meta = json.loads((directory / "meta.json").read_text())
            # Sorted by id, --limit 1 keeps `a1`, not the first entry in the file.
            assert list(predictions) == ["a1"]
            assert predictions["a1"] == [["bronze", "is-a", "metal"]]
            assert meta["complete"] is True
            assert meta["requested"] == 1 and meta["attempted"] == 1
            assert meta["spent"]["promptTokens"] == 300
            assert meta["spent"]["completionTokens"] == 40
            assert meta["spent"]["cny"] == 0.00092
            assert meta["examplesPerCase"] == 2
            assert len(StubDeepSeek.requests) == 1
            request = StubDeepSeek.requests[0]
            assert request["path"] == "/chat/completions"
            assert request["auth"] == "Bearer test-key"
            assert request["body"]["model"] == "deepseek-chat"
            assert request["body"]["max_tokens"] == 200
            assert request["body"]["temperature"] == 0
            assert request["body"]["messages"][0]["content"] == "a1:2"
    finally:
        server.shutdown()


def test_budget_ceiling_stops_before_the_first_request() -> None:
    StubDeepSeek.requests = []
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, train, competitor, stub = build_fixture(directory)
            proc = run_driver(
                directory,
                dataset,
                train,
                competitor,
                stub,
                base_url,
                "--limit",
                "0",
                "--budget-cny",
                "0.000001",
            )
            assert proc.returncode == 0, proc.stderr
            predictions = json.loads((directory / "predictions.json").read_text())
            meta = json.loads((directory / "meta.json").read_text())
            assert predictions == {}
            assert meta["attempted"] == 0
            assert meta["budgetStopped"] == 2
            assert meta["complete"] is False
            assert StubDeepSeek.requests == []
    finally:
        server.shutdown()


def test_missing_key_is_refused_before_any_sentence_is_retrieved() -> None:
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, train, competitor, stub = build_fixture(directory)
            proc = run_driver(
                directory, dataset, train, competitor, stub, base_url, with_key=False
            )
            assert proc.returncode != 0
            assert "DEEPSEEK_API_KEY is required" in (proc.stderr + proc.stdout)
    finally:
        server.shutdown()

def test_task_a_mirrors_the_flagship_v2_pipeline_and_dedupes_in_order() -> None:
    StubDeepSeek.requests = []
    StubDeepSeek.answer = '[["bronze", "is-a", "metal"], ["bronze", "is-a", "metal"], ["zinc", "is-a", "metal"]]'
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, train, competitor, stub = build_fixture(directory)
            write_module(
                competitor / "task_a_flagship_v2.py",
                "MAX_NEW_TOKENS = 900\n"
                "TOP_K_EXAMPLES = 5\n"
                "import json\n"
                "def parse_triples(raw):\n"
                "    return [list(t) for t in json.loads(raw)]\n"
                "def build_prompt_improved(context, examples):\n"
                "    return [{'role': 'user', 'content': f\"{context}:{len(examples)}\"}]\n",
            )
            proc = run_driver(
                directory,
                dataset,
                train,
                competitor,
                stub,
                base_url,
                "--task",
                "a",
                "--model",
                "deepseek-chat",
                "--limit",
                "1",
                "--budget-cny",
                "1",
            )
            assert proc.returncode == 0, proc.stderr
            predictions = json.loads((directory / "predictions.json").read_text())
            meta = json.loads((directory / "meta.json").read_text())
            assert predictions["a1"] == [["bronze", "is-a", "metal"], ["zinc", "is-a", "metal"]]
            assert meta["task"] == "A"
            assert meta["maxTokens"] == 900
            assert meta["examplesPerCase"] == 5
            assert len(StubDeepSeek.requests) == 1
            request = StubDeepSeek.requests[0]
            assert request["body"]["max_tokens"] == 900
            assert request["body"]["messages"][0]["content"] == "second:2"
    finally:
        StubDeepSeek.answer = '[["bronze", "is-a", "metal"]]'
        server.shutdown()
