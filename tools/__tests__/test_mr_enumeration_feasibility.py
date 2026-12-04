"""Tests for `tools/mr-enumeration-feasibility.py`, the TallyMem-axis feasibility gate.

The MR enumeration axis (§13.332/§13.333) registers a ledger of events with a schema for what
counts as an item; the reader writes scope/predicate/operation and the count is executed. Its
registered criterion (§13.333.2) is a paired-mask movement of **>= 6 conversions against <= 1
loss** on the 4-repetition mask -- explicitly NOT a corpus headline delta ("the net-delta bar
does not apply to this axis and never will"). The falsifier row says that if the nine convert
and the corpus is silent, that is the EXPECTED outcome, not a failure.

The population this mechanism addresses is the SET-of-items population, not every numeric
failure. §13.333.1 pins two disagreeing classifiers:

  - `numeric_mismatch` (failure census): any MR failure with a numeric gold and a different
    numeric answer -- includes balances/durations/percentages ($3,750, 720 minutes, 99 posts)
    where the operands are not members. 15 of 21 on `42467392736`.
  - `mr-residual-census` (§13.264.2): golds in [2, 10], a set whose size is asked. 9 of 30 on
    `42013256884`. THIS is the TallyMem population.

The registered criterion was written when the population was 9, so >= 6 was reachable. On the
adopted arm `45923435343` the same product classifier reads only **4** count-shaped wrong
answers -- below the >= 6 conversion threshold. Even perfect conversion cannot reach the gate.

Three defects the tool must not reproduce:

  1. **set population, not numeric_mismatch.** Quoting 15 (operands) while placing the mechanism
     on sets (4) is the §13.333.1 error. The tool takes its population from the product's own
     `mr_residual_census.census()`, not a numeric-gold count.
  2. **conversions gate, not headline delta.** The axis's criterion is paired conversions >= 6;
     a headline-vs-resolution test would be the wrong gate and §13.333.2 forbids it.
  3. **already-correct items cannot convert.** The 26 correct in-window records are not targets;
     a mechanism that flips them can only lose (§13.333).
"""

from __future__ import annotations

import importlib.util
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "mr-enumeration-feasibility.py"


def _load(name, filename):
    """Load a hyphenated tool module by path (the same way the tools load each other)."""
    spec = importlib.util.spec_from_file_location(name, ROOT / "tools" / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# The product classifier this tool must import, not copy.
product_census = _load("mr_residual_census", "mr-residual-census.py")


def make_report(tmp_path, records, name="report.json"):
    path = tmp_path / name
    path.write_text(json.dumps({"questions": records}))
    return path


def run(path, *args):
    return subprocess.run(
        [sys.executable, str(TOOL), str(path), *args],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )


def run_json(path, *args):
    proc = run(path, "--json", *args)
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


def mr_record(qid, correct, answer="3", kept=3, excluded=0, gold=3):
    """An in-window record the product's `classify` will read as a set of items.

    The exact parse (kept/excluded lines) is the product's job; these records carry a Step 1
    bullet list of `kept` items and an `Answer:` line, so `parse_list` and `answer_integer` see
    what the classifier expects. Correctness is the record's own judge verdict.
    """
    items = "\n".join(f"- item {i}" for i in range(kept))
    excluded_lines = "\n".join(f"- excluded {i}" for i in range(excluded))
    # `count_of` reads a bare numeral as a set size; prose like "visited 3 places" reads as None
    # and would fall outside the census window. Real records store the numeral here.
    return {
        "questionId": qid,
        "capability": "MR",
        "groundTruth": str(gold),
        "answer": answer,
        "rawOutput": f"Step 1:\n{items}\n{excluded_lines}\n\nStep 2:\nAnswer: {answer}",
        "correct": correct,
    }


# --- self-test ---------------------------------------------------------------------------


def test_self_test_passes():
    proc = subprocess.run(
        [sys.executable, str(TOOL), "--self-test"],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stderr
    assert "self-test ok" in proc.stdout


# --- uses the product classifier, not a copy ---------------------------------------------


def test_population_matches_product_residual_census(tmp_path):
    records = [mr_record(f"q{i}", False, answer="1") for i in range(4)]
    records += [mr_record(f"r{i}", True, answer="3") for i in range(3)]
    report = {"questions": records}
    path = make_report(tmp_path, records)
    data = run_json(path)
    expected = product_census.census(report)["wrong"]
    assert data["registeredPopulation"] == expected, data
    assert data["registeredPopulation"] == 4, data


def test_set_population_not_numeric_mismatch(tmp_path):
    """A numeric MR failure OUTSIDE [2,10] (a balance) must not enter the population.

    This is the §13.333.1 defect: numeric_mismatch would count it, the set mechanism cannot.
    """
    set_wrong = mr_record("set", False, answer="1", gold=3)
    balance_wrong = {
        "questionId": "balance",
        "capability": "MR",
        "groundTruth": "$3,750",
        "answer": "3750",
        "rawOutput": "Step 1:\n- item a\n- item b\n\nStep 2:\nAnswer: 3750",
        "correct": False,
    }
    path = make_report(tmp_path, [set_wrong, balance_wrong])
    data = run_json(path)
    assert data["registeredPopulation"] == 1, data  # only the set, not the balance
    assert data["excludedNumericFailures"] == 1, data  # the balance, shown but not counted


def test_correct_items_are_not_targets(tmp_path):
    """26 correct in-window records cannot convert; they are not in the population."""
    records = [mr_record(f"c{i}", True, answer="3") for i in range(26)]
    records += [mr_record(f"w{i}", False, answer="1") for i in range(2)]
    data = run_json(make_report(tmp_path, records))
    assert data["registeredPopulation"] == 2, data
    assert data["correctInWindow"] == 26, data
    assert data["reachableCeiling"] == 2, data


# --- the criterion is paired conversions, not headline delta -----------------------------


def test_gate_is_conversions_not_headline(tmp_path):
    records = [mr_record(f"q{i}", False, answer="1") for i in range(4)]
    data = run_json(make_report(tmp_path, records))
    assert data["criterion"]["kind"] == "paired-conversions", data
    assert data["criterion"]["threshold"] == 6, data
    assert data["criterion"]["reachable"] is False, data  # 4 < 6
    assert data["verdict"] == "closed", data
    # The gate is the paired-conversion count; there is no headline/resolution field to game.
    assert "resolutionPoints" not in data, data
    assert "detectable" not in data, data


def test_threshold_is_overridable_and_sourced(tmp_path):
    records = [mr_record(f"q{i}", False, answer="1") for i in range(7)]
    tight = run_json(make_report(tmp_path, records), "--threshold", "6")
    assert tight["criterion"]["reachable"] is True, tight  # 7 >= 6
    assert tight["verdict"] == "open", tight
    assert "13.333.2" in tight["criterionSource"], tight
    loose = run_json(make_report(tmp_path, records, "same.json"), "--threshold", "8")
    assert loose["criterion"]["reachable"] is False, loose
    assert loose["verdict"] == "closed", loose


def test_boundary_at_threshold(tmp_path):
    records = [mr_record(f"q{i}", False, answer="1") for i in range(6)]
    data = run_json(make_report(tmp_path, records))
    assert data["criterion"]["reachable"] is True, data  # 6 >= 6 (inclusive)
    assert data["verdict"] == "open", data


def test_empty_and_wrong_capability(tmp_path):
    empty = run_json(make_report(tmp_path, []))
    assert empty["registeredPopulation"] == 0
    assert empty["verdict"] == "closed"
    ie = make_report(tmp_path, [{"questionId": "x", "capability": "IE", "correct": False, "answer": "1"}])
    data = run_json(ie)
    assert data["registeredPopulation"] == 0, data


# --- real archived arm, no runner ---------------------------------------------------------


def test_real_adopted_arm_is_closed():
    real = ROOT.parent / "art45923435343" / "x" / "benchmark-cortex-memory-ablation-report.json"
    if not real.exists():
        return
    data = run_json(real)
    assert data["questionCount"] == 500, data
    assert data["registeredPopulation"] == 4, data  # product classifier: 2 selection + 2 aggregation
    assert data["correctInWindow"] == 26, data
    assert data["criterion"]["threshold"] == 6, data
    assert data["criterion"]["reachable"] is False, data
    assert data["verdict"] == "closed", data


def test_usage_without_report():
    proc = subprocess.run(
        [sys.executable, str(TOOL)], capture_output=True, text=True, check=False, cwd=ROOT
    )
    assert proc.returncode == 2
    assert "usage" in proc.stderr
