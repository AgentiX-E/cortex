#!/usr/bin/env python3
"""The LLMs4OL harness retrieves few-shot demonstrations from the training split.

The champion Task B solution prepends the two nearest training passages (cosine over an
embedding of the context) as format demonstrations. These tests drive the real CLI against a
loopback stub for both DeepSeek and the embedding provider: they pin the request the model
receives (the retrieved examples appear once, in rank order, before the current case), that a
case whose id also exists in the training split never demonstrates itself, that `--examples-k 0`
keeps the prompt example-free while still recording the retrieval block, that the offline hash
fallback is reported as hash rather than as a remote model, and that the new flags are validated
before any call is made.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "llms4ol-bench.mjs"


class StubServer(BaseHTTPRequestHandler):
    chat_requests: list[dict] = []
    embedding_requests: list[dict] = []
    answer = '[["new peso", "instance-of", "currency"]]'

    def log_message(self, format: str, *args: object) -> None:
        return

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode())
        if self.path.endswith("/embeddings"):
            StubServer.embedding_requests.append(body)
            vectors = [StubServer.embedding_for(text) for text in body.get("input", [])]
            payload = {"data": [{"embedding": vector} for vector in vectors]}
        else:
            StubServer.chat_requests.append(
                {"path": self.path, "auth": self.headers.get("Authorization"), "body": body}
            )
            payload = {
                "choices": [{"message": {"content": StubServer.answer}}],
                "usage": {"prompt_tokens": 500, "completion_tokens": 20},
            }
        raw = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    @staticmethod
    def embedding_for(text: str) -> list[float]:
        lowered = text.lower()
        return [
            1.0 if "alpha" in lowered else 0.0,
            1.0 if "beta" in lowered else 0.0,
            1.0 if "gamma" in lowered else 0.0,
            0.05,
        ]


def start_server() -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), StubServer)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


def build_fixture(directory: Path) -> tuple[Path, Path]:
    dataset = directory / "dataset.json"
    dataset.write_text(
        json.dumps(
            [
                {
                    "id": "c1",
                    "context": "Alpha is a currency and gamma is too.",
                    "terms": ["alpha"],
                    "types": ["currency"],
                    "initial-primitive-ontology-triples": [["franc", "instance-of", "currency"]],
                    "extended-primitive-ontology-triples": [
                        ["alpha", "instance-of", "currency"]
                    ],
                }
            ]
        ),
        encoding="utf-8",
    )
    train = directory / "train.json"
    train.write_text(
        json.dumps(
            [
                {
                    "id": "t-beta",
                    "context": "Beta is a currency.",
                    "terms": ["beta"],
                    "types": ["currency"],
                    "initial-primitive-ontology-triples": [["franc", "instance-of", "currency"]],
                    "extended-primitive-ontology-triples": [
                        ["beta", "instance-of", "currency"]
                    ],
                },
                {
                    "id": "t-alpha",
                    "context": "Alpha is a currency.",
                    "terms": ["alpha"],
                    "types": ["currency"],
                    "initial-primitive-ontology-triples": [["franc", "instance-of", "currency"]],
                    "extended-primitive-ontology-triples": [
                        ["alpha", "instance-of", "currency"]
                    ],
                },
            ]
        ),
        encoding="utf-8",
    )
    return dataset, train


def run_cli(
    directory: Path,
    dataset: Path,
    base_url: str | None,
    *extra: str,
    with_embedding_key: bool = True,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    if base_url is not None:
        env["DEEPSEEK_BASE_URL"] = f"{base_url}/v1"
        env["DEEPSEEK_API_KEY"] = "test-key"
    if with_embedding_key and base_url is not None:
        env["ZHIPU_API_KEY"] = "test-key"
        env["ZHIPU_BASE_URL"] = base_url
        env["EMBEDDING_DIMENSIONS"] = "4"
    else:
        env.pop("ZHIPU_API_KEY", None)
        env.pop("EMBEDDING_API_KEY", None)
    return subprocess.run(
        [
            "node",
            str(CLI),
            "--task",
            "b",
            "--input",
            str(dataset),
            "--limit",
            "0",
            "--budget-cny",
            "1",
            "--out",
            str(directory / "report.json"),
            *extra,
        ],
        capture_output=True,
        text=True,
        cwd=REPO,
        env=env,
        check=False,
    )


def test_retrieved_examples_are_prepended_in_rank_order_and_recorded() -> None:
    StubServer.chat_requests = []
    StubServer.embedding_requests = []
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, train = build_fixture(directory)
            proc = run_cli(
                directory,
                dataset,
                base_url,
                "--examples-from",
                str(train),
                "--examples-k",
                "1",
            )
            assert proc.returncode == 0, proc.stderr + proc.stdout
            report = json.loads((directory / "report.json").read_text(encoding="utf-8"))
            retrieval = report["meta"]["retrieval"]
            assert retrieval["trainFile"] == "train.json"
            assert retrieval["trainCases"] == 2
            assert retrieval["k"] == 1
            assert retrieval["exampleContextChars"] == 1500
            assert len(retrieval["trainSha256"]) == 64
            assert retrieval["embedding"]["provider"] == "openai-compatible"
            assert retrieval["embedding"]["model"] == "embedding-3"
            assert retrieval["embedding"]["dimensions"] == 4
            assert retrieval["embedding"]["texts"] == 3
            assert retrieval["embedding"]["liveTexts"] == 3
            assert retrieval["embedding"]["cachedTexts"] == 0
            assert retrieval["embedding"]["requests"] == 1
            assert retrieval["embedding"]["tokensEstimate"] > 0
            assert retrieval["embedding"]["estimatedCostCny"] > 0
            assert retrieval["embedding"]["pricing"]["cnyPerMillionTokens"] == 0.5
            assert len(StubServer.embedding_requests) == 1
            assert StubServer.embedding_requests[0]["model"] == "embedding-3"
            assert StubServer.embedding_requests[0]["dimensions"] == 4
            assert StubServer.embedding_requests[0]["input"] == [
                "Alpha is a currency.",
                "Beta is a currency.",
                "Alpha is a currency and gamma is too.",
            ]
            assert len(StubServer.chat_requests) == 1
            content = StubServer.chat_requests[0]["body"]["messages"][0]["content"]
            assert "Examples (retrieved from the training split" in content
            assert content.count("Example 1:") == 1
            assert "Example 2:" not in content
            # The query mentions "alpha", so t-alpha outranks t-beta.
            assert content.index("Alpha is a currency.") < content.index(
                "Alpha is a currency and gamma is too."
            )
            assert 'Extension triples: [["alpha","instance-of","currency"]]' in content
            assert "Now solve the following case." in content
            assert "Beta is a currency." not in content
    finally:
        server.shutdown()


def test_a_case_never_retrieves_its_own_training_record() -> None:
    StubServer.chat_requests = []
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, train = build_fixture(directory)
            entries = json.loads(train.read_text(encoding="utf-8"))
            # Same id and text as the query case: cosine is 1.0, yet it must be excluded so the
            # demonstration is never the case's own gold answer.
            entries.append(
                {
                    "id": "c1",
                    "context": "Alpha is a currency and gamma is too.",
                    "terms": ["alpha"],
                    "types": ["currency"],
                    "initial-primitive-ontology-triples": [["franc", "instance-of", "currency"]],
                    "extended-primitive-ontology-triples": [
                        ["self-leak-marker", "instance-of", "currency"]
                    ],
                }
            )
            train.write_text(json.dumps(entries), encoding="utf-8")
            proc = run_cli(
                directory,
                dataset,
                base_url,
                "--examples-from",
                str(train),
                "--examples-k",
                "1",
            )
            assert proc.returncode == 0, proc.stderr + proc.stdout
            content = StubServer.chat_requests[0]["body"]["messages"][0]["content"]
            assert "self-leak-marker" not in content
            assert 'Extension triples: [["alpha","instance-of","currency"]]' in content
    finally:
        server.shutdown()


def test_zero_examples_keeps_the_prompt_plain_while_recording_retrieval() -> None:
    StubServer.chat_requests = []
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, train = build_fixture(directory)
            proc = run_cli(
                directory,
                dataset,
                base_url,
                "--examples-from",
                str(train),
                "--examples-k",
                "0",
            )
            assert proc.returncode == 0, proc.stderr + proc.stdout
            report = json.loads((directory / "report.json").read_text(encoding="utf-8"))
            assert report["meta"]["retrieval"]["k"] == 0
            content = StubServer.chat_requests[0]["body"]["messages"][0]["content"]
            assert "Examples (retrieved from the training split" not in content
            assert "\nPassage:\nAlpha is a currency and gamma is too." in content
    finally:
        server.shutdown()


def test_hash_fallback_is_reported_as_hash_with_zero_cost() -> None:
    StubServer.chat_requests = []
    StubServer.embedding_requests = []
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, train = build_fixture(directory)
            proc = run_cli(
                directory,
                dataset,
                base_url,
                "--examples-from",
                str(train),
                "--examples-k",
                "1",
                with_embedding_key=False,
            )
            assert proc.returncode == 0, proc.stderr + proc.stdout
            report = json.loads((directory / "report.json").read_text(encoding="utf-8"))
            embedding = report["meta"]["retrieval"]["embedding"]
            assert embedding["provider"] == "hash"
            assert embedding["model"] is None
            assert embedding["baseUrl"] is None
            assert embedding["dimensions"] == 256
            assert embedding["pricing"] is None
            assert embedding["tokensEstimate"] == 0
            assert embedding["estimatedCostCny"] == 0
            assert len(StubServer.embedding_requests) == 0
            content = StubServer.chat_requests[0]["body"]["messages"][0]["content"]
            assert "Examples (retrieved from the training split" in content
    finally:
        server.shutdown()


def test_without_examples_the_prompt_and_meta_match_the_baseline() -> None:
    StubServer.chat_requests = []
    server, base_url = start_server()
    try:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            dataset, _ = build_fixture(directory)
            proc = run_cli(directory, dataset, base_url)
            assert proc.returncode == 0, proc.stderr + proc.stdout
            report = json.loads((directory / "report.json").read_text(encoding="utf-8"))
            assert report["meta"]["retrieval"] is None
            content = StubServer.chat_requests[0]["body"]["messages"][0]["content"]
            assert "Examples (retrieved from the training split" not in content
            assert "\nPassage:\nAlpha is a currency and gamma is too." in content
    finally:
        server.shutdown()


def test_few_shot_flags_are_validated_before_any_call() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, train = build_fixture(directory)
        missing_from = run_cli(directory, dataset, None, "--examples-k", "1")
        assert missing_from.returncode != 0
        assert "--examples-k and --example-context-chars require --examples-from" in (
            missing_from.stderr + missing_from.stdout
        )
        missing_context = run_cli(directory, dataset, None, "--example-context-chars", "500")
        assert missing_context.returncode != 0
        assert "--examples-from" in (missing_context.stderr + missing_context.stdout)
        fractional = run_cli(
            directory,
            dataset,
            None,
            "--examples-from",
            str(train),
            "--examples-k",
            "1.5",
        )
        assert fractional.returncode != 0
        assert "--examples-k must be an integer" in (fractional.stderr + fractional.stdout)
        predictions = directory / "predictions.json"
        predictions.write_text("{}", encoding="utf-8")
        with_predictions = run_cli(
            directory,
            dataset,
            None,
            "--examples-from",
            str(train),
            "--predictions",
            str(predictions),
        )
        assert with_predictions.returncode != 0
        assert "--examples-from applies to the main prediction pass only" in (
            with_predictions.stderr + with_predictions.stdout
        )
