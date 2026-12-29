"""The wikitext read-back suite and the helpers that compute it.

`tools/wikitext-suite.py` decodes sixteen official MediaWiki parser test inputs plus thirteen
constructed pages and nine probes with the built `cortex-io` registry, compares every fixture's
sections, links, templates, tables, list-item count and named refusals against an independent
Python reader, checks the chunk contract and the detection matrix. The helper tests run
everywhere; the live reading is skipped by name when the built package is unavailable, while the
committed reading in `cortex-docs/evidence/wikitext.json` is always asserted.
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
SCRIPT = REPO / 'tools' / 'wikitext-suite.py'
FIXTURES = REPO / 'tools' / 'fixtures' / 'wikitext'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'wikitext.json'

TOTALS = {
    'fixtures': 38,
    'valid': 29,
    'probes': 9,
    'sha256Matches': 38,
    'decodedFiles': 28,
    'sections': 40,
    'links': 22,
    'templates': 11,
    'tables': 7,
    'refusals': 8,
    'oracleChecks': 29,
    'oracleEqual': 29,
    'oracleMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'contentDetected': 8,
    'fileNameWinner': 29,
    'winnerMismatches': 0,
    'hintDetected': 29,
    'nonWikitextClaims': 0,
    'nonWikitextProbeCount': 109,
}

TOKENS = {
    'documents': 29,
    'officialFiles': 16,
    'constructedFiles': 13,
    'officialChunks': 30,
    'constructedChunks': 50,
    'sections': 40,
    'links': 22,
    'templates': 11,
    'tables': 7,
    'listItems': 16,
    'failures': 7,
}


def _load():
    spec = importlib.util.spec_from_file_location('tool_wikitext_suite', SCRIPT)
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
    assert len(files) == 38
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
    assert len(manifest['valid']) == 29
    assert len(manifest['probes']) == 9
    roles = [entry['role'] for entry in files]
    assert roles.count('official') == 16
    assert roles.count('constructed') == 13
    assert roles.count('probe') == 9
    assert manifest['upstream']['tag'] == '1.43.0'
    assert len(manifest['upstream']['commit']) == 40
    assert manifest['upstream']['officialFiles'] == 16
    assert manifest['upstream']['license'] == 'GPL-2.0-or-later'
    assert 'wikimedia/mediawiki' in manifest['source']
    official = [entry for entry in files if entry['role'] == 'official']
    assert all(entry['upstreamTestName'] for entry in official)
    assert all(entry['upstreamPath'] == 'tests/parser/parserTests.txt' for entry in official)
    disclosure = (FIXTURES / 'LICENSE.txt').read_text(encoding='utf-8')
    assert 'GNU General Public License' in disclosure
    assert manifest['upstream']['commit'] in disclosure
    assert manifest['upstream']['tagObject'] in disclosure
    assert manifest['upstream']['sha256'] in json.dumps(manifest)


def test_oracle_projects_sections_links_templates_tables_and_failures() -> None:
    module = _load()
    text = (
        'Lead [[Home|home]] and https://example.org/a.\n'
        '== Alpha ==\n'
        '* item one\n'
        '{{Box|k=v|pos}}\n'
        '{|\n'
        '|+ Cap\n'
        '|-\n'
        '! h1 !! h2\n'
        '|-\n'
        '| a || b\n'
        '|}\n'
        '== Beta ==\n'
        'See [[Broken'
    )
    oracle = module.oracle_document(text)
    assert oracle['status'] == 'document'
    assert oracle['sections'] == [
        {'ordinal': 0, 'span': (0, 45)},
        {'ordinal': 1, 'heading': 'Alpha', 'level': 2, 'span': (46, 123)},
        {'ordinal': 2, 'heading': 'Beta', 'level': 2, 'span': (124, 147)},
    ]
    assert oracle['links'] == [
        {
            'ordinal': 1,
            'kind': 'internal',
            'target': 'Home',
            'label': 'home',
            'span': (5, 18),
        },
        {
            'ordinal': 2,
            'kind': 'external',
            'target': 'https://example.org/a',
            'span': (23, 44),
        },
    ]
    assert oracle['templates'] == [
        {
            'ordinal': 1,
            'name': 'Box',
            'args': [{'key': 'k', 'value': 'v'}, {'value': 'pos'}],
            'span': (69, 84),
        }
    ]
    assert oracle['tables'] == [
        {'ordinal': 1, 'rows': 2, 'cells': 4, 'caption': 'Cap', 'span': (85, 123)}
    ]
    assert oracle['listItems'] == 1
    assert oracle['failures'] == ['unclosed link']
    assert oracle['looksLike'] is True

    masked = module.oracle_document('<!-- [[x]] {{y}} -->\ntext')
    assert masked['links'] == [] and masked['templates'] == []
    assert masked['failures'] == []

    asserts = module.oracle_document('   \n')
    assert asserts['status'] == 'empty'


def test_content_detection_rules_match_the_documented_guards() -> None:
    module = _load()
    assert module.looks_like_wikitext('== Heading ==\ntext') is True
    assert module.looks_like_wikitext('[[A]] {{B}}') is True
    assert module.looks_like_wikitext('[[A]] only') is False
    assert module.looks_like_wikitext('{{B}} only') is False
    assert module.looks_like_wikitext('{|\n| a\n|}') is False
    assert module.looks_like_wikitext('<?xml version="1.0"?><x/>') is False
    assert module.looks_like_wikitext('<div>[[a]] {{b}}</div>') is False
    assert module.looks_like_wikitext('{"a": "[[x]] {{y}}"}') is False
    assert module.looks_like_wikitext('[["x"]] {{t}}') is True
    assert module.looks_like_wikitext('   ') is False


def test_heading_parsing_accepts_even_heading_lines_only() -> None:
    module = _load()
    assert module.heading_of('== Alpha ==') == {'level': 2, 'title': 'Alpha'}
    assert module.heading_of('=== Alpha ===   ') == {'level': 3, 'title': 'Alpha'}
    assert module.heading_of('====== Six ======') == {'level': 6, 'title': 'Six'}
    assert module.heading_of('= One =') is None
    assert module.heading_of('======= Seven =======') is None
    assert module.heading_of('== Open') is None
    assert module.heading_of('== Extra == tail') is None
    assert module.heading_of('=== ') is None
    assert module.heading_of('==  ==') is None


def test_chunk_violations_counts_each_contract_breach() -> None:
    module = _load()
    text = '== A ==\n[[X]] {{T|a}}\n'
    good = [
        {
            'id': 'section-1',
            'kind': 'block',
            'span': {'start': 0, 'end': 7},
            'text': text[0:7],
            'labels': {'heading': 'A', 'level': '2'},
        },
        {
            'id': 'link-1',
            'kind': 'symbol',
            'span': {'start': 8, 'end': 13},
            'text': text[8:13],
            'labels': {
                'wikitextElement': 'link',
                'wikitextLinkKind': 'internal',
                'wikitextTarget': 'X',
            },
        },
        {
            'id': 'template-1',
            'kind': 'symbol',
            'span': {'start': 14, 'end': 21},
            'text': text[14:21],
            'labels': {
                'wikitextElement': 'template',
                'wikitextTemplate': 'T',
                'wikitextArguments': '[{"value":"a"}]',
                'wikitextArgumentCount': '1',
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
            'id': 'link-1',
            'kind': 'block',
            'span': {'start': 0, 'end': 4},
            'text': 'zzzz',
            'labels': {
                'wikitextElement': 'link',
                'wikitextLinkKind': 'sideways',
                'wikitextTarget': 'X',
            },
        },
        {
            'id': 'link-1',
            'kind': 'symbol',
            'span': {'start': 3, 'end': 1},
            'text': 'x',
            'labels': {
                'wikitextElement': 'template',
                'wikitextTemplate': 'T',
                'wikitextArguments': '[',
                'wikitextArgumentCount': '1',
            },
        },
        {
            'id': 'template-2',
            'kind': 'symbol',
            'span': {'start': 2, 'end': 99},
            'text': 'x',
            'labels': {
                'wikitextElement': 'template',
                'wikitextTemplate': 'T',
                'wikitextArguments': '[]',
                'wikitextArgumentCount': '1',
            },
        },
        {
            'id': 'preamble',
            'kind': 'block',
            'span': {'start': 1, 'end': 2},
            'text': 'x',
            'labels': {'region': 'body'},
        },
    ]
    assert module.chunk_violations(text, bad) == {
        'span': 4,
        'ids': 1,
        'order': 2,
        'labels': 4,
    }


def test_expected_refusals_covers_empty_failed_and_partial_reads() -> None:
    module = _load()
    empty = module.oracle_document('  ')
    assert module.expected_refusals(empty, []) == [
        {'reason': 'empty', 'detail': 'wikitext source has no content'}
    ]
    partial = module.oracle_document('{{}}')
    assert module.expected_refusals(partial, [{'id': 'x'}]) == [
        {'reason': 'decode-failed', 'detail': 'wikitext: empty template name'}
    ]
    blank = module.oracle_document('<nowiki>x</nowiki>')
    assert module.expected_refusals(blank, []) == [
        {'reason': 'empty', 'detail': 'wikitext source declares no structure'}
    ]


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
    assert text.startswith('fixtures 38 (valid 29, probes 9): sha256 matches 38/38')
    assert 'decoded files 28, sections 40, links 22, templates 11, tables 7, refusals 8' in text
    assert 'oracle equal 29/29, span violations 0, id 0, order 0, labels 0' in text
    assert (
        'detection: content 8, file-name winner 29 (mismatches 0), hinted 29, non-wikitext '
        'claims 0 of 109'
    ) in text
    assert (
        'tokens: official/constructed files 16/13, chunks 30/50, list items 16, failures 7'
    ) in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(_reading())
    broken['totals']['oracleEqual'] = 28
    assert module.render(broken).endswith('verdict: fail')


def test_non_wikitext_samples_exclude_the_wikitext_family() -> None:
    module = _load()
    samples = module.non_wikitext_samples()
    assert len(samples) == 100
    assert all(0 < len(text) <= 60000 for _, text in samples)
    prefixes = {name.split('/', 1)[0] for name, _ in samples}
    assert 'wikitext' not in prefixes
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
    assert len(records) == 38
    valid_records = [record for record in records if record['role'] != 'probe']
    assert len(valid_records) == 29
    assert [record['path'] for record in valid_records if not record['oracleEqual']] == []
    assert all(
        record['violations'] == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
        for record in records
    )
    assert all(record['fileNameWinner'] == 'wikitext' for record in valid_records)
    probes = [record for record in records if record['role'] == 'probe']
    assert len(probes) == 9
    assert all(not record['contentDetected'] for record in probes)
    assert sum(record['refusals'] for record in valid_records) == 8
    canonical = next(
        record for record in records if record['path'] == 'constructed/canonical.wiki'
    )
    assert canonical['sections'] == 6
    assert canonical['links'] == 5
    assert canonical['templates'] == 4
    assert canonical['tables'] == 1
    assert canonical['listItems'] == 4
    refusals = next(
        record for record in records if record['path'] == 'constructed/refusals.wiki'
    )
    assert refusals['refusals'] == 3
    assert next(
        record for record in records if record['path'] == 'official/nowiki-list.wiki'
    )['refusals'] == 1
    assert next(record for record in records if record['path'] == 'official/simple-list.wiki')[
        'looksLike'
    ] is False
    assert len(reading['nonWikitextSample']) == 100
    assert reading['failureDetails'] == []
    assert len(reading['knownLimits']) == 8
    assert 'GPL' in reading['knownLimits'][1]


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['totals'] == TOTALS
    assert evidence['tokens'] == TOKENS
    assert len(evidence['records']) == 38
    assert len(evidence['nonWikitextSample']) == 100
    assert len(evidence['knownLimits']) == 8
