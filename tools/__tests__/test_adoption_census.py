"""Tests for tools/adoption-census.mjs -- zero-cost feasibility of the adoption signal.

The signal is the host-observed half of issue #1's feedback -> credit -> calibration
chain. Two facts must hold before any paid effect experiment is authorized:

  1. adoption is ORTHOGONAL to the evaluator's `correct` (MERIT arXiv:2609.05441:
     retrieval quality and adoption differ). If the off-diagonal cells were empty,
     adoption would be `correct` relabelled and fitting on it would be circular.
  2. adoption can flip the verifiable provenance gate (issue #1 gate 3): feeding
     adoption as the post-hoc score yields `source: host-observed` with divergent
     > 0, using a verdict signal derived from adoption itself, never from `correct`.

No runner, no model, no network: the real compiled `adoptionOf` and
`scoreProvenance` from @agentix-e/cortex-core are used over an archived artifact.
"""

import json
import pathlib
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "adoption-census.mjs"
# A committed fixture of real archived rows, extracted from the 87 MB ablation
# report (which is gitignored and absent from a clean CI checkout). Ten questions
# cover all four adoption x correctness cells so orthogonality and both Platt
# classes remain provable offline. The tool reads the same real compiled core
# functions either way; only the input file differs.
FIXTURE = ROOT / "tools" / "adoption-census-fixture.json"


def _census() -> dict:
    proc = subprocess.run(
        ["node", str(TOOL), str(FIXTURE), "--json"],
        capture_output=True,
        text=True,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


@pytest.fixture(scope="module")
def census() -> dict:
    return _census()


class TestFeasibility:
    def test_runs_on_the_archived_artifact_without_a_runner(self, census):
        # The committed real-data fixture must be self-sufficient in CI, where
        # the full gitignored report does not exist. Ten rows, all four cells.
        assert census["questionCount"] == 10
        assert census["artifact"] is not None

    def test_adoption_score_is_in_unit_interval(self, census):
        assert 0.0 <= census["meanAdoption"] <= 1.0

    def test_adoption_is_orthogonal_to_correct(self, census):
        # Both off-diagonal cells matter: adopted-but-wrong proves a memory can
        # be used and still mislead; not-adopted-but-correct proves an answer can
        # be right without using any retrieved memory. Both are present here.
        cells = census["cells"]
        assert census["orthogonal"] is True
        assert cells["adoptedWrong"] > 0, cells
        assert cells["notAdoptedCorrect"] > 0, cells
        assert census["offDiagonal"] > 0

    def test_feedback_signal_never_uses_evaluator_correct(self, census):
        assert census["verdictSource"] == "adoption (not evaluator correct)"
        # Both Platt classes are present, so a calibrator can actually be fitted.
        classes = census["signalClasses"]
        assert classes["helpful"] > 0 and classes["misled"] > 0

    def test_signal_count_equals_adoption_count_not_correct_count(self, census):
        # The verdict is derived from adoption: helpful == adopted (both correct
        # and wrong), NOT helpful == correct. This is a data relation that a
        # `verdictSource` string alone cannot fake -- a tool that secretly labels
        # from `correct` would make helpful == correct and fail this assertion.
        cells = census["cells"]
        adopted = cells["adoptedCorrect"] + cells["adoptedWrong"]
        correct = cells["adoptedCorrect"] + cells["notAdoptedCorrect"]
        assert census["signalClasses"]["helpful"] == adopted
        assert census["signalClasses"]["helpful"] != correct

    def test_adoption_drives_verifiable_host_observed_provenance(self, census):
        p = census["provenance"]
        assert p["source"] == "host-observed"
        assert p["divergent"] > 0
        assert p["divergent"] <= p["comparable"]
        assert p["comparable"] == census["questionCount"]

    def test_every_cell_counts_once(self, census):
        cells = census["cells"]
        total = (
            cells["adoptedCorrect"]
            + cells["adoptedWrong"]
            + cells["notAdoptedCorrect"]
            + cells["notAdoptedWrong"]
        )
        assert total == census["questionCount"]
