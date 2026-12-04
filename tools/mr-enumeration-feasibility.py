#!/usr/bin/env python3
"""Feasibility gate for the MR enumeration axis (TallyMem, §13.332/§13.333).

    python3 tools/mr-enumeration-feasibility.py <report.json> [--threshold 6] [--json]
    python3 tools/mr-enumeration-feasibility.py --self-test

## What this exists to decide, before a runner is spent

The MR enumeration axis registers a ledger of events built before the question, with a schema
for what counts as an item and what is a legitimate exclusion. The reader writes scope,
predicate and operation; the count is executed, not narrated. TallyMem measured +13.8 points
on 99 held-out MINTEval repositories (arXiv 2610.19474). §13.332.3 registered the axis for this
repository; §13.333.2 then priced it honestly:

  - population: the **set-of-items** MR failures (golds in [2, 10]), of which the regime at
    registration had 9 (7 selection, 2 aggregation);
  - criterion: paired-mask movement of **>= 6 conversions against <= 1 loss** on 4 repetitions;
    "the net-delta bar does not apply to this axis and never will";
  - corpus consequence: "+1.8 points at absolute perfection. This axis cannot reach 95.6% ...
    and must not be dispatched as if it could";
  - falsifier: if the nine convert and the corpus is silent, that is the EXPECTED outcome -- a
    headline-vs-resolution test would be the wrong gate here.

So the question this tool asks is not "can the headline move" (the registration says it cannot
and should not). It is the cheaper, prior question: **can the registered criterion be reached
at all on the current arm?** A mechanism cannot convert six questions that are not there to
convert. The ceiling on conversions is the number of count-shaped WRONG answers in the set
population. On the adopted arm `45923435343` that population is **4** (2 selection-under, 2
aggregation-operation), below the registered threshold of 6 -- so the criterion is unreachable
by construction, whatever TallyMem's published lift.

## The three defects this gate pins down

1. **Set population, not numeric_mismatch (§13.333.1).** Two classifiers disagree. The failure
   census's `numeric_mismatch` counts any MR failure with a numeric gold and a different
   numeric answer, including balances/durations/percentages ($3,750, 720 minutes, 99 posts)
   where the operands are not members; it read 15 of 21 on `42467392736`. The set mechanism
   addresses `mr-residual-census`'s [2, 10] population (9 of 30 on `42013256884`). Quoting 15
   while placing the mechanism on sets is the error. This tool imports the product's own
   `mr_residual_census.census()` -- it does not re-implement the classifier -- and reports the
   excluded numeric failures beside the population so the two counts cannot be conflated.
2. **Conversions gate, not headline delta.** The registered criterion is paired conversions,
   not corpus accuracy. §13.333.2 forbids the net-delta bar on this axis and §13.333.2's
   falsifier says a silent corpus is expected. Comparing lift to the harness resolution here
   would answer a question the registration explicitly does not ask.
3. **Already-correct items cannot convert.** `mr_residual_census` classifies only in-window
   records; its `correct` count (26 on the adopted arm) is reported, not treated as targets. A
   mechanism that flips a correct answer can only lose, against the guard's <= 1 loss.

The threshold is an external, sourced input (default 6, §13.333.2), printed next to the
verdict with its provenance, like the oracle gain in `answer-shape-audit.mjs`. No model, no
embedding, no network, no clock: given a report the tool is byte-identical forever.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_THRESHOLD = 6
CRITERION_SOURCE = (
    "PREREGISTRATION-CORTEX-MEMORY-ARM.md §13.333.2 "
    "(>= 6 conversions / <= 1 loss on the 4-repetition paired mask; net-delta bar does not apply)"
)


def _load(name: str, filename: str):  # noqa: ANN202 - module loaded by path
    """Load a hyphenated tool module by path (as the tools load each other)."""
    spec = importlib.util.spec_from_file_location(name, ROOT / "tools" / filename)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _readout():  # noqa: ANN202 - module loaded by path
    return _load("readout_arm_run_for_enum_gate", "readout-arm-run.py")


# The product classifier, imported not copied: one definition of what a set-shaped MR failure is.
_product_census = _load("mr_residual_census_for_enum_gate", "mr-residual-census.py")


def numeric_failure_excluded(report: dict, capability: str = "MR") -> int:
    """MR failures with a numeric gold that the product's set-window excludes (§13.333.1).

    These are the balances/durations/percentages the `numeric_mismatch` instrument would count
    and the set mechanism cannot touch. They are reported beside the population so a reader
    never mistakes the two. A gold is "numeric" if it contains a digit; the product decides
    membership via its own `count_of`.
    """
    readout = _readout()
    count = 0
    for record in report.get("questions", []):
        if not isinstance(record, dict):
            continue
        if record.get("capability") != capability or record.get("correct") is True:
            continue
        gold = record.get("groundTruth")
        if isinstance(gold, str) and re.search(r"\d", gold) and readout.count_of(gold) is None:
            count += 1
    return count


def audit(report: dict, threshold: int = DEFAULT_THRESHOLD, capability: str = "MR") -> dict:
    """Audit the registered conversions criterion against the arm's reachable population."""
    summary = _product_census.census(report, capability)
    population = summary["wrong"]
    reachable = population >= threshold
    return {
        "questionCount": len(report.get("questions", [])),
        "capability": capability,
        "registeredPopulation": population,
        "correctInWindow": summary["correct"],
        "inWindow": summary["inWindow"],
        "wrongByClass": summary["wrongByClass"],
        "excludedNumericFailures": numeric_failure_excluded(report, capability),
        "reachableCeiling": population,
        "criterion": {
            "kind": "paired-conversions",
            "threshold": threshold,
            "ceiling": population,
            "reachable": reachable,
        },
        "criterionSource": CRITERION_SOURCE,
        "verdict": "open" if reachable else "closed",
    }


def render(result: dict) -> str:
    c = result["criterion"]
    return "\n".join(
        [
            f"questions                       {result['questionCount']}",
            f"capability                      {result['capability']}",
            f"set-window records              {result['inWindow']}",
            f"  correct (not targets)         {result['correctInWindow']}",
            f"registered population (wrong)   {result['registeredPopulation']}",
            f"  by class                      {result['wrongByClass']}",
            f"excluded numeric failures       {result['excludedNumericFailures']}",
            f"reachable conversion ceiling    {result['reachableCeiling']}",
            f"criterion                       {c['kind']} >= {c['threshold']} conversions",
            f"  reachable                     {c['reachable']}",
            f"  provenance: {result['criterionSource']}",
            "",
            f"verdict: {result['verdict']}",
        ]
    )


def self_test() -> int:  # noqa: C901 - assertions are intentionally flat
    checks = 0

    def eq(a, b, label):
        nonlocal checks
        if a != b:
            raise AssertionError(f"self-test {label}: expected {b!r}, got {a!r}")
        checks += 1

    def record(qid, correct, gold="3", answer="3", kept=3):
        items = "\n".join(f"- item {i}" for i in range(kept))
        return {
            "questionId": qid,
            "capability": "MR",
            "groundTruth": gold,
            "answer": answer,
            "rawOutput": f"Step 1:\n{items}\n\nStep 2:\nAnswer: {answer}",
            "correct": correct,
        }

    # product classifier is the population source; correct records are not targets
    four_wrong = [record(f"w{i}", False, answer="1") for i in range(4)]
    three_right = [record(f"r{i}", True) for i in range(3)]
    a = audit({"questions": four_wrong + three_right})
    eq(a["registeredPopulation"], 4, "population-four")
    eq(a["correctInWindow"], 3, "correct-not-target")
    eq(a["criterion"]["reachable"], False, "four-below-six")
    eq(a["verdict"], "closed", "closed")

    # numeric balance outside the set window is excluded, not counted
    balance = record("bal", False, gold="$3,750", answer="3750", kept=2)
    b = audit({"questions": four_wrong + [balance]})
    eq(b["registeredPopulation"], 4, "balance-not-population")
    eq(b["excludedNumericFailures"], 1, "balance-excluded")

    # threshold boundary and override
    seven = [record(f"q{i}", False, answer="1") for i in range(7)]
    eq(audit({"questions": seven})["criterion"]["reachable"], True, "seven-reaches-six")
    eq(audit({"questions": seven})["verdict"], "open", "seven-open")
    eq(audit({"questions": seven}, threshold=8)["verdict"], "closed", "eight-threshold-closed")
    six = [record(f"q{i}", False, answer="1") for i in range(6)]
    eq(audit({"questions": six})["criterion"]["reachable"], True, "boundary-inclusive")

    # empty and wrong capability
    empty = audit({"questions": []})
    eq(empty["registeredPopulation"], 0, "empty-population")
    eq(empty["verdict"], "closed", "empty-closed")
    ie = audit({"questions": [{"questionId": "x", "capability": "IE", "correct": False, "answer": "1"}]})
    eq(ie["registeredPopulation"], 0, "ie-not-mr")

    print(f"self-test ok: {checks} assertions")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("report", nargs="?")
    parser.add_argument("--threshold", type=int, default=DEFAULT_THRESHOLD)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        return self_test()
    if not args.report:
        sys.stderr.write(
            "usage: mr-enumeration-feasibility.py <report.json> [--threshold 6] [--json]\n"
            "       mr-enumeration-feasibility.py --self-test\n"
        )
        return 2
    report = json.loads(Path(args.report).read_text())
    result = audit(report, threshold=args.threshold)
    sys.stdout.write(
        (json.dumps(result, indent=2) if args.json else render(result)) + "\n"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
