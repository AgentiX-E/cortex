"""The OKF v0.3 read-back suite and the helpers that compute it.

`tools/okf-suite.py` decodes every Markdown document of the official OKF bundles and the reference
bundle with the built `cortex-io` registry, checks the chunk contract, compares the emitted labels
against an independent PyYAML/CommonMark projection, checks the detector matrix and the exporter
round trip. The helper tests run everywhere; the live reading is skipped by name when the built
package is unavailable, while the committed reading in `cortex-docs/evidence/okf.json` is always
asserted.
"""

from __future__ import annotations

import copy
import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'okf-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'okf.json'

SAMPLE = """---
type: Metric
title: "Sample metric"
description: A folded
  description line.
tags: a,b
status: draft
superseded_by: next/metric.md
stale_after: 2026-12-31
generated: { by: tool:gen, at: 2026-01-02T00:00:00Z }
verified:
  - by: human:alice
    at: 2026-01-03
  - by: tool:linter
usage_window: { from: 2026-01-01, to: 2026-02-01 }
sources:
  - resource: /a.md
    id: a
    title: A
    author: human:alice
    usage_count: 2
    last_modified: 2026-01-01
    usage_window: { from: 2026-01-01, to: 2026-01-31 }
  - title: no resource
  - resource: /c.md
runtime: python
parameters:
  - { name: year, type: integer }
  - { name: month }
  - { type: ignored }
computation: sum(x)
executor: { resource: /run.py, receipt: [job, result] }
attester: { resource: /check.py }
---
# Heading [one](/one.md#frag)

Text [two](/two.md "title") and ![img](/img.png) and [again](/one.md).

## Sub
"""


def _load():
    spec = importlib.util.spec_from_file_location('tool_okf_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def _minimal_reading(module) -> dict:
    totals = {
        'fixtures': 2,
        'concepts': 1,
        'nonConcepts': 1,
        'chunks': 1,
        'sourceChunks': 0,
        'sectionChunks': 0,
        'refusals': 0,
        'spanContractViolations': 0,
        'isomorphic': 1,
        'conceptsDetectedOkf': 1,
        'conceptsDetectedOkfByContent': 1,
        'conceptsDetectedOkfByHint': 1,
        'nonConceptRefusals': 1,
        'nonConceptsNamedMarkdown': 1,
        'okfClaimsOnNonConcepts': 0,
        'sha256Matches': 2,
        'syntheticOkfClaims': 0,
        'conceptFiles': 1,
        'exporterLabelsEqual': True,
    }
    return {
        'generatedBy': 'tools/okf-suite.py',
        'fixtures': {
            'a.md': {
                'concept': True,
                'chunks': 1,
                'refusals': 0,
                'readback': {'isomorphic': True},
                'detection': {'detected': 'okf'},
                'spanContractViolations': [],
            },
            'index.md': {
                'concept': False,
                'chunks': 0,
                'refusals': 1,
                'readback': {'isomorphic': False},
                'detection': {'detected': None},
                'spanContractViolations': [],
            },
        },
        'exporter': {
            'entry': 'index.md',
            'files': ['index.md'],
            'indexHasVersion': True,
            'indexHasType': False,
            'indexRefusedByOkf': True,
            'logHasNoFrontmatter': True,
            'logRefusedByOkf': True,
            'indexDetectedBy': 'markdown',
            'logDetectedBy': 'markdown',
            'labelsEqual': True,
            'roundtripRefusals': 0,
            'allDetectedOkf': True,
        },
        'totals': totals,
    }


def test_lines_of_and_closing_line_mirror_the_reader_scan() -> None:
    module = _load()
    lines = module.lines_of('a\r\nb\n\nc')
    assert [line[2] for line in lines] == ['a', 'b', '', 'c']
    assert lines[0][:2] == (0, 1)
    assert module.lines_of('a\n') == [(0, 1, 'a')]
    assert module.lines_of('') == []
    assert module.lines_of('\n') == [(0, 0, '')]
    assert module.closing_line([]) == -1
    assert module.closing_line(module.lines_of('---\n')) == -1
    assert module.closing_line(module.lines_of('a\n---\n')) == -1
    assert module.closing_line(module.lines_of(' --- \ntype: X\n---\n')) == 2


def test_frontmatter_of_reads_only_concept_documents() -> None:
    module = _load()
    assert module.frontmatter_of('no frontmatter\n') is None
    assert module.frontmatter_of('---\ntype: X\n') is None
    assert module.frontmatter_of('---\n- a\n---\n') is None
    assert module.frontmatter_of('---\n---\n') is None
    assert module.frontmatter_of('---\ntype: X\n---\n') == {'type': 'X'}


def test_scalar_and_list_helpers_follow_the_specification_rules() -> None:
    module = _load()
    assert module.scalar_text(None) is None
    assert module.scalar_text([1]) is None
    assert module.scalar_text({'a': 1}) is None
    assert module.scalar_text('   ') is None
    assert module.scalar_text('  keep  ') == '  keep  '
    assert module.scalar_text(True) == 'true'
    assert module.scalar_text(False) == 'false'
    assert module.scalar_text(3) == '3'
    assert module.scalar_text(3.0) == '3'
    assert module.scalar_text(1.5) == '1.5'
    assert module.field_text(None, 'a') is None
    assert module.field_text('x', 'a') is None

    assert module.list_items(None) == []
    assert module.list_items([1, 2]) == [1, 2]
    assert module.list_items({'a': 1}) == [{'a': 1}]
    assert module.list_items('one') == ['one']
    assert module.tags_of('a,b') == ['a,b']
    assert module.tags_of([{'x': 1}, ['nested'], None, '', ' ', 'one', 2, True]) == ['one', '2', 'true']
    assert module.parameter_names_of([{'name': 'a'}, {'name': ''}, {'x': 1}, 'scalar', None]) == ['a']
    assert module.verifications_of([{'by': 'h', 'at': 'x'}, {'by': 'h'}, {'at': 'x'}, {'by': ' ', 'at': 'x'}]) == [
        {'by': 'h', 'at': 'x'}
    ]


def test_timestamp_and_trust_tier_rules() -> None:
    module = _load()
    assert module._timestamp_ms('2026-01-02') == module._timestamp_ms('2026-01-02T00:00:00Z')
    assert module._timestamp_ms('2026-01-02T02:30:00+02:30') == module._timestamp_ms('2026-01-02T00:00:00Z')
    assert module._timestamp_ms('2026-01-02T00:00:00-05:00') == module._timestamp_ms('2026-01-02T05:00:00Z')
    assert module._timestamp_ms('2026-01-02T00:00:00.500Z') == module._timestamp_ms('2026-01-02T00:00:00Z')
    assert module._timestamp_ms('2026-02-30') is None
    assert module._timestamp_ms('2026-13-01') is None
    assert module._timestamp_ms('2026-01-02T24:00:00Z') is None
    assert module._timestamp_ms('2026-01-02T00:60:00Z') is None
    assert module._timestamp_ms('2026-01-02T00:00:60Z') is None
    assert module._timestamp_ms('2026-01-02T00:00:00+24:00') is None
    assert module._timestamp_ms('2026-01-02T00:00:00+02:60') is None
    assert module._timestamp_ms('2026-01-02T00:00:00') is None
    assert module._timestamp_ms('yesterday') is None

    first = {'by': 'tool:a', 'at': '2026-01-01'}
    human = {'by': 'human:b', 'at': '2026-01-02'}
    assert module.trust_tier_of([], None) == 'unverified'
    assert module.trust_tier_of([first], None) == 'machine-confirmed'
    assert module.trust_tier_of([first, human], None) == 'human-reviewed'
    assert module.trust_tier_of([first], '2026-01-02') == 'unverified'
    assert module.trust_tier_of([first, human], '2026-01-02') == 'human-reviewed'
    assert module.trust_tier_of([first, human], '2026-02-01') == 'unverified'
    assert module.trust_tier_of([first, human], 'not-a-date') == 'unverified'
    assert module.trust_tier_of([first], '2026-01-01') == 'machine-confirmed'


def test_link_targets_and_sections_follow_the_commonmark_scanner() -> None:
    module = _load()
    assert module.link_targets_of('none') == []
    assert module.link_targets_of('[a](b#c)') == ['b']
    assert module.link_targets_of('[a](<b c>#f)') == ['b c']
    assert module.link_targets_of('[a](<unclosed)') == ['<unclosed']
    assert module.link_targets_of('[a](b "title") ![img](i.png) [a](b) [x]()') == ['b']
    assert module.link_targets_of('[a](/y) [b](/x) [c](/y)') == ['/x', '/y']
    assert module.link_targets_of('![a](/i)') == []

    lines = module.lines_of(SAMPLE)
    sections = module.sections_of(SAMPLE, lines, module.closing_line(lines) + 1)
    assert sections == [
        {
            'heading': 'Heading [one](/one.md#frag)',
            'level': 1,
            'links': ['/one.md', '/two.md'],
        },
        {'heading': 'Sub', 'level': 2, 'links': []},
    ]
    preamble_text = 'Intro [p](/p.md)\n\n# H\n\nBody\n'
    pre_lines = module.lines_of(preamble_text)
    assert module.sections_of(preamble_text, pre_lines, 0) == [
        {'links': ['/p.md']},
        {'heading': 'H', 'level': 1, 'links': []},
    ]
    blank_text = '\n\n# H\n\n'
    blank_lines = module.lines_of(blank_text)
    assert module.sections_of(blank_text, blank_lines, 0) == [{'heading': 'H', 'level': 1, 'links': []}]


def test_oracle_projects_every_family_and_keeps_source_ordinals() -> None:
    module = _load()
    oracle = module.oracle_of(SAMPLE)
    assert oracle['ok'] is True
    assert oracle['refusals'] == ['okf: source 2 needs a non-blank resource']
    chunk_ids = [chunk['id'] for chunk in oracle['chunks']]
    assert chunk_ids == ['concept', 'source-1', 'source-3', 'section-0', 'section-1']
    concept = oracle['chunks'][0]['labels']
    assert concept == {
        'okfElement': 'concept',
        'okfType': 'Metric',
        'trustTier': 'human-reviewed',
        'title': 'Sample metric',
        'description': 'A folded description line.',
        'tags': 'a,b',
        'status': 'draft',
        'supersededBy': 'next/metric.md',
        'staleAfter': '2026-12-31',
        'generatedBy': 'tool:gen',
        'generatedAt': '2026-01-02T00:00:00Z',
        'verifiedBy': 'human:alice',
        'verifiedAt': '2026-01-03',
        'runtime': 'python',
        'parameters': 'year, month',
        'computation': 'sum(x)',
        'executorResource': '/run.py',
        'executorReceipt': 'job, result',
        'attesterResource': '/check.py',
        'usageFrom': '2026-01-01',
        'usageTo': '2026-02-01',
    }
    assert oracle['chunks'][1]['labels'] == {
        'okfElement': 'source',
        'sourceIndex': '1',
        'sourceResource': '/a.md',
        'sourceId': 'a',
        'sourceTitle': 'A',
        'sourceAuthor': 'human:alice',
        'sourceUsageCount': '2',
        'sourceLastModified': '2026-01-01',
        'sourceUsageFrom': '2026-01-01',
        'sourceUsageTo': '2026-01-31',
    }
    assert oracle['chunks'][2]['labels'] == {
        'okfElement': 'source',
        'sourceIndex': '3',
        'sourceResource': '/c.md',
    }
    assert oracle['chunks'][3]['labels'] == {
        'heading': 'Heading [one](/one.md#frag)',
        'level': '1',
        'links': '/one.md, /two.md',
    }
    assert oracle['chunks'][4]['labels'] == {'heading': 'Sub', 'level': '2'}
    assert oracle['concept']['trustTier'] == 'human-reviewed'


def test_oracle_refuses_documents_without_a_readable_concept_head() -> None:
    module = _load()
    assert module.oracle_of('  \n') == {'ok': False, 'refusals': ['okf source has no content']}
    assert module.oracle_of('plain text\n') == {
        'ok': False,
        'refusals': ['okf: the document does not start with a frontmatter line'],
    }
    assert module.oracle_of('---\ntype: X\n') == {
        'ok': False,
        'refusals': ['okf: the frontmatter block is not closed'],
    }
    assert module.oracle_of('---\n- a\n---\n') == {
        'ok': False,
        'refusals': ['okf: the frontmatter is not a YAML mapping'],
    }
    assert module.oracle_of('---\ntitle: x\n---\n') == {
        'ok': False,
        'refusals': ['okf: the frontmatter needs a non-blank type'],
    }
    assert module.oracle_of('---\ntype: ""\n---\n') == {
        'ok': False,
        'refusals': ['okf: the frontmatter needs a non-blank type'],
    }


def test_oracle_rejects_non_object_source_entries_with_their_ordinal() -> None:
    module = _load()
    text = '---\ntype: X\nsources:\n  - just text\n  - resource: ""\n  - resource: ok\n---\n'
    oracle = module.oracle_of(text)
    assert oracle['refusals'] == [
        'okf: source 1 needs a non-blank resource',
        'okf: source 2 needs a non-blank resource',
    ]
    assert [chunk['id'] for chunk in oracle['chunks']] == ['concept', 'source-3']


def test_winner_of_detection_of_and_check_chunks() -> None:
    module = _load()
    order = ['markdown-detector', 'okf-detector']
    assert module.winner_of([], order) is None
    assert module.winner_of([{'id': 'okf-detector', 'confidence': 0.97, 'formatId': 'okf'}], order) == {
        'id': 'okf-detector',
        'confidence': 0.97,
        'formatId': 'okf',
    }
    tied = [
        {'id': 'okf-detector', 'confidence': 0.95, 'formatId': 'okf'},
        {'id': 'markdown-detector', 'confidence': 0.95, 'formatId': 'markdown'},
    ]
    assert module.winner_of(tied, order)['formatId'] == 'markdown'

    decoded = {
        'detectorOrder': order,
        'probeNoHint': [{'id': 'okf-detector', 'formatId': 'okf', 'confidence': 0.97}],
        'probeFileName': [
            {'id': 'markdown-detector', 'formatId': 'markdown', 'confidence': 0.95},
            {'id': 'okf-detector', 'formatId': 'okf', 'confidence': 0.97},
        ],
        'probeOkfHint': [{'id': 'okf-detector', 'formatId': 'okf', 'confidence': 0.98}],
    }
    assert module.detection_of(decoded) == {
        'detected': 'okf',
        'confidence': 0.97,
        'byFileName': 'okf',
        'byFileNameConfidence': 0.97,
        'byOkfFileName': 'okf',
        'okfNoHint': 0.97,
        'okfByName': 0.97,
        'okfByOkfName': 0.98,
        'runnersUp': [],
    }
    none_decoded = {
        'detectorOrder': order,
        'probeNoHint': [],
        'probeFileName': [{'id': 'markdown-detector', 'formatId': 'markdown', 'confidence': 0.95}],
        'probeOkfHint': [],
    }
    detection = module.detection_of(none_decoded)
    assert detection['detected'] is None
    assert detection['confidence'] is None
    assert detection['byFileName'] == 'markdown'
    assert detection['okfNoHint'] is None

    text = 'abcdef'
    good = {
        'chunks': [
            {'id': 'a', 'kind': 'block', 'span': {'start': 0, 'end': 3}, 'text': 'abc'},
            {'id': 'b', 'kind': 'symbol', 'span': {'start': 3, 'end': 6}, 'text': 'def'},
        ]
    }
    assert module.check_chunks(text, good) == []
    duplicate = {'chunks': [good['chunks'][0], {**good['chunks'][1], 'id': 'a'}]}
    assert module.check_chunks(text, duplicate) == ['duplicate chunk id a']
    unknown = {'chunks': [{**good['chunks'][0], 'kind': 'note'}]}
    assert module.check_chunks(text, unknown) == ['a: unknown chunk kind note']
    outside = {'chunks': [{**good['chunks'][0], 'span': {'start': 2, 'end': 9}, 'text': 'cdefg'}]}
    assert module.check_chunks(text, outside) == ["a: span {'start': 2, 'end': 9} outside 0..6"]
    mismatch = {'chunks': [{**good['chunks'][0], 'text': 'xyz'}]}
    assert module.check_chunks(text, mismatch) == ['a: text does not equal the span slice']
    assert module.check_chunks(text, {'resolveFailure': 'missing'}) == ['resolve failed: missing']


def test_readback_of_compares_oracle_chunks_and_refusals() -> None:
    module = _load()
    oracle = module.oracle_of(SAMPLE)
    decoded = {
        'chunks': [
            {'id': chunk['id'], 'labels': chunk['labels'], 'kind': 'block'} for chunk in oracle['chunks']
        ],
        'refusals': [{'reason': 'decode-failed', 'detail': detail} for detail in oracle['refusals']],
    }
    readback = module.readback_of(SAMPLE, decoded)
    assert readback == {
        'expectedChunks': 5,
        'actualChunks': 5,
        'unitsMatched': 5,
        'labelsEqual': True,
        'refusalsEqual': True,
        'isomorphic': True,
    }
    broken = module.readback_of(SAMPLE, {'chunks': [], 'refusals': []})
    assert broken == {
        'expectedChunks': 5,
        'actualChunks': 0,
        'unitsMatched': 0,
        'labelsEqual': False,
        'refusalsEqual': False,
        'isomorphic': False,
    }
    refused = module.readback_of('no frontmatter', {'chunks': [], 'refusals': []})
    assert refused == {
        'expectedChunks': 0,
        'actualChunks': 0,
        'unitsMatched': 0,
        'labelsEqual': False,
        'refusalsEqual': False,
        'isomorphic': False,
    }


def test_model_labels_projects_the_exporter_model() -> None:
    module = _load()
    model = {
        'slug': 'a',
        'type': 'metric',
        'title': 'A',
        'description': 'D',
        'resource': '/a.md',
        'tags': ['x', 'y'],
        'sources': [
            {
                'resource': '/s.md',
                'id': 's',
                'title': 'S',
                'author': 'human:a',
                'usageCount': 4,
                'lastModified': '2026-01-01',
            },
            {'resource': '/t.md'},
        ],
        'usageWindow': {'from': '2026-01-01'},
        'generated': {'by': 'tool:a', 'at': '2026-01-02'},
        'verified': [{'by': 'tool:b', 'at': '2026-01-03'}],
        'status': 'stable',
        'supersededBy': 'b.md',
        'staleAfter': '2026-12-31',
    }
    labels = module.model_labels(model)
    assert labels['chunk']['labels'] == {
        'okfElement': 'concept',
        'okfType': 'metric',
        'trustTier': 'machine-confirmed',
        'title': 'A',
        'description': 'D',
        'resource': '/a.md',
        'tags': 'x, y',
        'status': 'stable',
        'supersededBy': 'b.md',
        'staleAfter': '2026-12-31',
        'generatedBy': 'tool:a',
        'generatedAt': '2026-01-02',
        'verifiedBy': 'tool:b',
        'verifiedAt': '2026-01-03',
        'usageFrom': '2026-01-01',
    }
    assert labels['sources'] == [
        {
            'id': 'source-1',
            'labels': {
                'okfElement': 'source',
                'sourceIndex': '1',
                'sourceResource': '/s.md',
                'sourceId': 's',
                'sourceTitle': 'S',
                'sourceAuthor': 'human:a',
                'sourceUsageCount': '4',
                'sourceLastModified': '2026-01-01',
            },
        },
        {
            'id': 'source-2',
            'labels': {
                'okfElement': 'source',
                'sourceIndex': '2',
                'sourceResource': '/t.md',
            },
        },
    ]


def test_passed_accepts_the_minimal_reading_and_rejects_every_mutation() -> None:
    module = _load()
    base = _minimal_reading(module)
    assert module.passed(base) is True
    assert module.render(base).endswith('verdict: pass')

    mutations = [
        ('refusals', lambda r: r['totals'].update(refusals=1)),
        ('spanContractViolations', lambda r: r['totals'].update(spanContractViolations=1)),
        ('isomorphic', lambda r: r['totals'].update(isomorphic=0)),
        ('conceptsDetectedOkf', lambda r: r['totals'].update(conceptsDetectedOkf=0)),
        ('conceptsDetectedOkfByContent', lambda r: r['totals'].update(conceptsDetectedOkfByContent=0)),
        ('conceptsDetectedOkfByHint', lambda r: r['totals'].update(conceptsDetectedOkfByHint=0)),
        ('nonConceptRefusals', lambda r: r['totals'].update(nonConceptRefusals=0)),
        ('nonConceptsNamedMarkdown', lambda r: r['totals'].update(nonConceptsNamedMarkdown=0)),
        ('okfClaimsOnNonConcepts', lambda r: r['totals'].update(okfClaimsOnNonConcepts=1)),
        ('sha256Matches', lambda r: r['totals'].update(sha256Matches=1)),
        ('syntheticOkfClaims', lambda r: r['totals'].update(syntheticOkfClaims=1)),
        ('fixtureIsomorphic', lambda r: r['fixtures']['a.md']['readback'].update(isomorphic=False)),
        ('nonConceptChunks', lambda r: r['fixtures']['index.md'].update(chunks=1)),
        ('nonConceptRefusalCount', lambda r: r['fixtures']['index.md'].update(refusals=0)),
        ('exporterEntry', lambda r: r['exporter'].update(entry='x.md')),
        ('exporterIndexVersion', lambda r: r['exporter'].update(indexHasVersion=False)),
        ('exporterIndexType', lambda r: r['exporter'].update(indexHasType=True)),
        ('exporterIndexRefused', lambda r: r['exporter'].update(indexRefusedByOkf=False)),
        ('exporterLogFrontmatter', lambda r: r['exporter'].update(logHasNoFrontmatter=False)),
        ('exporterLogRefused', lambda r: r['exporter'].update(logRefusedByOkf=False)),
        ('exporterIndexDetectedBy', lambda r: r['exporter'].update(indexDetectedBy='okf')),
        ('exporterLogDetectedBy', lambda r: r['exporter'].update(logDetectedBy='okf')),
        ('exporterLabelsEqual', lambda r: r['exporter'].update(labelsEqual=False)),
        ('exporterRefusals', lambda r: r['exporter'].update(roundtripRefusals=1)),
        ('exporterDetectedOkf', lambda r: r['exporter'].update(allDetectedOkf=False)),
    ]
    for name, mutate in mutations:
        candidate = copy.deepcopy(base)
        mutate(candidate)
        assert module.passed(candidate) is False, name
    failed = copy.deepcopy(base)
    failed['totals']['refusals'] = 1
    assert 'verdict: fail' in module.render(failed)


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_decodes_every_official_okf_document(reading: dict) -> None:
    assert reading['generatedBy'] == 'tools/okf-suite.py'
    assert reading['decoders'] == ['okf']
    assert reading['totals'] == {
        'fixtures': 86,
        'concepts': 59,
        'nonConcepts': 27,
        'chunks': 316,
        'sourceChunks': 68,
        'sectionChunks': 189,
        'refusals': 0,
        'nonConceptRefusals': 27,
        'spanContractViolations': 0,
        'isomorphic': 59,
        'conceptsDetectedOkf': 59,
        'conceptsDetectedOkfByContent': 59,
        'conceptsDetectedOkfByHint': 59,
        'nonConceptsNamedMarkdown': 27,
        'okfClaimsOnNonConcepts': 0,
        'sha256Matches': 86,
        'syntheticOkfClaims': 0,
        'conceptFiles': 2,
        'exporterLabelsEqual': True,
    }
    assert len(reading['fixtures']) == 86
    assert sum(1 for fixture in reading['fixtures'].values() if fixture['concept']) == 59
    for path, fixture in reading['fixtures'].items():
        assert fixture['sha256Matches'] is True, path
        assert fixture['spanContractViolations'] == [], path
        if fixture['concept']:
            assert fixture['chunks'] >= 1, path
            assert fixture['refusals'] == 0, path
            assert fixture['readback']['isomorphic'] is True, path
            assert fixture['readback']['labelsEqual'] is True, path
            assert fixture['detection']['detected'] == 'okf', path
            assert fixture['detection']['okfNoHint'] == 0.97, path
            assert fixture['detection']['okfByOkfName'] == 0.98, path
        else:
            assert fixture['chunks'] == 0, path
            assert fixture['refusals'] == 1, path
            assert fixture['detection']['okfNoHint'] is None, path
            assert fixture['detection']['okfByName'] is None, path
            assert fixture['detection']['byFileName'] == 'markdown', path
    assert reading['fixtures']['reference-bundle/computations/revenue-fiscal-year.md']['chunks'] == 3
    assert reading['exporter']['files'] == [
        'concepts/metrics/monthly-revenue.md',
        'concepts/notes/draft-glossary.md',
        'index.md',
        'log.md',
    ]
    assert reading['exporter']['indexHasVersion'] is True
    assert reading['exporter']['indexHasType'] is False
    assert reading['exporter']['logHasNoFrontmatter'] is True
    assert reading['exporter']['indexDetectedBy'] == 'markdown'
    assert reading['exporter']['logDetectedBy'] == 'markdown'
    assert reading['exporter']['labelsEqual'] is True
    for row in reading['synthetic'].values():
        for probes in row.values():
            assert [probe['formatId'] for probe in probes if probe['formatId'] == 'okf'] == []
    assert [probe['formatId'] for probe in reading['synthetic']['plainMarkdown']['okfNoHint']] == [
        'markdown'
    ]
    assert reading['synthetic']['yamlWithoutType']['okfFileName'] == [
        {'id': 'markdown-detector', 'formatId': 'markdown', 'confidence': 0.95}
    ]


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['generatedBy'] == 'tools/okf-suite.py'
    assert evidence['source'] == (
        'tools/fixtures/okf: open-knowledge-format/open-knowledge-format bundles at commit '
        'dfef2d1572aba0f9a1b7d305f6cf02836b62cce1 (Apache-2.0) plus the okf-v0.3-reference bundle '
        '(https://openknowledgeformat.com/downloads/okf-v0-3-reference-bundle.zip)'
    )
    assert evidence['totals']['fixtures'] == 86
    assert evidence['totals']['concepts'] == 59
    assert evidence['totals']['isomorphic'] == 59
    assert evidence['totals']['spanContractViolations'] == 0
    assert evidence['totals']['sha256Matches'] == 86
    assert evidence['exporter']['labelsEqual'] is True
    assert evidence['exporter']['roundtripRefusals'] == 0
    assert len(evidence['invariants']) == 8
    assert len(evidence['knownLimits']) == 7


def test_committed_evidence_matches_the_live_reading(reading: dict) -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence == json.loads(json.dumps(reading))
