#!/usr/bin/env python3
"""Read a run's own printed bill into the JSON `efficiency-frontier.mjs --bill` takes.

## Why a log parser is the right instrument here and not a shortcut

`C3` is a ratio of two bills, and a bill lives in `llmUsage` inside a 60 MB artifact. On 2026-12-12 the
control arm's artifact moved at **9 KB/s**, so the download was a 1.9-hour wait for six integers that the
run had already printed -- in the step summary, under `## Provider spend (as reported by the provider)`.
`readout-arm-run.py`'s docstring makes the general point ("a measurement whose reading costs fifty minutes
is a measurement that will not be read"); this file makes it for the one artifact that cannot be
re-projected, because a control arm is not re-run for free.

## What makes it safe

The table it parses is written by the **same code that writes `llmUsage`** (`report.ts`'s
`llmUsageLines`), so this is a transport of the number rather than a second computation of it. Two checks
are applied before anything is written, and both are things the printer states about itself:

  - **Attribution closes.** The printer states `Attribution closes: yes (baseline + feature + neither)`;
    a log where it says anything else is a bill whose parts do not add up, and a side cannot be quoted.
  - **The sides add up.** `baseline + feature + neither == the total prompt tokens`, exactly, integers.

A parser that trusted the table alone would report a bill for a side the run did not attribute, which is
the defect `§13.189` records one level up.

## What it refuses

  - a log with no provider-spend block (the run did not report a bill: an old workflow, or a failed step);
  - a `--side` the table does not name (`feature` on a dispatch whose feature side never ran);
  - integers that do not close, or a cached count above the prompt count;
  - `--side all`, because a total is not a side and `efficiency-frontier` prices one arm at a time.

Usage:
  gh run view 48934124252 --repo AgentiX-E/cortex --log > run.log
  python3 tools/bill-from-log.py run.log --run 48934124252 --label reference --side feature -o bill.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

NUMBER = r'[0-9][0-9,]*'
TOTAL_ROWS = {
    'calls that returned a response': 'calls',
    'prompt tokens': 'promptTokens',
    'completion tokens': 'completionTokens',
    'prompt tokens served from the prefix cache': 'cacheHitPromptTokens',
}
SIDE_ROW = re.compile(
    rf'\|\s*(?P<side>[a-z][a-z -]*?)\s*\((?:`?(?P<label>[^`)]+)`?)\)\s*\|\s*(?P<calls>{NUMBER})?\s*\|'
    rf'\s*(?P<prompt>{NUMBER})?\s*\|\s*(?P<completion>{NUMBER})?\s*\|\s*(?P<cached>{NUMBER})?\s*\|',
    re.MULTILINE,
)
TOTAL_ROW = re.compile(rf'\|\s*(?P<field>[a-z][a-z ]*?)\s*\|\s*(?P<value>{NUMBER})\s*\|')
ATTRIBUTION = re.compile(r'Attribution closes:\s*\*\*(?P<verdict>yes|no)\*\*')


def refusal(message: str) -> None:
    sys.stderr.write(f'bill-from-log: {message}\n')
    raise SystemExit(2)


def count(text: str) -> int:
    return int(text.replace(',', ''))


def bill_of(log: str, run: str, label: str, side: str) -> dict:
    """The side's bill, plus the two checks the printer makes about itself."""
    attribution = ATTRIBUTION.search(log)
    if attribution is None:
        refusal(
            'the log states no attribution line: the run printed no provider-spend block, so there is no '
            'bill to read (an older workflow, or a step that never ran)'
        )
    if attribution.group('verdict') != 'yes':
        refusal(
            'the log says the attribution does NOT close, so its parts do not add up to its total and a '
            'side of it cannot be quoted as that arm\'s bill'
        )

    rows = {match.group('side').strip(): match for match in SIDE_ROW.finditer(log)}
    if side not in rows:
        refusal(
            f'the table names {sorted(rows) or "no side"} and not {side!r}: a side the run did not '
            'attribute has no bill, which is not the same as a bill of zero'
        )
    row = rows[side]
    if row.group('prompt') is None:
        refusal(f'the {side} row carries no prompt token count: {row.group(0).strip()}')

    totals: dict[str, int] = {}
    for match in TOTAL_ROW.finditer(log):
        field = match.group('field').strip()
        if field in TOTAL_ROWS:
            totals[TOTAL_ROWS[field]] = count(match.group('value'))
    for field in TOTAL_ROWS.values():
        if field not in totals:
            refusal(f'the log carries no `{field}` total, so the side cannot be checked against it')

    sides = {
        name: {
            'calls': count(match.group('calls')) if match.group('calls') else 0,
            'promptTokens': count(match.group('prompt')) if match.group('prompt') else 0,
        }
        for name, match in rows.items()
    }
    summed = sum(entry['promptTokens'] for entry in sides.values())
    if summed != totals['promptTokens']:
        refusal(
            f'the sides sum to {summed:,} prompt tokens against a total of {totals["promptTokens"]:,}: the '
            'table and the total in one log disagree, so neither is quotable'
        )
    entry = sides[side]
    if entry['promptTokens'] <= 0:
        refusal(f'the {side} side spent no prompt tokens, which no 500-question arm can have done')
    if count(row.group('cached') or '0') > entry['promptTokens']:
        refusal(f'the {side} row reports more cached than prompt tokens, which the provider cannot do')

    return {
        'arm': label,
        'side': side,
        'run': run,
        'calls': entry['calls'],
        'promptTokens': entry['promptTokens'],
        'completionTokens': count(row.group('completion') or '0'),
        'cacheHitPromptTokens': count(row.group('cached') or '0'),
        'source': {
            'kind': 'workflow-log',
            'what': (
                'the `## Provider spend` table the run printed, which `report.ts` writes from `llmUsage`; '
                'the totals and the attribution line are checked against each other before this file is '
                'written, so a bill that does not close is refused rather than transported'
            ),
            'row': row.group(0).strip(),
            'attributionCloses': True,
        },
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description='Read a run log into the bill JSON a frontier pairing takes.')
    parser.add_argument('log', type=Path)
    parser.add_argument('--run', required=True)
    parser.add_argument('--label', required=True)
    parser.add_argument('--side', required=True)
    parser.add_argument('-o', '--output', type=Path)
    arguments = parser.parse_args(argv)
    if not arguments.run.isdigit():
        refusal(f'--run {arguments.run!r} is not a workflow run id')
    if arguments.side == 'all':
        refusal('--side all: a total is not a side, and a frontier prices one arm at a time')
    text = arguments.log.read_text(encoding='utf-8', errors='replace')
    bill = bill_of(text, arguments.run, arguments.label, arguments.side)
    if arguments.output is None:
        json.dump(bill, sys.stdout, indent=1, ensure_ascii=False)
        sys.stdout.write('\n')
        return 0
    arguments.output.write_text(json.dumps(bill, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
    print(
        f"{bill['arm']} ({bill['side']}, run {bill['run']}): {bill['promptTokens']:,} prompt, "
        f"{bill['cacheHitPromptTokens']:,} cached, {bill['completionTokens']:,} completion -> {arguments.output}"
    )
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
