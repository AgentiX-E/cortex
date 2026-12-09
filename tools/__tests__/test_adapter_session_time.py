#!/usr/bin/env python3
"""A session's date is on the session, and the adapter was reading only the messages.

## The defect

LoCoMo's `UnifiedSession` carries its date in `metadata.date` -- `session_1_date_time` parsed to ISO by the
benchmark -- and its `UnifiedMessage` has no `timestamp` field at all:

```ts
const unifiedMessages: UnifiedMessage[] = messages.map((m) => ({
  role: m.speaker === speakerA ? "user" : "assistant",
  content: ...,
  speaker: m.speaker,
}))
```

The adapter built `at` from `session.messages.find((m) => m.timestamp !== undefined)`, found nothing on every
LoCoMo session, and fell back to epoch 0. Every session in every conversation then claimed to predate every
question. The first LoCoMo reading recorded the consequence in the reader's own words:

> Since the memory timestamp (at) is 0 and represents the conversation date, ...

and `byQuestionType` printed `temporal: 0/2`. LongMemEval did not show it because its messages do carry
timestamps, which is why a 93.05% arm and a 33.33% arm came from the same adapter.

The fallback itself is right -- epoch 0 keeps an unknown session before every `asOf` rather than inventing a
date -- but it is the *last* resort, not the first field looked at.

## What these cases pin

The store filters by `asOf` (`session.at <= asOf`), so the test does not read `at` and assert a number: it asks
a question whose answer depends on the date being right, and checks what comes back.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
ADAPTER = ROOT / 'tools/memorybench-adapter/cortex-provider.ts'
BRIDGE = ROOT / 'tools/competitor-adapter/bridge.mjs'
MEMORY = ROOT / 'packages/cortex-memory/dist/index.js'


def require_node() -> None:
    if not MEMORY.is_file():
        pytest.skip('cortex-memory is not built; run `pnpm build`')
    out = subprocess.run(['node', '--version'], capture_output=True, text=True, check=False)
    assert out.returncode == 0, 'node is not on PATH'
    major, minor, _ = (int(part) for part in out.stdout.strip().lstrip('v').split('.')[:3])
    if (major, minor) < (22, 6):
        pytest.skip('type stripping needs node >= 22.6')


def run(body: str, tmp_path: Path) -> dict:
    path = tmp_path / 'time.mts'
    path.write_text(
        f"import CortexProvider from '{ADAPTER}';\n"
        'const provider = new CortexProvider();\n'
        "await provider.initialize({ apiKey: '' });\n"
        f'{body}\n',
        encoding='utf-8',
    )
    result = subprocess.run(
        ['node', '--experimental-strip-types', str(path)],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
        env={**os.environ, 'CORTEX_BRIDGE': str(BRIDGE), 'CORTEX_ADAPTER_MEMORY': str(MEMORY)},
    )
    assert result.returncode == 0, result.stderr[-800:]
    return json.loads(result.stdout.strip().splitlines()[-1])


def test_a_session_date_in_metadata_is_used_as_its_time(tmp_path: Path) -> None:
    """Two sessions, two dates, one `asOf` between them. The store must answer with the earlier one.

    With both sessions at epoch 0 the filter admits both, and a temporal question is answered from the wrong
    half of the conversation -- which is what `temporal: 0/2` was.
    """
    require_node()
    out = run(
        "await provider.ingest([{ sessionId: 's1', messages: [{ role: 'user', content: 'we spoke about pottery' }],"
        " metadata: { date: '2023-05-08T13:56:00.000Z' } }], { containerTag: 't' });\n"
        "await provider.ingest([{ sessionId: 's2', messages: [{ role: 'user', content: 'we spoke about pottery again' }],"
        " metadata: { date: '2023-06-01T10:00:00.000Z' } }], { containerTag: 't' });\n"
        "const early = await provider.search('pottery', { containerTag: 't', limit: 5,"
        " asOf: Date.parse('2023-05-15T00:00:00Z') });\n"
        "const all = await provider.search('pottery', { containerTag: 't', limit: 5 });\n"
        'console.log(JSON.stringify({ early: (early as unknown[]).length, all: (all as unknown[]).length }));',
        tmp_path,
    )
    assert out['all'] == 2, 'the unfiltered search lost a session, so the fixture is wrong before the date is'
    assert out['early'] == 1, (
        f"the store returned {out['early']} session(s) before the asOf date; a session with no time is "
        'indistinguishable from one dated 1970, and both are admitted'
    )


def test_a_message_timestamp_still_wins_when_the_session_has_no_date(tmp_path: Path) -> None:
    """The field the adapter already read is not removed, only demoted.

    LongMemEval's harness puts the timestamp on the message, and that arm measured 93.05% -- a fix that read
    only `metadata.date` would break the corpus that was already working.
    """
    require_node()
    out = run(
        "await provider.ingest([{ sessionId: 's1', messages: [{ role: 'user', content: 'alpha pottery',"
        " timestamp: '2023-05-08T13:56:00.000Z' }] }], { containerTag: 't' });\n"
        "await provider.ingest([{ sessionId: 's2', messages: [{ role: 'user', content: 'beta pottery',"
        " timestamp: '2023-06-01T10:00:00.000Z' }] }], { containerTag: 't' });\n"
        "const early = await provider.search('pottery', { containerTag: 't', limit: 5,"
        " asOf: Date.parse('2023-05-15T00:00:00Z') });\n"
        'console.log(JSON.stringify({ early: (early as unknown[]).length }));',
        tmp_path,
    )
    assert out['early'] == 1, 'a message-level timestamp is no longer read, so the LongMemEval arm regressed'


def test_no_date_anywhere_still_falls_back_to_the_epoch(tmp_path: Path) -> None:
    """The honest fallback stays: an unknown session is kept before every `asOf`, not after.

    Dropping it would be worse than dating it wrong -- the corpus would lose history that the question is
    about, and the loss would be invisible in a score.
    """
    require_node()
    out = run(
        "await provider.ingest([{ sessionId: 's1', messages: [{ role: 'user', content: 'undated pottery' }] }],"
        " { containerTag: 't' });\n"
        "const early = await provider.search('pottery', { containerTag: 't', limit: 5, asOf: 0 });\n"
        'console.log(JSON.stringify({ early: (early as unknown[]).length }));',
        tmp_path,
    )
    assert out['early'] == 1, 'an undated session was excluded by an `asOf` of zero'
