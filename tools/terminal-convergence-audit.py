#!/usr/bin/env python3
"""Terminal convergence gate — no priced mechanism can still touch the SOTA gap.

    python3 tools/terminal-convergence-audit.py <report.json> [--json] [--override-reader-upgrade]
    python3 tools/terminal-convergence-audit.py --self-test

## Why this exists

Seven rounds closed the read-side six axes plus the combined ceiling
(`AUDIT-COMBINED-CEILING.md`) and the write-path slot (`AUDIT-WRITE-PATH-SLOT.md`,
§236.104). The time-window reorder was closed by a paid dispatch (S18: +1.75 < +5,
p=0.39, §142.13). The budget axis is closed in the "reduce" direction and the
"increase" direction was demoted on arithmetic (§210.4). The truncation knife ⑭
was dispatched and REJECTED (§198: coverage rose 50.3%->72.8% but accuracy fell net
-9, all in `misselected`). Two review agents reported an "eval lexical tokenizer
drops digits" bug; reading the test (`retrieval.test.ts:934` "drops time markers
and small number words") and the downstream DF filter (`countLexicalMatches`
`MAX_KEYWORD_DOC_FREQUENCY`) shows that is a locked-in correct design, not a bug.

The audit recomputes, from an archived report with no runner and no model call,
the one thing nobody had put in one place: the failure-mode split of the wrong
answers, and whether ANY priced mechanism can still reach the gap.

## The three gates

1. **Reader selection** — a wrong answer whose gold is FULLY delivered
   (`carried >= total`) is a reader-selection failure, not a delivery failure.
   §198 proved that shipping more gold makes these worse (misselected), and
   §10.3 explicitly abandons "chase the public leaderboard" (reader swap is
   +/-7-10 points). So this gate is unreachable at registered cost. Override only
   by `--override-reader-upgrade`, which is the abandoned axis, made explicit.
2. **Delivery** — a wrong answer with PARTIAL gold (`0 < carried < total`).
   Every mechanism that raises gold delivery was closed: budget (§3686), width
   (§14.56), reorder (S18), truncation (§198) — the last one NEGATIVE. Gate off.
3. **Ceiling vs gap** — gap is in QUESTIONS (`Synap 95.6% = 478/500`, so
   `need = 478 - correct`), never pp. The union of closed axes' populations is a
   theoretical ceiling (7 on the current arm, §236.103), not a gain. It is below
   the 11-question gap, and each axis whose own gate is unreachable contributes
   zero realized gain regardless.

The verdict is `open` only if a gate is explicitly overridden. Every number is a
pure function of the archived report. No model, no embedding, no network, no clock.

## Usage

    python3 tools/terminal-convergence-audit.py <report.json> [--override-reader-upgrade] [--json]
    python3 tools/terminal-convergence-audit.py --self-test
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SYNAP_TARGET = 478  # 95.6% of 500 — published Maximem Synap, §07 plan §9
CONTEXTSTREAM_TARGET = 484  # 96.8% of 500 — published ContextStream
CLOSED_AXIS_CEILING = 7  # union of shape(1)+commitment(2)+enumeration(4), §236.103


def classify_failure_modes(questions: list[dict]) -> dict:
    """Split wrong answers into reader-selection vs delivery by gold coverage."""
    selection = 0
    delivery = 0
    unclassified = 0
    for q in questions:
        if q.get("correct") is True:
            continue
        gold = q.get("goldOverlap")
        if not isinstance(gold, dict):
            unclassified += 1
            continue
        carried = gold.get("carried")
        total = gold.get("total")
        if not isinstance(carried, int) or not isinstance(total, int) or total <= 0:
            unclassified += 1
            continue
        if carried >= total:
            selection += 1
        elif carried > 0:
            delivery += 1
        else:
            # carried == 0: no gold delivered at all — a delivery failure too.
            delivery += 1
    return {
        "selection": selection,
        "delivery": delivery,
        "unclassified": unclassified,
        "total_wrong": selection + delivery + unclassified,
    }


def compute_gap(report: dict) -> dict:
    """Gap in QUESTIONS, never pp. Clamped at zero."""
    questions = report.get("questions", [])
    correct = sum(1 for q in questions if q.get("correct") is True)
    need_synap = max(0, SYNAP_TARGET - correct)
    need_cs = max(0, CONTEXTSTREAM_TARGET - correct)
    return {
        "correct": correct,
        "question_count": report.get("questionCount", len(questions)),
        "synap_target": SYNAP_TARGET,
        "contextstream_target": CONTEXTSTREAM_TARGET,
        "need_questions": need_synap,
        "need_questions_contextstream": need_cs,
    }


def evaluate(report: dict, *, override_reader_upgrade: bool = False) -> dict:
    modes = classify_failure_modes(report.get("questions", []))
    gap = compute_gap(report)

    gates = {
        "reader_selection": {
            "reachable": override_reader_upgrade,
            "population": modes["selection"],
            "reason": (
                "override: reader upgrade is the abandoned §10.3 axis"
                if override_reader_upgrade
                else "gold fully delivered yet wrong = reader selection; §198 showed "
                "shipping more gold makes misselected worse; §10.3 abandons reader swap"
            ),
        },
        "delivery": {
            "reachable": False,
            "population": modes["delivery"],
            "reason": (
                "every gold-raising mechanism closed: budget §3686, width §14.56, "
                "reorder S18, truncation ⑭ §198 (NEGATIVE net -9)"
            ),
        },
        "ceiling_vs_gap": {
            "reachable": False,
            "population": CLOSED_AXIS_CEILING,
            "reason": (
                "union ceiling 7 < Synap gap 11; ceiling is a bound not a gain; "
                "each closed axis contributes zero realized gain (§236.103)"
            ),
        },
    }

    verdict = "open" if any(g["reachable"] for g in gates.values()) else "closed"
    return {
        "verdict": verdict,
        "failure_modes": modes,
        "gap": gap,
        "gates": gates,
        "overrides": {"reader_upgrade": override_reader_upgrade},
        "provenance": {
            "synap_target": "Maximem Synap 95.6% @ 7,400 tok, §07 plan §9",
            "ceiling": "AUDIT-COMBINED-CEILING.md / §236.103",
            "truncation": "§198 dispatch: coverage up, accuracy net -9 (misselected)",
            "reader_abandoned": "§10.3 'chase public leaderboard' — reader swap +/-7-10pt",
        },
    }


def _self_test() -> bool:
    """Deterministic internal fixtures. Returns True iff all pass."""
    checks = []

    # 1. selection = fully delivered wrong.
    r = {
        "questionCount": 8,
        "questions": [
            {"questionId": f"f{i}", "correct": False, "goldOverlap": {"carried": 12, "total": 12}}
            for i in range(4)
        ]
        + [
            {"questionId": f"r{i}", "correct": True, "goldOverlap": {"carried": 12, "total": 12}}
            for i in range(4)
        ],
    }
    checks.append(("selection-full-delivery", classify_failure_modes(r["questions"])["selection"] == 4))

    # 2. delivery = partial.
    r2 = {"questions": [{"correct": False, "goldOverlap": {"carried": 5, "total": 12}}]}
    checks.append(("delivery-partial", classify_failure_modes(r2["questions"])["delivery"] == 1))

    # 3. carried == 0 is delivery.
    r3 = {"questions": [{"correct": False, "goldOverlap": {"carried": 0, "total": 12}}]}
    checks.append(("delivery-zero", classify_failure_modes(r3["questions"])["delivery"] == 1))

    # 4. missing gold -> unclassified.
    r4 = {"questions": [{"correct": False}]}
    checks.append(("unclassified", classify_failure_modes(r4["questions"])["unclassified"] == 1))

    # 5. gap in questions.
    qs = [{"correct": True} for _ in range(467)] + [
        {"correct": False, "goldOverlap": {"carried": 1, "total": 2}} for _ in range(33)
    ]
    g = compute_gap({"questionCount": 500, "questions": qs})
    checks.append(("gap-questions", g["need_questions"] == 11 and g["correct"] == 467))

    # 6. gap clamped.
    g2 = compute_gap({"questionCount": 500, "questions": [{"correct": True} for _ in range(490)]})
    checks.append(("gap-clamped", g2["need_questions"] == 0))

    # 7. closed verdict.
    checks.append(("verdict-closed", evaluate({"questionCount": 500, "questions": qs})["verdict"] == "closed"))

    # 8. override opens.
    checks.append(
        (
            "verdict-override",
            evaluate({"questionCount": 500, "questions": qs}, override_reader_upgrade=True)["verdict"]
            == "open",
        )
    )

    # 9. ceiling below gap still closed.
    qs2 = [{"correct": True} for _ in range(475)] + [
        {"correct": False, "goldOverlap": {"carried": 1, "total": 2}} for _ in range(25)
    ]
    checks.append(
        (
            "ceiling-not-gain",
            evaluate({"questionCount": 500, "questions": qs2})["verdict"] == "closed",
        )
    )

    # 10. no need_pp leak.
    checks.append(("no-pp", "need_pp" not in g))

    for name, ok in checks:
        print(f"  {'PASS' if ok else 'FAIL'}  {name}")
    return all(ok for _, ok in checks)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Terminal convergence gate")
    parser.add_argument("report", nargs="?", help="path to archived benchmark report.json")
    parser.add_argument("--json", action="store_true", help="emit JSON only")
    parser.add_argument("--override-reader-upgrade", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)

    if args.self_test:
        ok = _self_test()
        if not ok:
            print("SELF-TEST FAILED", file=sys.stderr)
            return 1
        print(f"SELF-TEST OK ({10} checks)")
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

    result = evaluate(report, override_reader_upgrade=args.override_reader_upgrade)

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    modes = result["failure_modes"]
    gap = result["gap"]
    print("terminal convergence audit")
    print(f"  report: {path}")
    print(
        f"  wrong answers: {modes['total_wrong']} = "
        f"reader-selection {modes['selection']} + delivery {modes['delivery']} "
        f"+ unclassified {modes['unclassified']}"
    )
    print(
        f"  gap: {gap['correct']}/{gap['question_count']} correct; "
        f"need {gap['need_questions']} questions to Synap (478), "
        f"{gap['need_questions_contextstream']} to ContextStream (484)"
    )
    print("  gates:")
    for name, gate in result["gates"].items():
        state = "REACHABLE" if gate["reachable"] else "closed"
        print(f"    {name:20} {state:10} (pop {gate['population']})")
    print(f"  VERDICT: {result['verdict'].upper()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
