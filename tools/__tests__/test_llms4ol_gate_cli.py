#!/usr/bin/env python3
"""The LLMs4OL product-gate bridge runs offline on a bench report's predictions.

This drives the real CLI over the real `cortex-memory` gate: model terms are located in the passage
and admitted by the span re-read, unlocatable terms are counted rather than given invented spans,
the cue arm runs the same gate with no model, and Task B excludes already-asserted initial triples
from the predicted edge set the same way the bench's closed-vocabulary filter does.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "llms4ol-gate.mjs"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(CLI), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=False,
    )


def write_inputs(directory: Path, task: str) -> tuple[Path, Path]:
    if task == "a":
        data = [
            {
                "id": "c1",
                "context": "A cherry is a fruit. A red cherry is a cherry.",
                "terms": [],
                "types": ["cherry", "fruit"],
                "primitive-ontology-triples": [["cherry", "is-a", "fruit"]],
            }
        ]
        predictions = {
            "c1": [
                ["cherry", "is-a", "fruit"],
                ["red cherry", "is-a", "cherry"],
                ["ghost", "is-a", "fruit"],
            ]
        }
    else:
        data = [
            {
                "id": "c2",
                "context": "A cherry is a fruit. A sour cherry is a cherry.",
                "terms": [],
                "types": ["cherry", "fruit", "sour cherry"],
                "initial-primitive-ontology-triples": [["cherry", "is-a", "fruit"]],
                "extended-primitive-ontology-triples": [["sour cherry", "is-a", "cherry"]],
            }
        ]
        predictions = {
            "c2": [
                ["sour cherry", "is-a", "cherry"],
                ["cherry", "is-a", "fruit"],
                ["unknown thing", "instance-of", "fruit"],
            ]
        }
    dataset = directory / "dataset.json"
    dataset.write_text(json.dumps(data), encoding="utf-8")
    report = directory / "report.json"
    report.write_text(
        json.dumps(
            {
                "meta": {"arm": "deepseek", "model": "deepseek-chat", "family": "exact"},
                "predictions": predictions,
            }
        ),
        encoding="utf-8",
    )
    return dataset, report


def test_task_a_model_admission_counts_unlocatable_and_keeps_fabricated_zero() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, report = write_inputs(directory, "a")
        out = directory / "gate.json"
        proc = run_cli(
            "--task", "a", "--input", str(dataset), "--report", str(report), "--out", str(out)
        )
        assert proc.returncode == 0, proc.stderr
        artifact = json.loads(out.read_text(encoding="utf-8"))
        model = artifact["totals"]["model"]
        assert model["proposedTerms"] == 4
        assert model["locatedTerms"] == 3
        assert model["unlocatableTerms"] == 1
        assert artifact["cases"][0]["model"]["unlocatableSamples"] == ["ghost"]
        assert model["admittedTerms"] == 3
        assert model["groundedTriples"] == 2
        assert model["predictedTriples"] == 3
        assert model["fabricated"] == 0
        assert model["proposalEdges"] == 0
        assert model["heldEdges"] == 3
        assert model["heldEdgeReasons"] == {
            "duplicate-edge": 2,
            "endpoint-not-admitted": 1,
        }
        assert artifact["totals"]["cue"]["admittedTerms"] == 2
        assert artifact["totals"]["cue"]["fabricated"] == 0
        assert artifact["summary"]["modelTermRecall"] == 1
        assert artifact["summary"]["modelTermPrecision"] == 2 / 3
        assert artifact["summary"]["modelGroundedTripleRate"] == 2 / 3
        assert "modelAdmitted=3/4" in proc.stdout
        assert "fabricated=0" in proc.stdout


def test_task_b_excludes_initial_triples_from_predicted_edges() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, report = write_inputs(directory, "b")
        out = directory / "gate.json"
        proc = run_cli(
            "--task", "b", "--input", str(dataset), "--report", str(report), "--out", str(out)
        )
        assert proc.returncode == 0, proc.stderr
        artifact = json.loads(out.read_text(encoding="utf-8"))
        model = artifact["totals"]["model"]
        # `cherry -> fruit` is an initial triple and is excluded; only the extended edge remains.
        assert model["predictedEdges"] == 1
        assert model["referenceEdges"] == 1
        assert model["edgeTruePositives"] == 1
        assert artifact["summary"]["modelEdge"]["f1"] == 1
        assert model["proposedTerms"] == 4
        assert model["admittedTerms"] == 3
        assert model["unlocatableTerms"] == 1
        assert artifact["meta"]["task"] == "B"


def test_proposed_relations_are_grounded_and_counted_apart_from_cues() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        # The passage never uses the declared cue "part of", so the lexical arm cannot derive the
        # edge; the proposal's relation enters only through the window between the two mentions.
        dataset = directory / "dataset.json"
        dataset.write_text(
            json.dumps(
                [
                    {
                        "id": "c3",
                        "context": "A cherry belongs with fruit.",
                        "terms": [],
                        "types": ["cherry", "fruit"],
                        "primitive-ontology-triples": [["cherry", "part-of", "fruit"]],
                    }
                ]
            ),
            encoding="utf-8",
        )
        report = directory / "report.json"
        report.write_text(
            json.dumps({"predictions": {"c3": [["cherry", "part-of", "fruit"]]}}),
            encoding="utf-8",
        )
        out = directory / "gate.json"
        proc = run_cli(
            "--task", "a", "--input", str(dataset), "--report", str(report), "--out", str(out)
        )
        assert proc.returncode == 0, proc.stderr
        artifact = json.loads(out.read_text(encoding="utf-8"))
        model = artifact["totals"]["model"]
        assert model["proposalEdges"] == 1
        assert model["heldEdges"] == 0
        assert model["predictedEdges"] == 1
        assert model["edgeTruePositives"] == 1
        assert artifact["totals"]["cue"]["predictedEdges"] == 0
        assert artifact["summary"]["modelEdge"]["f1"] == 1
        assert artifact["summary"]["cueEdge"]["predicted"] == 0
        assert artifact["cases"][0]["model"]["proposalEdges"] == 1
        assert "proposalEdges=1" in proc.stdout


def test_missing_report_and_malformed_predictions_are_refused() -> None:
    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)
        dataset, report = write_inputs(directory, "a")
        missing = run_cli("--task", "a", "--input", str(dataset))
        assert missing.returncode != 0
        assert "--report is required" in missing.stderr

        broken = directory / "broken.json"
        broken.write_text(json.dumps({"predictions": {"c1": "not-triples"}}), encoding="utf-8")
        refused = run_cli(
            "--task", "a", "--input", str(dataset), "--report", str(broken)
        )
        assert refused.returncode != 0
        assert "predictions entry is not a list of triples" in refused.stderr

        bad_task = run_cli(
            "--task", "c", "--input", str(dataset), "--report", str(report)
        )
        assert bad_task.returncode != 0
        assert "--task must be a or b" in bad_task.stderr


if __name__ == "__main__":
    test_task_a_model_admission_counts_unlocatable_and_keeps_fabricated_zero()
    test_task_b_excludes_initial_triples_from_predicted_edges()
    test_proposed_relations_are_grounded_and_counted_apart_from_cues()
    test_missing_report_and_malformed_predictions_are_refused()
    print("ok")
