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

import json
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


def test_the_build_builds_the_packages_the_store_imports() -> None:
    """`--filter <pkg> build` compiles one package against dependencies that were never built.

    This is not a hypothetical: the first dispatch of this job died at this step with 50-odd `TS2307:
    Cannot find module '@agentix-e/cortex-core'`, because `cortex-memory` resolves that import through
    the sibling's `dist/index.d.ts` and `--filter` does not build siblings. The root script is
    `pnpm -r build`, which is topologically ordered, and every other workflow in this repository calls
    it. So the check has two halves: the step must use the recursive build, and the recursive build
    must still be recursive -- otherwise "pnpm build" quietly means "one package" again.
    """
    text = read(WORKFLOW)
    start = text.index('- name: Build the store')
    step = text[start : text.index('\n\n', start)]
    assert re.search(r'^\s+pnpm build$', step, re.M), (
        'the step does not run the recursive build; a filtered build compiles one package against '
        'dependencies whose `dist` does not exist yet'
    )
    assert not re.search(r'--filter\s+\S+\s+build', step), (
        'the step builds a filtered target, which skips the workspace dependency the store imports'
    )
    scripts = json.loads(read(ROOT / 'package.json'))['scripts']
    assert re.search(r'(\s-r\b|turbo)', scripts['build']), (
        f"the root build script is {scripts['build']!r}, which may not build more than one package"
    )


def test_the_smoke_can_fail_on_a_store_that_answers_everything() -> None:
    """A smoke that only asks "did it return hits" is passed by a store that returns the whole corpus.

    The first dispatch of this job printed `smoke: "what is the capital of Portugal?" returned a hit containing
    Framework` and failed -- which was the smoke working and the wiring not: their `SearchOptions.threshold` was
    accepted by the adapter, forwarded in the request, and ignored by the bridge. Two things keep that from
    coming back: the miss is asserted under a floor, and the positives assert rank rather than membership.
    """
    text = read(ROOT / 'tools/memorybench-adapter/smoke.ts')
    assert re.search(r'threshold:\s*FLOOR', text), (
        'the smoke never sends a floor, so the miss can only be asserted by a store that abstains on its own'
    )
    assert re.search(r'results\[0\]', text), (
        'the positive checks read every hit rather than the first, so a store that ranks the wrong session first '
        'still passes'
    )
    assert 'fail(' in text[text.index('const miss') : text.index('const kept')], (
        'the miss is measured but not asserted'
    )
    # And the bridge has to be the thing that applies it, or the smoke would be testing a filter the adapter did.
    bridge = read(ROOT / 'tools/competitor-adapter/bridge.mjs')
    assert re.search(r"request\.threshold", bridge), 'the bridge drops the floor the adapter forwards'


def test_the_smoke_stops_the_bridge_it_started() -> None:
    """A child process holding the event loop means the smoke never exits, and a job that never exits is red.

    Measured locally: with the adapter and the bridge working, the driver printed every line and then stayed
    alive until it was timed out, because the spawned child keeps the parent's event loop open. Their `Provider`
    interface has no `close`, so the adapter grows one and the smoke calls it -- otherwise the first run that got
    past the assertions would have spent thirty minutes reaching the job's timeout.
    """
    adapter = read(ADAPTER)
    assert re.search(r'async close\(', adapter), (
        'the adapter cannot stop its child, so the process that used it cannot end'
    )
    smoke = read(ROOT / 'tools/memorybench-adapter/smoke.ts')
    assert re.search(r'await provider\.close\(\)', smoke), (
        'the smoke never closes the bridge, so `bun run smoke-cortex.ts` hangs after printing its verdict'
    )
    # The bridge has to answer the request, or `close` would wait for a reply that never comes.
    assert re.search(r"case 'shutdown'", read(ROOT / 'tools/competitor-adapter/bridge.mjs')), (
        'the bridge does not implement the shutdown op the close method sends'
    )


def test_the_adapter_declares_the_five_methods_the_interface_requires() -> None:
    text = read(ADAPTER)
    for method in ('initialize', 'ingest', 'awaitIndexing', 'search', 'clear'):
        assert re.search(rf'async {method}\(', text), f'the adapter does not implement `{method}`'
    assert "name = 'cortex'" in text, 'the adapter does not name itself, so their registry cannot report it'
