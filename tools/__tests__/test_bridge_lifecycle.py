#!/usr/bin/env python3
"""The adapter's child process decides whether the harness ever finishes.

## The defect

`CortexProvider` spawns the bridge once and talks to it over pipes. A pipe is a handle, and a handle keeps
the event loop alive: after the harness wrote its report and printed its score, the process stayed up
because the child's stdio was still open. On a runner that is a job which consumes its entire timeout after
producing a complete result -- no report read-back, no artifact upload, no log anyone can open. Measured
locally: `{"docs":1,"hits":1}` printed, then the process was still alive at forty seconds and had to be
killed.

That is the second of two ways an hour disappeared without a score. The first was the ingest contract: the
adapter compared the store's total session count with the size of one batch, so the second session of every
question threw. Either one alone produces a run with no number; together they produce four rounds of
"it is slow".

## What the cases pin

| case | the failure it prevents |
| --- | --- |
| the process exits on its own after a search | a harness that finishes its work and then waits for a timeout |
| the exit code is zero and the answer was correct | a fix that exits by throwing, or by exiting before the last answer is written |
| a second provider instance in one process also exits | a module-level `process.once('exit')` that only covers the first instance |

The driver is the harness's own shape, not a mock: the real adapter, the real bridge, the real store build.
`node --experimental-strip-types` is what lets a `.mts` file import the adapter without a build step; the
adapter's only runtime imports are `node:` builtins, so nothing else has to resolve.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
ADAPTER = ROOT / 'tools/memorybench-adapter/cortex-provider.ts'
BRIDGE = ROOT / 'tools/competitor-adapter/bridge.mjs'
MEMORY = ROOT / 'packages/cortex-memory/dist/index.js'


def node_version() -> tuple[int, int, int]:
    out = subprocess.run(['node', '--version'], capture_output=True, text=True, check=False)
    assert out.returncode == 0, 'node is not on PATH'
    parts = out.stdout.strip().lstrip('v').split('.')
    return int(parts[0]), int(parts[1]), int(parts[2])


def require_node() -> None:
    if not MEMORY.is_file():
        pytest.skip('cortex-memory is not built; run `pnpm build`')
    major, minor, _ = node_version()
    if (major, minor) < (22, 6):
        pytest.skip('type stripping needs node >= 22.6')


def driver(tmp_path: Path, body: str) -> Path:
    path = tmp_path / 'driver.mts'
    path.write_text(
        "import CortexProvider from "
        f"'{ADAPTER}';\n"
        'const provider = new CortexProvider();\n'
        "await provider.initialize({ apiKey: '' });\n"
        f'{body}\n',
        encoding='utf-8',
    )
    return path


def run_driver(path: Path, *, seconds: int = 40) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ['node', '--experimental-strip-types', str(path)],
        capture_output=True,
        text=True,
        check=False,
        timeout=seconds,
        # The inherited environment, not a minimal one: `node_version()` reads whichever `node` is first on
        # PATH, and a fixed PATH here made this file's own probe disagree with its own driver -- the driver
        # resolved a node old enough to reject `--experimental-strip-types` while the version check passed.
        env={
            **os.environ,
            'CORTEX_BRIDGE': str(BRIDGE),
            'CORTEX_ADAPTER_MEMORY': str(MEMORY),
        },
    )


def test_the_process_exits_after_a_search(tmp_path: Path) -> None:
    """The measurement that named this defect: the driver prints its answer and is then still running.

    `subprocess.run` raises `TimeoutExpired` when the child outlives the budget, and that is the assertion:
    a driver that has finished its work must reach exit on its own, because the harness has nothing left to
    call and no way to say so.
    """
    require_node()
    path = driver(
        tmp_path,
        "await provider.ingest([{ sessionId: 's1', messages: [{ role: 'user', content: 'hello world' }] }], "
        "{ containerTag: 't' });\n"
        "const hits = await provider.search('hello', { containerTag: 't', limit: 1 });\n"
        'console.log(JSON.stringify({ hits: (hits as unknown[]).length }));',
    )
    try:
        result = run_driver(path, seconds=40)
    except subprocess.TimeoutExpired:
        pytest.fail(
            'the adapter held the event loop open after answering: the harness would reach its report and '
            'then wait for a job timeout, which is a run with no artifact and no log'
        )
    assert result.returncode == 0, result.stderr[-800:]
    assert json.loads(result.stdout.strip().splitlines()[-1]) == {'hits': 1}


def test_two_providers_in_one_process_both_release_it(tmp_path: Path) -> None:
    """The registration is not the fix; the release is.

    A `process.once('exit')` that kills a single module-level child covers the first instance and leaks the
    second. Two instances, in sequence, is how the harness's `compare` command uses a provider list.
    """
    require_node()
    path = tmp_path / 'two.mts'
    path.write_text(
        f"import CortexProvider from '{ADAPTER}';\n"
        'for (const tag of ["a", "b"]) {\n'
        '  const provider = new CortexProvider();\n'
        "  await provider.initialize({ apiKey: '' });\n"
        "  await provider.ingest([{ sessionId: 's1', messages: [{ role: 'user', content: 'hello world' }] }], "
        '{ containerTag: tag });\n'
        "  const hits = await provider.search('hello', { containerTag: tag, limit: 1 });\n"
        '  console.log(JSON.stringify({ tag, hits: (hits as unknown[]).length }));\n'
        '}\n',
        encoding='utf-8',
    )
    try:
        result = run_driver(path, seconds=40)
    except subprocess.TimeoutExpired:
        pytest.fail('a second provider instance kept the process alive after both had answered')
    assert result.returncode == 0, result.stderr[-800:]
    lines = [json.loads(line) for line in result.stdout.strip().splitlines()]
    assert lines == [{'tag': 'a', 'hits': 1}, {'tag': 'b', 'hits': 1}]


if __name__ == '__main__':
    sys.exit(pytest.main([__file__]))
