"""Tests for tools/learning-loop-effect-reach.py — the pre-dispatch gate for issue #1.

Before paying for a registered effect experiment on the feedback -> credit ->
calibration chain, ask the zero-cost question: can the chain's output (a calibrated
abstention threshold) change ANY decision on the archived arm? If it cannot move a
decision, the effect is structurally zero and the dispatch cannot be attributed.

Three defects pinned down here, each learned from a past inert-configuration round:

  1. The retrieval gate's reachable interval is [0, 0.5] (confidence * sourceTrust
     0.5 * (0.5 + 0.5*recency<1)). A calibrated threshold > 0.5 is always-open,
     i.e. inert. Counting an inert threshold as "administered" is the §10.10 defect.
  2. `abstentionReasons.threshold` is the ONLY observable of a gate decision.
     When the arm's threshold count is 0, every decline is the model's (`llm`),
     and a calibrator that only touches the retrieval gate cannot change them.
  3. A calibrator fitted from (score, label) where score is the SAME fixed prior
     used at decision time is circular: it cannot move a decision on the data it
     was fitted on. The gate must check score provenance, not just label count.

The verdict is `open` (worth a dispatch) only when a sourced, non-circular score
source exists AND the calibrated threshold falls in the reachable interval AND
the arm has threshold-driven declines to move. No runner, no model call.
"""

import json
import pathlib
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "learning-loop-effect-reach.py"


def _report(*, threshold_declines=0, llm_declines=32, answered=468,
            score_source="fixed-prior", max_prior=0.5, calibrated_threshold=0.25):
    return {
        "questionCount": threshold_declines + llm_declines + answered,
        "abstentionReasons": {
            "empty": 0, "threshold": threshold_declines,
            "llm": llm_declines, "answered": answered,
        },
        "learningConfig": {
            "scoreSource": score_source,
            "maxUtility": max_prior,
            "calibratedThreshold": calibrated_threshold,
        },
    }


def _run(tmp_path, report, *args):
    p = tmp_path / "report.json"
    p.write_text(json.dumps(report), encoding="utf-8")
    proc = subprocess.run(
        [sys.executable, str(TOOL), str(p), "--json", *args],
        capture_output=True, text=True,
    )
    return proc


def _run_json(tmp_path, report, *args):
    proc = _run(tmp_path, report, *args)
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


class TestGateInterval:
    def test_threshold_above_reachable_ceiling_is_inert(self, tmp_path):
        # calibrated threshold 0.9 > 0.5 ceiling -> gate always closed -> inert.
        r = _report(calibrated_threshold=0.9)
        d = _run_json(tmp_path, r)
        assert d["gates"]["threshold_reachable"]["reachable"] is False
        assert d["gates"]["threshold_reachable"]["ceiling"] == 0.5

    def test_threshold_in_interval_is_reachable(self, tmp_path):
        r = _report(calibrated_threshold=0.25, threshold_declines=5)
        d = _run_json(tmp_path, r, "--score-source", "host-observed")
        assert d["gates"]["threshold_reachable"]["reachable"] is True

    def test_zero_threshold_is_always_open(self, tmp_path):
        r = _report(calibrated_threshold=0)
        d = _run_json(tmp_path, r)
        assert d["gates"]["threshold_reachable"]["reachable"] is False
        assert d["gates"]["threshold_reachable"]["reason"] == "always-open"


class TestDecisionPoint:
    def test_no_threshold_declines_means_no_move(self, tmp_path):
        # archived arm: threshold=0, all declines are llm -> calibrator cannot move them.
        r = _report(threshold_declines=0, llm_declines=32)
        d = _run_json(tmp_path, r)
        assert d["gates"]["decision_point"]["reachable"] is False
        assert d["gates"]["decision_point"]["threshold_declines"] == 0

    def test_threshold_declines_present_is_a_decision_point(self, tmp_path):
        r = _report(threshold_declines=5, llm_declines=10)
        d = _run_json(tmp_path, r, "--score-source", "host-observed")
        assert d["gates"]["decision_point"]["reachable"] is True


class TestScoreProvenance:
    def test_fixed_prior_score_is_circular(self, tmp_path):
        r = _report(score_source="fixed-prior", threshold_declines=5)
        d = _run_json(tmp_path, r)
        assert d["gates"]["score_provenance"]["reachable"] is False
        assert d["gates"]["score_provenance"]["reason"] == "circular"

    def test_host_observed_score_is_non_circular(self, tmp_path):
        r = _report(score_source="host-observed", threshold_declines=5)
        d = _run_json(tmp_path, r, "--score-source", "host-observed")
        assert d["gates"]["score_provenance"]["reachable"] is True


class TestVerdict:
    def test_closed_on_archived_arm(self, tmp_path):
        # default archived arm: fixed prior, threshold=0, no threshold declines.
        d = _run_json(tmp_path, _report())
        assert d["verdict"] == "closed"

    def test_open_only_when_all_three_gates_pass(self, tmp_path):
        r = _report(score_source="host-observed", threshold_declines=5,
                    calibrated_threshold=0.25)
        d = _run_json(tmp_path, r, "--score-source", "host-observed")
        assert d["verdict"] == "open"
        assert all(g["reachable"] for g in d["gates"].values())

    def test_no_single_override_opens(self, tmp_path):
        # Even with host score, if no threshold declines -> still closed.
        r = _report(score_source="host-observed", threshold_declines=0)
        d = _run_json(tmp_path, r, "--score-source", "host-observed")
        assert d["verdict"] == "closed"


class TestSelfTest:
    def test_self_test_passes(self):
        proc = subprocess.run(
            [sys.executable, str(TOOL), "--self-test"],
            capture_output=True, text=True,
        )
        assert proc.returncode == 0, proc.stderr
        assert "SELF-TEST OK" in proc.stdout
