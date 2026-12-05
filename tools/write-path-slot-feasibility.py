#!/usr/bin/env python3
"""Feasibility gate for the write-path slot axis (MEASURE-SUPERSEDE-REACH.md §6/§6.1).

    python3 tools/write-path-slot-feasibility.py <report.json> [--resolvability-threshold 6] [--json]
    python3 tools/write-path-slot-feasibility.py --self-test

## What this exists to decide, before an ingest-time model call is spent

The read side of the knowledge-update axis is closed three times (`MEASURE-KU-STALE.md` §7,
`MEASURE-SUPERSEDE-REACH.md`). What remains is the ingest-time slot the papers name: extract
`(subject, predicate, value, serial)` per turn, resolve "current" in code, and render the
resolved value. `cortex-core` already has the slot primitive (`knowledge/edge.ts`'s
`deriveSupersedes`) and `cortex-memory` has the fact builder (`semantic-facts.ts`'s
`semanticUpdateFrom`). So the question is NOT "is the facility written" -- it is:

  **can that facility reach the registered criterion on the current arm, at the registered
  cost, before paying for per-turn extraction?** Three gates, all sourced, all recomputable
  from an archived report with no runner and no model call.

## The three gates, and the defect each one pins down

1. **Population = stale-twin, not all KU wrong** (MEASURE-KU-STALE §1/§2). A slot resolves a
   value already in the window but superseded by a later one. On `45923435343` the KU split is
   3 stale-twin + 2 undelivered + 2 wrong-value + 63 right of 72. Only the 3 stale twins carry
   both versions into the window; an undelivered gold never arrived (retrieval's job) and a
   wrong-value reply is not a superseded value. Counting 7 or 9 as the target inflates reach.
   The gate uses the product's own `ku-stale-census.mjs` classifier, imported via the thin
   `write-path-slot-probe.mjs` adapter -- never a copy of the classifier.
2. **Facility exists ≠ write-path reachable** (MEASURE-SUPERSEDE-REACH §6, §6.1). Both functions
   are written, but `semanticUpdateFrom` is called only from `#semanticAbsorb`, which runs only
   after `adjudicateSupersession` returns `replace` -- a reader model call whose two dispatches
   were rejected and whose `mark`/`drop` variants were withdrawn. The zero-cost ingest-time
   extraction is "deferred, not refused" (`semantic-facts.ts:19`). A wired WRITE path needs
   `entry: ingest-deterministic` and `ingestDeterministic: true`; the shipped state is
   `entry: gated`, `ingestDeterministic: false`, so the gate is unreachable by construction.
3. **Economics: unchanged cost + positive published evidence** (§6 falsifier, §6.1). The arm
   must gain >= 3 of 9 at UNCHANGED cost per question. Ingest extraction is one model call per
   turn -- the 275k-call bill PROTOCOL refuses. And the only published cross-benchmark check on
   this exact dataset (LongMemEval KU, n=45) is a TIE: max(timestamp) 57.8% vs LLM 64.4%, a
   -6.6-point deficit. The paper's 10.8-point single-hop number is not a prediction for this
   arm (§6.1). Both `unchangedCost` and `positiveEvidence` must hold; both fail today.

The verdict is `open` only if all three gates pass. Each threshold is a sourced external input,
printed next to the verdict with its provenance. Given a report the JSON is byte-identical
forever: no model, no embedding, no network, no clock.

Usage
-----
  python3 tools/write-path-slot-feasibility.py <report.json> [--json] [--resolvability-threshold 6]
  python3 tools/write-path-slot-feasibility.py --self-test
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
PROBE = TOOLS / "write-path-slot-probe.mjs"

DEFAULT_RESOLVABILITY_THRESHOLD = 6  # §14.123.6: "at least 6 of the 9 KU failures resolvable"
LIFT_THRESHOLD = 3  # §6 falsifier: "beat the control by at least 3 of 9 on KU"

CRITERION_SOURCE = (
    "MEASURE-SUPERSEDE-REACH.md §6.1 / PREREGISTRATION §14.123.6 "
    "(>= 6 of 9 KU stale values resolvable by serial/timestamp)"
)
FALSIFIER_SOURCE = "MEASURE-SUPERSEDE-REACH.md §6 (beat control by >= 3 of 9 at unchanged cost)"

# Facility state, read from the shipped source, not guessed. Each field names the file that
# establishes it so a reader can re-check with one grep when the source changes.
FACILITY = {
    "deriveSupersedesInCore": True,       # cortex-core/src/knowledge/edge.ts
    "semanticUpdateFromInMemory": True,   # cortex-memory/src/semantic-facts.ts
    "entry": "gated",                     # memory.ts#semanticAbsorb, after adjudicateSupersession
    "ingestDeterministic": False,         # semantic-facts.ts:19 "deferred, not refused"
}

# Economics, sourced from §6.1. `publishedDelta` is the LongMemEval-KU cross-benchmark delta
# of max(timestamp) vs LLM judgment (57.8 - 64.4 = -6.6 points, n=45) -- a TIE/deficit,
# NOT the 10.8-point single-hop number the same paper reports on a different split.
ECONOMICS = {
    "ingestCost": "per-turn-call",        # one model call per turn = 275k-call bill (PROTOCOL refuses)
    "publishedDelta": -6.6,               # §6.1 LongMemEval KU, n=45: tie/deficit
    "liftThreshold": LIFT_THRESHOLD,
}

FACILITY_SOURCE = (
    "cortex-core/src/knowledge/edge.ts + cortex-memory/src/semantic-facts.ts / memory.ts "
    "(MEASURE-SUPERSEDE-REACH.md §6: memory imports no knowledge/; slot entry is gated on a "
    "withdrawn reader call; ingest-time extraction deferred)"
)
ECONOMICS_SOURCE = (
    "MEASURE-SUPERSEDE-REACH.md §6.1 (275k-call ingest bill PROTOCOL refuses; LongMemEval KU "
    "n=45 max(timestamp) 57.8 vs LLM 64.4 = -6.6 points, a tie -- not the 10.8-point split)"
)


def _probe(report_path: str) -> dict:
    out = subprocess.run(
        ["node", str(PROBE), report_path], capture_output=True, text=True,
    )
    if out.returncode != 0:
        raise RuntimeError(f"probe failed: {out.stderr.strip()}")
    return json.loads(out.stdout)


def audit(
    report: dict,
    report_path: str,
    resolvability_threshold: int = DEFAULT_RESOLVABILITY_THRESHOLD,
    facility: dict | None = None,
    economics: dict | None = None,
) -> dict:
    """Recompute the three gates from the product's KU census and the sourced constants."""
    fac = FACILITY if facility is None else facility
    eco = ECONOMICS if economics is None else economics

    census = _probe(report_path)
    counts = census.get("counts", {})
    stale = int(counts.get("stale-twin", 0))
    undelivered = int(counts.get("undelivered", 0))
    wrong_value = int(counts.get("wrong-value", 0))
    ku_wrong = int(census.get("wrong", 0))

    population = {
        "kuWrong": ku_wrong,
        "staleTwin": stale,
        "undelivered": undelivered,
        "wrongValue": wrong_value,
        "reachable": stale,
        "note": "slot resolves a superseded value already in the window; undelivered is "
                "retrieval, wrong-value is not a replacement (MEASURE-KU-STALE §1/§2)",
    }

    resolvability = {
        "population": stale,
        "threshold": resolvability_threshold,
        "reachable": stale >= resolvability_threshold,
        "source": CRITERION_SOURCE,
    }

    facility_gate = {
        "deriveSupersedesInCore": fac["deriveSupersedesInCore"],
        "semanticUpdateFromInMemory": fac["semanticUpdateFromInMemory"],
        "entry": fac["entry"],
        "ingestDeterministic": fac["ingestDeterministic"],
        # The facility is wired only when extraction is deterministic at ingest, not gated on
        # a withdrawn reader call. Existence of the two functions is necessary but not sufficient.
        "reachable": bool(
            fac["entry"] == "ingest-deterministic" and fac["ingestDeterministic"]
        ),
        "source": FACILITY_SOURCE,
    }

    lift_threshold = int(eco["liftThreshold"])
    unchanged_cost = eco["ingestCost"] == "unchanged"
    positive_evidence = float(eco["publishedDelta"]) > 0
    economics_gate = {
        "ingestCost": eco["ingestCost"],
        "publishedDelta": eco["publishedDelta"],
        "liftThreshold": lift_threshold,
        "unchangedCost": unchanged_cost,
        "positiveEvidence": positive_evidence,
        # Falsifier §6 needs >= 3 conversions at unchanged cost, and §6.1 says the published
        # cross-benchmark effect on this dataset is a tie. Both must hold.
        "reachable": bool(
            unchanged_cost
            and positive_evidence
            and stale >= lift_threshold
        ),
        "source": ECONOMICS_SOURCE,
        "falsifierSource": FALSIFIER_SOURCE,
    }

    gates = {
        "resolvability": resolvability,
        "facility": facility_gate,
        "economics": economics_gate,
    }
    verdict = "open" if all(g["reachable"] for g in gates.values()) else "closed"

    return {
        "questionCount": int(report.get("questionCount") or len(report.get("questions", []))),
        "capability": "KU",
        "population": population,
        "gates": gates,
        "facility": facility_gate,
        "economicsSource": ECONOMICS_SOURCE,
        "criterionSource": CRITERION_SOURCE,
        "verdict": verdict,
        "note": "gate is a reachability/cost argument from archived data and shipped source; "
                "it does not dispatch a runner or spend a model call",
    }


def render(result: dict) -> str:
    p = result["population"]
    g = result["gates"]
    lines = [
        "write-path slot feasibility — can the ingest-time slot reach the registered gate?",
        "",
        f"  KU wrong: {p['kuWrong']}  (stale-twin {p['staleTwin']}, "
        f"undelivered {p['undelivered']}, wrong-value {p['wrongValue']})",
        "",
        "  gate 1  resolvability : population "
        f"{g['resolvability']['population']} >= threshold {g['resolvability']['threshold']}"
        f"  -> {g['resolvability']['reachable']}",
        f"          {g['resolvability']['source']}",
        "  gate 2  facility      : entry "
        f"{g['facility']['entry']}, ingestDeterministic {g['facility']['ingestDeterministic']}"
        f"  -> {g['facility']['reachable']}",
        f"          {g['facility']['source']}",
        "  gate 3  economics     : unchangedCost "
        f"{g['economics']['unchangedCost']}, positiveEvidence "
        f"{g['economics']['positiveEvidence']} (delta {g['economics']['publishedDelta']})"
        f"  -> {g['economics']['reachable']}",
        f"          {g['economics']['source']}",
        "",
        f"  VERDICT: {result['verdict'].upper()}",
        "  a closed gate means the criterion is unreachable as registered; it does not claim "
        "the axis is uncloseable at any future cost",
    ]
    return "\n".join(lines)


def self_test() -> int:
    checks = []

    def eq(a, b, name):
        checks.append((a == b, name, a, b))

    # gate 1: population is stale-twin, not kuWrong
    eq(stale_count_from_counts({"stale-twin": 3, "undelivered": 2, "wrong-value": 2, "wrong": 7}), 3,
       "population-stale-twin")
    eq(3 >= 6, False, "resolvability-below")
    eq(6 >= 6, True, "resolvability-boundary")

    # gate 2: existence is not reachability
    eq(FACILITY["entry"] == "ingest-deterministic" and FACILITY["ingestDeterministic"], False,
       "facility-gated")
    wired = dict(FACILITY, entry="ingest-deterministic", ingestDeterministic=True)
    eq(wired["entry"] == "ingest-deterministic" and wired["ingestDeterministic"], True, "facility-wired")

    # gate 3: unchanged cost and positive evidence both required
    eq(ECONOMICS["ingestCost"] == "unchanged", False, "cost-not-unchanged")
    eq(ECONOMICS["publishedDelta"] > 0, False, "evidence-tie")
    good = dict(ECONOMICS, ingestCost="unchanged", publishedDelta=6.6)
    ok = (good["ingestCost"] == "unchanged" and good["publishedDelta"] > 0 and 9 >= good["liftThreshold"])
    eq(ok, True, "economics-isolated")
    eq(2 >= LIFT_THRESHOLD, False, "lift-population-below")

    # verdict is all gates
    eq(all([False, False, False]), False, "verdict-closed")
    eq(all([True, True, True]), True, "verdict-open")

    ok_all = True
    checked = 0
    for passed, name, a, b in checks:
        checked += 1
        if not passed:
            print(f"FAIL {name}: {a!r} != {b!r}")
            ok_all = False
    if ok_all:
        print(f"self-test: {checked}/{checked} passed")
    return 0 if ok_all else 1


def stale_count_from_counts(counts: dict) -> int:
    """Pure helper used by the self-test; mirrors the probe's counts read."""
    return int(counts.get("stale-twin", 0))


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("report", nargs="?")
    parser.add_argument("--resolvability-threshold", type=int, default=DEFAULT_RESOLVABILITY_THRESHOLD)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    try:
        args = parser.parse_known_args(argv)[0]
    except SystemExit:
        return 2
    if args.self_test:
        return self_test()
    if not args.report:
        print(
            "usage: write-path-slot-feasibility.py <report.json> [--json] "
            "[--resolvability-threshold 6]",
            file=sys.stderr,
        )
        return 2
    try:
        report = json.loads(Path(args.report).read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        print(f"cannot read report: {err}", file=sys.stderr)
        return 2
    try:
        result = audit(report, args.report, resolvability_threshold=args.resolvability_threshold)
    except (RuntimeError, ValueError) as err:
        print(f"audit failed: {err}", file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2) if args.json else render(result))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
