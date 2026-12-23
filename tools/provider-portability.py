#!/usr/bin/env python3
"""The cross-provider loss on one prompt packet, written where the `P1` row can read it.

    python3 tools/provider-portability.py --reference control.json --run-reference 48098500569 \
        --provider treatment.json --run-provider 51234567890 [--write path.json]

## What this is for

`P1` asks how many accuracy points the mechanism loses when the reader's provider changes, on the
same 500 questions and the same prompt bytes. The row has been `unrun` since it was written because
the second provider answers slowly enough that the 500-question arm needed shards this repository
did not have for it; `PREREGISTRATION-P1-PROVIDER-PORTABILITY.md` registers the dispatch and this
tool writes the reading so the number is re-derived from the artifacts rather than transcribed.

## The three conditions, and why each one refuses

- **same population.** 500 questions on both sides, and the same question ids in both lists -- a
  count alone would accept two different 500-question samples.
- **same repetition count.** One repetition is a single draw; the four-repetition mean has half a
  draw's standard error. A loss between a two-run arm and a four-run arm is a difference between
  two instruments.
- **the same prompts.** `promptDigest` is compared question by question. A pair whose digests differ
  on any question is reported `inadmissible`: the loss is written, the flag is written beside it,
  and the row's attestation refuses it. Prompt bytes held is the premise that makes a provider
  difference a provider difference and not a prompt-contract difference.

A refusal is a `SystemExit`, not a warning: every number here is a cell in `ACCEPTANCE-MATRIX.md`.

## Why accuracy is recomputed from the repetition vectors

`feature.metrics.accuracy` is one repetition, and `ablation.featureCorrectByRun` is the per-
repetition mask the arm writes for the headline mean. A merged sharded document has the vectors
concatenated in shard order and has no `feature.metrics` at all, so the vectors are the only
statistic both a full report and a merged one carry.

## What it does not do

It does not run a significance test on the discordant split -- that is `arm-flip-census.py`'s job
on the same pair of per-question records.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

POINTS = "the row's unit is an accuracy fraction: 0.02 is 2.0 points"


def masks_of(report: dict) -> tuple[list[str], list[dict]]:
    """The repetition masks and the question records, or a refusal that names what is missing."""
    questions = report.get('questions')
    if not isinstance(questions, list) or not questions:
        raise SystemExit('the artifact carries no per-question records')
    ablation = report.get('ablation')
    if not isinstance(ablation, dict):
        raise SystemExit('the artifact carries no ablation block')
    feature = ablation.get('featureCorrectByRun')
    if isinstance(feature, str):
        raise SystemExit(
            'ablation.featureCorrectByRun is a string, and a string of digits cannot say whether it '
            'is one repetition of many questions or many repetitions of one; the report writes a list'
        )
    if not isinstance(feature, list) or not feature:
        raise SystemExit(
            'the artifact carries no ablation.featureCorrectByRun, so it has no repetition mean; '
            'feature.metrics.accuracy is one draw and is not a substitute'
        )
    for index, row in enumerate(feature):
        if not isinstance(row, str):
            raise SystemExit(f'repetition {index} is {type(row).__name__}, not a mask string')
        if len(row) != len(questions):
            raise SystemExit(
                f'repetition {index} covers {len(row)} questions, the question list has '
                f'{len(questions)}'
            )
        bad = sorted(set(row) - {'0', '1'})
        if bad:
            raise SystemExit(f'repetition {index} contains {bad!r}, which is not a pass/fail mask')
    return feature, questions


def repetition_mean(report: dict) -> float:
    """The mean over every repetition and every question of the report's own mask."""
    feature, questions = masks_of(report)
    correct = sum(row.count('1') for row in feature)
    return correct / (len(feature) * len(questions))


def _reader_of(report: dict) -> str | None:
    arm = report.get('memoryArmConfig')
    if not isinstance(arm, dict):
        return None
    reader = arm.get('reader')
    if isinstance(reader, dict):
        model = reader.get('model')
        return model if isinstance(model, str) else None
    if isinstance(reader, str):
        return reader
    return None


def identity(reference: dict, provider: dict) -> dict:
    """`promptDigest` compared question by question, with the three states kept apart."""
    left = {
        q['questionId']: q
        for q in reference['questions']
        if isinstance(q, dict) and 'questionId' in q
    }
    right = {
        q['questionId']: q
        for q in provider['questions']
        if isinstance(q, dict) and 'questionId' in q
    }
    shared = [identifier for identifier in left if identifier in right]
    identical = differ = missing = 0
    for identifier in shared:
        a = left[identifier].get('promptDigest')
        b = right[identifier].get('promptDigest')
        if not isinstance(a, str) or not isinstance(b, str):
            missing += 1
        elif a == b:
            identical += 1
        else:
            differ += 1
    return {
        'identical': identical,
        'differ': differ,
        'missing': missing,
        'shared': len(shared),
        'admissible': differ == 0 and missing == 0,
    }


def per_capability(reference: dict, provider: dict) -> list[dict]:
    """Each report's repetition mean per capability, computed from its own masks.

    A sharded dispatch splits the population strided (`position % shards === shard`) and
    `merge-ablation.mjs` concatenates the shards in shard order, so the merged artifact lists
    the same questions in a different order from the unsharded control. The pairing is
    therefore by `questionId`: a positional zip would refuse every real P1 pair, and a zip
    that silently assumed the orders matched would read the wrong verdict beside a question.
    """
    left_masks, left_questions = masks_of(reference)
    right_masks, right_questions = masks_of(provider)
    right_position: dict[str, int] = {}
    for index, question in enumerate(right_questions):
        identifier = question.get('questionId')
        if not isinstance(identifier, str) or not identifier:
            raise SystemExit(f'the provider artifact question {index} has no questionId')
        if identifier in right_position:
            raise SystemExit(
                f'the provider artifact carries question {identifier!r} twice, so which mask bit '
                'answers it is ambiguous'
            )
        right_position[identifier] = index
    by_capability: dict[str, list[tuple[int, int]]] = {}
    for index, question in enumerate(left_questions):
        capability = question.get('capability')
        if not isinstance(capability, str) or not capability:
            raise SystemExit(f'question {index} has no capability')
        identifier = question.get('questionId')
        if not isinstance(identifier, str) or not identifier:
            raise SystemExit(f'question {index} has no questionId')
        right_index = right_position.get(identifier)
        if right_index is None:
            raise SystemExit(
                f'question {identifier!r} is in the reference artifact and not in the provider one'
            )
        if right_questions[right_index].get('capability') != capability:
            raise SystemExit(
                f'question {identifier!r} has capability {capability!r} in the reference artifact '
                f'and {right_questions[right_index].get("capability")!r} in the provider one'
            )
        by_capability.setdefault(capability, []).append((index, right_index))
    rows = []
    for capability in sorted(by_capability):
        pairs = by_capability[capability]
        n = len(pairs)
        left = sum(1 for row in left_masks for i, _ in pairs if row[i] == '1') / (
            len(left_masks) * n
        )
        right = sum(1 for row in right_masks for _, j in pairs if row[j] == '1') / (
            len(right_masks) * n
        )
        rows.append(
            {
                'capability': capability,
                'questions': n,
                'reference': left,
                'provider': right,
                'lossPoints': left - right,
            }
        )
    return rows


def pairing(reference: dict, provider: dict) -> None:
    """Refuse the ways two artifacts stop being one measurement on two providers."""
    for label, report in (('reference', reference), ('provider', provider)):
        if not isinstance(report.get('questions'), list) or not report['questions']:
            raise SystemExit(f'the {label} artifact carries no per-question records')
        if not isinstance(report.get('questionCount'), int) or report['questionCount'] <= 0:
            raise SystemExit(f'the {label} artifact carries no questionCount')
        if not isinstance(report.get('runs'), int) or report['runs'] <= 0:
            raise SystemExit(f'the {label} artifact carries no runs')
    if reference['questionCount'] != provider['questionCount']:
        raise SystemExit(
            'the two artifacts graded different populations: '
            f'{reference["questionCount"]} against {provider["questionCount"]} questions'
        )
    if reference['runs'] != provider['runs']:
        raise SystemExit(
            'the two artifacts carry different repetition counts: '
            f'{reference["runs"]} against {provider["runs"]}. One repetition is a single draw'
        )
    left_ids = sorted(q.get('questionId') for q in reference['questions'] if isinstance(q, dict))
    right_ids = sorted(q.get('questionId') for q in provider['questions'] if isinstance(q, dict))
    if left_ids != right_ids:
        only_left = sorted(set(left_ids) - set(right_ids))[:5]
        only_right = sorted(set(right_ids) - set(left_ids))[:5]
        raise SystemExit(
            'the two artifacts do not carry the same question ids: '
            f'{len(only_left)} only in the reference (e.g. {only_left}), '
            f'{len(only_right)} only in the provider (e.g. {only_right})'
        )


def reading(
    reference: dict,
    provider: dict,
    run_reference: str,
    run_provider: str,
) -> dict:
    """The pair, the loss, and the prompt identity that makes it a provider reading."""
    pairing(reference, provider)
    reference_accuracy = repetition_mean(reference)
    provider_accuracy = repetition_mean(provider)
    return {
        'unit': 'accuracy fraction',
        'unitNote': POINTS,
        'reference': {
            'run': run_reference,
            'reader': _reader_of(reference),
            'accuracy': reference_accuracy,
            'runs': reference['runs'],
            'questionCount': reference['questionCount'],
        },
        'provider': {
            'run': run_provider,
            'reader': _reader_of(provider),
            'accuracy': provider_accuracy,
            'runs': provider['runs'],
            'questionCount': provider['questionCount'],
        },
        # Positive is a loss: how many accuracy points the second provider gave up against the
        # reference. `P1`'s comparator is `at-most` and its threshold is 0.02.
        'lossPoints': reference_accuracy - provider_accuracy,
        'promptIdentity': identity(reference, provider),
        'perCapability': per_capability(reference, provider),
    }


def render(result: dict) -> str:
    ident = result['promptIdentity']
    lines = [
        'Provider portability',
        '',
        f'  reference  {result["reference"]["run"]}  {result["reference"]["accuracy"]:.4%}'
        f'  ({result["reference"]["runs"]} runs, {result["reference"]["questionCount"]} questions, '
        f'reader {result["reference"]["reader"]})',
        f'  provider   {result["provider"]["run"]}  {result["provider"]["accuracy"]:.4%}'
        f'  ({result["provider"]["runs"]} runs, {result["provider"]["questionCount"]} questions, '
        f'reader {result["provider"]["reader"]})',
        f'  loss       {result["lossPoints"] * 100:+.2f} points  (reference - provider; P1 allows 2.0)',
        '',
        f'  prompts    {ident["identical"]}/{ident["shared"]} identical, {ident["differ"]} differ, '
        f'{ident["missing"]} missing',
        f'  admissible {"yes" if ident["admissible"] else "NO — the pair is not a provider comparison"}',
        '',
        f'{"capability":12s} {"n":>5s} {"reference":>10s} {"provider":>9s} {"loss":>7s}',
        '-' * 48,
    ]
    for row in result['perCapability']:
        lines.append(
            f'{row["capability"]:12s} {row["questions"]:5d} {row["reference"]:10.2%} '
            f'{row["provider"]:9.2%} {row["lossPoints"] * 100:+7.2f}'
        )
    lines += [
        '',
        '  significance is not this tool\'s: run `tools/arm-flip-census.py --relations` on the same',
        '  pair for the exact test on the discordant split.',
    ]
    return '\n'.join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference', required=True, help='the artifact of the reference provider')
    parser.add_argument('--run-reference', required=True, help='the reference run id')
    parser.add_argument('--provider', required=True, help='the artifact of the second provider')
    parser.add_argument('--run-provider', required=True, help='the provider run id')
    parser.add_argument('--write', default=None, help='write the reading here as JSON')
    parser.add_argument('--json', action='store_true', help='print the reading instead of the table')
    args = parser.parse_args(argv)

    reference = json.loads(Path(args.reference).read_text())
    provider = json.loads(Path(args.provider).read_text())
    result = reading(reference, provider, args.run_reference, args.run_provider)
    if args.write:
        Path(args.write).write_text(json.dumps(result, indent=2, sort_keys=True) + '\n')
    print(json.dumps(result, indent=1, sort_keys=True) if args.json else render(result))
    return 0


if __name__ == '__main__':
    sys.exit(main())
