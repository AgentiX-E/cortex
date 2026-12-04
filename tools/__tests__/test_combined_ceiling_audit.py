"""Tests for tools/combined-ceiling-audit.py — the cross-axis reachability gate.

The audit answers one question with no runner and no model call: can the per-question
populations of the six closed axes cover the SOTA gap, even at 100% conversion?

Three defects are pinned down here, each discovered by a paid experiment:

  1. Layer separation — write/retrieve-side populations (MR ledger, KU slot, undelivered
     gold) are NOT dispatchable read-side mechanisms. Mixing them into the ceiling would
     claim the gap is reachable by "another prompt" when it needs an architecture change.
  2. Union, not sum — one question reachable by two axes counts once. The overlap fixture
     (preference AND commitment) must collapse to a single question.
  3. Ceiling is not a gain — an axis whose own gate is already proven unreachable contributes
     an upper bound, not a promise. The verdict compares the CEILING to the gap; it never
     claims the gain will be realized. Gap is in QUESTIONS (need = target - correct), never
     percentage points.
"""

import json
import pathlib
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "combined-ceiling-audit.py"


def _q(qid, *, correct=False, raw="Answer: 42", gt=None, carried=None, total=None,
       capability=None, answer=None, turns=None):
    rec = {"questionId": qid, "correct": correct, "rawOutput": raw}
    if gt is not None:
        rec["groundTruth"] = gt
    if carried is not None:
        rec["goldOverlap"] = {"carried": carried, "total": total}
    if capability is not None:
        rec["capability"] = capability
    if answer is not None:
        rec["answer"] = answer
    if turns is not None:
        rec["turns"] = turns
    return rec


def _commitment(qid):
    return _q(qid, raw="Not specified in the evidence")


def _shape_full(qid):
    return _q(qid, gt="She would prefer tea", carried=5, total=5)


def _shape_partial(qid):
    return _q(qid, gt="She would prefer tea", carried=3, total=5)


def _mr_set(qid, gold=3, answer=2):
    items = "\n".join(f"- item {i}" for i in range(answer))
    return _q(qid, capability="MR", gt=str(gold), answer=str(answer),
              raw=f"Step 1:\n{items}\n\nStep 2:\nAnswer: {answer}")


def _overlap(qid):
    """A preference question whose gold is fully delivered AND a prose refusal."""
    return _q(qid, gt="She would prefer tea", carried=5, total=5,
              raw="Not specified in the evidence")


def _report(tmp_path, questions, correct=None, question_count=None):
    correct = len(questions) if correct is None else correct
    qc = len(questions) if question_count is None else question_count
    data = {"questions": questions, "questionCount": qc, "correct": correct}
    path = tmp_path / "report.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def run_json(report, *args):
    out = subprocess.run(
        [sys.executable, str(TOOL), str(report), "--json", *args],
        capture_output=True, text=True,
    )
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def test_self_test_passes():
    out = subprocess.run([sys.executable, str(TOOL), "--self-test"], capture_output=True, text=True)
    assert out.returncode == 0, out.stdout + out.stderr


def test_commitment_targets_are_identified(tmp_path):
    r = _report(tmp_path, [_commitment("c1"), _commitment("c2"), _q("ok", correct=True)])
    d = run_json(r)
    assert set(d["axisTargets"]["commitment"]["ids"]) == {"c1", "c2"}
    assert d["axisTargets"]["commitment"]["count"] == 2


def test_shape_targets_require_full_delivery(tmp_path):
    r = _report(tmp_path, [_shape_full("full"), _shape_partial("partial"), _q("plain")])
    d = run_json(r)
    assert set(d["axisTargets"]["shape"]["ids"]) == {"full"}
    assert "partial" not in d["axisTargets"]["shape"]["ids"]


def test_enumeration_targets_are_set_of_items_only(tmp_path):
    r = _report(tmp_path, [_mr_set("e1"), _mr_set("e2"), _q("other", capability="MR", gt="$3,750", answer="3750")])
    d = run_json(r)
    assert set(d["axisTargets"]["enumeration"]["ids"]) == {"e1", "e2"}
    assert d["axisTargets"]["enumeration"]["count"] == 2


def test_mechanism_axes_have_zero_population(tmp_path):
    """route/extraction/reader failed at the mechanism level — no per-question target."""
    r = _report(tmp_path, [_q("x")])
    d = run_json(r)
    for axis in ("route", "extraction", "reader"):
        assert d["axisTargets"][axis]["count"] == 0
        assert d["axisTargets"][axis]["layer"] == "mechanism"


def test_union_deduplicates_overlap(tmp_path):
    """A question that is both preference-full and a prose refusal counts ONCE."""
    r = _report(tmp_path, [_overlap("both"), _commitment("c1"), _shape_full("s1")])
    d = run_json(r)
    ids = d["ceiling"]["ids"]
    assert len(ids) == len(set(ids)), "union must not double-count an overlap"
    # overlap + c1 (commitment) + s1 (shape) = 3 unique, not 4
    assert d["ceiling"]["count"] == 3, d["ceiling"]


def test_gap_is_in_questions_not_percentage_points(tmp_path):
    """need = target - correct (questions), never a pp difference."""
    # 10 questions: correct=7 (70%), Synap target default 95.6% => ceil(9.56)=10, need=3
    qs = [_q(f"c{i}", correct=True) for i in range(7)] + [_commitment(f"w{i}") for i in range(3)]
    r = _report(tmp_path, qs, correct=7)
    d = run_json(r)
    assert d["gap"]["synap"]["need"] == 3, d["gap"]
    assert isinstance(d["gap"]["synap"]["need"], int)
    # 3 wrong at 95.6% would be 2.2 pp — the gate must NOT use that as the number to beat.
    assert d["gap"]["synap"]["need"] != 2.2


def test_verdict_closed_when_ceiling_below_synap_gap(tmp_path):
    """Adopted-arm baseline (467/500): Synap gap 11, ceiling 3 -> closed."""
    qs = [_q(f"ok{i}", correct=True) for i in range(467)] + [_commitment(f"w{i}") for i in range(3)]
    r = _report(tmp_path, qs, correct=467, question_count=500)
    d = run_json(r)
    assert d["ceiling"]["count"] == 3
    assert d["verdict"]["synapGap"] == 11
    assert d["verdict"]["reachesSynap"] is False
    assert d["verdict"]["verdict"] == "closed"


def test_verdict_open_when_ceiling_meets_gap(tmp_path):
    """Ceiling >= gap -> open (the arithmetic, not a claim the gain is realized)."""
    qs = [_q(f"ok{i}", correct=True) for i in range(467)] + [_commitment(f"w{i}") for i in range(11)]
    r = _report(tmp_path, qs, correct=467, question_count=500)
    d = run_json(r)
    assert d["ceiling"]["count"] == 11
    assert d["verdict"]["synapGap"] == 11
    assert d["verdict"]["reachesSynap"] is True
    assert d["verdict"]["verdict"] == "open"


def test_ceiling_is_an_upper_bound_not_a_gain(tmp_path):
    """Even when open, the tool labels the number a ceiling and reports per-axis gates."""
    qs = [_q(f"ok{i}", correct=True) for i in range(489)] + [_commitment(f"w{i}") for i in range(11)]
    r = _report(tmp_path, qs, correct=489)
    d = run_json(r)
    assert d["ceiling"]["kind"] == "theoretical-upper-bound"
    assert "individualGates" in d
    assert d["axisTargets"]["commitment"]["individualReachable"] is False  # lift 0.4 < 0.9
    assert d["axisTargets"]["shape"]["individualReachable"] is False        # 3 > 1
    assert d["axisTargets"]["enumeration"]["individualReachable"] is False  # 6 > 4


def test_residual_reports_wrongs_outside_ceiling(tmp_path):
    """Wrongs with no priced per-question axis are counted, so 'gap not here' is visible."""
    qs = [_q(f"ok{i}", correct=True) for i in range(490)] + [_commitment("w1")] + [
        _q(f"u{i}", correct=False) for i in range(9)
    ]
    r = _report(tmp_path, qs, correct=490)
    d = run_json(r)
    assert d["residual"]["wrongOutsideCeiling"] == 9
    assert d["residual"]["wrongTotal"] == 10


def test_real_adopted_arm_ceiling_below_synap():
    """The shipped arm: 3-axis union 7, below the +11 Synap gap -> closed."""
    report = "/workspace/art45923435343/x/benchmark-cortex-memory-ablation-report.json"
    if not pathlib.Path(report).exists():
        pytest.skip("adopted arm artifact not present in this environment")
    d = run_json(report)
    assert d["questionCount"] == 500
    assert d["wrongCount"] == 33
    assert d["ceiling"]["count"] == 7, d["ceiling"]
    assert d["verdict"]["synapGap"] == 11
    assert d["verdict"]["contextGap"] == 17
    assert d["verdict"]["verdict"] == "closed"
    assert d["residual"]["wrongOutsideCeiling"] == 26
