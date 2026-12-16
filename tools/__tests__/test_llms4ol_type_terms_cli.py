#!/usr/bin/env python3
"""The LLMs4OL term-typing pass runs offline when the closed vocabulary forces its assignment.

The typings themselves are unit-tested against hand-worked triples; this file drives the real CLI
so the seam between the prior report, the vocabulary filter and the output artifact is covered:
a single declared type assigns every unplaced term with zero calls and zero tokens, a prior
`instance-of` that points at a non-type is removed, and an ambiguous type space refuses to run
without a key instead of silently skipping the model.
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


def fixtures(directory: Path, types: list[str]) -> tuple[Path, Path]:
    dataset = directory / "dataset.json"
    dataset.write_text(
        json.dumps(
            [
                {
                    "id": "c1",
                    "context": "Currencies include the new peso and the riel.",
                    "terms": ["new peso", "riel"],
                    "types": types,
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
                    ["new peso", "instance-of", "new peso"],
                ]
            }
        ),
        encoding="utf-8",
    )
    return dataset, predictions


def test_type_terms_forces_single_type_assignments_with_zero_calls() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, predictions = fixtures(directory, ["measurement unit of currency"])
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
        assert report["meta"]["arm"] == "deepseek-term-typing"
        assert report["meta"]["termTypingPass"] == {"cases": 1, "calls": 0, "forced": 2}
        assert report["meta"]["spent"]["cny"] == 0
        assert report["meta"]["complete"] is True
        assert report["predictions"]["c1"] == [
            ["new peso", "instance-of", "measurement unit of currency"],
            ["riel", "instance-of", "measurement unit of currency"],
        ]
        group = report["report"]["totals"]["microGroups"]["term-typing"]
        assert group["tp"] == 2 and group["predicted"] == 2 and group["reference"] == 2


def test_type_terms_requires_predictions_task_b_and_a_key_for_ambiguous_types() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, predictions = fixtures(
            directory, ["measurement unit of currency", "other type"]
        )
        missing_prior = run_cli(
            "--task", "b", "--input", str(dataset), "--type-terms", "--limit", "0"
        )
        assert missing_prior.returncode == 1
        assert "--type-terms needs --predictions" in missing_prior.stderr

        wrong_task = run_cli(
            "--task",
            "a",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--type-terms",
            "--limit",
            "0",
        )
        assert wrong_task.returncode == 1
        assert "--type-terms is only defined for Task B" in wrong_task.stderr

        both = run_cli(
            "--task",
            "b",
            "--input",
            str(dataset),
            "--predictions",
            str(predictions),
            "--type-terms",
            "--complete-unplaced",
            "--limit",
            "0",
        )
        assert both.returncode == 1
        assert "are separate passes" in both.stderr

        env_without_key = __import__("os").environ.copy()
        env_without_key.pop("DEEPSEEK_API_KEY", None)
        ambiguous = subprocess.run(
            [
                "node",
                str(CLI),
                "--task",
                "b",
                "--input",
                str(dataset),
                "--predictions",
                str(predictions),
                "--type-terms",
                "--limit",
                "0",
            ],
            capture_output=True,
            text=True,
            cwd=REPO,
            env=env_without_key,
            check=False,
        )
        assert ambiguous.returncode == 1
        assert "DEEPSEEK_API_KEY is required for the term typing pass" in ambiguous.stderr
