"""Tests for `tools/commitment-axis-audit.mjs`, the reading-side commitment feasibility gate.

The commitment axis (`replyRepair=commitment`, §13.334) re-asks a reply that is a prose
refusal. It was dispatched three times: E3 (`42539923976`) converted 15/15 with no headline
movement, `43051879550` read 91.35% against a >=92.0% gate, and the same-room pair
`42791109966` read +0.25 points at McNemar p=0.607 -- all inside the harness's own 0.90-point
draw spread (§13.336.1). The verdict is `not adopted` and "not owed a fourth dispatch."

This tool makes that verdict recomputable from any report WITHOUT a runner. A commitment
repair changes no evidence: its lift upper bound is the number of WRONG targets it could
flip, which is bounded by the prose-decline wrong count divided by N. Three defects must not
recur:

  - **purity is not lift.** `reply-shape-census.mjs` prints "worth dispatching" when every
    target is wrong (population purity 100%), but E3 proved 100% conversion with no headline
    movement. The verdict must compare lift against resolution, never purity.
  - **population size is not failure count (§13.333).** A target that is already correct
    cannot move up. The lift numerator is the WRONG target count, not the population; a bare
    decline (ABS, 30/30 correct) contributes zero.
  - **bare-decline is not a commitment target.** The product classifier routes the ABS token
    to `bare-decline`, which `commitment` never plans to repair. Counting it would manufacture
    a 30-question population the mechanism cannot touch.
"""

from __future__ import annotations

import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "commitment-axis-audit.mjs"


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


def run_json(path, *args):
    proc = run(path, "--json", *args)
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


def prose_retry(correct, qid=None):
    """A prose refusal the commitment repair plans to re-ask (§13.334 classifier).

    The rawOutput is the bare refusal text, as in the archived artifacts. A `Step 2:` heading
    would make `parseAnswer` treat the refusal as a committed answer (verified against the
    product classifier), which is exactly why the census reads rawOutput directly.
    """
    return {
        "questionId": qid or f"prose-{correct}",
        "rawOutput": "Not specified in the evidence",
        "correct": correct,
        "capability": "multi-session",
    }


def bare_decline(correct):
    """The ABS token: a decline whose gold IS a decline, routed away from commitment."""
    return {
        "questionId": f"abs-{correct}",
        "rawOutput": "INSUFFICIENT_EVIDENCE",
        "correct": correct,
        "capability": "abstention",
    }


def committed(correct):
    return {
        "questionId": f"ok-{correct}",
        "rawOutput": "Answer: 42",
        "correct": correct,
        "capability": "assistant",
    }


# --- self-test ---------------------------------------------------------------------------


def test_self_test_passes():
    proc = subprocess.run(
        ["node", str(TOOL), "--self-test"],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stderr
    assert "self-test ok" in proc.stdout


# --- product classifier is the source of truth -------------------------------------------


def test_uses_product_classifier_not_a_copy(tmp_path):
    """A prose refusal is a commitment target; the ABS token and a committed answer are not."""
    report = make_report(
        tmp_path,
        [prose_retry(False), prose_retry(True), bare_decline(False), committed(False)],
    )
    data = run_json(report)
    c = data["commitment"]
    assert c["population"] == 2, c  # two prose refusals, one wrong one right
    assert c["wrong"] == 1, c  # only the wrong prose refusal can move
    assert c["bareDeclines"] == 1, c  # counted separately, never a commitment target
    assert c["bareDeclinesWrong"] == 1, c  # its own correct flag, kept for visibility only


def test_purity_is_not_lift(tmp_path):
    """100% purity (all targets wrong) still yields lift 0.4 < 0.90 -> closed.

    This is the E3 finding: 15/15 converted, headline inside the draw spread.
    """
    report = make_report(tmp_path, [prose_retry(False), prose_retry(False)])
    data = run_json(report, "--question-count", "500")
    assert data["questionCount"] == 500, data
    assert data["commitment"]["population"] == 2
    assert data["commitment"]["wrong"] == 2
    assert data["purity"] == 1.0, data  # perfect purity
    assert abs(data["liftCeilingPoints"] - 0.4) < 1e-9, data
    assert data["resolutionPoints"] == 0.9, data
    assert data["detectable"] is False, data
    assert data["verdict"] == "closed", data


def test_lift_numerator_is_wrong_not_population(tmp_path):
    """§13.333: a correct target cannot move up; do not quote population as failures."""
    wrong_only = run_json(
        make_report(tmp_path, [prose_retry(False), prose_retry(True)], "mixed.json"),
        "--question-count",
        "100",
    )
    all_wrong = run_json(
        make_report(tmp_path, [prose_retry(False), prose_retry(False)], "all.json"),
        "--question-count",
        "100",
    )
    # Same population (2), different wrong counts (1 vs 2) -> different lift.
    assert wrong_only["commitment"]["population"] == 2
    assert all_wrong["commitment"]["population"] == 2
    assert abs(wrong_only["liftCeilingPoints"] - 1.0) < 1e-9, wrong_only
    assert abs(all_wrong["liftCeilingPoints"] - 2.0) < 1e-9, all_wrong


def test_bare_decline_never_enters_population(tmp_path):
    """30 ABS tokens must not manufacture a 30-question commitment population."""
    report = make_report(tmp_path, [bare_decline(False) for _ in range(30)])
    data = run_json(report)
    assert data["commitment"]["population"] == 0, data
    assert data["commitment"]["bareDeclines"] == 30, data
    assert data["liftCeilingPoints"] == 0, data
    assert data["verdict"] == "closed", data


# --- resolution is an external, sourced input --------------------------------------------


def test_resolution_is_overridable_and_sourced(tmp_path):
    report = make_report(tmp_path, [prose_retry(False), prose_retry(False)])
    tight = run_json(report, "--question-count", "500", "--resolution", "0.3")
    assert tight["resolutionPoints"] == 0.3
    assert tight["detectable"] is True  # 0.4 > 0.3 -> detectable
    assert tight["verdict"] == "open", tight
    assert "13.336.1" in tight["resolutionSource"], tight


def test_empty_and_zero_count(tmp_path):
    empty = run_json(make_report(tmp_path, []))
    assert empty["commitment"]["population"] == 0
    assert empty["liftCeilingPoints"] == 0
    assert empty["verdict"] == "closed"
    zero = run_json(make_report(tmp_path, [], "zero.json"), "--question-count", "0")
    assert zero["liftCeilingPoints"] == 0, zero
    assert zero["verdict"] == "closed"


def test_missing_raw_output_is_not_a_target(tmp_path):
    report = make_report(
        tmp_path,
        [{"questionId": "no-raw", "correct": False}, {"questionId": "null-raw", "rawOutput": None, "correct": False}],
    )
    data = run_json(report)
    assert data["commitment"]["population"] == 0, data
    assert data["verdict"] == "closed"


# --- real archived arm, no runner ---------------------------------------------------------


def test_real_adopted_arm_is_closed():
    real = ROOT.parent / "art45923435343" / "x" / "benchmark-cortex-memory-ablation-report.json"
    if not real.exists():
        return  # archived arm not present in this checkout
    proc = subprocess.run(
        ["node", str(TOOL), "--report", str(real), "--json"],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stderr
    data = json.loads(proc.stdout)
    assert data["questionCount"] == 500, data
    assert data["commitment"]["population"] == 2, data  # product classifier census
    assert data["commitment"]["wrong"] == 2, data
    assert abs(data["liftCeilingPoints"] - 0.4) < 1e-9, data
    assert data["verdict"] == "closed", data


def test_usage_without_report():
    proc = subprocess.run(["node", str(TOOL)], capture_output=True, text=True, check=False, cwd=ROOT)
    assert proc.returncode == 2
    assert "usage" in proc.stderr
