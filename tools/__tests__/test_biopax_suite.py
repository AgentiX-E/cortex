"""The BioPAX read-back suite and the helpers that compute it.

`tools/biopax-suite.py` decodes the official BioPAX validator corpus plus constructed Turtle cases
and probes with the built `cortex-io` registry, compares every fixture's chunk labels against an
independent rdflib projection, checks the chunk contract and the detection matrix. The helper tests
run everywhere; the live reading is skipped by name when the built package is unavailable, while
the committed reading in `cortex-docs/evidence/biopax.json` is always asserted.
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
SCRIPT = REPO / 'tools' / 'biopax-suite.py'
FIXTURES = REPO / 'tools' / 'fixtures' / 'biopax'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'biopax.json'

TOTALS = {
    'fixtures': 36,
    'valid': 28,
    'probes': 8,
    'sha256Matches': 36,
    'decodedFiles': 28,
    'entities': 1387,
    'refusals': 0,
    'oracleChecks': 28,
    'oracleEqual': 28,
    'oracleMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'contentDetected': 28,
    'fileNameWinner': 28,
    'winnerMismatches': 0,
    'hintDetected': 28,
    'nonBiopaxClaims': 0,
    'nonBiopaxProbeCount': 108,
}

TOKENS = {
    'entities': 1387,
    'validatorEntities': 1379,
    'turtleEntities': 8,
    'level2Files': 3,
    'level2Entities': 1190,
    'level3Entities': 197,
    'classAssignments': 1387,
    'propertyLabels': 3154,
    'largestFileEntities': 1133,
}


def _load():
    spec = importlib.util.spec_from_file_location('tool_biopax_suite', SCRIPT)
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
    assert len(files) == 36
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
    assert len(manifest['valid']) == 28
    assert len(manifest['probes']) == 8
    roles = [entry['role'] for entry in files]
    assert roles.count('validator') == 26
    assert roles.count('turtle') == 2
    assert roles.count('probe') == 8
    assert manifest['validator']['license'] == 'MIT'
    assert len(manifest['validator']['commit']) == 40
    assert manifest['validator']['uniqueOwlFiles'] == 26
    assert manifest['validator']['expectedRefusalCount'] == 0
    assert (FIXTURES / 'LICENSE.txt').read_text(encoding='utf-8').startswith('MIT License')
    assert 'BioPAX/validator' in manifest['source']


def test_oracle_upgrades_level2_and_keeps_language() -> None:
    module = _load()
    text = (
        '@prefix bp: <http://www.biopax.org/release/biopax-level2.owl#> .\n'
        '@prefix ex: <https://example.org/#> .\n'
        'ex:p a bp:pathway ;\n'
        '  bp:NAME "P"@en ;\n'
        '  bp:DIRECTION "PHYSIOL-LEFT-TO-RIGHT" ;\n'
        '  bp:PATHWAY-COMPONENTS ex:r .\n'
        'ex:r a bp:biochemicalReaction .\n'
        'ex:ignored a <https://example.org/Other> .\n'
    )
    labels = module.oracle_labels(text, 'turtle')
    assert labels['https://example.org/#p'] == {
        'biopaxElement': 'entity',
        'biopaxClass': 'Pathway',
        'biopaxIri': 'https://example.org/#p',
        'biopaxLevel': '2',
        'catalysisDirection': 'LEFT-TO-RIGHT',
        'pathwayComponent': 'https://example.org/#r',
        'standardName': 'P@en',
    }
    assert labels['https://example.org/#r']['biopaxClass'] == 'BiochemicalReaction'
    assert 'https://example.org/#ignored' not in labels


def test_chunk_violations_counts_each_contract_breach() -> None:
    module = _load()
    text = '<bp:Protein a b>'
    good = [
        {
            'id': 'entity-1',
            'span': {'start': 0, 'end': 12},
            'text': text[0:12],
            'labels': {
                'biopaxElement': 'entity',
                'biopaxClass': 'Protein',
                'biopaxIri': 'urn:p',
                'biopaxLevel': '3',
            },
        }
    ]
    assert module.chunk_violations(text, good) == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
    bad = [
        {
            'id': 'entity-1',
            'span': {'start': 0, 'end': 4},
            'text': 'zzzz',
            'labels': {'biopaxElement': 'entity'},
        },
        {
            'id': 'entity-1',
            'span': {'start': 3, 'end': 1},
            'text': 'x',
            'labels': {
                'biopaxElement': 'entity',
                'biopaxClass': 'Protein',
                'biopaxIri': 'urn:p',
                'biopaxLevel': '3',
                'bad': 1,
            },
        },
        {
            'id': 'entity-3',
            'span': {'start': 0, 'end': 99},
            'text': 'cd',
            'labels': None,
        },
    ]
    assert module.chunk_violations(text, bad) == {'span': 3, 'ids': 1, 'order': 1, 'labels': 3}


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
    assert text.startswith('fixtures 36 (valid 28, probes 8): sha256 matches 36/36')
    assert 'decoded files 28, entities 1387, refusals 0' in text
    assert 'oracle equal 28/28, span violations 0, id 0, order 0, labels 0' in text
    assert (
        'detection: content 28, file-name winner 28 (mismatches 0), hinted 28, non-biopax '
        'claims 0 of 108'
    ) in text
    assert (
        'tokens: validator/turtle entities 1379/8, level2 files 3, level2/3 entities 1190/197, '
        'class assignments 1387, property labels 3154, largest file 1133'
    ) in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(_reading())
    broken['totals']['oracleEqual'] = 27
    assert module.render(broken).endswith('verdict: fail')


def test_non_biopax_samples_are_spread_over_fixture_families() -> None:
    module = _load()
    samples = module.non_biopax_samples()
    assert len(samples) == 100
    assert all(0 < len(text) <= 60000 for _, text in samples)
    prefixes = {name.split('/', 1)[0] for name, _ in samples}
    assert prefixes <= {
        'clif',
        'derived',
        'dsn',
        'obographs',
        'okf',
        'r2rml',
        'rif',
        'ruleml',
        'shacl-core',
        'shacl-sparql',
        'shacl12-core',
        'shacl12-inference-rules',
        'shacl12-node-expr',
        'skos',
        'swrl',
        'wikitext',
        'xtm',
    }


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_matches_the_committed_claims(reading: dict) -> None:
    assert reading['totals'] == TOTALS
    assert reading['tokens'] == TOKENS
    records = reading['records']
    assert len(records) == 36
    valid_records = [record for record in records if record['role'] != 'probe']
    assert len(valid_records) == 28
    assert [record['path'] for record in valid_records if not record['oracleEqual']] == []
    assert all(
        record['violations'] == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
        for record in records
    )
    assert all(record['refusals'] == 0 for record in valid_records)
    assert all(record['contentDetected'] for record in valid_records)
    assert all(record['fileNameWinner'] == 'biopax' for record in valid_records)
    probes = [record for record in records if record['role'] == 'probe']
    assert len(probes) == 8
    assert all(not record['contentDetected'] for record in probes)
    assert len(reading['nonBiopaxSample']) == 100
    assert reading['failureDetails'] == []
    assert len(reading['knownLimits']) == 7
    assert 'no conformance test suite' in reading['knownLimits'][0]
    mtor = next(record for record in records if record['path'].endswith('mTor_signaling.owl'))
    assert mtor['chunks'] == 1133


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['totals'] == TOTALS
    assert evidence['tokens'] == TOKENS
    assert len(evidence['records']) == 36
    assert len(evidence['nonBiopaxSample']) == 100
    assert len(evidence['knownLimits']) == 7
