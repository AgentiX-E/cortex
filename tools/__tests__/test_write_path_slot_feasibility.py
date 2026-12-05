"""Tests for tools/write-path-slot-feasibility.py — the ingest-time slot feasibility gate.

The write path already HAS the slot facility: `cortex-core`'s `deriveSupersedes` (subject/
predicate/at slots) and `cortex-memory`'s `semanticUpdateFrom`. The registered question
(MEASURE-SUPERSEDE-REACH.md §6.1 / §14.123.6) is not whether the facility exists: it is
whether that facility can reach the registered criterion on the current arm BEFORE paying
for ingest-time extraction.

Three gates, each learned from a paid experiment and pinned here:

  1. **population = stale-twin, not all KU wrong.** A slot resolves a value that is already
     in the window but was superseded. Undelivered (new value never arrived) is retrieval's;
     wrong-value is not a replacement. Counting all KU wrong inflates reach (MEASURE-KU-STALE §1).
  2. **facility exists ≠ write-path reachable.** `deriveSupersedes`/`semanticUpdateFrom` are
     gated behind `adjudicateSupersession == replace`, which was withdrawn (MEASURE-KU-STALE
     §7: mark/drop withdrawn, two conflicts:true dispatches rejected). The zero-cost
     ingest-time extraction is "deferred, not refused" (semantic-facts.ts:19). A gated entry
     is not a wired write path.
  3. **economics: unchanged cost + positive published evidence.** Falsifier §6 requires
     >= 3/9 gain at UNCHANGED cost; ingest extraction is one model call per turn (the 275k
     bill PROTOCOL refuses), and the only cross-benchmark check on this dataset is a TIE
     (57.8 vs 64.4, n=45, -6.6 points, §6.1). Quoting the paper's 10.8-point single-hop
     number and ignoring the tie is using the wrong evidence.
"""

from __future__ import annotations

import importlib.util
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "write-path-slot-feasibility.py"


def _load(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / "tools" / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tool = _load("write_path_slot_feasibility", "write-path-slot-feasibility.py")


def ku_record(qid, answer, gold, correct=False):
    """A KU record whose window carries answer and/or gold, as the product classifier reads it."""
    turns = [{"index": 0, "text": f"[2023/01/01] user: say {answer}"}]
    if gold != answer:
        turns.append({"index": 1, "text": f"[2023/06/01] user: now say {gold}"})
    return {
        "questionId": qid,
        "capability": "KU",
        "correct": correct,
        "answer": answer,
        "groundTruth": gold,
        "turns": turns,
    }


def stale(qid):
    """Both the answered old value and the gold new value are in the window."""
    return ku_record(qid, "1250", "1300")


def undelivered(qid):
    """Only the answered old value is in the window; the gold never arrived."""
    return {
        "questionId": qid,
        "capability": "KU",
        "correct": False,
        "answer": "1250",
        "groundTruth": "1300",
        "turns": [{"index": 0, "text": "[2023/01/01] user: say 1250"}],
    }


def wrong_value(qid):
    """Only the gold is in the window; the answer is not a superseded value."""
    return {
        "questionId": qid,
        "capability": "KU",
        "correct": False,
        "answer": "1250",
        "groundTruth": "1300",
        "turns": [{"index": 0, "text": "[2023/06/01] user: now say 1300"}],
    }


def report(tmp_path, questions, name="report.json"):
    path = tmp_path / name
    path.write_text(json.dumps({"questions": questions, "questionCount": len(questions)}))
    return path


def run_json(rep, *args):
    out = subprocess.run(
        [sys.executable, str(TOOL), str(rep), "--json", *args],
        capture_output=True, text=True,
    )
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


# ---------------------------------------------------------------------------
# self-test
# ---------------------------------------------------------------------------

def test_self_test_passes():
    out = subprocess.run([sys.executable, str(TOOL), "--self-test"], capture_output=True, text=True)
    assert out.returncode == 0, out.stdout + out.stderr


# ---------------------------------------------------------------------------
# gate 1: population = stale-twin, not all KU wrong
# ---------------------------------------------------------------------------

def test_population_is_stale_twin_not_all_ku_wrong(tmp_path):
    rep = report(tmp_path, [stale("s1"), stale("s2"), undelivered("u1"), wrong_value("w1")])
    d = run_json(rep)
    p = d["population"]
    assert p["kuWrong"] == 4
    assert p["staleTwin"] == 2
    assert p["undelivered"] == 1
    assert p["wrongValue"] == 1
    # The population the slot can touch is staleTwin (2), never kuWrong (4).
    assert d["gates"]["resolvability"]["population"] == 2


def test_resolvability_threshold_is_sourced_and_overridable(tmp_path):
    rep = report(tmp_path, [stale(f"s{i}") for i in range(3)])
    below = run_json(rep)
    assert below["gates"]["resolvability"]["threshold"] == 6
    assert below["gates"]["resolvability"]["reachable"] is False
    raised = run_json(rep, "--resolvability-threshold", "3")
    assert raised["gates"]["resolvability"]["reachable"] is True
    assert "§14.123.6" in below["criterionSource"]


def test_correct_and_wrong_capability_are_not_targets(tmp_path):
    rep = report(tmp_path, [
        stale("s1"),
        ku_record("ok", "1250", "1300", correct=True),
        {"questionId": "ie", "capability": "IE", "correct": False, "answer": "x", "groundTruth": "y",
         "turns": []},
    ])
    d = run_json(rep)
    assert d["population"]["kuWrong"] == 1
    assert d["population"]["staleTwin"] == 1


# ---------------------------------------------------------------------------
# gate 2: facility exists ≠ write-path reachable
# ---------------------------------------------------------------------------

def test_gated_entry_is_not_a_wired_write_path(tmp_path):
    rep = report(tmp_path, [stale(f"s{i}") for i in range(9)])
    d = run_json(rep)
    f = d["facility"]
    assert f["deriveSupersedesInCore"] is True
    assert f["semanticUpdateFromInMemory"] is True
    assert f["entry"] == "gated"
    assert f["ingestDeterministic"] is False
    assert d["gates"]["facility"]["reachable"] is False


def test_facility_gate_only_passes_with_deterministic_ingest(tmp_path, monkeypatch):
    rep = report(tmp_path, [stale(f"s{i}") for i in range(3)])
    wired = dict(tool.FACILITY, entry="ingest-deterministic", ingestDeterministic=True)
    d = tool.audit(json.loads(rep.read_text()), str(rep), facility=wired)
    assert d["gates"]["facility"]["reachable"] is True
    # Facility existence alone (the default constants) still fails the gate.
    assert tool.audit(json.loads(rep.read_text()), str(rep))["gates"]["facility"]["reachable"] is False


# ---------------------------------------------------------------------------
# gate 3: economics — unchanged cost + positive published evidence
# ---------------------------------------------------------------------------

def test_per_turn_cost_violates_unchanged_cost_premise(tmp_path):
    rep = report(tmp_path, [stale(f"s{i}") for i in range(9)])
    d = run_json(rep)
    e = d["gates"]["economics"]
    assert e["unchangedCost"] is False
    assert e["reachable"] is False
    assert "275k" in d["economicsSource"]


def test_tie_evidence_is_not_positive(tmp_path):
    rep = report(tmp_path, [stale(f"s{i}") for i in range(9)])
    d = run_json(rep)
    e = d["gates"]["economics"]
    assert e["publishedDelta"] == -6.6
    assert e["positiveEvidence"] is False


def test_economics_can_be_isolated_with_overrides(tmp_path):
    rep = report(tmp_path, [stale(f"s{i}") for i in range(9)])
    good = dict(tool.ECONOMICS, ingestCost="unchanged", publishedDelta=6.6)
    d = tool.audit(json.loads(rep.read_text()), str(rep), economics=good)
    assert d["gates"]["economics"]["reachable"] is True


def test_lift_threshold_uses_stale_twin_population(tmp_path):
    rep = report(tmp_path, [stale("s1"), stale("s2")])
    good = dict(tool.ECONOMICS, ingestCost="unchanged", publishedDelta=6.6)
    d = tool.audit(json.loads(rep.read_text()), str(rep), economics=good)
    # 2 stale twins < lift threshold 3 → economics still unreachable.
    assert d["gates"]["economics"]["liftThreshold"] == 3
    assert d["gates"]["economics"]["reachable"] is False


# ---------------------------------------------------------------------------
# verdict
# ---------------------------------------------------------------------------

def test_verdict_closed_when_gates_fail(tmp_path):
    # 3 stale twins = the current arm's population: below resolvability, gated facility,
    # tie economics — all three gates fail.
    rep = report(tmp_path, [stale(f"s{i}") for i in range(3)])
    d = run_json(rep)
    assert all(g["reachable"] is False for g in d["gates"].values())
    assert d["verdict"] == "closed"


def test_verdict_open_only_when_all_gates_pass(tmp_path):
    rep = report(tmp_path, [stale(f"s{i}") for i in range(9)])
    wired = dict(tool.FACILITY, entry="ingest-deterministic", ingestDeterministic=True)
    good = dict(tool.ECONOMICS, ingestCost="unchanged", publishedDelta=6.6)
    d = tool.audit(json.loads(rep.read_text()), str(rep), facility=wired, economics=good)
    assert all(g["reachable"] is True for g in d["gates"].values())
    assert d["verdict"] == "open"


def test_real_adopted_arm_is_closed(tmp_path):
    real = ROOT.parent / "art45923435343" / "x" / "benchmark-cortex-memory-ablation-report.json"
    if not real.exists():
        return  # artifact not mounted in this environment; CLI gate still covered above.
    d = run_json(real)
    assert d["population"]["staleTwin"] == 3
    assert d["verdict"] == "closed"
