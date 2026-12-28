"""The OBO Graphs read-back suite and the helpers that compute it.

`tools/obographs-suite.py` decodes the geneontology/obographs JSON/YAML examples with
the built `cortex-io` registry and checks the chunk contract, the projection labels
against an independent Python projection, the exporter's `sub` edge key and the
export/decode round trip. The helper tests run everywhere; the live reading is skipped
by name when the built package is unavailable, while the committed reading in
`cortex-docs/evidence/obographs.json` is always asserted.
"""

from __future__ import annotations

import copy
import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'obographs-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'obographs.json'


def _load():
    spec = importlib.util.spec_from_file_location('tool_obographs_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def test_check_chunks_accepts_well_formed_spans_and_reports_violations() -> None:
    module = _load()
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

    backwards = {'chunks': [{**good['chunks'][0], 'span': {'start': 4, 'end': 3}, 'text': ''}]}
    assert module.check_chunks(text, backwards) == ["a: span {'start': 4, 'end': 3} outside 0..6"]

    mismatch = {'chunks': [{**good['chunks'][0], 'text': 'xyz'}]}
    assert module.check_chunks(text, mismatch) == ['a: text does not equal the span slice']

    assert module.check_chunks(text, {'resolveFailure': 'missing format'}) == ['resolve failed: missing format']


def test_winner_of_and_detection_of_pick_highest_confidence_then_registration() -> None:
    module = _load()
    order = ['first', 'second', 'third']
    tied = [
        {'id': 'second', 'confidence': 0.94, 'formatId': 'obo-graphs'},
        {'id': 'first', 'confidence': 0.94, 'formatId': 'json'},
    ]
    assert module.winner_of(tied, order) == {
        'id': 'first',
        'confidence': 0.94,
        'formatId': 'json',
    }
    higher = [
        {'id': 'first', 'confidence': 0.9, 'formatId': 'trig'},
        {'id': 'third', 'confidence': 0.94, 'formatId': 'obo-graphs'},
    ]
    assert module.winner_of(higher, order) == {
        'id': 'third',
        'confidence': 0.94,
        'formatId': 'obo-graphs',
    }

    decoded = {
        'detectorOrder': ['json-detector', 'trig-detector', 'obo-graphs-detector'],
        'probeNoHint': [
            {'id': 'json-detector', 'formatId': 'json', 'confidence': 0.8},
            {'id': 'trig-detector', 'formatId': 'trig', 'confidence': 0.9},
            {'id': 'obo-graphs-detector', 'formatId': 'obo-graphs', 'confidence': 0.94},
        ],
        'probeFileName': [
            {'id': 'trig-detector', 'formatId': 'trig', 'confidence': 0.9},
            {'id': 'json-detector', 'formatId': 'json', 'confidence': 0.8},
            {'id': 'obo-graphs-detector', 'formatId': 'obo-graphs', 'confidence': 0.94},
        ],
    }
    assert module.detection_of(decoded) == {
        'detected': 'obo-graphs',
        'confidence': 0.94,
        'byFileName': 'obo-graphs',
        'runnersUp': [
            {'formatId': 'trig', 'confidence': 0.9},
            {'formatId': 'json', 'confidence': 0.8},
        ],
    }


def test_meta_labels_project_present_fields_and_skip_sparse_values() -> None:
    module = _load()
    assert module.meta_labels(None) == {}
    assert module.meta_labels(5) == {}
    assert module.meta_labels({'deprecated': False, 'version': ' 2', 'definition': {}}) == {'version': ' 2'}
    full = {
        'version': '2024-01-01',
        'deprecated': True,
        'definition': {'val': 'a definition', 'xrefs': ['x']},
        'synonyms': [{'val': 'one'}, {'val': 'two', 'pred': 'hasExactSynonym'}, {'pred': 'ignored'}],
        'xrefs': [{'val': 'A:1'}, {'val': 'B:2'}],
        'comments': ['first', 'second'],
        'subsets': ['slim', 'core'],
        'basicPropertyValues': [{'pred': 'p', 'val': 'v'}, {'pred': 'q'}],
    }
    assert module.meta_labels(full) == {
        'version': '2024-01-01',
        'deprecated': 'true',
        'definition': 'a definition',
        'synonyms': 'one ; two',
        'xrefs': 'A:1, B:2',
        'comment': 'first ; second',
        'subset': 'slim, core',
        'basicPropertyValues': 'p=v ; q=',
    }
    assert module.meta_labels({'synonyms': [], 'xrefs': [], 'comments': [], 'subsets': [], 'basicPropertyValues': []}) == {}


def test_expected_labels_project_graphs_nodes_and_edges_in_document_order() -> None:
    module = _load()
    document = {
        'graphs': [
            {
                'id': 'g1',
                'lbl': 'Graph',
                'meta': {'version': '1'},
                'nodes': [
                    {'id': 'N:1', 'lbl': 'One', 'type': 'CLASS', 'propertyType': 'OBJECT'},
                    {'id': 'N:2', 'meta': {'deprecated': True}},
                ],
                'edges': [{'sub': 'N:1', 'pred': 'is_a', 'obj': 'N:2', 'meta': {'comments': ['c']}}],
            },
            {'nodes': []},
        ]
    }
    assert module.expected_labels(document) == [
        {'oboGraphsElement': 'graph', 'nodeCount': '2', 'edgeCount': '1', 'graphId': 'g1', 'lbl': 'Graph', 'version': '1'},
        {'oboGraphsElement': 'node', 'nodeId': 'N:1', 'lbl': 'One', 'nodeType': 'CLASS', 'propertyType': 'OBJECT'},
        {'oboGraphsElement': 'node', 'nodeId': 'N:2', 'deprecated': 'true'},
        {'oboGraphsElement': 'edge', 'sub': 'N:1', 'pred': 'is_a', 'obj': 'N:2', 'comment': 'c'},
        {'oboGraphsElement': 'graph', 'nodeCount': '0', 'edgeCount': '0'},
    ]
    assert module.source_objects(document) == [
        document['graphs'][0],
        document['graphs'][0]['nodes'][0],
        document['graphs'][0]['nodes'][1],
        document['graphs'][0]['edges'][0],
        document['graphs'][1],
    ]


def test_anchored_count_counts_chunks_that_parse_back_to_the_source_object() -> None:
    module = _load()
    chunks = [
        {'id': 'graph-1', 'text': '{"id": "g"}'},
        {'id': 'node-1', 'text': '{"id": "N:1"}'},
        {'id': 'node-2', 'text': 'not json'},
        {'id': 'node-3', 'text': '{"id": "N:9"}'},
        {'id': 'edge-1', 'text': '{"sub": "a", "pred": "p", "obj": "b"}'},
    ]
    objects = [{'id': 'g'}, {'id': 'N:1'}, {'id': 'N:2'}, {'id': 'N:3'}, {'sub': 'a', 'pred': 'p', 'obj': 'b'}]
    assert module.anchored_count(chunks, objects) == 3
    assert module.anchored_count([], []) == 0


def test_readback_of_compares_labels_and_only_anchors_json() -> None:
    module = _load()
    text = json.dumps({'graphs': [{'nodes': [{'id': 'N:1'}], 'edges': []}]})
    labels = [
        {'oboGraphsElement': 'graph', 'nodeCount': '1', 'edgeCount': '0'},
        {'oboGraphsElement': 'node', 'nodeId': 'N:1'},
    ]
    chunks = [
        {'id': 'graph-1', 'text': json.dumps({'nodes': [{'id': 'N:1'}], 'edges': []}), 'labels': labels[0]},
        {'id': 'node-1', 'text': json.dumps({'id': 'N:1'}), 'labels': labels[1]},
    ]
    decoded = {'chunks': chunks, 'refusals': []}
    assert module.readback_of(text, 'json', decoded) == {
        'unitsExpected': 2,
        'unitsMatched': 2,
        'labelsEqual': True,
        'anchorsParseAsSourceObjects': 2,
        'isomorphic': True,
    }
    wrong = copy.deepcopy(chunks)
    wrong[1]['labels'] = {'oboGraphsElement': 'node', 'nodeId': 'N:9'}
    assert module.readback_of(text, 'json', {'chunks': wrong, 'refusals': []}) == {
        'unitsExpected': 2,
        'unitsMatched': 1,
        'labelsEqual': False,
        'anchorsParseAsSourceObjects': 2,
        'isomorphic': False,
    }
    refused = {'chunks': chunks, 'refusals': ['node-1: bad']}
    assert module.readback_of(text, 'json', refused)['isomorphic'] is False
    yaml_text = 'graphs:\n  - nodes:\n      - id: N:1\n    edges: []\n'
    yaml = module.readback_of(
        yaml_text,
        'yaml',
        {'chunks': [{'id': 'graph-1', 'labels': labels[0]}, {'id': 'node-1', 'labels': labels[1]}], 'refusals': []},
    )
    assert yaml == {
        'unitsExpected': 2,
        'unitsMatched': 2,
        'labelsEqual': True,
        'anchorsParseAsSourceObjects': None,
        'isomorphic': True,
    }


def test_exporter_checks_flags_subj_keys_and_yaml_drift() -> None:
    module = _load()
    document = {'graphs': [{'nodes': [{'id': 'N:1'}, {'id': 'N:2'}], 'edges': [{'sub': 'N:1', 'pred': 'p', 'obj': 'N:2'}]}]}
    labels = [
        {'oboGraphsElement': 'graph', 'nodeCount': '2', 'edgeCount': '1'},
        {'oboGraphsElement': 'node', 'nodeId': 'N:1'},
        {'oboGraphsElement': 'node', 'nodeId': 'N:2'},
        {'oboGraphsElement': 'edge', 'sub': 'N:1', 'pred': 'p', 'obj': 'N:2'},
    ]
    chunks = [{'id': f'c{i}', 'labels': label} for i, label in enumerate(labels)]
    json_text = json.dumps(document)
    yaml_text = 'graphs:\n  - nodes:\n      - id: N:1\n      - id: N:2\n    edges:\n      - sub: N:1\n        pred: p\n        obj: N:2\n'
    result = {
        'exported': {'json': json_text, 'yaml': yaml_text},
        'roundtrip': {
            'json': {'chunks': chunks, 'refusals': []},
            'yaml': {'chunks': copy.deepcopy(chunks), 'refusals': []},
        },
    }
    assert module.exporter_checks(result) == {
        'nodeCount': 2,
        'edgeCount': 1,
        'edgesUseSubKey': True,
        'edgesHaveNoSubjKey': True,
        'yamlMatchesJson': True,
        'roundtripRefusals': 0,
        'roundtripJsonMatchesYaml': True,
        'roundtripChunks': 4,
        'roundtripUnitsMatchExpected': True,
    }

    legacy_yaml = yaml_text.replace('      - sub: N:1', '      - subj: N:1')
    legacy_result = copy.deepcopy(result)
    legacy_result['exported'] = {'json': json_text, 'yaml': legacy_yaml}
    checks = module.exporter_checks(legacy_result)
    assert checks['edgesUseSubKey'] is False
    assert checks['edgesHaveNoSubjKey'] is False
    assert checks['yamlMatchesJson'] is False

    drift = copy.deepcopy(result)
    drift['roundtrip']['json']['refusals'] = ['node-1: bad']
    drift['roundtrip']['json']['chunks'][3]['labels'] = {'oboGraphsElement': 'edge', 'sub': 'N:2'}
    checks = module.exporter_checks(drift)
    assert checks['roundtripRefusals'] == 1
    assert checks['roundtripJsonMatchesYaml'] is False
    assert checks['roundtripUnitsMatchExpected'] is False


def test_render_prints_one_line_per_fixture_and_totals() -> None:
    module = _load()
    reading = {
        'fixtures': {
            'sample.json': {
                'chunks': 6,
                'refusals': 0,
                'readback': {'unitsMatched': 6, 'unitsExpected': 6, 'isomorphic': True},
                'detection': {
                    'detected': 'obo-graphs',
                    'confidence': 0.94,
                    'byFileName': 'obo-graphs',
                    'runnersUp': [{'formatId': 'trig', 'confidence': 0.9}],
                },
            }
        },
        'pairs': {'sample': {'labelsEqual': True}},
        'exporter': {
            'edgesUseSubKey': True,
            'edgesHaveNoSubjKey': True,
            'yamlMatchesJson': True,
            'roundtripRefusals': 0,
            'roundtripJsonMatchesYaml': True,
            'roundtripUnitsMatchExpected': True,
        },
        'totals': {
            'fixtures': 1,
            'pairsEqual': 1,
            'pairs': 1,
            'chunks': 6,
            'refusals': 0,
            'spanContractViolations': 0,
            'isomorphic': 1,
            'detectedAsOboGraphs': 1,
            'sha256Matches': 1,
            'exporterEdgesUseSub': True,
        },
    }
    text = module.render(reading)
    assert text.startswith('OBO Graphs read-back')
    assert 'sample.json' in text
    assert 'chunks    6 refusals  0 units 6/6 isomorphic True' in text
    assert "detected obo-graphs at 0.94 (by file name: obo-graphs, runners-up: [{'formatId': 'trig', 'confidence': 0.9}])" in text
    assert 'totals: fixtures 1, pairs equal 1/1, chunks 6, refusals 0, span contract violations 0, isomorphic 1, detected as obo-graphs 1, exporter sub key True' in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(reading)
    broken['totals']['refusals'] = 1
    assert module.render(broken).endswith('verdict: fail')


def _passing_reading() -> dict:
    return {
        'fixtures': {
            'sample.json': {
                'readback': {
                    'isomorphic': True,
                    'unitsMatched': 1,
                    'unitsExpected': 1,
                    'labelsEqual': True,
                    'anchorsParseAsSourceObjects': 1,
                }
            }
        },
        'pairs': {'sample': {'files': ['sample.json', 'sample.yaml'], 'units': 1, 'labelsEqual': True}},
        'exporter': {
            'nodeCount': 1,
            'edgeCount': 0,
            'edgesUseSubKey': True,
            'edgesHaveNoSubjKey': True,
            'yamlMatchesJson': True,
            'roundtripRefusals': 0,
            'roundtripJsonMatchesYaml': True,
            'roundtripChunks': 1,
            'roundtripUnitsMatchExpected': True,
        },
        'totals': {
            'fixtures': 1,
            'pairs': 1,
            'pairsEqual': 1,
            'chunks': 1,
            'refusals': 0,
            'spanContractViolations': 0,
            'isomorphic': 1,
            'detectedAsOboGraphs': 1,
            'sha256Matches': 1,
            'exporterEdgesUseSub': True,
            'anchoredJsonObjects': 1,
        },
    }


def test_passed_requires_every_claim() -> None:
    module = _load()
    assert module.passed(_passing_reading()) is True

    mutations = [
        ('totals', 'refusals', 1),
        ('totals', 'spanContractViolations', 1),
        ('totals', 'isomorphic', 0),
        ('totals', 'pairsEqual', 0),
        ('totals', 'detectedAsOboGraphs', 0),
        ('totals', 'sha256Matches', 0),
        ('exporter', 'edgesUseSubKey', False),
        ('exporter', 'edgesHaveNoSubjKey', False),
        ('exporter', 'yamlMatchesJson', False),
        ('exporter', 'roundtripRefusals', 1),
        ('exporter', 'roundtripJsonMatchesYaml', False),
        ('exporter', 'roundtripUnitsMatchExpected', False),
    ]
    for section, key, value in mutations:
        reading = copy.deepcopy(_passing_reading())
        reading[section][key] = value
        assert module.passed(reading) is False, (section, key, value)

    failed_fixture = copy.deepcopy(_passing_reading())
    failed_fixture['fixtures']['sample.json']['readback']['isomorphic'] = False
    assert module.passed(failed_fixture) is False

    failed_pair = copy.deepcopy(_passing_reading())
    failed_pair['pairs']['sample']['labelsEqual'] = False
    assert module.passed(failed_pair) is False


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_decodes_every_obo_graphs_fixture(reading: dict) -> None:
    assert reading['generatedBy'] == 'tools/obographs-suite.py'
    assert reading['totals'] == {
        'fixtures': 14,
        'pairs': 7,
        'pairsEqual': 7,
        'chunks': 3076,
        'refusals': 0,
        'spanContractViolations': 0,
        'isomorphic': 14,
        'detectedAsOboGraphs': 14,
        'sha256Matches': 14,
        'exporterEdgesUseSub': True,
        'anchoredJsonObjects': 1538,
    }
    assert reading['decoders'] == ['obo-graphs']
    assert reading['exporter'] == {
        'nodeCount': 3,
        'edgeCount': 2,
        'edgesUseSubKey': True,
        'edgesHaveNoSubjKey': True,
        'yamlMatchesJson': True,
        'roundtripRefusals': 0,
        'roundtripJsonMatchesYaml': True,
        'roundtripChunks': 6,
        'roundtripUnitsMatchExpected': True,
    }
    assert set(reading['fixtures']) == {
        'abox.json',
        'abox.yaml',
        'basic.json',
        'basic.yaml',
        'equivNodeSetTest.json',
        'equivNodeSetTest.yaml',
        'logicalDefinitionTest.json',
        'logicalDefinitionTest.yaml',
        'nucleus.json',
        'nucleus.yaml',
        'obsoletion_example.json',
        'obsoletion_example.yaml',
        'ro.json',
        'ro.yaml',
    }
    expected_chunks = {
        'abox': 47,
        'basic': 15,
        'equivNodeSetTest': 25,
        'logicalDefinitionTest': 15,
        'nucleus': 64,
        'obsoletion_example': 11,
        'ro': 1361,
    }
    for name, fixture in reading['fixtures'].items():
        stem = name.rsplit('.', 1)[0]
        assert fixture['chunks'] == expected_chunks[stem]
        assert fixture['refusals'] == 0
        assert fixture['sha256Matches'] is True
        assert fixture['spanContractViolations'] == []
        assert fixture['kinds']['block'] >= 1
        assert fixture['readback']['isomorphic'] is True
        assert fixture['readback']['labelsEqual'] is True
        assert fixture['readback']['unitsMatched'] == fixture['readback']['unitsExpected'] == fixture['chunks']
        if name.endswith('.json'):
            assert fixture['readback']['anchorsParseAsSourceObjects'] == fixture['chunks']
        else:
            assert fixture['readback']['anchorsParseAsSourceObjects'] is None
        assert fixture['detection']['detected'] == 'obo-graphs'
        assert fixture['detection']['confidence'] == 0.94
        assert fixture['detection']['byFileName'] == 'obo-graphs'
        expected_runners = [{'formatId': 'trig', 'confidence': 0.9}] if name.endswith('.json') else []
        assert fixture['detection']['runnersUp'] == expected_runners
    assert set(reading['pairs']) == set(expected_chunks)
    for stem, pair in reading['pairs'].items():
        assert pair['files'] == [f'{stem}.json', f'{stem}.yaml']
        assert pair['units'] == expected_chunks[stem]
        assert pair['labelsEqual'] is True


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['generatedBy'] == 'tools/obographs-suite.py'
    assert evidence['source'] == (
        'tools/fixtures/obographs: geneontology/obographs examples at commit '
        '4cbeffa235f850a1f6df3bbe5c37ee631dea93b4 (BSD-3-Clause)'
    )
    assert evidence['totals'] == {
        'fixtures': 14,
        'pairs': 7,
        'pairsEqual': 7,
        'chunks': 3076,
        'refusals': 0,
        'spanContractViolations': 0,
        'isomorphic': 14,
        'detectedAsOboGraphs': 14,
        'sha256Matches': 14,
        'exporterEdgesUseSub': True,
        'anchoredJsonObjects': 1538,
    }
    assert evidence['exporter']['edgesUseSubKey'] is True
    assert evidence['exporter']['edgesHaveNoSubjKey'] is True
    assert evidence['exporter']['yamlMatchesJson'] is True
    assert evidence['exporter']['roundtripUnitsMatchExpected'] is True
    assert evidence['fixtures']['ro.json']['chunks'] == 1361
    assert evidence['fixtures']['ro.json']['readback']['anchorsParseAsSourceObjects'] == 1361
    assert evidence['fixtures']['ro.yaml']['readback']['anchorsParseAsSourceObjects'] is None
    assert len(evidence['knownLimits']) == 3
