#!/usr/bin/env python3
"""`full` and `partial` are statements about the *eligible* gold, and the tool has to say so.

## The defect this file is written against

`evidence-completeness.py` splits a capability's failures into "the reader saw every gold turn"
(`full`) and "it did not" (`partial`). On the registered arm that split is read against
`goldOverlap.total`, which is the gold the **role policy** admitted — not the gold the dataset
annotated. The two differ on every multi-session question of the arm this was measured on:
`goldOverlap.totalAll` is present on **121 of 121** `MR` records, and it is twice `total` on 52 of
them, because `evidenceRoles: user` declares the assistant half of the conversation ineligible.

So the tool's headline ("105 full at 83.8%") reads as a property of the dataset when it is a
property of one setting. It was read that way, once, by the agent that wrote this file — the number
was quoted as "17 of 21 failures had all the evidence" before anyone noticed the denominator had
already been halved by a policy. That is the same class of defect as §13.11.2 (a field whose name
was read as a population): the instrument was right and the sentence built on it was wrong, and the
only defence is a tool that prints the split rather than leaving it to a reader who has to know.

## Why the absence case is a test of its own

`totalAll` is attached only when the policy excluded something (`accountOf` in `bench-memory-arm.ts`
spreads it in on `eligibleCount !== goldCount`). A record without it is a record where the annotation
and the policy agree, **or** one that predates the field. Printing `0` for the second would state an
agreement the artifact never claimed — the rule `goldOverlap.pool` follows for the same reason, and
the one this file's second case pins.

## Why the subprocess rather than the functions

The reading is what a consumer sees, and the consumer is a pipe. §201.6 in the tracking report is the
cost of forgetting that: a tool whose `--json` output is truncated mid-string by a full pipe buffer
passes every assertion about its return value and fails the only reader it has. Every case here goes
through the tool's own `main`, and the last one parses a payload large enough to matter.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'evidence-completeness.py'


def _record(
    identifier: str,
    capability: str,
    *,
    carried: int,
    total: int,
    correct: bool,
    pool: int | None = None,
    total_all: int | None = None,
) -> dict:
    """One per-question record, shaped as the arm writes it."""
    overlap: dict = {'carried': carried, 'total': total}
    if pool is not None:
        overlap['pool'] = pool
    if total_all is not None:
        overlap['totalAll'] = total_all
    return {
        'questionId': identifier,
        'capability': capability,
        'correct': correct,
        'goldOverlap': overlap,
    }


def _run(records: list[dict], *extra: str) -> subprocess.CompletedProcess[str]:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / 'report.json'
        path.write_text(json.dumps({'questions': records}))
        return subprocess.run(
            [sys.executable, str(TOOL), str(path), *extra],
            capture_output=True,
            text=True,
            check=False,
        )


class EligibilitySplitTest(unittest.TestCase):
    """The denominator the split was measured against is printed, not implied."""

    def test_the_excluded_turns_are_named_as_the_other_role_of_the_same_sessions(self) -> None:
        # Two multi-session records: the dataset named 24 and 8 gold turns, the role policy kept
        # 12 and 6. The footer has to print the sum of each side, not one record's numbers --
        # and it has to say what the difference IS. "The policy declared part of the annotation
        # ineligible" reads as "gold sessions were dropped"; `goldTurnsOf` builds the annotation
        # from the answer sessions' turns, so the excluded ones belong to sessions that were
        # admitted, and a reader who took the old sentence as a retrieval target would be aiming
        # a mechanism at evidence the annotation never asked for.
        records = [
            _record('a', 'MR', carried=12, total=12, correct=True, total_all=24),
            _record('b', 'MR', carried=6, total=6, correct=False, total_all=8),
        ]
        completed = _run(records)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn('belongs to an answer session', completed.stdout)
        self.assertIn('no gold session is lost', completed.stdout)
        self.assertIn('MR 14', completed.stdout)
        # 14 outside the denominator, 18 inside it: both printed, so neither can be quoted alone.
        self.assertIn('14', completed.stdout)
        self.assertIn('18', completed.stdout)

    def test_the_doubling_is_counted_apart_from_the_records_that_are_not(self) -> None:
        # The reading rests on a ratio, so the ratio is counted rather than assumed. One record
        # here is exactly double (24 = 2 x 12), one is short of it (8 against 6), and one is
        # above it (12 against 4, a session with three turns). The footer says one of three --
        # and the third record is why `==` and `>=` are different claims: a rule that counted
        # every ratio of two or more as "the other role of the same sessions" would describe
        # the 12-against-4 record with a sentence that only holds for the doubled one.
        records = [
            _record('a', 'MR', carried=12, total=12, correct=True, total_all=24),
            _record('b', 'MR', carried=6, total=6, correct=False, total_all=8),
            _record('c', 'MR', carried=4, total=4, correct=True, total_all=12),
        ]
        completed = _run(records)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn('1 of 3', completed.stdout)
        self.assertIn('2 is not', completed.stdout)

    def test_excluded_gold_is_reported_per_capability(self) -> None:
        records = [
            _record('a', 'MR', carried=6, total=6, correct=True, total_all=12),
            _record('b', 'TR', carried=6, total=6, correct=True),
        ]
        completed = _run(records, '--json')
        self.assertEqual(completed.returncode, 0, completed.stderr)
        summary = json.loads(completed.stdout)
        self.assertEqual(summary['eligibility']['records'], 1)
        self.assertEqual(summary['eligibility']['excluded'], 6)
        # `eligible` is the gold *inside* the denominator -- `total`, not `totalAll`.
        self.assertEqual(summary['eligibility']['eligible'], 6)
        by_capability = summary['eligibility']['byCapability']
        self.assertEqual(by_capability['MR']['excluded'], 6)
        self.assertEqual(by_capability['MR']['eligible'], 6)
        self.assertNotIn('TR', by_capability)

    def test_absent_total_all_is_absent_not_zero(self) -> None:
        # No `totalAll` anywhere: the policy excluded nothing *that the artifact says*.
        records = [_record('a', 'MR', carried=6, total=6, correct=True)]
        completed = _run(records, '--json')
        self.assertEqual(completed.returncode, 0, completed.stderr)
        summary = json.loads(completed.stdout)
        self.assertEqual(summary['eligibility']['records'], 0)
        self.assertIsNone(summary['eligibility']['excluded'])
        self.assertIsNone(summary['eligibility']['eligible'])
        rendered = _run(records)
        self.assertNotIn('ineligible', rendered.stdout)

    def test_full_is_measured_against_the_eligible_gold(self) -> None:
        # `carried == total` with `totalAll` twice as large is still `full`, because the excluded
        # turns were never candidates. Reading `totalAll` as the denominator would call this
        # `partial` and invent a window repair that cannot exist.
        records = [_record('a', 'MR', carried=12, total=12, correct=True, total_all=24)]
        completed = _run(records, '--json')
        summary = json.loads(completed.stdout)
        self.assertEqual(summary['capabilities']['MR']['full']['n'], 1)
        self.assertEqual(summary['capabilities']['MR']['partial']['n'], 0)

    def test_a_payload_larger_than_a_pipe_buffer_parses(self) -> None:
        # §201.6: the reading a consumer gets is the one on stdout, and it must be whole.
        records = [
            _record(f'q{index}', 'MR', carried=4, total=4, correct=index % 2 == 0, total_all=8)
            for index in range(400)
        ]
        completed = _run(records, '--json')
        self.assertEqual(completed.returncode, 0, completed.stderr)
        summary = json.loads(completed.stdout)
        self.assertEqual(summary['capabilities']['MR']['total'], 400)
        self.assertEqual(summary['eligibility']['records'], 400)


if __name__ == '__main__':
    unittest.main()
