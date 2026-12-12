#!/usr/bin/env python3
"""Turn two arm artifacts into the evidence file a row reads, and refuse when they are not a pair.

Why this exists: `cortex-docs/evidence/longmemeval/room-24k.json` was **written by hand** from two
dispatches, and a hand-written evidence file is a number a reader has to trust twice -- once when it was
transcribed and once when it was not updated after the next dispatch. Its siblings are all produced by a
tool (`capability-ledger.py`, `cost-ledger.py`, `reader-ladder.py`), and the matrix's own discipline is that
a reading comes off an instrument: `S15` reads `overall.accuracy` out of this file and attests
`paired.control.run`, so the file has to be reproducible from the two artifacts it names.

Why it reads the **25 KB projection** rather than the 60 MB report: `readout-arm-run.py` exists because a
measurement nobody can download is a measurement that will not be read, and the same argument holds here.
The paired reading needs one correctness string per repetition and each question's capability, both of
which the projection carries, and nothing else. A field neither file carries is reported in `absent` with
the reason, because a zero would report a bill of nothing for a run that spent money.

What it refuses -- each refusal is a defect this campaign has already paid for:

  1. **The same dispatch twice.** Two paths naming one run are one arm, and their "pair" reads a zero delta
     with p = 1.0: a null result that is a property of the command line.
  2. **Different populations.** Artifacts disagreeing on `dataset` or `questionCount` are not a pair; the
     join is on question id, and a subset join is not the population.
  3. **No per-repetition correctness.** One stored answer is one draw, and a "repetition mean" over one
     draw is that draw.
  4. **Unequal repetition counts.** A count is "right in k of runs", so the denominator is part of the
     number; two denominators are not a difference (`efficiency-frontier.mjs` was fixed for this).
  5. **A field nobody declared.** If the arms differ in an undeclared field the reading is of the pair and
     not of the variable, and no row may quote it as the variable's effect.

Usage:
  python3 tools/room-pair-reading.py --control control.json --treatment treatment.json --row S15 \\
      --departs cortex_memory_max_prompt_chars -o room-24k.json
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from math import comb
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent


def _module(name: str, filename: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, TOOLS / filename)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# The classification table and the fingerprint, imported rather than reimplemented. `fingerprint` is
# already pinned to `efficiency-frontier.mjs`'s nine-line copy by `test_registration_attest.py`, and that
# pin is why a second copy here would be a defect rather than a shortcut.
RECORD = _module('arm_config_record', 'arm-config-record.py')

PROJECTION_SCHEMA = 'cortex-readout-summary/1'
PREFIX = 'cortex_memory_'


def refusal(message: str) -> None:
    """Exit 2 with a sentence a reader can act on, which is the code every refusal in this repo uses."""
    sys.stderr.write(f'room-pair-reading: {message}\n')
    raise SystemExit(2)


class Artifact:
    """What a reading needs out of one artifact, and nothing else."""

    def __init__(self, path: Path, document: dict) -> None:
        projection = document.get('schema') == PROJECTION_SCHEMA
        self.path = str(path)
        self.projection = projection
        self.document = document
        revision = document.get('revision') or {}
        self.run = None if revision.get('runId') is None else str(revision['runId'])
        self.commit = None if revision.get('sha') is None else str(revision['sha'])
        self.config = (document.get('config') if projection else document.get('memoryArmConfig')) or {}
        self.dataset = document.get('dataset')
        self.question_count = int(document.get('questionCount') or 0)
        self.usage = document.get('usageBySide') or document.get('usage') or {}
        ablation = document.get('ablation') or {}
        masks = ablation.get('featureCorrectByRun')
        questions = document.get('roster') if projection else document.get('questions')
        self.roster = [row for row in (questions or []) if isinstance(row, dict)]
        if not isinstance(masks, list) or not masks:
            refusal(
                f'{path} carries no `ablation.featureCorrectByRun`: a paired reading needs one correctness '
                'string per repetition, and a single stored answer is one draw rather than a mean'
            )
        self.masks = [str(mask) for mask in masks]
        if not self.roster:
            refusal(f'{path} carries no per-question roster, so a mask cannot be attributed to a capability')
        for index, mask in enumerate(self.masks):
            if len(mask) != len(self.roster):
                refusal(
                    f'{path} mask {index} covers {len(mask)} question(s) against a roster of '
                    f'{len(self.roster)}: the mask indexes the roster'
                )
            if set(mask) - {'0', '1'}:
                refusal(f'{path} mask {index} carries a character that is not 0 or 1')

    @property
    def runs(self) -> int:
        return len(self.masks)

    def indexes(self, capability: str | None) -> list[int]:
        return [
            index
            for index, row in enumerate(self.roster)
            if capability is None or row.get('capability') == capability
        ]

    def correct(self, capability: str | None = None) -> int:
        """Right answers summed over repetitions, over the questions the capability covers."""
        return sum(
            1 for index in self.indexes(capability) for mask in self.masks if mask[index] == '1'
        )

    def total(self, capability: str | None = None) -> int:
        return len(self.indexes(capability)) * self.runs

    def accuracy(self, capability: str | None = None) -> float:
        total = self.total(capability)
        if total == 0:
            refusal(f'{self.path} has no questions for capability {capability!r}')
        return self.correct(capability) / total

    def majority(self) -> list[bool | None]:
        """One verdict per question: right in more than half of the repetitions.

        `S15`'s metric names majority verdicts, and the reason is arithmetic: a question's count is an
        integer bounded by `runs`, so a McNemar cell has to be a verdict or the table is over two
        populations again. A tie -- possible only with an even count -- is **not** a verdict and is
        reported as a `tie` rather than broken towards either arm.
        """
        verdicts: list[bool | None] = []
        for index in range(len(self.roster)):
            right = sum(1 for mask in self.masks if mask[index] == '1')
            verdicts.append(None if right * 2 == self.runs else right * 2 > self.runs)
        return verdicts

    def accuracy_per_run(self) -> list[float]:
        return [
            round(sum(1 for cell in mask if cell == '1') / len(self.roster), 6) for mask in self.masks
        ]


def load(path: Path) -> Artifact:
    if not path.exists():
        refusal(f'{path} does not exist')
    return Artifact(path, json.loads(path.read_text(encoding='utf-8')))


def camel(input_name: str) -> str:
    parts = input_name.split('_')
    return parts[0] + ''.join(part.capitalize() for part in parts[1:])


def field_of(name: str, artifacts: list[Artifact]) -> str:
    """The artifact field a departure names, resolved by presence rather than by a second mapping table.

    The departure list is in the dispatch's vocabulary (`cortex_memory_max_prompt_chars`) and the artifact
    is in the product's (`maxPromptCharsByRoute`), and the two are not a rename: the input sends the
    per-route map while `maxPromptChars` is the *derived* scalar an unset route resolved to. A table here
    would be a second copy of the dispatch script's semantics, so the field is resolved against the two
    configurations and the refusal names every spelling it tried.
    """
    if any(name in artifact.config for artifact in artifacts):
        return name
    # The dispatch's prefix is not part of the field: `cortex_memory_max_prompt_chars` names the same knob
    # as `maxPromptCharsByRoute`, and camel-casing the prefix produced `cortexMemoryMaxPromptChars`, which
    # is a field no artifact has -- the refusal below is how that was found.
    base = camel(name[len(PREFIX) :] if name.startswith(PREFIX) else name)
    candidates = [base, f'{base}ByRoute', f'{base}Routes']
    for candidate in candidates:
        if any(candidate in artifact.config for artifact in artifacts):
            return candidate
    refusal(
        f'{name} resolves to no artifact field: tried {", ".join(candidates)} against both configurations, '
        'so the departure would name a field the evidence file does not contain'
    )


def config_delta(control: dict, treatment: dict) -> list[str]:
    """Top-level fields the two arms disagree on, read through the classification table.

    `census` blocks are dropped because `arm-config-record.py` classifies them as "counted after the
    questions were answered" -- two runs of one configuration differ there by construction, and counting
    them made every honest pair `confounded` in `efficiency-frontier.mjs` until that was fixed. `derived`
    fields are dropped for the reason one step out: they are computed from the field beside them
    (`*Routes` from the scalar, `effectivePromptChars` from the per-route map, `maxPromptChars` from the
    same map), so counting them reports one variable as three.

    The report is at **top-level** granularity, because that is the granularity the dispatch names: a pair
    that moves `multi-session` and a pair that moves `temporal` both moved the room table, and the row
    that prices the room is named after the table.
    """
    measured = {
        key
        for key in set(control) | set(treatment)
        if RECORD.UNPROJECTED.get(key, ('', ''))[0] not in ('census', 'derived')
    }
    return sorted(
        key
        for key in measured
        if json.dumps(control.get(key), sort_keys=True) != json.dumps(treatment.get(key), sort_keys=True)
    )


def mcnemar_exact(won: int, lost: int) -> float:
    """Two-sided exact McNemar: the binomial tail under p = 1/2 over the discordant pairs."""
    discordant = won + lost
    if discordant == 0:
        return 1.0
    extreme = min(won, lost)
    tail = sum(comb(discordant, k) for k in range(0, extreme + 1)) / 2**discordant
    return min(1.0, 2 * tail)


def check_pair(control: Artifact, treatment: Artifact) -> None:
    """Everything that makes two artifacts a pair at all, before any question about a departure.

    Separate from `reading` and called first by `main`, because a refusal about *the pair* must not wait on
    a refusal about a name: an operator who points both arguments at one dispatch has a command-line
    mistake, and the message that says so is the one they need -- not "your departure resolves to no field".
    """
    if control.run is not None and control.run == treatment.run:
        refusal(
            f'both paths name run {control.run}: one dispatch is one arm, and a pair of it would read a '
            'zero delta with p = 1.0 as if that were a measurement'
        )
    if (control.dataset or '') != (treatment.dataset or ''):
        refusal(
            f'dataset differs ({control.dataset!r} against {treatment.dataset!r}): a pair has to describe '
            'one population'
        )
    if control.question_count != treatment.question_count or control.question_count <= 0:
        refusal(
            f'question counts differ ({control.question_count} against {treatment.question_count}): the '
            'join is on question id, and a subset join is not the population'
        )
    if control.runs != treatment.runs:
        refusal(
            f'repetition counts differ ({control.runs} against {treatment.runs}): a count is "right in k '
            'of runs", and two denominators are not a difference'
        )
    if control.runs < 2:
        refusal('one repetition is a draw and not a mean, so a paired reading cannot be taken from it')
    if [row_.get('questionId') for row_ in control.roster] != [
        row_.get('questionId') for row_ in treatment.roster
    ]:
        refusal(
            'the two rosters enumerate different questions in different orders: the join is on question id, '
            'and a positional join would pair two different questions while looking correct'
        )


def reading(control: Artifact, treatment: Artifact, row: str, departs: list[str]) -> dict:
    """The evidence body, with the pair refusals re-applied and the departure checked against the delta."""
    check_pair(control, treatment)
    # The departure arrives in the caller's spelling and is resolved here, so the file records **both**: the
    # input the dispatch sent and the field the artifact carries. A file that recorded only the resolved
    # name could not be traced back to the dispatch, and one that recorded only the input would name a field
    # the artifact does not have -- the defect `readout-arm-run.py --registration` records for `oracleEvidence`.
    resolved = [field_of(name, [control, treatment]) for name in departs]
    delta = config_delta(control.config, treatment.config)
    if delta != sorted(set(resolved)):
        refusal(
            f'the arms differ on {delta or "nothing"} against a declared departure of {sorted(set(resolved))}: '
            'the reading would be of the pair and not of the variable'
        )
    control_verdicts = control.majority()
    treatment_verdicts = treatment.majority()
    won = lost = ties = 0
    for left, right in zip(control_verdicts, treatment_verdicts):
        if left is None or right is None:
            ties += 1
        elif right and not left:
            won += 1
        elif left and not right:
            lost += 1
    p_value = mcnemar_exact(won, lost)
    capabilities = sorted({row_.get('capability') for row_ in control.roster if row_.get('capability')})

    # The bill, when both artifacts carry one: `S15` asks what the room cut costs in accuracy, and a reader
    # who then wants the price of that accuracy should not have to open a second file. `usage` holds the
    # arm's own side under `feature` in both shapes (a report's `usageBySide` and a projection's copy).
    def bill_of(artifact: Artifact) -> dict | None:
        side = artifact.usage.get('feature') if isinstance(artifact.usage, dict) else None
        if not isinstance(side, dict) or not side.get('promptTokens'):
            return None
        return {
            'calls': side.get('calls'),
            'promptTokens': side.get('promptTokens'),
            'cacheHitPromptTokens': side.get('cacheHitPromptTokens'),
            'completionTokens': side.get('completionTokens'),
            'promptTokensPerQuestion': round(
                side['promptTokens'] / (artifact.question_count * artifact.runs), 2
            ),
        }

    control_bill, treatment_bill = bill_of(control), bill_of(treatment)
    absent: dict[str, str] = {}
    if not control.usage:
        absent['controlPromptTokens'] = (
            'the control artifact carries no `usageBySide`/`usage` block, so its bill is not in this file; '
            'the run it names printed one and `C1`/`C3` read it from there. A zero here would report a bill '
            'of nothing for a run that spent money'
        )
    if not treatment.usage:
        absent['treatmentPromptTokens'] = 'the treatment artifact carries no `usageBySide`/`usage` block'
    if control.commit is None or treatment.commit is None:
        absent['commits'] = 'one artifact records no `revision`, so this file cannot show it read one build'

    return {
        '$comment': (
            f'{row}. Produced by `tools/room-pair-reading.py` from the two artifacts it names, because a '
            'hand-written evidence file is a number a reader has to trust twice. Accuracy is the '
            'repetition mean over the per-run correctness masks, not `questions[].correct`; the paired '
            'test is exact McNemar over majority verdicts; `declaredDepartures` is the configuration '
            'delta between the arms, and the tool refuses when that delta is anything else.'
        ),
        'row': row,
        'run': treatment.run,
        'declaredDepartures': delta,
        'declaration': {
            'inputs': departs,
            'resolvedFields': resolved,
            'note': (
                'the dispatch names inputs and the artifact names fields; the tool resolves one to the '
                'other by presence and reports both spellings, so a departure that resolves to nothing is '
                'a refusal rather than a row'
            ),
        },
        'arm': {
            key: treatment.config.get(key)
            for key in (
                'relevanceSignal',
                'indexEmbedding',
                'reader',
                'judge',
                'maxTurnChars',
                'maxPromptCharsByRoute',
                'effectivePromptChars',
                'turnCutMarker',
                'promptContract',
                'resolution',
            )
            if key in treatment.config
        },
        'dataset': {
            'name': treatment.dataset,
            'questions': treatment.question_count,
            'repetitions': treatment.runs,
        },
        'overall': {
            'accuracy': round(treatment.accuracy(), 6),
            'accuracyPerRun': treatment.accuracy_per_run(),
            'questions': treatment.question_count,
            'runs': treatment.runs,
            'accuracySource': 'recomputed from ablation.featureCorrectByRun; not questions[].correct',
        },
        'control': {
            'run': control.run,
            'commit': control.commit,
            'accuracy': round(control.accuracy(), 6),
            'accuracyPerRun': control.accuracy_per_run(),
            'configurationFingerprint': RECORD.fingerprint(control.config),
        },
        'configurationFingerprint': RECORD.fingerprint(treatment.config),
        'tier': 'declared-departure',
        'paired': {
            'overall': {
                'won': won,
                'lost': lost,
                'ties': ties,
                'deltaPoints': round(100 * (treatment.accuracy() - control.accuracy()), 4),
                'mcnemarPValue': p_value,
                'mcnemarSignificant': p_value < 0.05,
                'test': 'exact McNemar over majority verdicts, two-sided',
            },
            'byCapability': {
                capability: {
                    'questions': control.total(capability) // control.runs,
                    'control': round(control.accuracy(capability), 6),
                    'treatment': round(treatment.accuracy(capability), 6),
                    'deltaPoints': round(
                        100 * (treatment.accuracy(capability) - control.accuracy(capability)), 4
                    ),
                }
                for capability in capabilities
            },
            'control': {'run': control.run, 'commit': control.commit},
            # Both ends of the pair, not just the one the reader already knows. `S15`'s reading is a pair
            # across two builds whenever the control could not be re-run at the treatment's commit, and a
            # file that names only the control's sha cannot show that -- which is the property a reader of
            # the row needs first, because a bill and an accuracy are properties of a build.
            'treatment': {'run': treatment.run, 'commit': treatment.commit},
        },
        'bill': (
            {'control': control_bill, 'treatment': treatment_bill}
            if control_bill is not None and treatment_bill is not None
            else None
        ),
        'absent': absent,
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description='Read a two-arm pair into the evidence file a row reads.')
    parser.add_argument('--control', required=True, type=Path)
    parser.add_argument('--treatment', required=True, type=Path)
    parser.add_argument('--row', required=True)
    parser.add_argument('--departs', required=True, action='append')
    parser.add_argument('-o', '--output', type=Path)
    arguments = parser.parse_args(argv)
    if not re.fullmatch(r'[A-Z][0-9]{1,2}', arguments.row):
        refusal(f'--row {arguments.row!r} is not a row id')
    control = load(arguments.control)
    treatment = load(arguments.treatment)
    # The pair first, the names second: see `check_pair`.
    check_pair(control, treatment)
    body = reading(control, treatment, arguments.row, arguments.departs)
    if arguments.output is None:
        json.dump(body, sys.stdout, indent=1, ensure_ascii=False)
        sys.stdout.write('\n')
        return 0
    arguments.output.write_text(json.dumps(body, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
    overall = body['paired']['overall']
    print(
        f"{body['row']}: {100 * body['overall']['accuracy']:.2f}% against "
        f"{100 * body['control']['accuracy']:.2f}% ({overall['won']} won / {overall['lost']} lost, "
        f"p = {overall['mcnemarPValue']:.4g}) -> {arguments.output}"
    )
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
