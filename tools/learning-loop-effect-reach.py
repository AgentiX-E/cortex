#!/usr/bin/env python3
"""Pre-dispatch reach gate for the issue #1 learning loop (feedback -> credit -> calibration).

    python3 tools/learning-loop-effect-reach.py <report.json> [--json] [--score-source host-observed]
    python3 tools/learning-loop-effect-reach.py --self-test

## The question this answers before spending a registered experiment (~CNY 3.57)

Issue #1's three gaps are implemented, tested and composed in
`cortex-memory/src/learning-loop.ts` (injected via `CortexMemoryOptions.learning`).
What is NOT shown is EFFECT: the chain never runs on the archived arm because no
host produces post-hoc feedback there (`abstentionReasons.threshold: 0`, all 32
declines are `llm`). Closing the issue honestly needs a registered on/off
experiment — but only if the chain's output can move a decision AT ALL. Three
sourced gates, all recomputable from an archived report with no runner/model:

1. **threshold_reachable** — the retrieval gate's reachable interval is [0, 0.5]:
   `decideWrite`/`#retrievalAdmitted` compare against a utility bounded by
   `confidence * sourceTrust(0.5) * (0.5 + 0.5*recency)` with recency < 1 strictly
   (bench-memory-arm.ts:1384, `DEFAULT_SOURCE_TRUST=0.5`). A calibrated threshold
   of 0 is always-open; > 0.5 is always-closed; both are INERT. §10.10 paid a round
   for reading an inert `retrievalThreshold: 0.25` as a working gate.
2. **decision_point** — `#retrievalAdmitted` is called only from `answerAbstention`
   (bench-memory-arm.ts:5424). So the ONLY observable of a gate decision is
   `abstentionReasons.threshold`. On the archived arm it is 0: every decline is the
   model's. A calibrator that only sets the retrieval gate cannot move a decline
   that the gate never made.
3. **score_provenance** — `calibrator()` fits Platt from `(score, label)` where
   score is the utility SHOWN AT READ TIME. At decision time the same utility is
   calibrated and compared to the threshold. If the score source is the fixed
   prior `confidence * sourceTrust * recency` (value/value.ts, never updated by
   experience — issue #1 gap 2's whole point), fitting and deciding on the same
   prior is circular: it cannot move a decision on the data it fitted on. Only a
   host-observed post-hoc score breaks the circle.

The verdict is `open` (worth the dispatch) only when all three gates pass. Each
threshold is a sourced external input, printed with its provenance. Given a report
the JSON is byte-identical forever: no model, no embedding, no network, no clock.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

GATE_CEILING = 0.5  # bench-memory-arm.ts:1384 DEFAULT_SOURCE_TRUST=0.5, recency<1
INERT_LOW = 0.0  # threshold 0 => always-open


def _gate_threshold(threshold: float, ceiling: float) -> dict:
    if threshold <= INERT_LOW:
        return {
            "reachable": False,
            "reason": "always-open",
            "ceiling": ceiling,
            "threshold": threshold,
        }
    if threshold > ceiling:
        return {
            "reachable": False,
            "reason": "always-closed",
            "ceiling": ceiling,
            "threshold": threshold,
        }
    return {
        "reachable": True,
        "reason": "in-reachable-interval",
        "ceiling": ceiling,
        "threshold": threshold,
    }


def _gate_decision_point(reasons: dict) -> dict:
    td = reasons.get("threshold", 0) if isinstance(reasons, dict) else 0
    return {
        "reachable": td > 0,
        "threshold_declines": td,
        "reason": (
            "gate made a decline — observable decision point"
            if td > 0
            else "all declines are llm/empty; retrieval gate never fired, "
            "calibrator cannot move them (bench-memory-arm.ts:5424)"
        ),
    }


def _gate_score_provenance(
    source: str,
    structured: dict | None = None,
    *,
    override: bool = False,
) -> dict:
    """Classify score provenance from evidence, not from a self-reported string.

    A report's `learningConfig.scoreSource` is a CLAIM: any runner can write
    `"host-observed"` while its calibration score stayed the fixed decision
    prior. That made this gate decorative -- it confirmed a label, not a fact,
    and could authorize a paid experiment whose delta was unattributable.

    cortex-memory's `MemoryLearningLoop.scoreProvenance()` derives a structured
    census from the actual (feedback score, read-time utility) pairs. When that
    census is present, reachability requires BOTH `source == 'host-observed'`
    AND `divergent > 0` -- at least one labelled verdict whose post-hoc score
    differs from what the machine saw at read time. A `source` claim with zero
    divergence is refused, so the two fields cannot be played against each other.

    The CLI `--score-source` override remains as an explicit, informed escape
    hatch for instrumenting a report that predates the structured field: the caller
    actively asserts the source, so it is not a silent self-report. Absent both
    structured evidence and an override, the honest verdict is `unverifiable`:
    a bare string in a report no longer opens the gate.
    """
    if structured is not None and isinstance(structured, dict):
        derived_source = structured.get("source", "unverifiable")
        divergent = structured.get("divergent", 0)
        if not isinstance(divergent, int) or divergent < 0:
            divergent = 0
        if derived_source == "host-observed" and divergent > 0:
            return {
                "reachable": True,
                "reason": "non-circular",
                "source": derived_source,
                "divergent": divergent,
                "labelled": structured.get("labelled", 0),
                "comparable": structured.get("comparable", 0),
            }
        if derived_source == "host-observed" and divergent == 0:
            return {
                "reachable": False,
                "reason": "claimed-without-divergence",
                "source": derived_source,
                "divergent": 0,
                "detail": "source claims host-observed but no feedback score diverged "
                "from the read-time prior: fitting and deciding on the same utility "
                "cannot move a decision (TIDE arXiv:2609.37544)",
            }
        if derived_source == "fixed-prior":
            return {
                "reachable": False,
                "reason": "circular",
                "source": derived_source,
                "divergent": divergent,
                "detail": "fixed prior fitted and decided on the same utility cannot move a decision",
            }
        return {
            "reachable": False,
            "reason": "unverifiable",
            "source": derived_source,
            "divergent": divergent,
            "detail": "no labelled feedback with a comparable read-time utility",
        }

    # No structured census. An explicit CLI override is a knowing assertion and
    # is preserved for backward compatibility; a bare report string is not.
    if override and source == "host-observed":
        return {"reachable": True, "reason": "non-circular", "source": source}
    if source == "host-observed":
        return {
            "reachable": False,
            "reason": "unverifiable",
            "source": source,
            "detail": "scoreSource claims host-observed but the report carries no "
            "structured scoreProvenance with divergent > 0 (issue #1 gate 3)",
        }
    return {
        "reachable": False,
        "reason": "circular",
        "source": source,
        "detail": "fixed prior fitted and decided on the same utility cannot move a decision",
    }


def evaluate(report: dict, *, score_source_override: str | None = None) -> dict:
    reasons = report.get("abstentionReasons", {})
    cfg = report.get("learningConfig", {})
    threshold = cfg.get("calibratedThreshold", 0)
    ceiling = cfg.get("maxUtility", GATE_CEILING)
    structured = cfg.get("scoreProvenance")
    source = score_source_override or cfg.get("scoreSource", "fixed-prior")

    gates = {
        "threshold_reachable": _gate_threshold(threshold, ceiling),
        "decision_point": _gate_decision_point(reasons),
        "score_provenance": _gate_score_provenance(
            source,
            structured,
            override=score_source_override is not None,
        ),
    }
    verdict = "open" if all(g["reachable"] for g in gates.values()) else "closed"
    return {
        "verdict": verdict,
        "gates": gates,
        "score_source": source,
        "score_provenance_source": (
            structured.get("source") if isinstance(structured, dict) else None
        ),
        "provenance": {
            "gate_ceiling": "bench-memory-arm.ts:1384 DEFAULT_SOURCE_TRUST=0.5, recency<1",
            "gate_only_on_abstention": "bench-memory-arm.ts:5424 #retrievalAdmitted called from answerAbstention only",
            "inert_defect": "§10.10 retrievalThreshold:0.25 moved abstention +46.40pp while inert",
            "circular_score": "value/value.ts fixed prior, never updated (issue #1 gap 2)",
            "verifiable_provenance": "cortex-memory MemoryLearningLoop.scoreProvenance(); "
            "host-observed requires divergent > 0 (TIDE arXiv:2609.37544)",
        },
    }


def _self_test() -> bool:
    checks = []

    # 1-3. threshold interval.
    checks.append(("threshold-above-ceiling-inert",
                   _gate_threshold(0.9, 0.5)["reachable"] is False))
    checks.append(("threshold-in-interval",
                   _gate_threshold(0.25, 0.5)["reachable"] is True))
    checks.append(("threshold-zero-open",
                   _gate_threshold(0, 0.5)["reason"] == "always-open"))

    # 4-5. decision point.
    checks.append(("no-threshold-declines",
                   _gate_decision_point({"threshold": 0, "llm": 32})["reachable"] is False))
    checks.append(("threshold-declines-present",
                   _gate_decision_point({"threshold": 5})["reachable"] is True))

    # 6-7. score provenance: a bare claim no longer opens; structured divergence does.
    checks.append(("bare-claim-unverifiable",
                   _gate_score_provenance("host-observed")["reason"] == "unverifiable"))
    checks.append(("structured-divergent-open",
                   _gate_score_provenance(
                       "host-observed",
                       {"source": "host-observed", "divergent": 2, "labelled": 8},
                   )["reachable"] is True))
    checks.append(("structured-claim-no-divergence-closed",
                   _gate_score_provenance(
                       "host-observed",
                       {"source": "host-observed", "divergent": 0, "labelled": 8},
                   )["reason"] == "claimed-without-divergence"))

    # 8. archived arm closed.
    archived = {
        "abstentionReasons": {"threshold": 0, "llm": 32, "answered": 468},
        "learningConfig": {"scoreSource": "fixed-prior", "maxUtility": 0.5,
                           "calibratedThreshold": 0},
    }
    checks.append(("archived-closed", evaluate(archived)["verdict"] == "closed"))

    # 9. all gates pass -> open, with a verifiable structured provenance.
    wired = {
        "abstentionReasons": {"threshold": 5, "llm": 10, "answered": 485},
        "learningConfig": {
            "scoreSource": "host-observed", "maxUtility": 0.5,
            "calibratedThreshold": 0.25,
            "scoreProvenance": {"source": "host-observed", "labelled": 8,
                                "comparable": 8, "divergent": 3, "unmatched": 0},
        },
    }
    checks.append(("wired-open", evaluate(wired)["verdict"] == "open"))

    # 10. all three gates still required.
    partial = dict(wired, abstentionReasons={"threshold": 0, "llm": 15, "answered": 485})
    checks.append(("single-gate-closed", evaluate(partial)["verdict"] == "closed"))

    # 11. wired-looking gates with only a bare source string stay closed.
    bare = {
        "abstentionReasons": {"threshold": 5, "llm": 10, "answered": 485},
        "learningConfig": {"scoreSource": "host-observed", "maxUtility": 0.5,
                           "calibratedThreshold": 0.25},
    }
    checks.append(("bare-string-wired-closed", evaluate(bare)["verdict"] == "closed"))

    for name, ok in checks:
        print(f"  {'PASS' if ok else 'FAIL'}  {name}")
    return all(ok for _, ok in checks)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="learning-loop effect reach gate")
    parser.add_argument("report", nargs="?")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--score-source", choices=["fixed-prior", "host-observed"], default=None)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)

    if args.self_test:
        ok = _self_test()
        if not ok:
            print("SELF-TEST FAILED", file=sys.stderr)
            return 1
        print("SELF-TEST OK (12 checks)")
        return 0

    if args.report is None:
        print("error: report path required (or --self-test)", file=sys.stderr)
        return 2
    path = Path(args.report)
    if not path.is_file():
        print(f"error: no such report: {path}", file=sys.stderr)
        return 2
    try:
        report = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"error: cannot read report: {exc}", file=sys.stderr)
        return 2

    result = evaluate(report, score_source_override=args.score_source)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    print("learning-loop effect reach gate")
    print(f"  report: {path}")
    print(f"  score source: {result['score_source']}")
    for name, gate in result["gates"].items():
        state = "REACHABLE" if gate["reachable"] else "closed"
        print(f"    {name:20} {state:10} ({gate['reason']})")
    print(f"  VERDICT: {result['verdict'].upper()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
