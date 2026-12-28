"""The XTM read-back suite and the helpers that compute it.

`tools/xtm-suite.py` decodes the CXTM XTM 2.0/2.1 corpus with the built `cortex-io` registry,
compares the chunk-label projection against an independent ElementTree oracle, checks the refusal
cases, the chunk contract and the detection matrix over every fixture plus non-XTM probes. The
helper tests run everywhere; the live reading is skipped by name when the built packages are
unavailable, while the committed reading in `cortex-docs/evidence/xtm.json` is always asserted.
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
SCRIPT = REPO / 'tools' / 'xtm-suite.py'
FIXTURES = REPO / 'tools' / 'fixtures' / 'xtm'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'xtm.json'

XTM = 'http://www.topicmaps.org/xtm/'
XSD = 'http://www.w3.org/2001/XMLSchema#'

TOTALS = {
    'fixtures': 176,
    'valid': 161,
    'invalid': 13,
    'probes': 2,
    'sha256Matches': 176,
    'decodedFiles': 161,
    'receivedTopics': 146,
    'receivedAssociations': 46,
    'refusals': 13,
    'oracleChecks': 161,
    'oracleEqual': 161,
    'oracleMismatches': 0,
    'refusalChecks': 13,
    'refusalMatches': 13,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'nameDetected': 149,
    'contentDetected': 161,
    'winnerXtm': 161,
    'winnerMismatches': 0,
    'nonXtmClaims': 0,
    'nonXtmProbeCount': 82,
}

TOKENS = {
    'topics': 146,
    'associations': 46,
    'names': 57,
    'variants': 24,
    'occurrences': 25,
    'roles': 74,
    'subjectIdentifiers': 36,
    'subjectLocators': 11,
    'itemIdentities': 32,
    'mergeMaps': 13,
}

EXPECTED_REFUSALS = {
    'xtm2/invalid/id-invalid.xtm': 'id "2topic" is not an XML ID',
    'xtm2/invalid/itemid-collision.xtm': (
        'item identifier "http://example.org/#crash" is shared by a topic map and a topic'
    ),
    'xtm2/invalid/no-version.xtm': 'topicMap needs a version attribute',
    'xtm2/invalid/reifier-collision.xtm': 'reifies more than one construct',
    'xtm2/invalid/reifier-elem-in-2.0.xtm': 'reifier element is an XTM 2.1 feature',
    'xtm2/invalid/role-duplicate-reified.xtm': 'reifies more than one construct',
    'xtm2/invalid/subjid-ref-in-2.0.xtm': 'subjectIdentifierRef is an XTM 2.1 feature',
    'xtm2/invalid/subjloc-ref-in-2.0.xtm': 'subjectLocatorRef is an XTM 2.1 feature',
    'xtm2/invalid/topic-no-id.xtm': 'topic needs an id attribute in XTM 2.0',
    'xtm2/invalid/topicref-no-fragment-id.xtm': 'needs a fragment identifier in XTM 2.0',
    'xtm2/invalid/variant-missing-scope-duplicate.xtm': (
        'variant scope must be a strict superset of its name scope'
    ),
    'xtm21/invalid/reifier-el-and-attr.xtm': (
        'a construct carries both a reifier attribute and a reifier element'
    ),
    'xtm21/invalid/topic-no-identity.xtm': 'topic has no identity',
}


def _load():
    spec = importlib.util.spec_from_file_location('tool_xtm_suite', SCRIPT)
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
    assert len(files) == 176
    listed = {entry['path']: entry for entry in files}
    on_disk = sorted(
        path.relative_to(FIXTURES).as_posix()
        for path in FIXTURES.rglob('*')
        if path.is_file() and path.name != 'manifest.json'
    )
    assert sorted(listed) == on_disk
    for rel, entry in listed.items():
        data = (FIXTURES / rel).read_bytes()
        assert entry['bytes'] == len(data), rel
        assert entry['sha256'] == hashlib.sha256(data).hexdigest(), rel
    assert len(manifest['valid']) == 161
    assert len(manifest['invalid']) == 13
    assert manifest['probes'] == ['probes/plain.txt', 'probes/xtm10.xml']
    assert isinstance(manifest['source'], str) and 'cxtm' in manifest['source']


def test_reference_helpers_and_oracle() -> None:
    module = _load()
    assert module.local('{http://www.topicmaps.org/xtm/}topicMap') == 'topicMap'
    assert module.local('topic') == 'topic'
    assert module.resolve('https://example.org/a/m.xtm', '#t') == 'https://example.org/a/m.xtm#t'
    assert module.resolve('https://example.org/a/m.xtm', 'urn:x') == 'urn:x'
    assert module.resolve('https://example.org/a/m.xtm', '../b') == 'https://example.org/b'

    topic_ref = module.ET.fromstring('<topicRef href="#t"/>')
    assert module.ref_of(topic_ref, 'https://example.org/m.xtm') == {
        'k': 'topic',
        'v': 'https://example.org/m.xtm#t',
    }
    assert module.ref_of(
        module.ET.fromstring('<subjectIdentifierRef href="urn:si"/>'), 'https://example.org/m.xtm'
    ) == {'k': 'si', 'v': 'urn:si'}
    assert module.ref_of(
        module.ET.fromstring('<subjectLocatorRef href="#sl"/>'), 'https://example.org/m.xtm'
    ) == {'k': 'sl', 'v': 'https://example.org/m.xtm#sl'}
    with pytest.raises(module.OracleReject, match='unsupported topic reference'):
        module.ref_of(module.ET.fromstring('<other href="#x"/>'), 'https://example.org/m.xtm')
    with pytest.raises(module.OracleReject, match='needs an href attribute'):
        module.ref_of(module.ET.fromstring('<topicRef/>'), 'https://example.org/m.xtm')

    container = module.ET.fromstring(
        '<scope><subjectLocatorRef href="#b"/><topicRef href="#a"/></scope>'
    )
    assert module.refs_in(container, 'https://example.org/m.xtm') == [
        {'k': 'sl', 'v': 'https://example.org/m.xtm#b'},
        {'k': 'topic', 'v': 'https://example.org/m.xtm#a'},
    ]

    data = module.ET.fromstring(
        f'<variant><resourceData datatype="{XSD}anyURI">rel/x</resourceData></variant>'
    )
    assert module.resource_of(data, 'https://example.org/m.xtm') == (
        'https://example.org/rel/x',
        f'{XSD}anyURI',
    )
    assert module.resource_of(
        module.ET.fromstring('<variant><resourceData>plain</resourceData></variant>'),
        'https://example.org/m.xtm',
    ) == ('plain', f'{XSD}string')
    assert module.resource_of(
        module.ET.fromstring('<variant><resourceRef href="urn:r"/></variant>'),
        'https://example.org/m.xtm',
    ) == ('urn:r', f'{XSD}anyURI')
    with pytest.raises(module.OracleReject, match='needs exactly one resource'):
        module.resource_of(module.ET.fromstring('<variant/>'), 'https://example.org/m.xtm')
    with pytest.raises(module.OracleReject, match='needs exactly one resource'):
        module.resource_of(
            module.ET.fromstring(
                '<variant><resourceData>x</resourceData><resourceRef href="urn:r"/></variant>'
            ),
            'https://example.org/m.xtm',
        )
    with pytest.raises(module.OracleReject, match='needs an href attribute'):
        module.resource_of(
            module.ET.fromstring('<variant><resourceRef/></variant>'), 'https://example.org/m.xtm'
        )

    text = f'''<topicMap xmlns="{XTM}" version="2.1">
      <itemIdentity href="urn:tm"/>
      <mergeMap href="urn:merge"/>
      <topic id="t">
        <itemIdentity href="urn:iid"/>
        <subjectIdentifier href="urn:si"/>
        <subjectLocator href="urn:sl"/>
        <instanceOf><topicRef href="#ty"/></instanceOf>
        <name>
          <type><topicRef href="#nt"/></type>
          <scope><topicRef href="#sc"/></scope>
          <value>N</value>
          <variant><scope><topicRef href="#v"/></scope><resourceData>d</resourceData></variant>
        </name>
        <occurrence><type><topicRef href="#ot"/></type><resourceData>x</resourceData></occurrence>
      </topic>
      <association>
        <type><topicRef href="#at"/></type>
        <scope><topicRef href="#as"/></scope>
        <role><type><topicRef href="#rt"/></type><topicRef href="#t"/></role>
      </association>
    </topicMap>'''
    projected = module.oracle_document(text, 'https://example.org/m.xtm')
    assert projected['version'] == '2.1'
    assert projected['itemIdentities'] == ['urn:tm']
    assert projected['mergeMaps'] == ['urn:merge']
    topic = projected['topics'][0]
    assert topic['ordinal'] == 1
    assert topic['id'] == 't'
    assert topic['itemIdentities'] == ['urn:iid']
    assert topic['subjectIdentifiers'] == ['urn:si']
    assert topic['subjectLocators'] == ['urn:sl']
    assert topic['types'] == [{'k': 'topic', 'v': 'https://example.org/m.xtm#ty'}]
    assert topic['names'][0]['value'] == 'N'
    assert topic['names'][0]['variants'][0]['datatype'] == f'{XSD}string'
    assert topic['occurrences'][0]['value'] == 'x'
    assert projected['associations'][0]['ordinal'] == 1
    assert projected['associations'][0]['roles'][0]['player'] == {
        'k': 'topic',
        'v': 'https://example.org/m.xtm#t',
    }

    wrong = module.oracle_document(
        f'<topic xmlns="{XTM}"/>', 'https://example.org/m.xtm'
    )
    assert wrong == {'failure': 'root element is <topic>, not <topicMap>'}


def test_document_from_chunks_and_violations() -> None:
    module = _load()
    chunks = [
        {
            'id': 'topicmap',
            'span': {'start': 0, 'end': 10},
            'text': '0123456789',
            'labels': {
                'xtmElement': 'topicMap',
                'xtmVersion': '2.1',
                'xtmItemIdentities': json.dumps(['urn:tm']),
                'xtmMergeMaps': json.dumps(['urn:merge']),
            },
        },
        {
            'id': 'topic-1',
            'span': {'start': 10, 'end': 12},
            'text': 'ab',
            'labels': {
                'xtmElement': 'topic',
                'xtmIndex': '1',
                'xtmId': 't',
                'xtmSubjectIdentifiers': json.dumps(['urn:si']),
                'xtmTypes': json.dumps([{'k': 'topic', 'v': '#ty'}]),
                'xtmNames': json.dumps(
                    [{'value': 'N', 'types': [], 'scope': [], 'variants': []}]
                ),
                'xtmOccurrences': json.dumps(
                    [{'value': 'x', 'datatype': f'{XSD}string', 'types': [], 'scope': []}]
                ),
            },
        },
        {
            'id': 'association-1',
            'span': {'start': 12, 'end': 14},
            'text': 'cd',
            'labels': {
                'xtmElement': 'association',
                'xtmIndex': '1',
                'xtmTypes': json.dumps([{'k': 'topic', 'v': '#at'}]),
                'xtmRoles': json.dumps([]),
            },
        },
    ]
    document = module.document_from_chunks(chunks)
    assert document['version'] == '2.1'
    assert document['itemIdentities'] == ['urn:tm']
    assert document['topics'][0]['id'] == 't'
    assert document['topics'][0]['subjectLocators'] == []
    assert document['topics'][0]['names'][0]['value'] == 'N'
    assert document['associations'][0]['scope'] == []
    assert module.chunk_violations('0123456789abcd', chunks) == {
        'span': 0,
        'ids': 0,
        'order': 0,
        'labels': 0,
    }

    bad = [
        {
            'id': 'one',
            'span': {'start': 0, 'end': 2},
            'text': 'zz',
            'labels': {'xtmNames': '{'},
        },
        {
            'id': 'one',
            'span': {'start': -1, 'end': 1},
            'text': 'x',
            'labels': {},
        },
        {
            'id': 'three',
            'span': {'start': 2, 'end': 99},
            'text': 'cd',
            'labels': {'xtmScope': 'not json'},
        },
    ]
    violations = module.chunk_violations('abcdef', bad)
    assert violations == {'span': 3, 'ids': 1, 'order': 1, 'labels': 2}
    assert module.document_from_chunks([]) == {
        'version': None,
        'itemIdentities': [],
        'mergeMaps': [],
        'topics': [],
        'associations': [],
    }


def test_passed_requires_every_claim() -> None:
    module = _load()
    assert module.passed(_reading()) is True
    for key, value in TOTALS.items():
        if key == 'nonXtmProbeCount':
            continue
        reading = _reading()
        reading['totals'][key] = int(value) + 1
        assert module.passed(reading) is False, key
    for key, value in TOKENS.items():
        reading = _reading()
        reading['tokens'][key] = int(value) + 1
        assert module.passed(reading) is False, key
    missing = _reading()
    del missing['totals']['oracleEqual']
    with pytest.raises(KeyError):
        module.passed(missing)


def test_render_prints_each_line_and_the_verdict() -> None:
    module = _load()
    text = module.render(_reading())
    assert text.startswith(
        'fixtures 176 (valid 161, invalid 13, probes 2): sha256 matches 176/176'
    )
    assert 'decoded files 161, topics 146, associations 46, refusals 13' in text
    assert 'oracle equal 161/161, refusals matched 13/13' in text
    assert 'span violations 0, id 0, order 0, labels 0' in text
    assert (
        'detection: name 149, content 161, xtm wins 161 (mismatches 0), non-xtm claims 0 of 82'
    ) in text
    assert (
        'tokens: names 57, variants 24, occurrences 25, roles 74, subject identifiers 36, '
        'subject locators 11, item identities 32, merge maps 13'
    ) in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(_reading())
    broken['totals']['oracleEqual'] = 160
    assert module.render(broken).endswith('verdict: fail')


def test_non_xtm_samples_include_the_probes() -> None:
    module = _load()
    samples = module.non_xtm_samples()
    assert len(samples) == 82
    assert all(0 < len(data) <= 60000 for _, data in samples)
    names = [name for name, _ in samples]
    assert names[:2] == ['probes/plain.txt', 'probes/xtm10.xml']
    prefixes = {name.split('/', 1)[0] for name in names[2:]}
    assert prefixes <= {'rif', 'swrl', 'skos', 'r2rml', 'okf', 'shacl'}


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_matches_the_committed_claims(reading: dict) -> None:
    assert reading['totals'] == TOTALS
    assert reading['tokens'] == TOKENS
    records = reading['records']
    assert len(records) == 176
    assert [record['path'] for record in records if record.get('oracleMismatch')] == []
    assert [record['path'] for record in records if record.get('refusalMismatch')] == []
    assert all(
        record['violations'] == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
        for record in records
    )
    assert reading['expectedRefusals'] == EXPECTED_REFUSALS
    for path, expected in EXPECTED_REFUSALS.items():
        record = next(entry for entry in records if entry['path'] == path)
        assert record['chunks'] == 0
        assert expected in record['failure'], path
    for path in ('probes/plain.txt', 'probes/xtm10.xml'):
        record = next(entry for entry in records if entry['path'] == path)
        assert record['detected'] is False
        assert record['chunks'] == 0
    assert len(reading['nonXtmSample']) == 82
    assert len(reading['knownLimits']) == 5
    assert 'not implement the TMDM merge' in reading['knownLimits'][0]


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['totals'] == TOTALS
    assert evidence['tokens'] == TOKENS
    assert len(evidence['records']) == 176
    assert evidence['expectedRefusals'] == EXPECTED_REFUSALS
    assert len(evidence['nonXtmSample']) == 82
    assert len(evidence['knownLimits']) == 5
