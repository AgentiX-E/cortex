#!/usr/bin/env python3
"""The adapter is compiled by the harness it plugs into, and the job cannot skip that.

`E4` puts this repository's store inside Supermemory's MemoryBench. Three things about that are only
checkable by reading the workflow, because they are properties of the job rather than of any file it runs:

| check | the failure it prevents |
| --- | --- |
| the harness is cloned at a **commit** | `main` makes a green job mean "their interface matched on the day it ran", and the adapter's conformance becomes unfalsifiable a week later |
| the adapter lands at `src/providers/cortex/index.ts` beside the bridge | their loader resolves `-p cortex` through a directory, so an adapter copied anywhere else is a file nothing imports |
| `tsc --noEmit` runs before the smoke | the smoke proves the store is reachable, not that the adapter satisfies their interface; with the order reversed, a type error ships behind a green tick |
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/benchmark-memorybench.yml'
ADAPTER = ROOT / 'tools/memorybench-adapter/cortex-provider.ts'
BRIDGE = ROOT / 'tools/competitor-adapter/bridge.mjs'


def read(path: Path) -> str:
    return path.read_text(encoding='utf-8')


def test_the_harness_is_pinned_to_a_commit() -> None:
    text = read(WORKFLOW)
    sha = re.search(r'MEMORYBENCH_SHA:\s*([0-9a-f]{40})', text)
    assert sha is not None, 'the harness is not pinned to a commit; a branch makes the check unfalsifiable'
    assert 'git checkout' in text and '$MEMORYBENCH_SHA' in text, (
        'the pinned commit is declared but never checked out'
    )
    assert 'git checkout --quiet main' not in text, 'the job checks out the branch instead of the commit'


def test_the_adapter_is_installed_where_their_loader_looks() -> None:
    text = read(WORKFLOW)
    assert 'cortex-provider.ts' in text and 'src/providers/cortex/index.ts' in text, (
        'the adapter is not copied to the path their registry resolves'
    )
    assert 'src/providers/cortex/cortex_bridge.mjs' in text and 'competitor-adapter/bridge.mjs' in text, (
        'the bridge is not installed beside the adapter, so the adapter would spawn nothing'
    )
    assert ADAPTER.is_file(), 'the adapter the workflow copies does not exist'
    assert BRIDGE.is_file(), 'the bridge the workflow copies does not exist'


def test_the_types_are_checked_before_the_store_is_reached() -> None:
    text = read(WORKFLOW)
    types = text.index('bunx tsc --noEmit')
    smoke = text.index('bun run smoke-cortex.ts')
    assert types < smoke, (
        'the smoke runs before the type-check, so a green job says the store is reachable and says nothing '
        'about whether the adapter is a `Provider`'
    )
    assert 'exit "$code"' in text, 'the type-check runs but its exit code does not fail the job'


def test_the_adapter_declares_the_five_methods_the_interface_requires() -> None:
    text = read(ADAPTER)
    for method in ('initialize', 'ingest', 'awaitIndexing', 'search', 'clear'):
        assert re.search(rf'async {method}\(', text), f'the adapter does not implement `{method}`'
    assert "name = 'cortex'" in text, 'the adapter does not name itself, so their registry cannot report it'
