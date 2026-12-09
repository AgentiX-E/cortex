#!/usr/bin/env python3
"""The bridge answers one ingest per call, and the store's total is not that answer.

## The defect this file was written for

MemoryBench's ingest phase calls `provider.ingest([oneSession])` once per session -- a session at a time,
across four concurrent callers. The adapter compared `report.sessions` with the size of the batch it had
just sent. `report.sessions` is, by this repository's own contract, **what the store holds now**: one per
distinct id, never one per call. So the first call agreed by accident and every call after it was short:

```
error: the bridge ingested 2 of 1 session(s)
```

That is not a hypothesis. It is the first line of a local LoCoMo ingest, at the second session, and it is
why three dispatches produced no score: the ingest phase failed before any question could be answered.
The cost was read as slowness for two rounds because the failure was only visible in a log that a cancelled
run never published.

## What the contract has to say

Two numbers, because they answer two questions and the harness asks the second one:

| field | question | whose contract |
| --- | --- | --- |
| `sessions` | what does the store hold now | this repository's (`ProviderIngestReport`) |
| `accepted` | did **this** batch get taken | the caller's -- the harness returns ids, not counts |

They are equal only on a store that has never been written to. A test that cannot tell them apart is a test
that passes on the first batch and fails on the corpus.

The cases below drive the real bridge over its real protocol -- a child process, one JSON line in, one out.
No model is called, nothing is mocked, and the store is this repository's own build.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BRIDGE = ROOT / 'tools/competitor-adapter/bridge.mjs'
MEMORY = ROOT / 'packages/cortex-memory/dist/index.js'


def session(name: str, text: str = 'a turn') -> dict:
    return {
        'id': name,
        'at': 1_700_000_000_000,
        'turns': [{'role': 'user', 'content': text}],
    }


def exchange(requests: list[dict]) -> list[dict]:
    """One child, several requests, answers in order. The bridge answers one line per request."""
    payload = '\n'.join(json.dumps(request) for request in requests) + '\n'
    result = subprocess.run(
        ['node', str(BRIDGE)],
        input=payload,
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
        env={
            'PATH': '/usr/local/bin:/usr/bin:/bin',
            'CORTEX_ADAPTER_MEMORY': str(MEMORY),
        },
    )
    assert result.returncode == 0, f'the bridge exited {result.returncode}: {result.stderr[-800:]}'
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    assert len(lines) == len(requests), f'{len(lines)} answer(s) for {len(requests)} request(s)'
    return [json.loads(line) for line in lines]


def test_two_single_session_ingests_both_report_one_accepted() -> None:
    """The exact sequence the harness produces, and the exact place the adapter used to fail.

    The second answer is the one that matters: `sessions` is `2` there, because the store holds two, and
    `accepted` is `1`, because the call carried one. A contract that returned only the first number made
    the adapter refuse a batch that had been stored perfectly.
    """
    answers = exchange(
        [
            {'op': 'manifest'},
            {'op': 'ingest', 'sessions': [session('s1')]},
            {'op': 'ingest', 'sessions': [session('s2')]},
        ]
    )
    manifest, first, second = answers
    assert manifest['ok'] is True
    assert first['accepted'] == 1, f"first batch: accepted={first.get('accepted')!r}, sessions={first.get('sessions')!r}"
    assert second['accepted'] == 1, (
        'the second batch reports '
        f"accepted={second.get('accepted')!r}; the count is the store's total ({second.get('sessions')!r}), "
        'which is what made every batch after the first look short'
    )
    assert second['sessions'] == 2, 'the store total is no longer reported, so a report cannot quote it'


def test_a_batch_is_judged_by_what_it_carried_not_by_the_store() -> None:
    """A four-session batch on a store that already holds two reports `4`, not `6`."""
    answers = exchange(
        [
            {'op': 'ingest', 'sessions': [session('a'), session('b')]},
            {'op': 'ingest', 'sessions': [session(f'c{i}') for i in range(4)]},
        ]
    )
    assert answers[0]['accepted'] == 2
    assert answers[1]['accepted'] == 4, (
        f"second batch accepted={answers[1].get('accepted')!r}; it carried 4 sessions"
    )
    assert answers[1]['sessions'] == 6


def test_an_empty_session_is_refused_by_name_rather_than_counted() -> None:
    """A session with no turns is the one input that cannot be evidence.

    The store refuses it and says so, and `accepted` has to reflect that: a batch of two with one empty
    session accepted **one**, and the caller is told which. Without this the number would be a ceiling
    rather than a count, and a corpus that lost a tenth of its history would score as a retrieval failure.
    """
    empty = {'id': 'empty', 'at': 0, 'turns': []}
    answers = exchange([{'op': 'ingest', 'sessions': [session('good'), empty]}])
    assert answers[0]['accepted'] == 1
    assert any('empty' in skipped for skipped in answers[0]['skipped'])


def test_the_adapter_reads_the_batch_field_and_not_the_store_total() -> None:
    """The adapter side of the same defect, read from the source rather than from a run.

    The integration cases above prove the bridge now reports both numbers. This one proves the adapter
    consults the batch number: an adapter that still compared `report.sessions` with `payload.length`
    would fail on the second session of every question for as long as the corpus is longer than one.
    """
    source = (ROOT / 'tools/memorybench-adapter/cortex-provider.ts').read_text(encoding='utf-8')
    assert 'accepted' in source, (
        'the adapter never reads `accepted`, so it is still comparing the store total with a batch size'
    )
    assert "report.sessions" not in source, (
        'the adapter still compares `report.sessions` -- the number the store holds -- against the batch'
    )
