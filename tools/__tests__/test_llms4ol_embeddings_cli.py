#!/usr/bin/env python3
"""The LLMs4OL embedding-table collector, driven offline.

The semantic family's official vectors are produced by a model the test environment does not load;
what this file pins is the part that decides *which* terms are requested and how they are spelled:
normalisation must equal the scorer's, Task B must include both initial and extended triples, the
prediction terms must be added, and malformed inputs must be refused by name rather than silently
producing a table that misses a term the scorer will look up.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "llms4ol-embeddings.py"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(CLI), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=False,
    )


def write_dataset(directory: Path, task: str) -> Path:
    path = directory / f"task{task.lower()}.json"
    if task == "A":
        records = [
            {
                "id": "c1",
                "context": "A cherry is a fruit.",
                "terms": [],
                "types": ["Cherry", "Fruit"],
                "primitive-ontology-triples": [["Cherry", "is-a", "Fruit"]],
            }
        ]
    else:
        records = [
            {
                "id": "c2",
                "context": "A cherry is a fruit.",
                "terms": ["Cherry"],
                "types": [],
                "initial-primitive-ontology-triples": [["Cherry", "is-a", "Fruit"]],
                "extended-primitive-ontology-triples": [["Sour  Cherry", "is-a", "Cherry"]],
            }
        ]
    path.write_text(json.dumps(records), encoding="utf-8")
    return path


def test_collection_normalises_and_unions_dataset_and_predictions() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset = write_dataset(directory, "B")
        predictions = directory / "predictions.json"
        predictions.write_text(
            json.dumps({"c2": [["Sour Cherry", "is-a", "Fruit"]]}), encoding="utf-8"
        )
        out = directory / "terms.json"
        proc = run_cli(
            "--task",
            "b",
            "--dataset",
            str(dataset),
            "--predictions",
            str(predictions),
            "--out",
            str(out),
            "--collect-only",
        )
        assert proc.returncode == 0, proc.stderr
        collected = json.loads(out.read_text(encoding="utf-8"))
        assert collected["terms"] == 4
        assert collected["termList"] == ["cherry", "fruit", "is-a", "sour cherry"]
        assert "collected 4 terms" in proc.stdout


def test_collection_works_without_predictions_for_task_a() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset = write_dataset(directory, "A")
        out = directory / "terms.json"
        proc = run_cli("--task", "a", "--dataset", str(dataset), "--out", str(out), "--collect-only")
        assert proc.returncode == 0, proc.stderr
        collected = json.loads(out.read_text(encoding="utf-8"))
        assert collected["termList"] == ["cherry", "fruit", "is-a"]


def test_malformed_inputs_are_refused_by_name() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset = write_dataset(directory, "A")
        bad_predictions = directory / "bad.json"
        bad_predictions.write_text(
            json.dumps({"c1": [["cherry", "is-a"]]}), encoding="utf-8"
        )
        out = directory / "terms.json"
        proc = run_cli(
            "--task",
            "a",
            "--dataset",
            str(dataset),
            "--predictions",
            str(bad_predictions),
            "--out",
            str(out),
            "--collect-only",
        )
        assert proc.returncode != 0
        assert "malformed triple" in proc.stderr

        bad_dataset = directory / "bad_dataset.json"
        bad_dataset.write_text(
            json.dumps(
                [
                    {
                        "id": "c1",
                        "terms": [""],
                        "types": [],
                        "primitive-ontology-triples": [],
                    }
                ]
            ),
            encoding="utf-8",
        )
        proc = run_cli(
            "--task",
            "a",
            "--dataset",
            str(bad_dataset),
            "--out",
            str(out),
            "--collect-only",
        )
        assert proc.returncode != 0
        assert "blank term" in proc.stderr


def test_write_table_is_deterministic_and_returns_the_file_digest() -> None:
    spec = importlib.util.spec_from_file_location("llms4ol_embeddings", CLI)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        out = directory / "table.json"
        digest = module.write_table(
            out, "nomic-ai/nomic-embed-text-v1.5", ["a", "b"], [[0.1234564, -0.5], [1.0, 0.0]], 6
        )
        payload = json.loads(out.read_text(encoding="utf-8"))
        assert payload == {
            "model": "nomic-ai/nomic-embed-text-v1.5",
            "terms": 2,
            "vectors": {"a": [0.123456, -0.5], "b": [1.0, 0.0]},
        }
        assert digest == hashlib.sha256(out.read_bytes()).hexdigest()


if __name__ == "__main__":
    test_collection_normalises_and_unions_dataset_and_predictions()
    test_collection_works_without_predictions_for_task_a()
    test_malformed_inputs_are_refused_by_name()
    test_write_table_is_deterministic_and_returns_the_file_digest()
    print("ok")
