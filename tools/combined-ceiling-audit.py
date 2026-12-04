#!/usr/bin/env python3
"""Cross-axis reachability gate: can the closed axes cover the SOTA gap?

Question
--------
Six read-side axes were measured and closed this campaign: answer shape (C-cards),
commitment re-ask, per-question routing, extraction, reader-model, and MR enumeration.
Each was closed on its OWN criterion. This tool asks the one question none of them
asked: taken TOGETHER, do their per-question populations even span the distance to the
published leaders -- Synap 95.6% and ContextStream 96.8% -- at 100% conversion?

If the union is below the gap, the gap is not in these axes, and buying another dispatch
of any of them cannot close it. This is a constructive argument from archived data: no
runner, no model, no network, no clock.

The three defects this gate pins down
-------------------------------------
1. **Layer separation.** Only read-side DISPATCHABLE mechanisms go in the ceiling:
   shape (full-delivery preference), commitment (prose refusals), and MR set-of-items
   (a deterministic ledger rewrite of the read side). Routing / extraction / reader
   failed at the mechanism level and have no per-question target (count 0). KU's stale
   twins need a STORE SLOT (write path) and undelivered gold needs RETRIEVAL -- both are
   reported, but neither is a read-side dispatch, so neither inflates the ceiling.
2. **Union, not sum.** A question reachable by two axes counts once. The overlap
   fixture (preference AND prose refusal) must collapse to one id.
3. **Ceiling is not a gain.** An axis whose own gate is already proven unreachable
   contributes an upper bound, not a promise. The verdict compares the CEILING to the
   gap and labels it `theoretical-upper-bound`; it never claims the gain is realized.
   The gap is in QUESTIONS (`need = round(pct * N/100) - correct`), never percentage
   points.

Classifiers are imported, not copied: shape/commitment come from the Node probe over
the product's own modules; MR set-of-items comes from the product's mr-residual-census.

Usage
-----
  python3 tools/combined-ceiling-audit.py <report.json> [--json]
       [--synap-pct 95.6] [--context-pct 96.8]
  python3 tools/combined-ceiling-audit.py --self-test
"""

import argparse
import importlib.util
import json
import math
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
PROBE = TOOLS / "combined-ceiling-probe.mjs"
DEFAULT_SYNAP_PCT = 95.6
DEFAULT_CONTEXT_PCT = 96.8
SYNAP_SOURCE = "competitor ledger: Maximem Synap 95.6% @ 7,400 tok"
CONTEXT_SOURCE = "competitor ledger: ContextStream 96.8%"


def _load(name: str, filename: str):  # noqa: ANN202 - module loaded by path
    """Load a hyphenated tool module by path, as the other tools do."""
    spec = importlib.util.spec_from_file_location(name, TOOLS / filename)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# The product classifier for set-of-items MR failures, imported not copied.
_mr_census = _load("mr_residual_census_for_ceiling", "mr-residual-census.py")


def _probe_questions(report_path: str) -> dict:
    """Read the Node probe's per-question axis membership (product mjs classifiers)."""
    out = subprocess.run(
        ["node", str(PROBE), report_path], capture_output=True, text=True,
    )
    if out.returncode != 0:
        raise RuntimeError(f"probe failed: {out.stderr.strip()}")
    return json.loads(out.stdout)


def _target(question_count: int, pct: float) -> int:
    """SOTA target in QUESTIONS: round(pct * N / 100)."""
    return int(math.floor(pct * question_count / 100 + 0.5))


def audit(report: dict, report_path: str, synap_pct: float = DEFAULT_SYNAP_PCT,
          context_pct: float = DEFAULT_CONTEXT_PCT) -> dict:
    questions = report.get("questions", []) or []
    question_count = int(report.get("questionCount") or len(questions))
    correct = int(report.get("correct") if report.get("correct") is not None
                  else sum(1 for q in questions if q.get("correct") is True))
    wrong_total = sum(1 for q in questions if q.get("correct") is False)

    probed = _probe_questions(report_path).get("questions", [])
    by_id = {p["questionId"]: p for p in probed}

    shape_ids, commitment_ids, enumeration_ids = [], [], []
    ku_stale_ids, ku_undelivered_ids = [], []

    for q in questions:
        if q.get("correct") is not False:
            continue
        qid = q.get("questionId")
        axes = by_id.get(qid, {}).get("axes", [])
        if "shape" in axes:
            shape_ids.append(qid)
        if "commitment" in axes:
            commitment_ids.append(qid)
        # MR set-of-items: the product's own classifier, deterministic read-side ledger.
        if q.get("capability") == "MR":
            cls = _mr_census.classify(q)
            if cls and cls.get("class") in ("selection", "aggregation"):
                enumeration_ids.append(qid)
        # KU: write/retrieve-side -- reported, NOT counted in the read-side ceiling.
        if q.get("capability") == "KU":
            raw = q.get("rawOutput") or ""
            # whole-token stale-twin test lives in the mjs classifier; re-read via probe
            # is unnecessary for the ceiling. We classify cheaply here for reporting only.
            text = _ku_token_text(q)
            ans_in = _carries(text, str(q.get("answer") or ""))
            gold_in = _carries(text, str(q.get("groundTruth") or ""))
            if ans_in and gold_in:
                ku_stale_ids.append(qid)
            elif ans_in and not gold_in:
                ku_undelivered_ids.append(qid)

    # Union with dedup (defect 2). Ceiling = read-side dispatchable axes only (defect 1).
    ceiling_set = set(shape_ids) | set(commitment_ids) | set(enumeration_ids)
    ceiling_ids = sorted(ceiling_set)

    synap_target = _target(question_count, synap_pct)
    context_target = _target(question_count, context_pct)
    synap_need = synap_target - correct
    context_need = context_target - correct

    gap = {
        "synap": {"pct": synap_pct, "target": synap_target, "need": synap_need, "source": SYNAP_SOURCE},
        "contextStream": {"pct": context_pct, "target": context_target, "need": context_need,
                          "source": CONTEXT_SOURCE},
    }
    verdict = {
        "ceiling": len(ceiling_ids),
        "synapGap": synap_need,
        "contextGap": context_need,
        "reachesSynap": len(ceiling_ids) >= synap_need,
        "reachesContextStream": len(ceiling_ids) >= context_need,
        "verdict": "open" if len(ceiling_ids) >= synap_need else "closed",
    }
    return {
        "questionCount": question_count,
        "correctCount": correct,
        "wrongCount": wrong_total,
        "axisTargets": {
            "shape": {"count": len(shape_ids), "ids": sorted(shape_ids), "layer": "read-dispatchable",
                      "individualReachable": False, "gate": "criterion 3 > ceiling 1 (AUDIT-ANSWER-SHAPE)"},
            "commitment": {"count": len(commitment_ids), "ids": sorted(commitment_ids),
                           "layer": "read-dispatchable", "individualReachable": False,
                           "gate": "lift 0.4 pp < 0.9 pp resolution (AUDIT-COMMITMENT-AXIS)"},
            "enumeration": {"count": len(enumeration_ids), "ids": sorted(enumeration_ids),
                            "layer": "read-dispatchable", "individualReachable": False,
                            "gate": "gate 6 > population 4 (AUDIT-MR-ENUMERATION-FEASIBILITY)"},
            "route": {"count": 0, "ids": [], "layer": "mechanism",
                      "gate": "92.2% no text signal (PREREG-PER-QUESTION-ROUTE)"},
            "extraction": {"count": 0, "ids": [], "layer": "mechanism",
                           "gate": "73x tokens, no gain (MEASURE-COMPETITOR-MATCHED-MODEL)"},
            "reader": {"count": 0, "ids": [], "layer": "mechanism",
                       "gate": "M1 -7.20pp (AUDIT-READER-AXIS-ATTRIBUTION)"},
            "kuStaleTwin": {"count": len(ku_stale_ids), "ids": sorted(ku_stale_ids),
                            "layer": "write-side-store-slot", "inCeiling": False},
            "kuUndelivered": {"count": len(ku_undelivered_ids), "ids": sorted(ku_undelivered_ids),
                              "layer": "retrieval", "inCeiling": False},
        },
        "ceiling": {"kind": "theoretical-upper-bound", "count": len(ceiling_ids), "ids": ceiling_ids,
                    "note": "union of read-side dispatchable axes; assumes 100% conversion"},
        "individualGates": {
            "shape": False, "commitment": False, "enumeration": False,
        },
        "gap": gap,
        "residual": {
            "wrongTotal": wrong_total,
            "wrongOutsideCeiling": wrong_total - len(ceiling_ids),
            "note": "wrongs no priced read-side axis can touch (KU slot, retrieval, TR, numeric schema)",
        },
        "verdict": verdict,
    }


def _tokens(text: str) -> list:
    import re
    return re.findall(r"[a-z0-9]+", str(text or "").lower())


def _ku_token_text(q: dict) -> list:
    turns = q.get("turns") or []
    return _tokens("\n".join(str(t.get("text") or "") for t in turns if isinstance(t, dict)))


def _carries(haystack: list, needle: str) -> bool:
    target = _tokens(needle)
    if not target:
        return False
    n = len(target)
    for i in range(len(haystack) - n + 1):
        if haystack[i:i + n] == target:
            return True
    return False


def render(result: dict) -> str:
    lines = []
    v = result["verdict"]
    lines.append("combined ceiling audit — can the closed axes cover the SOTA gap?")
    lines.append("")
    lines.append(f"  questions: {result['questionCount']}  correct: {result['correctCount']}  wrong: {result['wrongCount']}")
    lines.append("")
    lines.append("  read-side dispatchable axes (per-question reachable):")
    for a in ("shape", "commitment", "enumeration"):
        t = result["axisTargets"][a]
        lines.append(f"    {a:12} {t['count']:>3}   gate: {t['gate']}")
    for a in ("route", "extraction", "reader"):
        t = result["axisTargets"][a]
        lines.append(f"    {a:12}   0   mechanism-level: {t['gate']}")
    lines.append("")
    lines.append("  write/retrieve-side (reported, NOT in ceiling):")
    for a in ("kuStaleTwin", "kuUndelivered"):
        t = result["axisTargets"][a]
        lines.append(f"    {a:14} {t['count']:>3}   layer: {t['layer']}")
    lines.append("")
    lines.append(f"  ceiling (union, dedup, 100% conversion) = {v['ceiling']}")
    g = result["gap"]
    lines.append(f"  gap to Synap {g['synap']['pct']}% = {v['synapGap']} questions "
                 f"(target {g['synap']['target']})")
    lines.append(f"  gap to ContextStream {g['contextStream']['pct']}% = {v['contextGap']} questions "
                 f"(target {g['contextStream']['target']})")
    lines.append(f"  wrongs outside ceiling = {result['residual']['wrongOutsideCeiling']} "
                 f"of {result['residual']['wrongTotal']}")
    lines.append("")
    lines.append(f"  reachesSynap={v['reachesSynap']}  reachesContextStream={v['reachesContextStream']}")
    lines.append(f"  VERDICT: {v['verdict'].upper()}")
    lines.append("  ceiling is a theoretical upper bound, not a predicted gain.")
    return "\n".join(lines)


def self_test() -> int:
    checks = []

    def eq(a, b, name):
        checks.append((a == b, name, a, b))

    eq(_target(500, 95.6), 478, "synap-target-500")
    eq(_target(500, 96.8), 484, "context-target-500")
    eq(_target(10, 95.6), 10, "synap-target-10")
    eq(_carries(_tokens("he said 6 pm then 7 pm"), "7 pm"), True, "carries-hit")
    eq(_carries(_tokens("he said 6 pm then 7 pm"), "8 pm"), False, "carries-miss")
    eq(_carries(_tokens("x"), ""), False, "carries-empty")

    # union dedup without a report: exercise the set algebra directly
    shape = {"both", "s1"}
    commitment = {"both", "c1"}
    enumeration = {"e1"}
    eq(len(shape | commitment | enumeration), 4, "union-dedup")
    eq(len(shape) + len(commitment) + len(enumeration), 5, "sum-overshoots")

    v = {"ok": True, "checked": 0, "total": len(checks)}
    for passed, name, a, b in checks:
        v["checked"] += 1
        if not passed:
            print(f"FAIL {name}: {a!r} != {b!r}")
            v["ok"] = False
    if v["ok"]:
        print(f"self-test: {v['checked']}/{v['total']} passed")
    return 0 if v["ok"] else 1


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("report", nargs="?")
    parser.add_argument("--synap-pct", type=float, default=DEFAULT_SYNAP_PCT)
    parser.add_argument("--context-pct", type=float, default=DEFAULT_CONTEXT_PCT)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    try:
        args = parser.parse_known_args(argv)[0]
    except SystemExit:
        return 2

    if args.self_test:
        return self_test()
    if not args.report:
        print("usage: combined-ceiling-audit.py <report.json> [--json] [--synap-pct N] [--context-pct N]",
              file=sys.stderr)
        return 2
    try:
        with open(args.report, encoding="utf-8") as fh:
            report = json.load(fh)
    except (OSError, ValueError) as err:
        print(f"cannot read report: {err}", file=sys.stderr)
        return 2
    try:
        result = audit(report, args.report, args.synap_pct, args.context_pct)
    except (RuntimeError, ValueError) as err:
        print(f"audit failed: {err}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(render(result))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
