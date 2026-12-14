#!/usr/bin/env python3
"""The lexical analysis can be selected by a dispatch, and every link of that chain is checked.

## Why this file exists

The offline instrument priced `lexicalAnalysis: english` at +21 gold turns and -3 zero-recall
questions; the product's `SearchIndex` implements it and `bench-memory-arm.ts` has read
`CORTEX_MEMORY_LEXICAL_ANALYSIS` with `none`/`english` as its grammar. The dispatch chain was the gap:
the workflow never forwarded the variable, the dispatcher neither wrote nor declared it, and the
registration gate had no seat for the condition -- so the treatment was priced on a path that no
accuracy dispatch could reach.

This file holds every link of that chain, in the same shape as `test_lexical_weighting_wiring.py`:

| check | the failure it prevents |
| --- | --- |
| the workflow forwards the variable | the arm reads it, the workflow never sets it, every dispatch is the registered arm |
| the fallback is the literal `none` | an unset variable and an empty one become the same bytes, so "nobody chose" and "the default was chosen" cannot be told apart |
| the dispatcher writes it on every dispatch | a stale `english` stems the next control run, and its artifact would be accurate about the wrong run |
| the dispatcher declares the departure | the registration gate compares `memoryArmConfig.lexicalAnalysis`; an undeclared `english` run is refused after its money is spent |
| the declaration is conditional | declaring `none` on a control run is the "names a field this run did not move" case |
| the gate holds the condition at the shipped value | a gate holding a wrong constant refuses every registered run |
| the two vocabularies agree | the arm accepts `english`, the dispatcher accepts something else, and the dispatch is refused before it starts |
"""

from __future__ import annotations

import importlib.util
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/benchmark-cortex-memory.yml'
DISPATCH = ROOT / 'tools/dispatch-cortex-memory-ab.py'
READOUT = ROOT / 'tools/readout-arm-run.py'
ARM = ROOT / 'packages/cortex-eval/src/bench-memory-arm.ts'

VARIABLE = 'CORTEX_MEMORY_LEXICAL_ANALYSIS'


def read(path: Path) -> str:
    return path.read_text(encoding='utf-8')


def load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_workflow_forwards_the_variable_with_a_literal_fallback() -> None:
    forward = f"{VARIABLE}: ${{{{ vars.{VARIABLE} || 'none' }}}}"
    assert forward in read(WORKFLOW), (
        f'{WORKFLOW.name} does not forward {VARIABLE} as `{forward}`: the reader honoured the variable '
        'and nothing could set it, so the `english` candidate was unreachable from an accuracy dispatch.'
    )


def test_the_workflow_did_not_spend_a_dispatch_input_on_it() -> None:
    workflow = read(WORKFLOW)
    block = re.search(r'\non:\n(.*?)\n\w', workflow, re.S)
    assert block is not None, 'the workflow has no `on:` block'
    inputs = re.findall(r'^      (\w+):$', block.group(1), re.M)
    assert 0 < len(inputs) < 25, (
        f'{WORKFLOW.name} declares {len(inputs)} dispatch inputs; GitHub refuses more than 25 and this '
        'repository keeps one in hand. A new condition travels as a repository variable instead.'
    )
    assert 'lexical_analyzer' not in inputs and 'lexical_analysis' not in inputs, (
        'the analysis was added as a dispatch input as well as a repository variable: two sources for '
        'one field, and the artifact cannot say which one won.'
    )


def test_the_dispatcher_writes_the_variable_before_it_dispatches() -> None:
    dispatch = read(DISPATCH)
    write = 'write_variable(LEXICAL_ANALYSIS_VARIABLE, lexical_analysis)'
    assert write in dispatch, f'{DISPATCH.name} never writes {VARIABLE}.'
    assert dispatch.index(write) < dispatch.index(
        'dispatch_workflow(inputs, ref="master")'
    ), 'the variable is written after the dispatch, so it describes the next run rather than this one'


def test_the_dispatcher_refuses_an_analysis_the_arm_cannot_administer() -> None:
    module = load(DISPATCH, 'dispatch_cortex_memory_ab')
    for bad in ('porter', 'ENGLISH', 'stem', 'on', 'true', '0', ' '):
        if bad == ' ':
            assert module.lexical_analysis_switch({VARIABLE: bad}) == 'none'
            continue
        with pytest.raises(SystemExit):
            module.lexical_analysis_switch({VARIABLE: bad})
    assert module.lexical_analysis_switch({}) == 'none'
    assert module.lexical_analysis_switch({VARIABLE: ' english '}) == 'english'
    assert module.lexical_analysis_switch({VARIABLE: 'none'}) == 'none'


def test_the_departure_is_declared_only_when_the_analysis_moves() -> None:
    block = re.search(r'declared = sorted\(\s*\{.*?\n    \)\n', read(DISPATCH), re.S)
    assert block is not None, 'the dispatcher has no `declared = sorted({...})` block'
    entry = re.search(
        r'\*\(\(["\']lexicalAnalysis["\'],\) if lexical_analysis != ["\']none["\'] else \(\)\)',
        block.group(0),
    )
    assert entry is not None, (
        'the departure declaration does not name `lexicalAnalysis` under the `!= none` condition, so an '
        '`english` dispatch is filed as a measurement of the configuration the project ships'
    )


def test_the_gate_holds_the_condition_at_the_value_the_shipped_arm_writes() -> None:
    module = load(DISPATCH, 'dispatch_cortex_memory_ab')
    gate = load(READOUT, 'readout_arm_run')
    shipped = module.lexical_analysis_switch({})
    assert 'lexicalAnalysis' in gate.REGISTERED_CONDITIONS, (
        'the registration gate has no seat for `lexicalAnalysis`, so a declared `english` run is refused '
        'after the money is spent -- the `S14` failure in the other direction'
    )
    path, registered = gate.REGISTERED_CONDITIONS['lexicalAnalysis']
    assert path == 'lexicalAnalysis', (
        f'the condition is compared at {path!r}: a path that is not its own name compares a different '
        'field and reports agreement it never read'
    )
    assert registered == shipped, (
        f'the gate holds {registered!r} and the shipped arm writes {shipped!r}, so every run that leaves '
        'the analysis alone departs from the registration'
    )


def test_the_arms_vocabulary_is_the_dispatchers_vocabulary() -> None:
    module = load(DISPATCH, 'dispatch_cortex_memory_ab')
    arm = read(ARM)
    grammar = re.search(r'const LEXICAL_ANALYSES: readonly string\[\] = \[(.*?)\];', arm, re.S)
    assert grammar is not None, 'the arm has no `LEXICAL_ANALYSES` grammar'
    arm_names = sorted(re.findall(r"'(\w+)'", grammar.group(1)))
    assert arm_names == sorted(module.LEXICAL_ANALYSES), (
        f'the arm accepts {arm_names} and the dispatcher accepts {sorted(module.LEXICAL_ANALYSES)}.'
    )
    default = re.search(r"const DEFAULT_LEXICAL_ANALYSIS = '(\w+)'", arm)
    assert default is not None and default.group(1) == module.lexical_analysis_switch({}), (
        'the arm default and the dispatcher default disagree, so an unset variable means two things '
        'depending on which side of the dispatch is asked'
    )
