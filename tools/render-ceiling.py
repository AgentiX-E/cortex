#!/usr/bin/env python3
"""Whether a rendering-only change can reach `C1`, and the arithmetic that decides it.

`C1` asks for **6,000** prompt tokens per question against the registered arm's **7,326**, and the
only cost lever the campaign has not closed is the one `resolution.ts` names:

> "the saving has to come from printing the same events in fewer characters"

That sentence is a claim about an exchange rate, and it has never been checked. Checking it by
dispatch costs 17.16 CNY; checking it by arithmetic over an artifact already on disk costs nothing,
and the answer is a bound the artifact can state.

The bound is the point of this file, so the four properties below are the ones that make it a bound
rather than an estimate:

| property | the failure it prevents |
| --- | --- |
| the feature side is the side read | `llmUsage.promptTokens` is the arm **and** the reference pipeline: 17,642,247 against 14,652,345 on `48098500569`, i.e. a `C1` of 8,821 against the published 7,326 -- and a re-rendering credited with 2,344 tokens it does not have |
| the density is a ratio of two per-question means | the totals are over different multiplicities (one pass of characters, `runs` passes of tokens); dividing them gives 1.04, which prices the target at 5,770 characters, one fifth of the prompt |
| the prompt is the whole assembled prompt | `promptChars` is the **evidence** after the cut and `deliveredPromptChars` is the whole prompt; a ceiling computed against the evidence understates the fixed block by 1,008 characters per question on this artifact |
| a header share is stated with the window it was measured on | the artifact stores the **offered** window and the prompt carries a prefix of it, so a share of the offered turns is labelled as one and never printed as a share of the prompt |
| a question with no prompt is excluded and named | a content-filter refusal (`50402292463`'s `46a3abf7`) leaves no prompt and no character counts; counting it as a zero-character prompt drags both means down, and crashing on it hides a valid run |

The verdict is deliberately allowed to be **no**. A headline that a re-rendering can reach a target
is how a family gets re-dispatched twice; the measurement that it cannot is the one that closes it.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

TARGET_TOKENS = 6_000

EXIT_REACHABLE = 0
EXIT_UNREADABLE = 2
EXIT_NOT_REACHABLE = 5

# The shape `prompt.ts` and `resolution.ts` both emit. Anchored and strict for `DATELINE`'s reason in
# `resolution.ts`: a turn that only resembles this keeps its bytes, and a false positive here would
# attribute a sentence of the body to a header.
DATELINE = re.compile(r'^\[(\d{4}/\d{2}/\d{2}) \(([A-Za-z]{3})\) (\d{2}:\d{2})\] ([a-z]+): ')

# `[` + date + ` ` + `(` + day + `)` + ` ` == the part a session-grouped pack prints once per session,
# i.e. five literal characters around the two groups.
DATE_LITERALS = 5


class Unreadable(Exception):
    """A report that cannot answer the question, naming the field that is missing."""


@dataclass(frozen=True)
class Parts:
    """One turn's characters, split by what a rendering may and may not touch."""

    header: int
    date: int
    role: int
    body: int

    @property
    def total(self) -> int:
        return self.header + self.body


def split_turn(text: str) -> Parts:
    """Split one turn into its header and its body.

    `header` is everything before the body: `[2023/05/20 (Sat) 03:51] user: `. `date` is the part a
    session-grouped pack prints once per session (`[2023/05/20 (Sat) `) and `role` the part a route
    filtered to one role need not repeat (`user: `). The time and the brackets are in `header` and in
    neither of the two, which is the arithmetic that keeps `date + role <= header` honest.
    """
    match = DATELINE.match(text)
    if match is None:
        return Parts(header=0, date=0, role=0, body=len(text))
    date = len(match.group(1)) + len(match.group(2)) + DATE_LITERALS
    return Parts(
        header=len(match.group(0)),
        date=date,
        role=len(match.group(4)) + 2,
        body=len(text) - len(match.group(0)),
    )


def feature_tokens(report: dict[str, Any]) -> int:
    """The feature side's prompt tokens, which is the only side `C1` counts.

    A report whose sides are unnamed is refused rather than read from the top level: the top level is
    a memory arm plus a reference pipeline, and charging that to the arm is the 20% overstatement this
    file's header records.
    """
    sides = report.get('usageBySide')
    if not isinstance(sides, dict):
        raise Unreadable(
            'no `usageBySide`: the report does not separate the arm from the reference pipeline, so '
            'the top-level `llmUsage.promptTokens` is both sides and is not the bill C1 counts'
        )
    feature = sides.get('feature')
    if not isinstance(feature, dict):
        raise Unreadable('no `usageBySide.feature`: the arm side of the run is absent')
    tokens = feature.get('promptTokens')
    if not isinstance(tokens, int) or isinstance(tokens, bool) or tokens <= 0:
        raise Unreadable(f'`usageBySide.feature.promptTokens` is {tokens!r}, not a positive integer')
    return tokens


def questions_of(report: dict[str, Any]) -> list[dict[str, Any]]:
    """The per-question records, refusing an empty roster or a member that is not a record."""
    questions = report.get('questions')
    if not isinstance(questions, list) or not questions:
        raise Unreadable('no `questions`: the report carries no per-question records')
    for index, question in enumerate(questions):
        if not isinstance(question, dict):
            raise Unreadable(f'`questions[{index}]` is not an object')
    return questions


def run_of(report: dict[str, Any]) -> str:
    """The dispatch this reading stands on, so the number cannot travel without it."""
    revision = report.get('revision')
    run = revision.get('runId') if isinstance(revision, dict) else None
    if isinstance(run, str) and run != '':
        return run
    if isinstance(run, int) and not isinstance(run, bool):
        return str(run)
    raise Unreadable('no `revision.runId`: the reading would have no dispatch to stand on')


def _unprompted(question: dict[str, Any], index: int) -> str | None:
    """The id of a record that never delivered a prompt, or `None` for a prompted record.

    A refused question (`50402292463`'s `46a3abf7`, all four rounds rejected by the provider's
    content filter) carries neither character count and no turns. A record that carries one count
    without the other is malformed rather than unprompted, so it falls through to `_mean` and is
    refused by name instead of being quietly excluded.
    """
    if question.get('deliveredPromptChars') is not None or question.get('promptChars') is not None:
        return None
    name = question.get('questionId')
    return name if isinstance(name, str) and name != '' else f'#{index}'


def _mean(questions: list[dict[str, Any]], key: str) -> float:
    values: list[int] = []
    for index, question in enumerate(questions):
        value = question.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise Unreadable(f'`questions[{index}].{key}` is {value!r}, not a non-negative integer')
        values.append(value)
    return sum(values) / len(values)


def means(report: dict[str, Any]) -> dict[str, float]:
    """The two per-question character means, the block between them, and the density between tokens.

    The density is a ratio of two means over one population and not a ratio of two totals: the
    character total is over one pass and the token total over `runs` passes, so the quotient of the
    totals is neither tokens per character nor characters per token.
    """
    questions = questions_of(report)
    tokens = feature_tokens(report)
    runs = report.get('runs')
    if not isinstance(runs, int) or isinstance(runs, bool) or runs <= 0:
        raise Unreadable(f'`runs` is {runs!r}, so the token total has no per-pass denominator')

    prompted: list[dict[str, Any]] = []
    unprompted: list[str] = []
    for index, question in enumerate(questions):
        name = _unprompted(question, index)
        if name is None:
            prompted.append(question)
        else:
            unprompted.append(name)
    if not prompted:
        raise Unreadable(
            'no question in the roster delivered a prompt, so there is no character mean to take'
        )

    prompt = _mean(prompted, 'deliveredPromptChars')
    evidence = _mean(prompted, 'promptChars')
    fixed = prompt - evidence
    if fixed < 0:
        raise Unreadable(
            f'the evidence ({evidence:,.0f} chars) exceeds the prompt it was cut from '
            f'({prompt:,.0f} chars): `promptChars` and `deliveredPromptChars` do not describe one prompt'
        )
    per_question = tokens / (len(prompted) * runs)
    return {
        'promptTokens': float(tokens),
        'questions': float(len(questions)),
        'promptedQuestions': float(len(prompted)),
        'unprompted': float(len(unprompted)),
        'unpromptedIds': unprompted,
        'runs': float(runs),
        'promptChars': prompt,
        'evidenceChars': evidence,
        'fixedChars': fixed,
        'tokensPerQuestion': per_question,
        'tokensPerChar': per_question / prompt,
    }


def density(questions: list[dict[str, Any]]) -> dict[str, float]:
    """The header share of the characters the offered turns cost, and its two components."""
    header = 0
    date = 0
    role = 0
    total = 0
    for question in questions:
        for turn in question.get('turns') or []:
            text = turn.get('text') if isinstance(turn, dict) else None
            if not isinstance(text, str):
                raise Unreadable('a turn carries no `text`, so its header cannot be located')
            parts = split_turn(text)
            header += parts.header
            date += parts.date
            role += parts.role
            total += parts.total
    if total == 0:
        raise Unreadable('the offered window carries no turn text, so there is no header to measure')
    return {
        'turns': float(total),
        'headerShare': header / total,
        'dateShare': date / total,
        'roleShare': role / total,
    }


def anatomy(report: dict[str, Any], target: int = TARGET_TOKENS) -> dict[str, Any]:
    """What the prompt spends, and the best a rendering-only change could do against `target`."""
    questions = questions_of(report)
    measured = means(report)
    parts = density(questions)
    ceiling_chars = measured['fixedChars'] + measured['evidenceChars'] * (1 - parts['headerShare'])
    ceiling_tokens = ceiling_chars * measured['tokensPerChar']
    shortfall = ceiling_tokens - target
    return {
        **measured,
        **parts,
        'targetTokens': float(target),
        'run': run_of(report),
        'ceilingChars': ceiling_chars,
        'ceilingTokens': ceiling_tokens,
        'shortfallTokens': shortfall,
        'evidenceCharsToDrop': max(0.0, shortfall) / measured['tokensPerChar'],
        'reachable': ceiling_tokens <= target,
    }


def render(result: dict[str, Any]) -> str:
    """The reading as a table, with the bound and the population each share was measured on."""
    lines = [
        f'run {result["run"]}   {result["questions"]:,.0f} questions x {result["runs"]:,.0f} runs',
    ]
    if result.get('unprompted', 0.0) > 0:
        lines.append(
            f'  unprompted                   {result["unprompted"]:>10,.0f}'
            f'    excluded from the means (no prompt delivered): {", ".join(result["unpromptedIds"])}'
        )
    lines += [
        f'  prompt tokens per question    {result["tokensPerQuestion"]:>10,.1f}'
        f'    target {result["targetTokens"]:,.0f}',
        f'  prompt chars per question     {result["promptChars"]:>10,.0f}',
        f'    evidence                    {result["evidenceChars"]:>10,.0f}',
        f'    instruction and question    {result["fixedChars"]:>10,.0f}',
        f'  tokens per character          {result["tokensPerChar"]:>10.5f}',
        '',
        '  the header, as a share of the characters the offered turns cost',
        f'    date+day+time+role          {result["headerShare"]:>10.2%}',
        f'      date+day                  {result["dateShare"]:>10.2%}',
        f'      role                      {result["roleShare"]:>10.2%}',
        f'    body                        {1 - result["headerShare"]:>10.2%}',
        '',
        '  the ceiling: every header character removed, no event removed',
        f'    prompt chars per question   {result["ceilingChars"]:>10,.0f}',
        f'    prompt tokens per question  {result["ceilingTokens"]:>10,.1f}',
        f'    against the target          {result["shortfallTokens"]:>+10,.1f}',
    ]
    if result['reachable']:
        lines.append('  verdict: a rendering-only change can reach the target')
    else:
        lines.append('  verdict: a rendering-only change cannot reach the target without removing evidence')
        lines.append(
            f'           the evidence would have to lose {result["evidenceCharsToDrop"]:,.0f} '
            'characters per question'
        )
    return '\n'.join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('artifact', type=Path, help='a benchmark-cortex-memory-ablation-report.json')
    parser.add_argument('--target', type=int, default=TARGET_TOKENS, help='the token target to test')
    parser.add_argument('--json', action='store_true', help='print the reading as JSON')
    parser.add_argument(
        '--publish',
        action='store_true',
        help='publish rather than gate: exit 0 on a shortfall, and 2 only when the artifact is unreadable',
    )
    arguments = parser.parse_args(argv)
    if arguments.target <= 0:
        print(f'--target must be positive, got {arguments.target}', file=sys.stderr)
        return EXIT_UNREADABLE

    try:
        payload = json.loads(arguments.artifact.read_text(encoding='utf-8'))
    except FileNotFoundError:
        print(f'no such artifact: {arguments.artifact}', file=sys.stderr)
        return EXIT_UNREADABLE
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        print(f'{arguments.artifact} is not readable JSON: {error}', file=sys.stderr)
        return EXIT_UNREADABLE
    if not isinstance(payload, dict):
        print(f'{arguments.artifact} is not a report object', file=sys.stderr)
        return EXIT_UNREADABLE

    try:
        result = anatomy(payload, arguments.target)
    except Unreadable as error:
        print(f'unreadable: {error}', file=sys.stderr)
        return EXIT_UNREADABLE

    print(json.dumps(result, indent=2) if arguments.json else render(result))
    if result['reachable'] or arguments.publish:
        return EXIT_REACHABLE
    return EXIT_NOT_REACHABLE


if __name__ == '__main__':
    raise SystemExit(main())
