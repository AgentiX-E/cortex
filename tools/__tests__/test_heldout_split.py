"""Tests for tools/heldout-split.mjs -- the in-sample guard for issue #1's effect experiment.

PREREG-LEARNING-LOOP-EFFECT.md §2.1 rejects fitting a calibrator on the same
answers used to measure the paired delta: the threshold would reward turns that
already explained those answers, so the delta is contaminated. The fix is a
held-out split -- fit on one half of the roster, measure on the disjoint other
half. This tool makes that split deterministic and proves its invariants from
a real archived artifact, with no runner, model or network.

The split key must be the questionId, never the row index: a roster reordering
must not move a question across the fit/measure boundary, or a re-run would fit
on questions it had already measured.
"""

import json
import pathlib
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "heldout-split.mjs"
FIXTURE = ROOT / "tools" / "adoption-census-fixture.json"


def _run(*extra: str) -> dict:
    proc = subprocess.run(
        ["node", str(TOOL), str(FIXTURE), "--json", *extra],
        capture_output=True,
        text=True,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


@pytest.fixture(scope="module")
def split() -> dict:
    return _run()


class TestHeldoutInvariants:
    def test_partitions_every_question_exactly_once(self, split):
        fit = split["fit"]
        measure = split["measure"]
        assert len(fit) + len(measure) == split["questionCount"]
        assert set(fit).isdisjoint(measure)

    def test_split_key_is_question_id_not_index(self, split):
        # The report names its key so a reader can audit it; an index-based
        # split would silently break this when the roster is reordered.
        assert split["splitKey"] == "questionId"

    def test_both_halves_are_nonempty(self, split):
        # With ten questions and a deterministic hash, a degenerate all-one-side
        # split would make the experiment unmeasurable; the tool must refuse it.
        assert len(split["fit"]) > 0
        assert len(split["measure"]) > 0

    def test_split_is_deterministic(self, split):
        assert _run() == split

    def test_reordering_roster_does_not_move_a_question(self, split):
        reordered = json.loads(FIXTURE.read_text())
        reordered["questions"] = list(reversed(reordered["questions"]))
        reordered["ablation"]["featureRetrievedContexts"] = list(
            reversed(reordered["ablation"]["featureRetrievedContexts"])
        )
        tmp = ROOT / "tools" / "__heldout-reordered-fixture.json"
        tmp.write_text(json.dumps(reordered))
        try:
            proc = subprocess.run(
                ["node", str(TOOL), str(tmp), "--json"],
                capture_output=True, text=True, cwd=ROOT,
            )
            assert proc.returncode == 0, proc.stderr
            other = json.loads(proc.stdout)
            assert set(other["fit"]) == set(split["fit"])
            assert set(other["measure"]) == set(split["measure"])
        finally:
            tmp.unlink(missing_ok=True)


class TestFittability:
    def test_each_half_reports_both_platt_classes_where_present(self, split):
        # A calibrator needs both classes to fit a non-degenerate boundary. The
        # report states the per-half class counts; where a half has both, the
        # fit is possible, and the tool says so explicitly rather than assuming.
        for half in ("fit", "measure"):
            classes = split["halves"][half]["signalClasses"]
            assert classes["helpful"] >= 0 and classes["misled"] >= 0
            assert split["halves"][half]["fittable"] == (
                classes["helpful"] > 0 and classes["misled"] > 0
            )

    def test_adoption_never_reads_correct_for_the_verdict(self, split):
        # Same data relation as the census: helpful == adopted, never helpful == correct.
        for half in ("fit", "measure"):
            cell = split["halves"][half]["cells"]
            adopted = cell["adoptedCorrect"] + cell["adoptedWrong"]
            assert split["halves"][half]["signalClasses"]["helpful"] == adopted

    def test_no_in_sample_overlap(self, split):
        # The decisive guard: fit ids and measure ids are disjoint, so no answer
        # used to fit the threshold is present in the measured delta.
        assert not (set(split["fit"]) & set(split["measure"]))
