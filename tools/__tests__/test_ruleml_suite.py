"""The RuleML read-back suite and the helpers that compute it.

`tools/ruleml-suite.py` decodes eight official Deliberation RuleML examples plus two constructed
documents and four probes with the built `cortex-io` registry, compares every fixture's blocks,
formula records and named refusals against an independent ElementTree projection, checks the
chunk contract and the detection matrix. The helper tests run everywhere; the live reading is
skipped by name when the built package is unavailable, while the committed reading in
`cortex-docs/evidence/ruleml.json` is always asserted.
"""

from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'ruleml-suite.py'
FIXTURES = REPO / 'tools' / 'fixtures' / 'ruleml'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'ruleml.json'

TOTALS = {
    'fixtures': 14,
    'valid': 10,
    'probes': 4,
    'sha256Matches': 14,
    'decodedFiles': 10,
    'blocks': 14,
    'formulas': 41,
    'refusals': 7,
    'oracleChecks': 10,
    'oracleEqual': 10,
    'oracleMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'contentDetected': 10,
    'fileNameWinner': 10,
    'winnerMismatches': 0,
    'hintDetected': 10,
    'nonRulemlClaims': 0,
    'nonRulemlProbeCount': 104,
}

TOKENS = {
    'documents': 10,
    'officialFiles': 8,
    'constructedFiles': 2,
    'officialChunks': 33,
    'constructedChunks': 22,
    'blocks': 14,
    'formulas': 41,
    'variables': 46,
    'refusals': 7,
    'formulaKinds': 10,
}


def _load():
    spec = importlib.util.spec_from_file_location('tool_ruleml_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def _reading() -> dict[str, object]:
    return {'totals': dict(TOTALS), 'tokens': dict(TOKENS)}


def test_fixture_manifest_matches_files() -> None:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    files = manifest['files']
    assert len(files) == 14
    listed = {entry['path']: entry for entry in files}
    on_disk = sorted(
        path.relative_to(FIXTURES).as_posix()
        for path in FIXTURES.rglob('*')
        if path.is_file() and path.name not in ('manifest.json', 'LICENSE.txt')
    )
    assert sorted(listed) == on_disk
    for rel, entry in listed.items():
        data = (FIXTURES / rel).read_bytes()
        assert entry['bytes'] == len(data), rel
        assert entry['sha256'] == hashlib.sha256(data).hexdigest(), rel
    assert len(manifest['valid']) == 10
    assert len(manifest['probes']) == 4
    roles = [entry['role'] for entry in files]
    assert roles.count('official') == 8
    assert roles.count('constructed') == 2
    assert roles.count('probe') == 4
    assert manifest['upstream']['branch'] == '1.03'
    assert len(manifest['upstream']['commit']) == 40
    assert manifest['upstream']['officialFiles'] == 8
    assert 'RSL1.0' in manifest['upstream']['license']
    assert 'RuleML/deliberation-ruleml' in manifest['source']
    disclosure = (FIXTURES / 'LICENSE.txt').read_text(encoding='utf-8')
    assert 'RuleML Specification License, Version 1.0 (RSL1.0)' in disclosure
    assert manifest['upstream']['commit'] in disclosure


def test_oracle_projects_blocks_formulas_variables_and_refusals() -> None:
    module = _load()
    text = (
        '<r:RuleML xmlns:r="http://ruleml.org/spec" xmlns:xs="http://www.w3.org/2001/XMLSchema" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        '<r:Assert mapClosure="universal">'
        '<r:Implies node="this:#r1">'
        '<r:if><r:Atom><r:Rel>p</r:Rel><r:Var type="xs:string">x</r:Var>'
        '<r:Data xsi:type="xs:integer">3</r:Data></r:Atom></r:if>'
        '<r:then><r:Atom><r:op><r:Rel iri="urn:q"/></r:op><r:Var>x</r:Var></r:Atom></r:then>'
        '</r:Implies>'
        '<r:Forall><r:declare><r:Var>y</r:Var></r:declare>'
        '<r:Atom><r:Rel>r</r:Rel><r:Var>y</r:Var></r:Atom></r:Forall>'
        '</r:Assert>'
        '<r:Query><r:Atom><r:Rel>p</r:Rel><r:Var>x</r:Var></r:Atom></r:Query>'
        '<r:Assert><r:Implies><r:if><r:Atom/></r:if></r:Implies></r:Assert>'
        '</r:RuleML>'
    )
    projection = module.oracle_document(text)
    assert projection['blocks'] == [
        {'element': 'performative', 'performative': 'assert', 'mapClosure': 'universal'},
        {'element': 'performative', 'performative': 'query'},
        {'element': 'performative', 'performative': 'assert'},
    ]
    assert projection['formulas'][0] == {
        'ordinal': 1,
        'performative': 'assert',
        'formula': {
            'k': 'implies',
            'if': {
                'k': 'atom',
                'rel': 'p',
                'a': [
                    {'t': 'v', 'n': 'x', 'ty': 'xs:string'},
                    {'t': 'd', 'v': '3', 'd': 'xs:integer'},
                ],
            },
            'then': {
                'k': 'atom',
                'rel': '',
                'iri': 'urn:q',
                'a': [{'t': 'v', 'n': 'x'}],
            },
        },
        'variables': ['x'],
        'mapClosure': 'universal',
        'name': 'this:#r1',
    }
    assert projection['formulas'][1]['formula']['k'] == 'forall'
    assert projection['formulas'][1]['variables'] == ['y']
    assert projection['formulas'][2]['performative'] == 'query'
    assert projection['failures'] == ['<Implies> needs both <if> and <then>']


def test_chunk_violations_counts_each_contract_breach() -> None:
    module = _load()
    text = '<r:RuleML xmlns:r="http://ruleml.org/spec"><r:Assert/></r:RuleML>'
    good = [
        {
            'id': 'performative-1',
            'kind': 'block',
            'span': {'start': 2, 'end': 8},
            'text': text[2:8],
            'labels': {'rulemlElement': 'performative', 'rulemlPerformative': 'assert'},
        },
        {
            'id': 'formula-1',
            'kind': 'symbol',
            'span': {'start': 10, 'end': 14},
            'text': text[10:14],
            'labels': {
                'rulemlElement': 'formula',
                'rulemlIndex': '1',
                'rulemlKind': 'atom',
                'rulemlPerformative': 'assert',
                'rulemlFormula': '{"k":"atom","rel":"p","a":[]}',
            },
        },
    ]
    assert module.chunk_violations(text, good) == {
        'span': 0,
        'ids': 0,
        'order': 0,
        'labels': 0,
    }
    bad = [
        {
            'id': 'act-1',
            'kind': 'block',
            'span': {'start': 0, 'end': 4},
            'text': 'zzzz',
            'labels': {'rulemlElement': 'performative', 'rulemlPerformative': 'assert'},
        },
        {
            'id': 'formula-1',
            'kind': 'symbol',
            'span': {'start': 3, 'end': 1},
            'text': 'x',
            'labels': {
                'rulemlElement': 'formula',
                'rulemlIndex': '1',
                'rulemlKind': 'atom',
                'rulemlPerformative': 'assert',
                'rulemlFormula': '{',
            },
        },
        {
            'id': 'formula-1',
            'kind': 'symbol',
            'span': {'start': 2, 'end': 99},
            'text': 'x',
            'labels': None,
        },
    ]
    assert module.chunk_violations(text, bad) == {
        'span': 3,
        'ids': 2,
        'order': 1,
        'labels': 2,
    }


def test_passed_requires_every_claim() -> None:
    module = _load()
    assert module.passed(_reading()) is True
    for key, value in TOTALS.items():
        reading = _reading()
        reading['totals'][key] = int(value) + 1
        assert module.passed(reading) is False, key
    for key, value in TOKENS.items():
        reading = _reading()
        reading['tokens'][key] = int(value) + 1
        assert module.passed(reading) is False, key
    missing = _reading()
    del missing['totals']['oracleEqual']
    assert module.passed(missing) is False


def test_render_prints_each_line_and_the_verdict() -> None:
    module = _load()
    text = module.render(_reading())
    assert text.startswith('fixtures 14 (valid 10, probes 4): sha256 matches 14/14')
    assert 'decoded files 10, blocks 14, formulas 41, refusals 7' in text
    assert 'oracle equal 10/10, span violations 0, id 0, order 0, labels 0' in text
    assert (
        'detection: content 10, file-name winner 10 (mismatches 0), hinted 10, non-ruleml '
        'claims 0 of 104'
    ) in text
    assert (
        'tokens: official/constructed files 8/2, chunks 33/22, variables 46, formula kinds 10'
    ) in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(_reading())
    broken['totals']['oracleEqual'] = 9
    assert module.render(broken).endswith('verdict: fail')


def test_non_ruleml_samples_exclude_the_ruleml_family() -> None:
    module = _load()
    samples = module.non_ruleml_samples()
    assert len(samples) == 100
    assert all(0 < len(text) <= 60000 for _, text in samples)
    prefixes = {name.split('/', 1)[0] for name, _ in samples}
    assert 'ruleml' not in prefixes
    assert prefixes


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_matches_the_committed_claims(reading: dict) -> None:
    assert reading['totals'] == TOTALS
    assert reading['tokens'] == TOKENS
    records = reading['records']
    assert len(records) == 14
    valid_records = [record for record in records if record['role'] != 'probe']
    assert len(valid_records) == 10
    assert [record['path'] for record in valid_records if not record['oracleEqual']] == []
    assert all(
        record['violations'] == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
        for record in records
    )
    assert all(record['contentDetected'] for record in valid_records)
    assert all(record['fileNameWinner'] == 'ruleml' for record in valid_records)
    assert sum(record['refusals'] for record in valid_records) == 7
    assert sum(1 for record in valid_records if record['refusals'] == 0) == 7
    probes = [record for record in records if record['role'] == 'probe']
    assert len(probes) == 4
    assert all(not record['contentDetected'] for record in probes)
    partial = next(
        record for record in records if record['path'] == 'constructed/partial.ruleml'
    )
    assert partial['blocks'] == 1
    assert partial['formulas'] == 2
    assert partial['refusals'] == 5
    assert next(
        record for record in records if record['path'] == 'official/datalog.ruleml'
    )['formulas'] == 0
    assert next(
        record for record in records if record['path'] == 'constructed/canonical.ruleml'
    )['formulas'] == 14
    assert len(reading['nonRulemlSample']) == 100
    assert reading['failureDetails'] == []
    assert len(reading['knownLimits']) == 7
    assert 'no standalone LICENSE' in reading['knownLimits'][1]


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['totals'] == TOTALS
    assert evidence['tokens'] == TOKENS
    assert len(evidence['records']) == 14
    assert len(evidence['nonRulemlSample']) == 100
    assert len(evidence['knownLimits']) == 7
