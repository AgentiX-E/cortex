"""Tests for `tools/answer-shape-audit.mjs`, the answer/evidence-shape feasibility gate.

C-cards (`03-execution-plan.md` §14.118.1) is the last architecture candidate on the
answer-shape axis: a deterministic render of turns into dated cards, changing no retrieval,
no window, no content. Before spending a paired runner, this tool answers the cheaper
question: is its registered criterion reachable at all?

  - **criterion 2** asks for >= 3 of 5 preference questions converted. A pure render can only
    touch a wrong question whose gold was **fully delivered** (`carried == total`); a question
    whose gold turns were cut cannot be repaired by reformatting turns that were never sent.
    The ceiling is the count of full-delivery preference wrong answers.
  - **criterion 1** asks for >= +6 net on 500. The oracle experiment (perfect gold evidence)
    measured +5. A render that adds no information cannot exceed the perfect-information gain.

  - **delivery is decided from `carried/total`, never from `goldTurns` text.** `MEASURE-TWO-
    WITNESSES` recorded the defect where `goldTurns` was documented as "every gold turn,
    delivered or not" and a text match filed an undelivered turn as delivered. A record with
    `carried: 0` and a populated `goldTurns` must read `absent`, not `full`.
  - **missing overlap is `unknown`, not `full`.** Defaulting it to full would manufacture a
    ceiling from questions the report did not measure.
"""

from __future__ import annotations

import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "answer-shape-audit.mjs"


def make_report(tmp_path, questions, name="report.json"):
    path = tmp_path / name
    path.write_text(json.dumps({"questions": questions}))
    return path


def run(path, *args):
    return subprocess.run(
        ["node", str(TOOL), "--report", str(path), *args],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )


def pref(qid, correct, carried, total, gold_text=True):
    """A preference question, identified by the same gold substring the prereg uses."""
    rec = {
        "questionId": qid,
        "groundTruth": "The user would prefer suggestions about machine learning.",
        "correct": correct,
    }
    if carried is not None:
        overlap = {"carried": carried, "total": total}
        if gold_text:
            overlap["goldTurns"] = ["the gold turn text"]
        rec["goldOverlap"] = overlap
    return rec


def plain(qid, correct, carried, total):
    """A non-preference question (short-answer gold)."""
    return {
        "questionId": qid,
        "groundTruth": "Business Administration",
        "correct": correct,
        "goldOverlap": {"carried": carried, "total": total},
    }


# --- delivery bands, read from carried/total only -----------------------------------------------


def test_full_delivery_counts_toward_the_ceiling(tmp_path):
    path = make_report(tmp_path, [pref("a", False, 3, 3)])
    out = json.loads(run(path, "--json").stdout)
    assert out["delivery"] == {"full": 1, "partial": 0, "absent": 0, "unknown": 0}
    assert out["renderCeiling"] == 1


def test_partial_delivery_is_excluded(tmp_path):
    """Reverse mutation target: treating carried > 0 as reachable inflates the ceiling."""
    path = make_report(tmp_path, [pref("a", False, 1, 3)])
    out = json.loads(run(path, "--json").stdout)
    assert out["delivery"]["partial"] == 1
    assert out["renderCeiling"] == 0


def test_absent_delivery_is_excluded(tmp_path):
    path = make_report(tmp_path, [pref("a", False, 0, 3)])
    out = json.loads(run(path, "--json").stdout)
    assert out["delivery"]["absent"] == 1
    assert out["renderCeiling"] == 0


def test_gold_turns_text_does_not_make_a_cut_turn_delivered(tmp_path):
    """Pins the MEASURE-TWO-WITNESSES defect: text presence is not delivery."""
    path = make_report(tmp_path, [pref("a", False, 0, 2, gold_text=True)])
    out = json.loads(run(path, "--json").stdout)
    assert out["delivery"]["absent"] == 1
    assert out["renderCeiling"] == 0


def test_missing_overlap_is_unknown_not_full(tmp_path):
    """Reverse mutation target: defaulting missing overlap to full invents a ceiling."""
    path = make_report(tmp_path, [pref("a", False, None, None)])
    out = json.loads(run(path, "--json").stdout)
    assert out["delivery"]["unknown"] == 1
    assert out["renderCeiling"] == 0


def test_zero_total_is_unknown_not_full(tmp_path):
    path = make_report(tmp_path, [pref("a", False, 0, 0)])
    out = json.loads(run(path, "--json").stdout)
    assert out["delivery"]["unknown"] == 1
    assert out["renderCeiling"] == 0


# --- population definition ---------------------------------------------------------------------


def test_only_preference_wrong_answers_enter_the_population(tmp_path):
    path = make_report(
        tmp_path,
        [
            pref("p-full", False, 2, 2),
            pref("p-partial", False, 1, 2),
            pref("p-correct", True, 2, 2),
            plain("other-wrong", False, 5, 5),
        ],
    )
    out = json.loads(run(path, "--json").stdout)
    assert out["preference"]["population"] == 3
    assert out["preference"]["wrong"] == 2
    assert out["delivery"] == {"full": 1, "partial": 1, "absent": 0, "unknown": 0}
    assert out["renderCeiling"] == 1


def test_preference_matching_is_case_insensitive(tmp_path):
    rec = pref("a", False, 1, 1)
    rec["groundTruth"] = "The user WOULD PREFER tea over coffee."
    path = make_report(tmp_path, [rec])
    out = json.loads(run(path, "--json").stdout)
    assert out["preference"]["wrong"] == 1


# --- the two criteria and the verdict -----------------------------------------------------------


def test_criterion2_unreachable_when_ceiling_below_threshold(tmp_path):
    path = make_report(tmp_path, [pref("a", False, 1, 1)])
    out = json.loads(run(path, "--json").stdout)
    assert out["criterion2"] == {"threshold": 3, "ceiling": 1, "reachable": False}
    assert out["verdict"] == "closed"


def test_criterion1_gate_is_strict_at_the_boundary(tmp_path):
    """Reverse mutation target: `<=` vs `<` flips the boundary."""
    path = make_report(tmp_path, [pref("a", False, 1, 1)])
    at = json.loads(run(path, "--json", "--oracle-gain", "6").stdout)
    under = json.loads(run(path, "--json", "--oracle-gain", "5").stdout)
    assert at["criterion1"]["reachable"] is True
    assert under["criterion1"]["reachable"] is False


def test_verdict_open_when_a_criterion_is_reachable(tmp_path):
    path = make_report(
        tmp_path,
        [pref(f"p{i}", False, 2, 2) for i in range(3)],
    )
    out = json.loads(run(path, "--json").stdout)
    assert out["criterion2"]["reachable"] is True
    assert out["verdict"] == "open"


def test_thresholds_are_overridable(tmp_path):
    path = make_report(tmp_path, [pref("a", False, 1, 1)])
    out = json.loads(run(path, "--json", "--criterion2-threshold", "1").stdout)
    assert out["criterion2"]["threshold"] == 1
    assert out["criterion2"]["reachable"] is True


# --- CLI contract ------------------------------------------------------------------------------


def test_json_is_the_machine_readable_twin(tmp_path):
    path = make_report(tmp_path, [pref("a", False, 2, 2)])
    proc = run(path, "--json")
    assert proc.returncode == 0
    out = json.loads(proc.stdout)
    for key in (
        "delivery",
        "preference",
        "renderCeiling",
        "criterion1",
        "criterion2",
        "oracleGain",
        "verdict",
    ):
        assert key in out


def test_human_table_prints_the_ceiling_and_verdict(tmp_path):
    path = make_report(tmp_path, [pref("a", False, 2, 2)])
    proc = run(path)
    assert proc.returncode == 0
    assert "render ceiling" in proc.stdout
    assert "verdict" in proc.stdout


def test_empty_questions_do_not_divide_by_zero(tmp_path):
    path = make_report(tmp_path, [])
    out = json.loads(run(path, "--json").stdout)
    assert out["preference"] == {"population": 0, "wrong": 0}
    assert out["renderCeiling"] == 0
    assert out["verdict"] == "closed"


def test_missing_report_refuses(tmp_path):
    proc = subprocess.run(
        ["node", str(TOOL), "--json"],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert proc.returncode != 0
    assert "usage" in proc.stderr.lower()


def test_self_test_passes():
    proc = subprocess.run(
        ["node", str(TOOL), "--self-test"],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stderr
    assert "self-test" in proc.stdout.lower()
