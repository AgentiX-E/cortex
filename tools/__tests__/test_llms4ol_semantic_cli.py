#!/usr/bin/env python3
"""The LLMs4OL CLI's semantic path runs offline from a supplied embedding table.

The scorer's semantic family is unit-tested against hand-worked cosines; this file drives the real
CLI so the seam between the JSON artifacts and the scorer is covered too: an embedding table's
model and term count reach the artifact, the official 0.90 threshold is applied, and a missing
table or a malformed vector is refused with the message a caller can act on. No network is
touched; the dataset and vectors live in a temporary directory.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "llms4ol-bench.mjs"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(CLI), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=False,
    )


def fixtures(directory: Path) -> tuple[Path, Path, Path]:
    dataset = directory / "dataset.json"
    dataset.write_text(
        json.dumps(
            [
                {
                    "id": "c1",
                    "context": "A cherry is a fruit.",
                    "terms": [],
                    "types": ["cherry", "fruit"],
                    "primitive-ontology-triples": [["cherry", "is-a", "fruit"]],
                }
            ]
        ),
        encoding="utf-8",
    )
    predictions = directory / "predictions.json"
    predictions.write_text(json.dumps({"c1": [["cherries", "is-a", "fruit"]]}), encoding="utf-8")
    vectors = directory / "vectors.json"
    vectors.write_text(
        json.dumps(
            {
                "model": "synthetic-test-vectors",
                "vectors": {
                    "cherry": [2, 0],
                    "cherries": [1.98, 0.2],
                    "is-a": [0, 1],
                    "fruit": [0, 3],
                },
            }
        ),
        encoding="utf-8",
    )
    return dataset, predictions, vectors


def test_semantic_artifact_records_the_embedding_model_and_scores_one() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, predictions, vectors = fixtures(directory)
        out = directory / "report.json"
        proc = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--limit",
            "0",
            "--predictions",
            str(predictions),
            "--family",
            "semantic",
            "--embeddings",
            str(vectors),
            "--out",
            str(out),
        )
        assert proc.returncode == 0, proc.stderr
        assert "graph semantic (macro): edgeF1=1.0000" in proc.stdout
        artifact = json.loads(out.read_text(encoding="utf-8"))
        assert artifact["meta"]["family"] == "semantic"
        assert artifact["meta"]["embeddings"] == {
            "model": "synthetic-test-vectors",
            "terms": 4,
            "sha256": hashlib.sha256(vectors.read_bytes()).hexdigest(),
        }
        assert artifact["meta"]["semanticThreshold"] == 0.9
        assert artifact["meta"]["reasoningEffort"] is None
        assert artifact["report"]["totals"]["macroGraph"]["graphSimilarity"] == 1
        # Task rows remain exact: the near-match is still a taxonomy miss.
        assert artifact["report"]["totals"]["microGroups"]["taxonomy"]["f1"] == 0


def test_semantic_family_refuses_a_missing_or_malformed_table() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, predictions, _vectors = fixtures(directory)
        missing = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--family",
            "semantic",
        )
        assert missing.returncode != 0
        assert "--family semantic requires --embeddings" in missing.stderr

        bad = directory / "bad.json"
        bad.write_text(json.dumps({"model": "x", "vectors": {"a": 1}}), encoding="utf-8")
        malformed = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--family",
            "semantic",
            "--embeddings",
            str(bad),
        )
        assert malformed.returncode != 0
        assert 'term "a" has no finite vector' in malformed.stderr


def test_semantic_scoring_names_the_missing_term() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, predictions, vectors = fixtures(directory)
        table = json.loads(vectors.read_text(encoding="utf-8"))
        del table["vectors"]["fruit"]
        vectors.write_text(json.dumps(table), encoding="utf-8")
        proc = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--family",
            "semantic",
            "--embeddings",
            str(vectors),
        )
        assert proc.returncode != 0
        assert 'embedding table has no vector for term "fruit"' in proc.stderr


def test_reasoning_effort_is_validated_and_recorded_even_offline() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, predictions, vectors = fixtures(directory)
        out = directory / "report.json"
        proc = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--limit",
            "0",
            "--predictions",
            str(predictions),
            "--family",
            "exact",
            "--reasoning-effort",
            "low",
            "--out",
            str(out),
        )
        assert proc.returncode == 0, proc.stderr
        artifact = json.loads(out.read_text(encoding="utf-8"))
        assert artifact["meta"]["reasoningEffort"] == "low"
        bad = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--reasoning-effort",
            "extreme",
        )
        assert bad.returncode != 0
        assert "--reasoning-effort must be default, low, high or max" in bad.stderr

        variant = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--limit",
            "0",
            "--predictions",
            str(predictions),
            "--family",
            "exact",
            "--prompt-variant",
            "closed-vocabulary",
            "--out",
            str(out),
        )
        assert variant.returncode == 0, variant.stderr
        assert json.loads(out.read_text(encoding="utf-8"))["meta"]["promptVariant"] == "closed-vocabulary"
        baseline = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--limit",
            "0",
            "--predictions",
            str(predictions),
            "--out",
            str(out),
        )
        assert baseline.returncode == 0, baseline.stderr
        assert json.loads(out.read_text(encoding="utf-8"))["meta"]["promptVariant"] == "baseline"
        bad_variant = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--prompt-variant",
            "wide",
        )
        assert bad_variant.returncode != 0
        assert "--prompt-variant must be baseline or closed-vocabulary" in bad_variant.stderr


if __name__ == "__main__":
    test_semantic_artifact_records_the_embedding_model_and_scores_one()
    test_semantic_family_refuses_a_missing_or_malformed_table()
    test_semantic_scoring_names_the_missing_term()
    test_reasoning_effort_is_validated_and_recorded_even_offline()
    print("ok")
