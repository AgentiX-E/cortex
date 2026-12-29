"""The DSN read-back suite and the helpers that compute it.

`tools/dsn-suite.py` decodes sixteen constructed data-source descriptors and ten probes with the
built `cortex-io` registry, compares every descriptor's form, sections, parameters, failures and
refusals against an independent Python reader, checks the chunk contract, audits that no
credential placeholder escapes into the reading and checks the detection matrix. The helper tests
run everywhere; the live reading is skipped by name when the built package is unavailable, while
the committed reading in `cortex-docs/evidence/dsn.json` is always asserted.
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
SCRIPT = REPO / 'tools' / 'dsn-suite.py'
FIXTURES = REPO / 'tools' / 'fixtures' / 'dsn'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'dsn.json'

TOTALS = {
    'fixtures': 26,
    'valid': 16,
    'probes': 10,
    'sha256Matches': 26,
    'decodedFiles': 13,
    'sections': 3,
    'parameters': 53,
    'secrets': 5,
    'refusals': 12,
    'oracleChecks': 16,
    'oracleEqual': 16,
    'oracleMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'secretLeaks': 0,
    'secretAuditedFiles': 16,
    'contentDetected': 12,
    'fileNameWinner': 16,
    'winnerMismatches': 0,
    'hintDetected': 16,
    'nonDsnClaims': 0,
    'nonDsnProbeCount': 110,
}

TOKENS = {
    'documents': 16,
    'uriFiles': 7,
    'stringFiles': 4,
    'iniFiles': 2,
    'failedFiles': 3,
    'parameters': 53,
    'sections': 3,
    'secrets': 5,
    'failures': 12,
    'categories': 5,
}


def _load():
    spec = importlib.util.spec_from_file_location('tool_dsn_suite', SCRIPT)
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
    assert len(files) == 26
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
    assert len(manifest['valid']) == 16
    assert len(manifest['probes']) == 10
    roles = [entry['role'] for entry in files]
    assert roles.count('constructed') == 16
    assert roles.count('probe') == 10
    assert manifest['upstream']['suite'] is None
    assert 'no single official conformance test suite' in manifest['upstream']['note']
    assert len(manifest['references']) == 3
    disclosure = (FIXTURES / 'LICENSE.txt').read_text(encoding='utf-8')
    assert 'Microsoft Learn' in disclosure
    assert 'MIT license' in disclosure
    assert 's3cret' in disclosure


def test_oracle_projects_parameters_sections_failures_and_secrets() -> None:
    module = _load()
    read = module.read_dsn('postgresql://user:secret@db.example.com:5432/analytics?sslmode=require')
    assert read['status'] == 'document'
    assert read['form'] == 'uri'
    assert read['failures'] == []
    keys = [parameter['key'] for parameter in read['parameters']]
    assert keys == ['scheme', 'user', 'password', 'host', 'port', 'database', 'sslmode']
    password = read['parameters'][2]
    assert password == {
        'ordinal': 3,
        'form': 'uri',
        'key': 'password',
        'category': 'credential',
        'secret': True,
        'span': (17, 18),
    }
    assert 'value' not in password
    assert all(
        'value' not in parameter
        for parameter in module.read_json(read)['parameters']
        if parameter['secret']
    )

    ini = module.read_dsn('[ODBC Data Sources]\nAlias=x\n[Alias]\nDriver={PG}\nPwd=hidden\n')
    assert ini['form'] == 'ini'
    assert [section['name'] for section in ini['sections']] == ['ODBC Data Sources', 'Alias']
    assert ini['parameters'][2] == {
        'ordinal': 3,
        'form': 'ini',
        'key': 'Pwd',
        'category': 'credential',
        'secret': True,
        'section': 'Alias',
        'span': (48, 51),
    }

    failing = module.read_dsn('Server=x;oops;Pwd="{open\n')
    assert failing['failures'] == [
        'connection string segment has no "="',
        'unclosed quote in value',
    ]

    assert module.read_dsn('   ') == {'status': 'empty'}
    assert module.read_dsn('just words') == {
        'status': 'failure',
        'failure': 'not a data source descriptor',
    }
    assert module.read_dsn('postgresql://') == {
        'status': 'failure',
        'failure': 'URI has neither a host nor a database path',
    }
    assert module.read_dsn('http://example.com/') == {
        'status': 'failure',
        'failure': 'unsupported URI scheme "http"',
    }


def test_key_categories_and_secret_pattern_cover_the_documented_sets() -> None:
    module = _load()
    for key, category in [
        ('Driver', 'driver'),
        ('scheme', 'driver'),
        ('Server', 'location'),
        ('Port', 'location'),
        ('Database', 'database'),
        ('Uid', 'credential'),
        ('Pwd', 'credential'),
        ('AccountKey', 'credential'),
        ('application_name', 'option'),
    ]:
        assert module.category_of(key) == category, key
    for key in ['password', 'passwd', 'pwd', 'secret', 'token', 'api_key', 'access key']:
        assert module.is_secret_key(key) is True, key
    for key in ['user', 'host', 'port', 'database', 'sslmode']:
        assert module.is_secret_key(key) is False, key


def test_looks_like_dsn_requires_a_descriptor_shape() -> None:
    module = _load()
    assert module.looks_like_dsn('postgresql://host/db') is True
    assert module.looks_like_dsn('Server=db;Database=warehouse;') is True
    assert module.looks_like_dsn('[ODBC Data Sources]\nAlias=x\n') is True
    assert module.looks_like_dsn('[settings]\ncolor=blue\n') is False
    assert module.looks_like_dsn('color=blue') is False
    assert module.looks_like_dsn('https://example.com/') is False
    assert module.looks_like_dsn('SELECT * FROM t WHERE x = 1;') is False
    assert module.looks_like_dsn('---\nnote: password = not a descriptor\n') is False
    assert module.looks_like_dsn(f"{'password'}{'a' * 60}=x") is False
    assert module.looks_like_dsn_key('') is False
    assert module.looks_like_dsn_key('   ') is False
    assert module.looks_like_dsn_key('Server') is True
    assert module.looks_like_dsn_key('password' + 'a' * 60) is False


def test_chunk_violations_counts_each_contract_breach() -> None:
    module = _load()
    text = '[Alias]\nPwd=hidden\n'
    good = [
        {
            'id': 'section-1',
            'kind': 'block',
            'span': {'start': 0, 'end': 7},
            'text': text[0:7],
            'labels': {'dsnElement': 'section', 'dsnSection': 'Alias'},
        },
        {
            'id': 'param-1',
            'kind': 'symbol',
            'span': {'start': 8, 'end': 11},
            'text': text[8:11],
            'labels': {
                'dsnElement': 'parameter',
                'dsnForm': 'ini',
                'dsnKey': 'Pwd',
                'dsnCategory': 'credential',
                'dsnSecret': 'present',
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
            'id': 'section-1',
            'kind': 'symbol',
            'span': {'start': 0, 'end': 4},
            'text': 'zzzz',
            'labels': {'dsnElement': 'section', 'dsnSection': ' '},
        },
        {
            'id': 'param-1',
            'kind': 'symbol',
            'span': {'start': 3, 'end': 1},
            'text': 'x',
            'labels': {
                'dsnElement': 'parameter',
                'dsnForm': 'ini',
                'dsnKey': 'Pwd',
                'dsnCategory': 'credential',
                'dsnSecret': 'present',
                'dsnValue': 'leaked',
            },
        },
        {
            'id': 'param-1',
            'kind': 'block',
            'span': {'start': 2, 'end': 99},
            'text': 'x',
            'labels': {
                'dsnElement': 'parameter',
                'dsnForm': 'odbc',
                'dsnKey': 'Key',
                'dsnCategory': 'option',
            },
        },
        {
            'id': 'x',
            'kind': 'symbol',
            'span': {'start': 1, 'end': 2},
            'text': 'x',
            'labels': {'dsnElement': 'other'},
        },
    ]
    assert module.chunk_violations(text, bad) == {
        'span': 4,
        'ids': 1,
        'order': 2,
        'labels': 4,
    }


def test_secret_violations_flags_any_placeholder() -> None:
    module = _load()
    assert module.secret_violations({'chunk': {'text': 'Safe'}}) == 0
    assert module.secret_violations({'label': {'x': 'topsecret'}}) == 1
    assert module.secret_violations({'a': 's3cret', 'b': 'onlypass'}) == 2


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
    del missing['totals']['secretLeaks']
    assert module.passed(missing) is False


def test_render_prints_each_line_and_the_verdict() -> None:
    module = _load()
    text = module.render(_reading())
    assert text.startswith('fixtures 26 (valid 16, probes 10): sha256 matches 26/26')
    assert 'decoded files 13, sections 3, parameters 53, secrets 5, refusals 12' in text
    assert 'oracle equal 16/16, span violations 0, id 0, order 0, labels 0, secret leaks 0' in text
    assert (
        'detection: content 12, file-name winner 16 (mismatches 0), hinted 16, non-dsn '
        'claims 0 of 110'
    ) in text
    assert (
        'tokens: documents 16 (uri 7, string 4, ini 2, failed 3), categories 5, failures 12'
    ) in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(_reading())
    broken['totals']['secretLeaks'] = 1
    assert module.render(broken).endswith('verdict: fail')


def test_non_dsn_samples_exclude_the_dsn_family() -> None:
    module = _load()
    samples = module.non_dsn_samples()
    assert len(samples) == 100
    assert all(0 < len(text) <= 60000 for _, text in samples)
    prefixes = {name.split('/', 1)[0] for name, _ in samples}
    assert 'dsn' not in prefixes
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
    assert len(records) == 26
    valid_records = [record for record in records if record['role'] != 'probe']
    assert len(valid_records) == 16
    assert [record['path'] for record in valid_records if not record['oracleEqual']] == []
    assert all(
        record['violations'] == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
        for record in records
    )
    assert all(record['secretLeaks'] == 0 for record in valid_records)
    assert all(record['fileNameWinner'] == 'dsn' for record in valid_records)
    probes = [record for record in records if record['role'] == 'probe']
    assert len(probes) == 10
    assert all(not record['contentDetected'] for record in probes)
    assert sum(record['refusals'] for record in valid_records) == 12
    postgres = next(
        record for record in records if record['path'] == 'constructed/uri-postgres.dsn'
    )
    assert postgres['parameters'] == 8
    assert postgres['secrets'] == 1
    assert next(
        record for record in records if record['path'] == 'constructed/ini-odbc.dsn'
    )['sections'] == 2
    assert next(
        record for record in records if record['path'] == 'constructed/failure-scheme.dsn'
    )['status'] == 'failure'
    assert len(reading['nonDsnSample']) == 100
    assert reading['failureDetails'] == []
    assert len(reading['knownLimits']) == 8


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['totals'] == TOTALS
    assert evidence['tokens'] == TOKENS
    assert len(evidence['records']) == 26
    assert len(evidence['nonDsnSample']) == 100
    assert len(evidence['knownLimits']) == 8
