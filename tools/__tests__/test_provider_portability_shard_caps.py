#!/usr/bin/env python3
"""Splitting a dispatch ceiling into per-shard caps by the measured bill shares.

The property that matters is arithmetic: the caps printed into the matrix must never sum to more
than the ceiling, and a shard whose questions cost more (shard 1 billed 29.06 CNY in run
51354405144 against shard 2's 18.01) must receive more of the ceiling rather than share it equally.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOOL = ROOT / 'tools' / 'provider-portability-shard-caps.py'
SHARES = ROOT / 'tools' / 'provider-portability-shard-shares.json'


def load_tool():
    spec = importlib.util.spec_from_file_location('shard_caps', TOOL)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TestShardCaps(unittest.TestCase):
    def setUp(self) -> None:
        self.tool = load_tool()
        self.document = json.loads(SHARES.read_text(encoding='utf-8'))
        self.shares = self.document['shares']

    def test_the_shares_are_eight_and_sum_to_one(self) -> None:
        self.assertEqual(self.document['shards'], 8)
        self.assertEqual(len(self.shares), 8)
        self.assertAlmostEqual(sum(self.shares), 1.0, places=6)
        self.assertEqual(self.document['sourceRun'], 51354405144)
        self.assertEqual(len(self.document['billsCny']), 8)
        self.assertAlmostEqual(sum(self.document['billsCny']), self.document['totalCny'], places=4)

    def test_the_caps_never_sum_above_the_ceiling(self) -> None:
        for budget in (220, 188.07, 100, 33.33, 1):
            caps = self.tool.shard_caps(8, budget, self.shares)
            self.assertEqual(len(caps), 8)
            self.assertLessEqual(
                sum(round(cap * 100) for cap in caps), round(budget * 100), f'budget {budget}'
            )

    def test_a_shard_that_billed_more_receives_more(self) -> None:
        caps = self.tool.shard_caps(8, 220, self.shares)
        # Shard 1 billed 29.06 CNY and shard 2 billed 18.01 in the pass the shares came from.
        self.assertGreater(caps[1], caps[2])
        # 34.00 before the one-cent rounding remainder is taken off the largest cap.
        self.assertAlmostEqual(caps[1], 33.99, places=2)
        self.assertAlmostEqual(caps[2], 21.06, places=2)

    def test_every_shard_would_have_covered_its_own_measured_bill(self) -> None:
        caps = self.tool.shard_caps(8, 220, self.shares)
        bills = self.document['billsCny']
        for index, (cap, bill) in enumerate(zip(caps, bills)):
            self.assertGreater(cap, bill, f'shard {index} cap {cap} does not cover its bill {bill}')

    def test_the_ceiling_is_spent_almost_whole(self) -> None:
        caps = self.tool.shard_caps(8, 220, self.shares)
        self.assertEqual(sum(round(cap * 100) for cap in caps), 22000)

    def test_a_different_shard_count_is_refused_by_name(self) -> None:
        with self.assertRaises(SystemExit) as context:
            self.tool.shard_caps(4, 220, self.shares)
        self.assertIn('measured at 8 shards', str(context.exception))

    def test_a_non_positive_budget_is_refused(self) -> None:
        for budget in (0, -5):
            with self.assertRaises(SystemExit) as context:
                self.tool.shard_caps(8, budget, self.shares)
            self.assertIn('positive finite', str(context.exception))

    def test_the_cli_prints_a_github_matrix_body(self) -> None:
        result = subprocess.run(
            [sys.executable, str(TOOL), '--shards', '8', '--budget', '220'],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertTrue(result.stdout.startswith('matrix='))
        matrix = json.loads(result.stdout.split('=', 1)[1])
        self.assertEqual(len(matrix['include']), 8)
        self.assertEqual(matrix['include'][0]['shard'], 0)
        self.assertEqual(matrix['include'][0]['shards'], 8)
        self.assertRegex(matrix['include'][0]['cap'], r'^\d+\.\d{2}$')
        self.assertLessEqual(
            sum(round(float(row['cap']) * 100) for row in matrix['include']), 22000
        )

    def test_a_malformed_shares_file_is_refused(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            broken = Path(directory) / 'shares.json'
            broken.write_text(json.dumps({'shares': [0.5, 0.4]}), encoding='utf-8')
            with self.assertRaises(SystemExit) as context:
                self.tool.load_shares(broken)
            self.assertIn('not 1', str(context.exception))
            broken.write_text(json.dumps({'shares': []}), encoding='utf-8')
            with self.assertRaises(SystemExit) as context:
                self.tool.load_shares(broken)
            self.assertIn('non-empty', str(context.exception))


if __name__ == '__main__':
    unittest.main()
