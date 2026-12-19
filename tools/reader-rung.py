#!/usr/bin/env python3
"""The readings a reader swap is judged by, computed from the two artifacts it left.

## Why this is not `arm-reading-ledger.py`

That tool prices *the absence of a mechanism* (`S11`, `S14`): it refuses an artifact whose arm is not
the row's arm, which is the right refusal for a row that is defined by a configuration value. A reader
swap is not that shape — it is defined by **two artifacts that differ in one field**, and the field is
one the ledger's rows do not name. Adding a row for every reader would make the ledger's refusal table
describe a matrix rather than a question.

## What it computes, and the three numbers that make it a reading rather than two means

- **The paired cells.** Per capability and overall: both correct, control only, treatment only, neither,
  with the net in questions and an exact McNemar p. A pair is a *majority of the repetitions*, which is
  `arm-reading-ledger.py`'s `paired()` convention; a file built on the first repetition would report
  repetition noise as a treatment effect.
- **The prompt identity.** How many of the paired questions carry the same `promptDigest`. A reader swap
  must move **no byte**, so this number is the single-variable claim itself: `identical = n, moved = 0`
  or the treatment is not what its registration says. A question where at least one side records no
  digest is **opaque**, not moved -- the same split `repeat-identity.mjs` makes: a moved prompt is a
  defect in the arm, an opaque one is a gap in the capture (`50402292463`'s `46a3abf7`, refused by the
  provider's content filter on all four rounds). Only `moved` voids a pair; opaque questions are named
  and left out of the denominator the identity claim is read on.
- **The declines.** `abstentionReasons.llm` per run on both arms. A reader that buys accuracy by
  declining less is not a stronger reader — `v4-pro`'s non-thinking arm answered seven unanswerable
  questions instead of declining and lost all seven.
- **The judge.** Which model graded each arm, and how it was chosen. A reader swap is measured only
  if the judge held still: `R1` swapped the reader and the judge followed it, so its −3 questions are
  `v4-pro` grading `v4-pro` against `deepseek-chat` grading `deepseek-chat` — two changes and one
  comparison. Two arms graded by two models are refused outright, because no arithmetic over their
  cells can separate the reader from the judge.

## The refusals

1. **A different dataset fingerprint.** Two populations cannot be paired, however similar the ids look.
2. **A different repetition count.** Two means over different numbers of passes are not the same
   statistic, and a majority of two is a tie-breaker rather than a vote.
3. **Two different judges.** See above; hard, with no flag, because there is no reading to hedge on.
4. **A judge recorded on one side and not the other.** Half a comparison is not a comparison, and
   treating an absent block as agreement is the assumption this criterion exists to refuse.
5. **An empty intersection.** A pairing over zero questions prints `0.0%` against `0.0%` and reads as
   agreement; the tool says so instead.
6. **A roster in one artifact the other does not carry, in full.** Required in the direction that
   matters: every question asked of the treatment must be asked of the control, or it has no paired
   cell. A control that carries *more* is a capability-limited dispatch rather than a broken pair, so
   `--subset` pairs on the treatment roster and prints how many control questions left the page. A
   silent inner join is refused because it shrinks every denominator on the page (`window-pair.mjs`'s
   refusal, applied to accuracy).

Usage:
  python3 tools/reader-rung.py --treatment T.json --control C.json [--capability MR] [--subset]
                               [--require-identity] [--require-pinned-judge] [--json]
"""

from __future__ import annotations

import argparse
import json
import sys
from math import comb
from pathlib import Path


def load(path: str) -> dict:
    return json.loads(Path(path).read_text(encoding='utf-8'))


def repetitions(artifact: dict) -> list[str]:
    """The per-repetition correctness strings, one character per question in roster order."""
    runs = (artifact.get('ablation') or {}).get('featureCorrectByRun')
    if not isinstance(runs, list) or not runs:
        return []
    return [str(run) for run in runs]


def judge_identity(report: dict) -> dict | None:
    """Which model graded this artifact and how it was chosen, or `None` when it says nothing.

    `memoryArmConfig.judge` has carried `source` since §13.312 and the model since the field existed;
    every artifact archived before the A/B arm could reach the pin carries `source: 'reader'`, which is
    the truth about those runs rather than a missing value. So an absent block is `None` — not a
    default, and not the reader's identity read from somewhere else.
    """
    block = (report.get('memoryArmConfig') or {}).get('judge')
    if not isinstance(block, dict):
        return None
    model = block.get('model')
    if not isinstance(model, str) or model == '':
        return None
    return {
        'providerId': block.get('providerId'),
        'model': model,
        'source': block.get('source'),
    }


def judge_refusal(treatment: dict | None, control: dict | None) -> str | None:
    """The sentence that refuses a comparison across two judges, or `None` when there is one judge.

    A **hard** refusal and not a flagged one, because the alternative is printing a table whose two
    columns answer two questions: `R1`'s 98/121 is `v4-pro` grading `v4-pro` against `deepseek-chat`
    grading `deepseek-chat`, and the 121 paired cells it produced are a difference between two grading
    functions as much as between two readers. No flag licenses that, the same way none licenses two
    populations.

    Refused in the asymmetric direction too: one artifact that names its judge beside one that does not
    is the state a workflow change leaves behind, and reading it as agreement is the assumption.
    """
    named = {'treatment': treatment, 'control': control}
    present = [name for name, identity in named.items() if identity is not None]
    if len(present) == 1:
        missing = 'control' if present[0] == 'treatment' else 'treatment'
        return (
            f'the {present[0]} artifact records the judge it was graded by ({named[present[0]]["model"]}) '
            f'and the {missing} one does not, so there is nothing to compare the judge against'
        )
    if treatment is None or control is None:
        return None
    if (treatment['providerId'], treatment['model']) != (control['providerId'], control['model']):
        return (
            'the two arms were graded by different judges: '
            f'{treatment["providerId"]}/{treatment["model"]} against '
            f'{control["providerId"]}/{control["model"]}. A reader swap is measured only when the judge '
            'held still -- pin it with CORTEX_JUDGE_MODEL so both sides answer the same question'
        )
    return None


def majority(runs: list[str], index: int) -> bool:
    votes = [run[index] == '1' for run in runs]
    return sum(votes) * 2 > len(votes)


def exact_mcnemar(only_control: int, only_treatment: int) -> float:
    """Two-sided exact binomial p, the statistic `readout-arm-run.py` and the ledger both use."""
    total = only_control + only_treatment
    if total == 0:
        return 1.0
    tail = min(only_control, only_treatment)
    probability = sum(comb(total, i) for i in range(0, tail + 1)) / 2**total
    return min(1.0, 2 * probability)


def cells(control: dict[str, bool], treatment: dict[str, bool], ids: list[str]) -> dict[str, int]:
    both = sum(1 for q in ids if control[q] and treatment[q])
    only_control = sum(1 for q in ids if control[q] and not treatment[q])
    only_treatment = sum(1 for q in ids if treatment[q] and not control[q])
    return {
        'questions': len(ids),
        'both': both,
        'onlyControl': only_control,
        'onlyTreatment': only_treatment,
        'neither': len(ids) - both - only_control - only_treatment,
        'deltaQuestions': only_treatment - only_control,
        'mcnemarExactP': exact_mcnemar(only_control, only_treatment),
    }


def read(report: dict, name: str) -> tuple[dict[str, bool], dict[str, dict]]:
    runs = repetitions(report)
    questions = report.get('questions') or []
    if not runs:
        raise SystemExit(f'{name}: no ablation.featureCorrectByRun, so there is no majority to take')
    if any(len(run) != len(questions) for run in runs):
        raise SystemExit(
            f'{name}: a correctness string is {len(runs[0])} characters and the roster is '
            f'{len(questions)} records; the two are indexed by position and cannot disagree'
        )
    verdicts = {q['questionId']: majority(runs, i) for i, q in enumerate(questions)}
    return verdicts, {q['questionId']: q for q in questions}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--treatment', required=True)
    parser.add_argument('--control', required=True)
    parser.add_argument('--capability', default=None)
    parser.add_argument(
        '--subset',
        action='store_true',
        help='pair on the treatment roster when the control is a superset (a capability-limited '
        'dispatch); the dropped control questions are named rather than silently joined away',
    )
    parser.add_argument(
        '--require-identity',
        action='store_true',
        help='treat a moved prompt (a differing digest on both sides) as a void result and exit 3; '
        'opaque questions (no digest on at least one side) are named and do not void the pair',
    )
    parser.add_argument(
        '--require-pinned-judge',
        action='store_true',
        help='treat a treatment whose judge was not pinned, or an arm that does not record its judge, '
        'as a void result rather than a note, and exit 3',
    )
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args(argv)

    treatment_report, control_report = load(args.treatment), load(args.control)

    fingerprints = {
        name: report.get('datasetFingerprint')
        for name, report in (('treatment', treatment_report), ('control', control_report))
    }
    if fingerprints['treatment'] != fingerprints['control']:
        raise SystemExit(
            'the two artifacts are not the same population: '
            f'{fingerprints["treatment"]} against {fingerprints["control"]}'
        )
    if len(repetitions(treatment_report)) != len(repetitions(control_report)):
        raise SystemExit(
            f'the arms took {len(repetitions(treatment_report))} and '
            f'{len(repetitions(control_report))} repetitions; a majority of two is a tie-breaker'
        )

    judges = {
        'treatment': judge_identity(treatment_report),
        'control': judge_identity(control_report),
    }
    refusal = judge_refusal(judges['treatment'], judges['control'])
    if refusal is not None:
        raise SystemExit(refusal)

    treatment, treatment_records = read(treatment_report, 'treatment')
    control, control_records = read(control_report, 'control')

    # The capability filter runs on **each artifact's own** roster, and before the set comparison.
    # It used to run after it and on the treatment's records alone, which made it useless for the
    # dispatch shape it exists for: a run restricted to one capability has 121 questions against the
    # control's 500, so the set comparison refused before the filter was reached. Filtering both is
    # also the only reading that is right -- a question's capability is a property of the question,
    # and taking it from the treatment would let a treatment that mislabels a record decide which
    # control records it is compared against.
    if args.capability:
        wanted = {name.strip() for name in args.capability.split(',') if name.strip()}
        treatment = {qid: ok for qid, ok in treatment.items() if treatment_records[qid].get('capability') in wanted}
        control = {qid: ok for qid, ok in control.items() if control_records[qid].get('capability') in wanted}
        treatment_records = {qid: r for qid, r in treatment_records.items() if qid in treatment}
        control_records = {qid: r for qid, r in control_records.items() if qid in control}
        if not treatment:
            raise SystemExit(f'no question in the treatment roster carries capability {sorted(wanted)}')

    shared = [qid for qid in treatment_records if qid in control_records]
    if not shared:
        raise SystemExit(
            'the roster intersection is empty, so every denominator this tool prints would be zero'
        )
    missing = sorted(set(treatment_records) - set(control_records))
    if missing:
        # A cell with no control half is not a cell. Dropping it would shrink the denominator, which
        # is the failure `--subset` exists to bound rather than to license.
        raise SystemExit(
            f'{len(missing)} question(s) are asked of the treatment and not of the control '
            f'(e.g. {missing[:3]}), so those questions have no paired cell'
        )
    dropped = len(control_records) - len(shared)
    if dropped and not args.subset:
        raise SystemExit(
            f'the control carries {dropped} question(s) the treatment did not ask: {len(shared)} shared, '
            f'{len(treatment_records)} in the treatment, {len(control_records)} in the control. '
            'Pass --subset to pair on the treatment roster and name the drop'
        )

    overall = cells(control, treatment, shared)
    by_capability: dict[str, dict[str, int]] = {}
    for qid in shared:
        capability = str(treatment_records[qid].get('capability'))
        by_capability.setdefault(capability, []).append(qid)
    by_capability = {name: cells(control, treatment, ids) for name, ids in sorted(by_capability.items())}

    identical = 0
    moved: list[str] = []
    opaque: list[str] = []
    for qid in shared:
        treatment_digest = treatment_records[qid].get('promptDigest')
        control_digest = control_records[qid].get('promptDigest')
        if (
            not isinstance(treatment_digest, str)
            or treatment_digest == ''
            or not isinstance(control_digest, str)
            or control_digest == ''
        ):
            opaque.append(qid)
        elif treatment_digest == control_digest:
            identical += 1
        else:
            moved.append(qid)
    declines = {
        'treatment': ((treatment_report.get('abstentionReasons') or {}).get('llm')),
        'control': ((control_report.get('abstentionReasons') or {}).get('llm')),
    }
    runs = {'treatment': len(repetitions(treatment_report)), 'control': len(repetitions(control_report))}

    # The judge is a reading of its own: `sameModel` is the measurement condition and the two `source`
    # values are the evidence for how it was arranged. `None` is not `True` -- an artifact that does not
    # name its judge has not told us the judge held still.
    both_named = judges['treatment'] is not None and judges['control'] is not None
    judge_json = {
        'treatment': judges['treatment'],
        'control': judges['control'],
        'sameModel': (
            None
            if not both_named
            else (judges['treatment']['providerId'], judges['treatment']['model'])
            == (judges['control']['providerId'], judges['control']['model'])
        ),
    }
    judge_void = None
    if args.require_pinned_judge:
        if not both_named:
            judge_void = (
                'at least one arm does not record the judge it was graded by, so the claim that the '
                'judge held still cannot be made from this pair'
            )
        elif judges['treatment']['source'] != 'pinned':
            judge_void = (
                f'the treatment\'s judge was not **pinned** (`judge.source: '
                f'{judges["treatment"]["source"]}`): it followed the reader, so the cells measure the '
                'reader and the judge together'
            )

    if args.json:
        print(json.dumps({
            'capability': args.capability,
            'overall': overall,
            'byCapability': by_capability,
            'promptIdentity': {
                'identical': identical,
                'shared': len(shared),
                'moved': len(moved),
                'opaque': len(opaque),
            },
            'declines': declines,
            'judge': judge_json,
            'repetitions': runs,
            'subset': {'droppedFromControl': dropped, 'treatment': len(treatment_records)},
        }, indent=2))
        void = (args.require_identity and len(moved) != 0) or judge_void is not None
        return 3 if void else 0

    print(f'paired on {len(shared)} question(s)'
          + (f' of capability {args.capability}' if args.capability else '')
          + f', majority of {runs["treatment"]} repetitions'
          + (f'; {dropped} control question(s) not asked of the treatment and not in any cell' if dropped else ''))
    print('')
    print('| capability | n | control | treatment | delta | b/c | b/t | neither | McNemar p |')
    print('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
    for name, row in by_capability.items():
        control_accuracy = 100 * (row['both'] + row['onlyControl']) / row['questions']
        treatment_accuracy = 100 * (row['both'] + row['onlyTreatment']) / row['questions']
        print(
            f'| {name} | {row["questions"]} | {control_accuracy:.2f}% | {treatment_accuracy:.2f}% | '
            f'{treatment_accuracy - control_accuracy:+.2f} | {row["onlyControl"]} | '
            f'{row["onlyTreatment"]} | {row["neither"]} | {row["mcnemarExactP"]:.4g} |'
        )
    control_accuracy = 100 * (overall['both'] + overall['onlyControl']) / overall['questions']
    treatment_accuracy = 100 * (overall['both'] + overall['onlyTreatment']) / overall['questions']
    print(
        f'| **all** | {overall["questions"]} | **{control_accuracy:.2f}%** | '
        f'**{treatment_accuracy:.2f}%** | **{treatment_accuracy - control_accuracy:+.2f}** | '
        f'{overall["onlyControl"]} | {overall["onlyTreatment"]} | {overall["neither"]} | '
        f'{overall["mcnemarExactP"]:.4g} |'
    )
    print('')
    print(f'prompt identity: {identical} of {len(shared)} byte-identical, '
          f'{len(moved)} moved, {len(opaque)} opaque'
          + (' — a reader swap that moved a prompt is not a reader swap' if moved else ''))
    if opaque:
        print(f'opaque prompts: {len(opaque)} question(s) carry no prompt digest on at least one side '
              f'({", ".join(opaque)}) — a capture gap, not a moved prompt; '
              f'{len(shared) - len(opaque)} question(s) are comparable')
    print(f'declines (`abstentionReasons.llm`, all runs): control {declines["control"]}, '
          f'treatment {declines["treatment"]}')
    if both_named:
        print(
            f'judge: {judges["treatment"]["providerId"]}/{judges["treatment"]["model"]} on both arms '
            f'(treatment source: {judges["treatment"]["source"]}, '
            f'control source: {judges["control"]["source"]})'
        )
    else:
        print('judge: not recorded in either artifact — this comparison claims nothing about which '
              'model graded it')
    if args.require_identity and moved:
        print('')
        print(f'**void**: {len(moved)} of {len(shared)} prompts moved ({", ".join(moved)}), so this '
              'artifact is not the single-variable experiment its registration names -- read the '
              'cells as a direction and not as the criterion')
        return 3
    if judge_void is not None:
        print('')
        print(f'**void**: {judge_void}')
        return 3
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
