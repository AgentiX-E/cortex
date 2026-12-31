"""The io acceptance-coverage audit: committed reading invariants, live regeneration and the
failure modes of the format-basis check."""

from __future__ import annotations

import copy
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'io-spectrum-audit.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'io-spectrum.json'


def _load():
    spec = importlib.util.spec_from_file_location('tool_io_spectrum_audit', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def test_committed_reading_classifies_every_format() -> None:
    reading = json.loads(COMMITTED.read_text())
    totals = reading['totals']
    assert totals['inputs'] == 42
    assert totals['exports'] == 21
    assert totals['inputsExternal'] == 32
    assert totals['exportsExternal'] == 13
    assert len(totals['inputGaps']) == totals['inputs'] - totals['inputsExternal']
    assert len(totals['exportGaps']) == totals['exports'] - totals['exportsExternal']
    assert totals['inputGaps'] == [
        'csv',
        'eml',
        'html',
        'jsonl',
        'markdown',
        'obo',
        'owl-xml',
        'transcript',
        'tsv',
        'xml',
    ]
    assert totals['exportGaps'] == [
        'owl-functional',
        'owl-xml',
        'manchester',
        'skos',
        'shacl',
        'csv',
        'tsv',
        'obo-graphs-json',
    ]
    for section in ('inputs', 'exports'):
        assert len(reading[section]) == totals[section]
        for row in reading[section]:
            assert row['basis'], row['format']
            for entry in row['basis']:
                assert entry['kind'] in reading['kinds']
            kinds = {entry['kind'] for entry in row['basis']}
            assert row['external'] == (kinds != {'in-repo-tests'})


def test_live_regeneration_matches_committed() -> None:
    dist = REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js'
    if not dist.is_file():
        pytest.skip('built cortex-io dist unavailable')
    module = _load()
    evidence_dir = DOCS / 'evidence'
    reading = module.build_reading(evidence_dir if evidence_dir.is_dir() else None)
    assert module.render(reading) == COMMITTED.read_text()


def test_rows_refuse_missing_and_unknown_formats() -> None:
    module = _load()
    with pytest.raises(KeyError):
        module._rows(['turtle'], {})
    with pytest.raises(KeyError):
        module._rows([], {'turtle': (module._r(),)})
    with pytest.raises(KeyError):
        module._rows(['turtle'], {'turtle': (('made-up-kind', None, None),)})


def test_missing_sources_names_absent_files(tmp_path: Path) -> None:
    module = _load()
    (tmp_path / 'present.json').write_text('{}')
    reading = {
        'inputs': [
            {
                'format': 'x',
                'external': True,
                'basis': [
                    {'kind': 'third-party-corpus', 'evidence': 'present.json'},
                    {'kind': 'third-party-corpus', 'evidence': 'absent.json'},
                    {'kind': 'independent-interop', 'test': 'tools/__tests__/test_io_spectrum_audit.py'},
                    {'kind': 'independent-interop', 'test': 'tools/__tests__/test_not_there.py'},
                ],
            }
        ],
        'exports': [],
    }
    assert module.missing_sources(reading, tmp_path) == [
        'evidence/absent.json',
        'tools/__tests__/test_not_there.py',
    ]
    assert module.missing_sources(reading, None) == ['tools/__tests__/test_not_there.py']


def test_cli_check_accepts_committed_and_detects_drift(tmp_path: Path) -> None:
    dist = REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js'
    if not dist.is_file():
        pytest.skip('built cortex-io dist unavailable')
    evidence_dir = DOCS / 'evidence'
    args = [sys.executable, str(SCRIPT)]
    if evidence_dir.is_dir():
        args += ['--evidence-dir', str(evidence_dir)]
    ok = subprocess.run(args + ['--check', str(COMMITTED)], capture_output=True, text=True)
    assert ok.returncode == 0, ok.stderr
    assert ok.stdout.strip() == 'matches'
    drifted = copy.deepcopy(json.loads(COMMITTED.read_text()))
    drifted['totals']['inputsExternal'] = 0
    tmp = tmp_path / 'io-spectrum-drift.json'
    tmp.write_text(json.dumps(drifted))
    bad = subprocess.run(args + ['--check', str(tmp)], capture_output=True, text=True)
    assert bad.returncode == 1
    assert 'reading drift' in bad.stderr
