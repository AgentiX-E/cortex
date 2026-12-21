#!/usr/bin/env python3
"""The DISO completion arm: candidate inventory, closed-choice parsing and the merge into scoring.

The fixture is two tiny ontologies with one ambiguity and one token-order pair, so every count is
worked through by hand. The model is a local HTTP stub, matching the other harness CLI tests.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Iterator

REPO = Path(__file__).resolve().parents[2]
GLOBAL_CLI = REPO / "tools" / "diso-global.mjs"
COMPLETE_CLI = REPO / "tools" / "diso-complete.mjs"

SOURCE = "http://s.example/onto#"
TARGET = "http://t.example/onto#"


class _StubHandler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        self.server.recorded.append(body)
        reply = self.server.replies[min(len(self.server.recorded) - 1, len(self.server.replies) - 1)]
        payload = json.dumps(
            {
                "choices": [{"message": {"content": reply}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 120, "completion_tokens": 30, "total_tokens": 150},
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
def stub(replies: list[str]) -> Iterator[tuple[str, list[dict]]]:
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


def fixture() -> dict:
    return {
        "ontologies": {
            "s": {
                "document": {
                    "id": "http://s.example/onto",
                    "classes": [
                        {"id": f"{SOURCE}Alpha", "label": "Alpha", "note": "Alpha source."},
                        {"id": f"{SOURCE}Shared", "label": "Shared"},
                        {"id": f"{SOURCE}Depot", "label": "Depot, ammunition"},
                    ],
                    "properties": [],
                },
                "classes": [f"{SOURCE}Alpha", f"{SOURCE}Shared", f"{SOURCE}Depot"],
                "properties": [],
                "disjointness": [],
                "individuals": [],
            },
            "t": {
                "document": {
                    "id": "http://t.example/onto",
                    "classes": [
                        {
                            "id": f"{TARGET}AlphaA",
                            "label": "Alpha",
                            "subClassOf": [f"{TARGET}RootA"],
                            "note": "Alpha target A.",
                        },
                        {
                            "id": f"{TARGET}AlphaB",
                            "label": "Alpha",
                            "subClassOf": [f"{TARGET}RootB"],
                            "note": "Alpha target B.",
                        },
                        {"id": f"{TARGET}Shared", "label": "Shared"},
                        {"id": f"{TARGET}AmmoDepot", "label": "Ammunition Depot"},
                    ],
                    "properties": [],
                },
                "classes": [
                    f"{TARGET}AlphaA",
                    f"{TARGET}AlphaB",
                    f"{TARGET}Shared",
                    f"{TARGET}AmmoDepot",
                ],
                "properties": [],
                "disjointness": [],
                "individuals": [],
            },
        },
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
                    {"source": f"{SOURCE}Shared", "target": f"{TARGET}Shared"},
                    {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
                    {"source": f"{SOURCE}Shared", "target": f"{TARGET}Shared"},
                    {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
                ],
            }
        ],
    }


def write_fixture(tmp_path: Path) -> Path:
    path = tmp_path / "cases.json"
    path.write_text(json.dumps(fixture()), encoding="utf-8")
    return path


def run_cli(cli: Path, *args: str, env: dict | None = None) -> subprocess.CompletedProcess[str]:
    merged = dict(os.environ)
    merged.pop("DEEPSEEK_API_KEY", None)
    merged.pop("DEEPSEEK_BASE_URL", None)
    if env:
        merged.update(env)
    return subprocess.run(
        ["node", str(cli), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        env=merged,
        check=False,
    )


def test_global_help_lists_completions() -> None:
    result = run_cli(GLOBAL_CLI, "--help")
    assert result.returncode == 0
    assert "--completions" in result.stderr


def test_global_merges_completions_without_overwriting_lexical_pairs(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    completions_path = tmp_path / "completions.json"
    completions_path.write_text(
        json.dumps(
            {
                "tool": "tools/diso-complete.mjs",
                "completions": {
                    "s-t": [
                        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
                        {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
                        {"source": f"{SOURCE}Shared", "target": f"{TARGET}Shared"},
                    ]
                },
            }
        ),
        encoding="utf-8",
    )
    out_path = tmp_path / "report.json"
    rdf_dir = tmp_path / "rdf"
    result = run_cli(
        GLOBAL_CLI,
        "--input",
        str(input_path),
        "--out",
        str(out_path),
        "--emit-rdf",
        str(rdf_dir),
        "--completions",
        str(completions_path),
    )
    assert result.returncode == 0, result.stderr
    assert "arm=lexical+completion added=2 dropped=1" in result.stdout
    # The many-to-many same-name extension (`7fa04bbc`) lets one matched source claim every unclaimed
    # same-named target: the lexical pair Alpha->AlphaA stands, the completion Alpha->AlphaB is dropped
    # because its source is claimed, and the extension then adds Alpha->AlphaB as a second target of the
    # same source. The reference aligns Alpha to AlphaB alone, so the extra AlphaA is a judged false
    # positive: three true pairs out of four predictions, recall one.
    assert "s-t: rplus(P=0.7500 R=1.0000 F1=0.8571 tp=3/4/3)" in result.stdout
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    assert payload["meta"]["arm"] == "lexical+completion"
    assert payload["meta"]["completions"] == {"added": 2, "dropped": 1}
    assert payload["meta"]["sameNameExtensions"] == 1
    cells = [element for element in rdf_dir.joinpath("s-t.rdf").read_text().split("<Cell>")[1:]]
    assert len(cells) == 4


def test_global_refuses_malformed_completion_payloads(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    for payload, message in [
        ({"tool": "x"}, "has no completions map"),
        ({"completions": {"s-t": {}}}, "is not a list"),
        ({"completions": {"s-t": [{"source": 7}]}}, "needs string source and target"),
    ]:
        completions_path = tmp_path / "bad.json"
        completions_path.write_text(json.dumps(payload), encoding="utf-8")
        result = run_cli(GLOBAL_CLI, "--input", str(input_path), "--completions", str(completions_path))
        assert result.returncode == 1
        assert message in result.stderr


def test_complete_items_only_is_deterministic_and_needs_no_key(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    items_path = tmp_path / "items.json"
    result = run_cli(
        COMPLETE_CLI,
        "--input",
        str(input_path),
        "--items-only",
        "--items-out",
        str(items_path),
    )
    assert result.returncode == 0, result.stderr
    assert "diso completion items: cases=1 items=2 batches=1 batchSize=12" in result.stdout
    payload = json.loads(items_path.read_text(encoding="utf-8"))
    items = payload["items"]["s-t"]
    assert [one["source"] for one in items] == [f"{SOURCE}Alpha", f"{SOURCE}Depot"]
    assert [one["rule"] for one in items] == ["ambiguous-label", "token-overlap"]
    assert [one["candidates"][0]["id"] for one in items] == [
        f"{TARGET}AlphaA",
        f"{TARGET}AmmoDepot",
    ]
    first = json.loads(items_path.read_text(encoding="utf-8"))
    second = run_cli(COMPLETE_CLI, "--input", str(input_path), "--items-only", "--items-out", str(items_path))
    assert second.returncode == 0
    assert json.loads(items_path.read_text(encoding="utf-8")) == first


def test_complete_items_omit_a_class_matched_by_a_target_alt_label(tmp_path: Path) -> None:
    """The alias extension is part of the lexical base, so the model is never asked to re-decide it."""
    data = {
        "ontologies": {
            "s": {
                "document": {
                    "id": "http://s.example/onto",
                    "classes": [{"id": f"{SOURCE}Town_hall", "label": "Town hall"}],
                    "properties": [],
                },
                "classes": [f"{SOURCE}Town_hall"],
                "properties": [],
                "disjointness": [],
            },
            "t": {
                "document": {
                    "id": "http://t.example/onto",
                    "classes": [{"id": f"{TARGET}seat", "label": "Town Hall Centre"}],
                    "properties": [],
                },
                "classes": [f"{TARGET}seat"],
                "properties": [],
                "disjointness": [],
                "classAliases": {f"{TARGET}seat": ["Town hall"]},
            },
        },
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [{"source": f"{SOURCE}Town_hall", "target": f"{TARGET}seat"}],
                "rapprox": [{"source": f"{SOURCE}Town_hall", "target": f"{TARGET}seat"}],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    items_path = tmp_path / "items.json"
    result = run_cli(
        COMPLETE_CLI,
        "--input",
        str(input_path),
        "--items-only",
        "--items-out",
        str(items_path),
    )
    assert result.returncode == 0, result.stderr
    assert "diso completion items: cases=1 items=0 batches=0 batchSize=12" in result.stdout
    payload = json.loads(items_path.read_text(encoding="utf-8"))
    assert payload["items"]["s-t"] == []


def test_complete_argument_validation(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    checks = [
        (("--help",), 0, "--items-only"),
        (("--input", str(input_path)), 1, "--out is required"),
        (("--input", str(input_path), "--bogus", "1"), 1, "unknown argument --bogus"),
        (("--input", str(input_path), "--out"), 1, "--out needs a value"),
        (("--input", str(input_path), "--out", "x", "--budget-cny", "0"), 1, "positive number"),
        (("--input", str(input_path), "--out", "x", "--batch-size", "1.5"), 1, "must be an integer"),
        (("--input", str(input_path), "--out", "x", "--repeat", "1.5"), 1, "must be an integer"),
        (("--input", str(input_path), "--out", "x", "--repeat", "0"), 1, "positive number"),
        (
            ("--input", str(input_path), "--out", "x", "--answer-format", "yesno"),
            1,
            "--answer-format must be auto, choices or verdicts",
        ),
        (
            ("--input", str(input_path), "--out", "x", "--class-context", "verbose"),
            1,
            "--class-context must be none or definition",
        ),
    ]
    for args, code, text in checks:
        result = run_cli(COMPLETE_CLI, *args)
        assert result.returncode == code, (args, result.stderr)
        haystack = result.stdout + result.stderr
        assert text in haystack, (args, haystack)


def test_complete_requires_a_key_for_the_model_arm(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    result = run_cli(COMPLETE_CLI, "--input", str(input_path), "--out", str(tmp_path / "out.json"))
    assert result.returncode == 1
    assert "DEEPSEEK_API_KEY is required" in result.stderr


def run_stub(tmp_path: Path, reply: str, *extra: str) -> tuple[subprocess.CompletedProcess[str], list[dict], dict]:
    input_path = write_fixture(tmp_path)
    out_path = tmp_path / "completions.json"
    with stub([reply]) as (base_url, recorded):
        env = os.environ.copy()
        env.pop("DEEPSEEK_API_KEY", None)
        env.update({"DEEPSEEK_API_KEY": "stub-key", "DEEPSEEK_BASE_URL": base_url})
        result = subprocess.run(
            [
                "node",
                str(COMPLETE_CLI),
                "--input",
                str(input_path),
                "--out",
                str(out_path),
                "--batch-size",
                "12",
                *extra,
            ],
            capture_output=True,
            text=True,
            cwd=REPO,
            env=env,
            check=False,
        )
    payload = json.loads(out_path.read_text(encoding="utf-8")) if out_path.exists() else {}
    return result, recorded, payload


def test_complete_calls_the_model_and_maps_letters_to_candidate_ids(tmp_path: Path) -> None:
    reply = json.dumps({"matches": [{"item": 1, "choice": "b"}, {"item": 2, "choice": "a"}]})
    result, recorded, payload = run_stub(tmp_path, reply)
    assert result.returncode == 0, result.stderr
    assert len(recorded) == 1
    messages = recorded[0]["messages"]
    assert len(messages) == 1
    assert messages[0]["role"] == "user"
    assert "closed list of candidate target classes" in messages[0]["content"]
    assert "Judge every listed candidate independently" not in messages[0]["content"]
    assert "source: Alpha" in messages[0]["content"]
    assert "a) Alpha" in messages[0]["content"]
    meta = payload["meta"]
    assert meta["calls"] == 1
    assert meta["items"] == 2
    assert meta["batches"] == 1
    assert meta["answerFormat"] == "choices"
    assert meta["selections"] == 2
    assert meta["conflictsDropped"] == 0
    assert meta["complete"] is True
    assert meta["spentCny"] > 0
    assert payload["completions"]["s-t"] == [
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
        {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
    ]


def test_complete_majority_vote_keeps_the_stable_selection(tmp_path: Path) -> None:
    # DeepSeek's greedy decoding flipped 8 selections on byte-identical prompts between two runs, so
    # `--repeat 3` asks each batch three times and keeps a pair only when at least two samples
    # select it. Here item 1 flips between AlphaA and AlphaB; item 2 appears in two of three samples.
    input_path = write_fixture(tmp_path)
    out_path = tmp_path / "completions.json"
    replies = [
        json.dumps({"matches": [{"item": 1, "choice": "b"}, {"item": 2, "choice": "a"}]}),
        json.dumps({"matches": [{"item": 1, "choice": "a"}]}),
        json.dumps({"matches": [{"item": 1, "choice": "b"}, {"item": 2, "choice": "a"}]}),
    ]
    with stub(replies) as (base_url, recorded):
        env = os.environ.copy()
        env.pop("DEEPSEEK_API_KEY", None)
        env.update({"DEEPSEEK_API_KEY": "stub-key", "DEEPSEEK_BASE_URL": base_url})
        result = subprocess.run(
            [
                "node",
                str(COMPLETE_CLI),
                "--input",
                str(input_path),
                "--out",
                str(out_path),
                "--repeat",
                "3",
            ],
            capture_output=True,
            text=True,
            cwd=REPO,
            env=env,
            check=False,
        )
    assert result.returncode == 0, result.stderr
    assert len(recorded) == 3
    assert len({record["messages"][0]["content"] for record in recorded}) == 1
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    meta = payload["meta"]
    assert meta["repeat"] == 3
    assert meta["calls"] == 3
    assert meta["minorityDropped"] == 1
    assert payload["completions"]["s-t"] == [
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
        {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
    ]


def test_complete_accepts_multi_choice_and_many_to_many(tmp_path: Path) -> None:
    reply = json.dumps(
        {
            "matches": [
                {"item": 1, "choices": ["a", "b"]},
                {"item": 2, "choices": ["a"]},
            ]
        }
    )
    result, recorded, payload = run_stub(tmp_path, reply)
    assert result.returncode == 0, result.stderr
    assert "[onto#Alpha]" in recorded[0]["messages"][0]["content"]
    assert payload["meta"]["selections"] == 3
    assert payload["meta"]["conflictsDropped"] == 0
    assert payload["completions"]["s-t"] == [
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaA"},
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
        {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
    ]


def test_complete_deduplicates_a_repeated_choice_within_one_item(tmp_path: Path) -> None:
    reply = json.dumps(
        {
            "matches": [
                {"item": 1, "choices": ["b", "b", "a"]},
                {"item": 2, "choices": ["a"]},
            ]
        }
    )
    result, _, payload = run_stub(tmp_path, reply)
    assert result.returncode == 0, result.stderr
    assert payload["meta"]["selections"] == 3
    assert payload["meta"]["dropped"]["duplicateTarget"] == 1


def test_global_accepts_many_to_many_completions_and_drops_exact_repeats(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    completions_path = tmp_path / "completions.json"
    completions_path.write_text(
        json.dumps(
            {
                "completions": {
                    "s-t": [
                        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaA"},
                        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
                        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
                        {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
                    ]
                }
            }
        ),
        encoding="utf-8",
    )
    out_path = tmp_path / "report.json"
    result = run_cli(
        GLOBAL_CLI,
        "--input",
        str(input_path),
        "--out",
        str(out_path),
        "--completions",
        str(completions_path),
    )
    assert result.returncode == 0, result.stderr
    assert "added=3 dropped=1" in result.stdout
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    assert payload["meta"]["completions"] == {"added": 3, "dropped": 1}


def test_complete_counts_unparsed_not_an_object_and_missing_matches(tmp_path: Path) -> None:
    for reply, field in [
        ("not json at all", "unparsed"),
        ("[1, 2]", "notAnObject"),
        ("{}", "missingMatches"),
    ]:
        sub = tmp_path / field
        sub.mkdir()
        result, _, payload = run_stub(sub, reply)
        assert result.returncode == 0, result.stderr
        assert payload["meta"][field] == 1
        assert payload["meta"]["selections"] == 0
        assert payload["completions"]["s-t"] == []


def test_complete_stops_before_the_first_call_when_the_budget_cannot_cover_it(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    out_path = tmp_path / "completions.json"
    env = os.environ.copy()
    env.pop("DEEPSEEK_API_KEY", None)
    env.update({"DEEPSEEK_API_KEY": "stub-key", "DEEPSEEK_BASE_URL": "http://127.0.0.1:1/v1"})
    result = subprocess.run(
        [
            "node",
            str(COMPLETE_CLI),
            "--input",
            str(input_path),
            "--out",
            str(out_path),
            "--budget-cny",
            "0.0000001",
        ],
        capture_output=True,
        text=True,
        cwd=REPO,
        env=env,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    assert payload["meta"]["calls"] == 0
    assert payload["meta"]["budgetStopped"] == 1
    assert payload["meta"]["complete"] is False
    assert payload["completions"]["s-t"] == []


def test_complete_adapts_the_ceiling_and_rates_to_a_reasoning_model(tmp_path: Path) -> None:
    reply = json.dumps({"matches": [{"item": 1, "choice": "b"}, {"item": 2, "choice": None}]})
    result, recorded, payload = run_stub(tmp_path, reply, "--model", "deepseek-reasoner")
    assert result.returncode == 0, result.stderr
    meta = payload["meta"]
    assert meta["model"] == "deepseek-reasoner"
    # The negative result of run 50718731981 reverted the automatic format: auto resolves to
    # choices on every model line, and verdicts stays an explicit research switch.
    assert meta["answerFormat"] == "choices"
    content = recorded[0]["messages"][0]["content"]
    assert "Judge every listed candidate independently" not in content
    assert '"verdicts"' not in content
    assert payload["completions"]["s-t"] == [
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"}
    ]
    # The reasoning ceiling clears the 12,288-token truncation of run 50472495654 and the
    # 32,768-token truncation of run 50698033901; the V3.2 line returns up to 65,536 tokens.
    assert meta["maxCompletionTokens"] == 65536
    assert recorded[0]["max_tokens"] == 65536
    # A reasoning line is priced at the Pro ceiling (9 / 27 CNY per million tokens): 120 prompt and
    # 30 completion tokens are 0.00108 + 0.00081 = 0.00189 CNY, not the Flash 0.00048.
    assert abs(meta["spentCny"] - 0.00189) < 1e-9


def test_complete_adds_class_definitions_only_when_requested(tmp_path: Path) -> None:
    reply = json.dumps({"matches": [{"item": 1, "choices": ["b"]}]})
    result, recorded, payload = run_stub(tmp_path, reply)
    assert result.returncode == 0, result.stderr
    assert payload["meta"]["classContext"] == "none"
    assert "definition:" not in recorded[0]["messages"][0]["content"]

    result, recorded, payload = run_stub(tmp_path, reply, "--class-context", "definition")
    assert result.returncode == 0, result.stderr
    assert payload["meta"]["classContext"] == "definition"
    content = recorded[0]["messages"][0]["content"]
    assert "Alpha [onto#Alpha] (definition: Alpha source.)" in content
    assert "Alpha [onto#AlphaA] (subclass of RootA) (definition: Alpha target A.)" in content
    assert "Alpha [onto#AlphaB] (subclass of RootB) (definition: Alpha target B.)" in content


def test_complete_honours_an_explicit_answer_format(tmp_path: Path) -> None:
    reply = json.dumps({"matches": [{"item": 1, "verdicts": [True, False]}]})
    result, recorded, payload = run_stub(
        tmp_path, reply, "--answer-format", "verdicts"
    )
    assert result.returncode == 0, result.stderr
    assert payload["meta"]["answerFormat"] == "verdicts"
    assert "Judge every listed candidate independently" in recorded[0]["messages"][0]["content"]
    assert payload["completions"]["s-t"] == [
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaA"}
    ]
    # An explicit choices request keeps the letter prompt even on the reasoning line.
    reply = json.dumps({"matches": [{"item": 1, "choice": "b"}]})
    result, recorded, payload = run_stub(
        tmp_path,
        reply,
        "--model",
        "deepseek-reasoner",
        "--answer-format",
        "choices",
    )
    assert result.returncode == 0, result.stderr
    assert payload["meta"]["answerFormat"] == "choices"
    assert "Judge every listed candidate independently" not in recorded[0]["messages"][0]["content"]
    # The verdicts switch still applies explicitly on the reasoning line.
    result, recorded, payload = run_stub(
        tmp_path,
        reply,
        "--model",
        "deepseek-reasoner",
        "--answer-format",
        "verdicts",
    )
    assert result.returncode == 0, result.stderr
    assert payload["meta"]["answerFormat"] == "verdicts"
    assert "Judge every listed candidate independently" in recorded[0]["messages"][0]["content"]


def individual_fixture() -> dict:
    data = fixture()
    data["ontologies"]["s"]["individuals"] = [
        {"id": f"{SOURCE}E", "label": "E", "aliases": ["East."], "types": ["http://s.example/onto#Direction"]},
        {"id": f"{SOURCE}E2", "label": "E", "aliases": ["Rating."]},
        {"id": f"{SOURCE}uniq", "label": "UniqueInd"},
    ]
    data["ontologies"]["t"]["individuals"] = [
        {"id": f"{TARGET}E1", "label": "E", "types": ["http://t.example/onto#Direction"]},
        {"id": f"{TARGET}E2", "label": "E"},
        {"id": f"{TARGET}uniq", "label": "UniqueInd"},
    ]
    return data


def write_individual_fixture(tmp_path: Path) -> Path:
    path = tmp_path / "cases.json"
    path.write_text(json.dumps(individual_fixture()), encoding="utf-8")
    return path


def test_complete_items_only_lists_individual_items_beside_class_items(tmp_path: Path) -> None:
    input_path = write_individual_fixture(tmp_path)
    items_path = tmp_path / "items.json"
    result = run_cli(
        COMPLETE_CLI,
        "--input",
        str(input_path),
        "--items-only",
        "--items-out",
        str(items_path),
    )
    assert result.returncode == 0, result.stderr
    # Two class items plus the two ambiguous `E` sources; the unique individual matched lexically.
    assert "diso completion items: cases=1 items=4 batches=2 batchSize=12" in result.stdout
    payload = json.loads(items_path.read_text(encoding="utf-8"))
    assert payload["admittedIndividuals"]["s-t"] == []
    assert [one["source"] for one in payload["items"]["s-t"]] == [f"{SOURCE}Alpha", f"{SOURCE}Depot"]
    individuals = payload["individualItems"]["s-t"]
    assert [one["source"] for one in individuals] == [f"{SOURCE}E", f"{SOURCE}E2"]
    assert [one["kind"] for one in individuals] == ["individual", "individual"]
    assert [one["rule"] for one in individuals] == ["shared-key", "shared-key"]
    assert individuals[0]["types"] == ["Direction"]
    assert individuals[0]["aliases"] == ["East."]
    assert [one["id"] for one in individuals[0]["candidates"]] == [f"{TARGET}E1", f"{TARGET}E2"]


def test_complete_runs_the_individual_pass_with_its_own_prompt(tmp_path: Path) -> None:
    input_path = write_individual_fixture(tmp_path)
    out_path = tmp_path / "completions.json"
    class_reply = json.dumps({"matches": [{"item": 1, "choice": "b"}, {"item": 2, "choice": "a"}]})
    individual_reply = json.dumps(
        {"matches": [{"item": 1, "choices": ["a", "b"]}, {"item": 2, "choice": None}]}
    )
    with stub([class_reply, individual_reply]) as (base_url, recorded):
        env = os.environ.copy()
        env.pop("DEEPSEEK_API_KEY", None)
        env.update({"DEEPSEEK_API_KEY": "stub-key", "DEEPSEEK_BASE_URL": base_url})
        result = subprocess.run(
            [
                "node",
                str(COMPLETE_CLI),
                "--input",
                str(input_path),
                "--out",
                str(out_path),
                "--batch-size",
                "12",
            ],
            capture_output=True,
            text=True,
            cwd=REPO,
            env=env,
            check=False,
        )
    assert result.returncode == 0, result.stderr
    assert len(recorded) == 2
    class_prompt = recorded[0]["messages"][0]["content"]
    individual_prompt = recorded[1]["messages"][0]["content"]
    assert "closed list of candidate target classes" in class_prompt
    assert "closed list of candidate target individuals" in individual_prompt
    assert "1. source: E [onto#E] (type: Direction; alias: East.) [shared-key]" in individual_prompt
    assert "   a) E [onto#E1] (type: Direction)" in individual_prompt
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    meta = payload["meta"]
    assert meta["calls"] == 2
    assert meta["items"] == 4
    assert meta["batches"] == 2
    assert meta["selections"] == 4
    assert meta["complete"] is True
    assert payload["completions"]["s-t"] == [
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
        {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
        {"source": f"{SOURCE}E", "target": f"{TARGET}E1"},
        {"source": f"{SOURCE}E", "target": f"{TARGET}E2"},
    ]

def admission_fixture() -> dict:
    data = fixture()
    data["ontologies"]["s"]["individuals"] = [
        {"id": f"{SOURCE}ACTIVE", "label": "ACTIVE"},
        {"id": f"{SOURCE}ACTIVE-1", "label": "ACTIVE", "aliases": ["A state."]},
    ]
    data["ontologies"]["t"]["individuals"] = [
        {"id": f"{TARGET}Active", "label": "Active"},
    ]
    return data


def test_complete_admits_alias_free_single_candidates_deterministically(tmp_path: Path) -> None:
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(admission_fixture()), encoding="utf-8")
    items_path = tmp_path / "items.json"
    result = run_cli(
        COMPLETE_CLI,
        "--input",
        str(input_path),
        "--items-only",
        "--items-out",
        str(items_path),
    )
    assert result.returncode == 0, result.stderr
    assert "diso completion items: cases=1 items=4 batches=2 batchSize=12" in result.stdout
    payload = json.loads(items_path.read_text(encoding="utf-8"))
    individuals = payload["individualItems"]["s-t"]
    assert [one["source"] for one in individuals] == [f"{SOURCE}ACTIVE", f"{SOURCE}ACTIVE-1"]
    assert payload["admittedIndividuals"]["s-t"] == [
        {"source": f"{SOURCE}ACTIVE", "target": f"{TARGET}Active"}
    ]

    out_path = tmp_path / "completions.json"
    class_reply = json.dumps({"matches": [{"item": 1, "choice": "b"}, {"item": 2, "choice": "a"}]})
    individual_reply = json.dumps(
        {"matches": [{"item": 1, "choice": "a"}, {"item": 2, "choice": None}]}
    )
    with stub([class_reply, individual_reply]) as (base_url, recorded):
        env = os.environ.copy()
        env.pop("DEEPSEEK_API_KEY", None)
        env.update({"DEEPSEEK_API_KEY": "stub-key", "DEEPSEEK_BASE_URL": base_url})
        completed = subprocess.run(
            [
                "node",
                str(COMPLETE_CLI),
                "--input",
                str(input_path),
                "--out",
                str(out_path),
                "--batch-size",
                "12",
            ],
            capture_output=True,
            text=True,
            cwd=REPO,
            env=env,
            check=False,
        )
    assert completed.returncode == 0, completed.stderr
    assert len(recorded) == 2
    assert "admittedIndividuals=1" in completed.stdout
    result_payload = json.loads(out_path.read_text(encoding="utf-8"))
    meta = result_payload["meta"]
    assert meta["admittedIndividuals"] == 1
    assert meta["selections"] == 3
    assert meta["conflictsDropped"] == 1
    assert result_payload["completions"]["s-t"] == [
        {"source": f"{SOURCE}ACTIVE", "target": f"{TARGET}Active"},
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
        {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
    ]


def resolved_fixture() -> dict:
    data = fixture()
    source = data["ontologies"]["s"]["document"]["classes"]
    source += [
        {"id": f"{SOURCE}Rooted", "label": "Rooted", "subClassOf": [f"{SOURCE}Root"]},
        {"id": f"{SOURCE}Rooted2", "label": "Rooted"},
        {"id": f"{SOURCE}Twin", "label": "Twin"},
        {"id": f"{SOURCE}Hinted", "label": "Hinted"},
    ]
    data["ontologies"]["s"]["classes"] += [
        f"{SOURCE}Rooted",
        f"{SOURCE}Rooted2",
        f"{SOURCE}Twin",
        f"{SOURCE}Hinted",
    ]
    target = data["ontologies"]["t"]["document"]["classes"]
    target += [
        {"id": f"{TARGET}Rooted", "label": "Rooted"},
        {"id": f"{TARGET}TwinA", "label": "Twin", "subClassOf": [f"{TARGET}Root"]},
        {"id": f"{TARGET}TwinB", "label": "Twin", "subClassOf": [f"{TARGET}Root"]},
        {"id": "http://t.example/aaa#Hinted", "label": "Hinted", "subClassOf": ["http://t.example/aaa#ParentA"]},
        {"id": f"{TARGET}Hinted", "label": "Hinted", "subClassOf": [f"{TARGET}ParentB"]},
    ]
    data["ontologies"]["t"]["classes"] += [
        f"{TARGET}Rooted",
        f"{TARGET}TwinA",
        f"{TARGET}TwinB",
        "http://t.example/aaa#Hinted",
        f"{TARGET}Hinted",
    ]
    return data


def test_complete_admits_and_resolves_class_items_deterministically(tmp_path: Path) -> None:
    path = tmp_path / "cases.json"
    path.write_text(json.dumps(resolved_fixture()), encoding="utf-8")
    items_path = tmp_path / "items.json"
    listed = run_cli(COMPLETE_CLI, "--input", str(path), "--items-only", "--items-out", str(items_path))
    assert listed.returncode == 0, listed.stderr
    payload = json.loads(items_path.read_text(encoding="utf-8"))
    assert [one["source"] for one in payload["items"]["s-t"]] == [
        f"{SOURCE}Alpha",
        f"{SOURCE}Depot",
        f"{SOURCE}Hinted",
        f"{SOURCE}Rooted",
        f"{SOURCE}Rooted2",
        f"{SOURCE}Twin",
    ]
    assert payload["admitted"]["s-t"] == [
        {"source": f"{SOURCE}Hinted", "target": f"{TARGET}Hinted"},
        {"source": f"{SOURCE}Rooted", "target": f"{TARGET}Rooted"},
        {"source": f"{SOURCE}Twin", "target": f"{TARGET}TwinA"},
        {"source": f"{SOURCE}Twin", "target": f"{TARGET}TwinB"},
    ]

    out_path = tmp_path / "completions.json"
    reply = json.dumps(
        {
            "matches": [
                {"item": 1, "choice": "b"},
                {"item": 2, "choice": "a"},
                {"item": 3, "choice": "a"},
                {"item": 4, "choice": "a"},
                {"item": 5, "choices": []},
                {"item": 6, "choice": "a"},
            ]
        }
    )
    with stub([reply]) as (base_url, recorded):
        env = os.environ.copy()
        env.pop("DEEPSEEK_API_KEY", None)
        env.update({"DEEPSEEK_API_KEY": "stub-key", "DEEPSEEK_BASE_URL": base_url})
        completed = subprocess.run(
            ["node", str(COMPLETE_CLI), "--input", str(path), "--out", str(out_path)],
            capture_output=True,
            text=True,
            cwd=REPO,
            env=env,
            check=False,
        )
    assert completed.returncode == 0, completed.stderr
    assert len(recorded) == 1
    assert "admitted=4" in completed.stdout
    result_payload = json.loads(out_path.read_text(encoding="utf-8"))
    meta = result_payload["meta"]
    assert meta["admitted"] == 4
    assert meta["selections"] == 6
    assert result_payload["completions"]["s-t"] == [
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaB"},
        {"source": f"{SOURCE}Depot", "target": f"{TARGET}AmmoDepot"},
        {"source": f"{SOURCE}Hinted", "target": f"{TARGET}Hinted"},
        {"source": f"{SOURCE}Rooted", "target": f"{TARGET}Rooted"},
        {"source": f"{SOURCE}Twin", "target": f"{TARGET}TwinA"},
        {"source": f"{SOURCE}Twin", "target": f"{TARGET}TwinB"},
    ]


def test_diso_workflow_timeout_accommodates_the_reasoning_arm() -> None:
    """A reasoning completion run makes 84 calls and needs more than 20 minutes.

    Run 50695888076 was cancelled at the 20-minute job timeout mid-way through the reasoning
    arm, before `diso-complete.mjs` wrote its output. Run 50698033901 then needed 56 minutes for the reasoning arm; the job timeout must stay above both.
    """
    workflow = (REPO / ".github" / "workflows" / "ontology-diso.yml").read_text(encoding="utf-8")
    match = re.search(r"^\s*timeout-minutes:\s*(\d+)\s*$", workflow, re.MULTILINE)
    assert match is not None
    assert int(match.group(1)) >= 120


def test_the_diso_workflow_exposes_an_explicit_answer_format_override() -> None:
    workflow = (REPO / ".github" / "workflows" / "ontology-diso.yml").read_text(encoding="utf-8")
    assert "      answer_format:\n" in workflow
    assert "default: 'auto'" in workflow
    assert "          - 'verdicts'\n" in workflow
    assert "ANSWER_FORMAT: ${{ github.event.inputs.answer_format }}" in workflow
    assert '--answer-format "$ANSWER_FORMAT"' in workflow


def test_complete_extension_items_are_listed_and_answered_in_a_second_pass(tmp_path: Path) -> None:
    path = tmp_path / "cases.json"
    path.write_text(json.dumps(resolved_fixture()), encoding="utf-8")
    items_path = tmp_path / "items.json"
    listed = run_cli(
        COMPLETE_CLI,
        "--input",
        str(path),
        "--items-only",
        "--extension",
        "on",
        "--items-out",
        str(items_path),
    )
    assert listed.returncode == 0, listed.stderr
    assert "extensionItems=1 extensionBatches=1" in listed.stdout
    payload = json.loads(items_path.read_text(encoding="utf-8"))
    extensions = payload["extensionItems"]["s-t"]
    assert [one["source"] for one in extensions] == [f"{SOURCE}Hinted"]
    assert [one["id"] for one in extensions[0]["existing"]] == [f"{TARGET}Hinted"]
    assert [one["id"] for one in extensions[0]["candidates"]] == ["http://t.example/aaa#Hinted"]

    out_path = tmp_path / "completions.json"
    class_reply = json.dumps(
        {
            "matches": [
                {"item": 1, "choice": "b"},
                {"item": 2, "choice": "a"},
                {"item": 3, "choice": "a"},
                {"item": 4, "choice": "a"},
                {"item": 5, "choices": []},
                {"item": 6, "choice": "a"},
            ]
        }
    )
    extension_reply = json.dumps(
        {"matches": [{"item": 1, "choice": "a"}, {"item": 2, "choices": []}]}
    )
    with stub([class_reply, extension_reply]) as (base_url, recorded):
        env = os.environ.copy()
        env.pop("DEEPSEEK_API_KEY", None)
        env.update({"DEEPSEEK_API_KEY": "stub-key", "DEEPSEEK_BASE_URL": base_url})
        completed = subprocess.run(
            [
                "node",
                str(COMPLETE_CLI),
                "--input",
                str(path),
                "--out",
                str(out_path),
                "--extension",
                "on",
            ],
            capture_output=True,
            text=True,
            cwd=REPO,
            env=env,
            check=False,
        )
    assert completed.returncode == 0, completed.stderr
    assert len(recorded) == 2
    extension_prompt = recorded[1]["messages"][0]["content"]
    assert "already matched to: Alpha [onto#AlphaB]" in extension_prompt
    assert "already matched to: Hinted [onto#Hinted]" in extension_prompt
    result_payload = json.loads(out_path.read_text(encoding="utf-8"))
    meta = result_payload["meta"]
    assert meta["extension"] == "on"
    assert meta["calls"] == 2
    assert meta["extensionItems"] == 2
    assert meta["extensionBatches"] == 1
    assert meta["extensionSelections"] == 1
    assert result_payload["extensions"]["s-t"] == [
        {"source": f"{SOURCE}Alpha", "target": f"{TARGET}AlphaA"}
    ]


def test_complete_refuses_an_unknown_extension_mode(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    result = run_cli(COMPLETE_CLI, "--input", str(input_path), "--extension", "maybe")
    assert result.returncode != 0
    assert "--extension must be off or on" in result.stderr


def test_the_diso_workflow_exposes_the_extension_switch() -> None:
    workflow = (REPO / ".github" / "workflows" / "ontology-diso.yml").read_text(encoding="utf-8")
    assert "      extension:\n" in workflow
    assert "          - 'off'\n          - 'on'\n" in workflow
    assert "EXTENSION: ${{ github.event.inputs.extension }}" in workflow
    assert '--extension "$EXTENSION"' in workflow
