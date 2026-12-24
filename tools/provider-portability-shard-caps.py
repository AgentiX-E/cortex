#!/usr/bin/env python3
"""Split a dispatch ceiling into per-shard in-process spend caps.

## Why the ceiling is split at all

`provider-portability.yml` runs one job per shard, and each job is its own process with its own
in-process `SpendCap` (see `packages/cortex-eval/src/spend-guard.ts`). A cap that every shard read
as the whole ceiling would be an eight-fold ceiling: each shard could spend the full amount before
any of them refused a call. The budget input therefore has to reach the shards as an allocation,
and this tool is the only place that arithmetic lives.

## Why the split is not equal

Run `51354405144` is the measured shape of this exact dispatch: eight shards, 500 questions, four
repetitions, `zhipu:glm-4.6`. Its per-shard bills ranged from 18.01 CNY (shard 2) to 29.06 CNY
(shard 1) -- a 1.61x spread, because the reasoning output per question depends on the capability
mix the position split happens to put in each shard. An equal split of a 220 ceiling gives every
shard 27.50, which refuses shards 1 and 5-7 the moment the next pass bills the same as the last
one. The shares are therefore the measured bills, scaled to the ceiling, and they are pinned in
`tools/provider-portability-shard-shares.json` with the run they came from.

## What it prints

A GitHub Actions matrix body: one entry per shard carrying `shard`, `shards` and `cap` (CNY, two
decimals as a string so a matrix value never renders in scientific notation). The sum of the caps
never exceeds the ceiling: the rounding remainder is taken off the largest cap rather than left as
a ceiling nobody rounded.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

SHARES_FILE = Path(__file__).resolve().parent / 'provider-portability-shard-shares.json'


def load_shares(path: Path = SHARES_FILE) -> dict:
    document = json.loads(path.read_text(encoding='utf-8'))
    shares = document['shares']
    if not isinstance(shares, list) or len(shares) == 0:
        raise SystemExit(f'{path}: shares must be a non-empty list')
    if any(not isinstance(share, (int, float)) or share <= 0 for share in shares):
        raise SystemExit(f'{path}: every share must be a positive number')
    if abs(sum(shares) - 1.0) > 1e-6:
        raise SystemExit(f'{path}: shares sum to {sum(shares)!r}, not 1')
    return document


def shard_caps(shards: int, budget_cny: float, shares: list[float]) -> list[float]:
    if shards <= 0:
        raise SystemExit(f'shards must be a positive whole number, got {shards}')
    if len(shares) != shards:
        raise SystemExit(
            f'the allocation is measured at {len(shares)} shards; this dispatch asks for {shards}. '
            'A different shard count changes which questions share a shard, so its shares are a '
            'different measurement rather than this table read at another length'
        )
    if not math.isfinite(budget_cny) or budget_cny <= 0:
        raise SystemExit(f'budget must be a positive finite number, got {budget_cny!r}')
    # Cents as integers: a sum of two-decimal floats is what makes a ceiling 220.00000000000003.
    budget_cents = round(budget_cny * 100)
    cents = [round(budget_cents * share) for share in shares]
    excess = sum(cents) - budget_cents
    if excess > 0:
        largest = max(range(len(cents)), key=lambda i: cents[i])
        cents[largest] -= excess
    return [value / 100 for value in cents]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split('\n', 1)[0])
    parser.add_argument('--shards', type=int, required=True)
    parser.add_argument('--budget', type=float, required=True)
    parser.add_argument('--shares-file', type=Path, default=SHARES_FILE)
    args = parser.parse_args()
    shares = load_shares(args.shares_file)['shares']
    caps = shard_caps(args.shards, args.budget, shares)
    matrix = {
        'include': [
            {'shard': index, 'shards': args.shards, 'cap': f'{cap:.2f}'}
            for index, cap in enumerate(caps)
        ]
    }
    print('matrix=' + json.dumps(matrix, separators=(',', ':')))


if __name__ == '__main__':
    main()
