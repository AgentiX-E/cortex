#!/usr/bin/env python3
"""The LLMs4OL CLI enforces the closed relation vocabulary and the typing role on model output.

Both constraints are structural and come from the case itself: the allowed relations are the core
pair plus any relation the case's given ontology already uses, and a declared type is never an
`instance-of` subject. These tests drive the real CLI: the typing pass (zero model calls with a
single-type vocabulary) must drop a prior `part-of` edge and a type-subject `instance-of`, while
the provided-predictions arm must score a file exactly as given so a competitor is never rewritten
by cortex's constraints.
"""

from __future__ import annotations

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


def fixtures(directory: Path) -> tuple[Path, Path]:
    dataset = directory / "dataset.json"
    dataset.write_text(
        json.dumps(
            [
                {
                    "id": "c1",
                    "context": "Currencies include the new peso and the riel.",
                    "terms": ["new peso", "riel"],
                    "types": ["measurement unit of currency"],
                    "initial-primitive-ontology-triples": [
                        ["swiss franc", "instance-of", "measurement unit of currency"]
                    ],
                    "extended-primitive-ontology-triples": [
                        ["new peso", "instance-of", "measurement unit of currency"],
                        ["riel", "instance-of", "measurement unit of currency"],
                    ],
                }
            ]
        ),
        encoding="utf-8",
    )
    predictions = directory / "predictions.json"
    predictions.write_text(
        json.dumps(
            {
                "c1": [
                    ["swiss franc", "instance-of", "measurement unit of currency"],
                    ["new peso", "part-of", "measurement unit of currency"],
                    ["measurement unit of currency", "instance-of", "measurement unit of currency"],
                ]
            }
        ),
        encoding="utf-8",
    )
    return dataset, predictions


def test_typing_pass_drops_disallowed_relations_and_type_subject_instance_of() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, predictions = fixtures(directory)
        out = directory / "report.json"
        proc = run_cli(
            "--task",
            "b",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--type-terms",
            "--limit",
            "0",
            "--out",
            str(out),
        )
        assert proc.returncode == 0, proc.stderr
        report = json.loads(out.read_text(encoding="utf-8"))
        assert report["meta"]["relationConstraint"] == "closed-core-plus-given"
        assert report["meta"]["coreRelations"] == ["is-a", "instance-of"]
        assert report["predictions"]["c1"] == [
            ["new peso", "instance-of", "measurement unit of currency"],
            ["riel", "instance-of", "measurement unit of currency"],
        ]


def test_provided_predictions_arm_scores_a_file_without_rewriting_it() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, predictions = fixtures(directory)
        out = directory / "report.json"
        proc = run_cli(
            "--task",
            "b",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--limit",
            "0",
            "--out",
            str(out),
        )
        assert proc.returncode == 0, proc.stderr
        report = json.loads(out.read_text(encoding="utf-8"))
        assert report["meta"]["arm"] == "provided-predictions"
        assert report["predictions"]["c1"] == [
            ["swiss franc", "instance-of", "measurement unit of currency"],
            ["new peso", "part-of", "measurement unit of currency"],
            ["measurement unit of currency", "instance-of", "measurement unit of currency"],
        ]
