"""The derived-input read-back suite and the helpers that compute it.

`tools/derived-inputs-suite.py` decodes the third-party fixtures for the two derived
inputs (`codegraph`, `agent-trace`) with the built `cortex-io` registry and checks the
chunk contract plus structural isomorphism against an independent parse of each source.
The helper tests run everywhere; the live reading is skipped by name when the built
package is unavailable, while the committed reading in
`cortex-docs/evidence/derived-inputs.json` is always asserted.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'derived-inputs-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'derived-inputs.json'


def _load():
    spec = importlib.util.spec_from_file_location('tool_derived_inputs_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def test_check_chunks_accepts_a_well_formed_decode_and_reports_violations() -> None:
    module = _load()
    text = 'abcdef'
    good = {
        'chunks': [
            {'id': 'a', 'kind': 'block', 'span': {'start': 0, 'end': 3}, 'text': 'abc'},
            {'id': 'b', 'kind': 'row', 'span': {'start': 3, 'end': 6}, 'text': 'def'},
        ]
    }
    assert module.check_chunks(text, good) == []

    duplicate = {
        'chunks': [
            {'id': 'a', 'kind': 'block', 'span': {'start': 0, 'end': 3}, 'text': 'abc'},
            {'id': 'a', 'kind': 'block', 'span': {'start': 3, 'end': 6}, 'text': 'def'},
        ]
    }
    assert module.check_chunks(text, duplicate) == ['duplicate chunk id a']

    outside = {
        'chunks': [{'id': 'a', 'kind': 'block', 'span': {'start': 2, 'end': 9}, 'text': 'cdefg'}]
    }
    assert any('outside' in problem for problem in module.check_chunks(text, outside))

    mismatch = {
        'chunks': [{'id': 'a', 'kind': 'block', 'span': {'start': 0, 'end': 3}, 'text': 'xyz'}]
    }
    assert module.check_chunks(text, mismatch) == ['a: text does not equal the span slice']

    unknown = {
        'chunks': [{'id': 'a', 'kind': 'note', 'span': {'start': 0, 'end': 3}, 'text': 'abc'}]
    }
    assert module.check_chunks(text, unknown) == ['a: unknown chunk kind note']

    assert module.check_chunks(text, {'resolveFailure': 'unknown-format'}) == [
        'resolve failed: unknown-format'
    ]


def test_winner_of_prefers_confidence_then_earlier_registration() -> None:
    module = _load()
    order = ['first', 'second', 'third']
    tied = [
        {'id': 'second', 'confidence': 0.9, 'formatId': 'b'},
        {'id': 'first', 'confidence': 0.9, 'formatId': 'a'},
    ]
    assert module.winner_of(tied, order)['formatId'] == 'a'
    higher = [
        {'id': 'first', 'confidence': 0.5, 'formatId': 'a'},
        {'id': 'third', 'confidence': 0.96, 'formatId': 'c'},
    ]
    assert module.winner_of(higher, order)['formatId'] == 'c'


def test_detection_of_reports_the_pick_by_content_and_by_file_name() -> None:
    module = _load()
    decoded = {
        'detectorOrder': ['agent-trace-detector', 'jsonl-detector', 'trig-detector'],
        'probeNoHint': [
            {'id': 'trig-detector', 'formatId': 'trig', 'confidence': 0.9},
            {'id': 'jsonl-detector', 'formatId': 'jsonl', 'confidence': 0.7},
            {'id': 'agent-trace-detector', 'formatId': 'agent-trace', 'confidence': 0.96},
        ],
        'probeFileName': [
            {'id': 'jsonl-detector', 'formatId': 'jsonl', 'confidence': 0.95},
            {'id': 'agent-trace-detector', 'formatId': 'agent-trace', 'confidence': 0.96},
        ],
    }
    assert module.detection_of(decoded) == {
        'detected': 'agent-trace',
        'confidence': 0.96,
        'byFileName': 'agent-trace',
        'runnersUp': [
            {'formatId': 'trig', 'confidence': 0.9},
            {'formatId': 'jsonl', 'confidence': 0.7},
        ],
    }


def test_scalar_readers_mirror_the_decoder_conversions() -> None:
    module = _load()
    assert module.otlp_scalar({'stringValue': 'chat'}) == 'chat'
    assert module.otlp_scalar({'intValue': 42}) == '42'
    assert module.otlp_scalar({'intValue': '007'}) == '007'
    assert module.otlp_scalar({'doubleValue': 2.0}) == '2'
    assert module.otlp_scalar({'doubleValue': 1.5}) == '1.5'
    assert module.otlp_scalar({'boolValue': False}) == 'false'
    assert module.otlp_scalar({'boolValue': True}) == 'true'
    assert module.otlp_scalar({'intValue': True}) is None
    assert module.otlp_scalar({'doubleValue': True}) is None
    assert module.otlp_scalar({'stringValue': 3}) is None
    assert module.otlp_scalar({'unknown': 'x'}) is None
    assert module.otlp_scalar('plain') is None

    assert module.plain_scalar('text') == 'text'
    assert module.plain_scalar(7) == '7'
    assert module.plain_scalar(2.5) == '2.5'
    assert module.plain_scalar(2.0) == '2'
    assert module.plain_scalar(True) == 'true'
    assert module.plain_scalar(False) == 'false'
    assert module.plain_scalar(None) is None
    assert module.plain_scalar(['x']) is None
    assert module.plain_scalar({'a': 1}) is None


def test_read_attrs_omits_content_attributes_and_counts_them() -> None:
    module = _load()
    otlp = [
        {'key': 'gen_ai.operation.name', 'value': {'stringValue': 'chat'}},
        {'key': 'gen_ai.usage.input_tokens', 'value': {'intValue': '12'}},
        {'key': 'gen_ai.usage.output_tokens', 'value': {'doubleValue': 4.0}},
        {'key': 'gen_ai.input.messages', 'value': {'stringValue': 'secret'}},
        {'key': 'gen_ai.tool.call.arguments', 'value': {'stringValue': '{}'}},
        {'key': 'nested', 'value': {'arrayValue': {'values': []}}},
        {'key': 'missing-value'},
        {'value': {'stringValue': 'no key'}},
        'not-an-entry',
    ]
    attrs, omitted = module.read_attrs(otlp)
    assert attrs == {
        'gen_ai.operation.name': 'chat',
        'gen_ai.usage.input_tokens': '12',
        'gen_ai.usage.output_tokens': '4',
    }
    assert omitted == 2

    plain = {
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.usage.input_tokens': 9,
        'gen_ai.usage.output_tokens': 3,
        'gen_ai.output.messages': 'hidden',
        'gen_ai.system_instructions': 'hidden',
        'nested': {'a': 1},
        'nothing': None,
    }
    attrs, omitted = module.read_attrs(plain)
    assert attrs == {
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.usage.input_tokens': '9',
        'gen_ai.usage.output_tokens': '3',
    }
    assert omitted == 2

    assert module.read_attrs(None) == ({}, 0)
    assert module.read_attrs('bad') == ({}, 0)


def test_status_of_maps_strings_and_otlp_codes() -> None:
    module = _load()
    assert module.status_of(None) == 'unset'
    assert module.status_of('ok') == 'ok'
    assert module.status_of('error') == 'error'
    assert module.status_of('unset') == 'unset'
    assert module.status_of({}) == 'unset'
    assert module.status_of({'code': 0}) == 'unset'
    assert module.status_of({'code': 1}) == 'ok'
    assert module.status_of({'code': 2}) == 'error'
    assert module.status_of('broken') == 'broken'
    with pytest.raises(ValueError):
        module.status_of({'code': 3})


def test_durations_round_to_thousandths_of_a_millisecond() -> None:
    module = _load()
    assert module.format_ms(1_234_567) == '1.235'
    assert module.format_ms(2_000_000) == '2'
    assert module.format_ms(2_500_001) == '2.5'
    assert module.format_ms(1_040_000) == '1.04'
    assert module.format_ms(0) == '0'
    assert module.span_duration({'startTimeUnixNano': '1000', 'endTimeUnixNano': '2000'}) == '0.001'
    assert module.span_duration({'startTimeUnixNano': '2000', 'endTimeUnixNano': '1000'}) is None
    assert module.span_duration({'startTimeUnixNano': '1000'}) is None
    assert module.span_duration({}) is None


def test_token_of_accepts_only_digit_strings() -> None:
    module = _load()
    assert module.token_of({'k': '128'}, 'k') == 128
    assert module.token_of({'k': '0'}, 'k') == 0
    assert module.token_of({'k': 'abc'}, 'k') is None
    assert module.token_of({'k': '-1'}, 'k') is None
    assert module.token_of({'k': ' 1'}, 'k') is None
    assert module.token_of({}, 'k') is None
    assert module.first_present({'a': '', 'b': 'x', 'c': 'y'}, 'a', 'b', 'c') == 'x'
    assert module.first_present({}, 'a') is None


def test_expected_span_projects_labels_and_cells_from_attributes() -> None:
    module = _load()
    attrs = {
        'gen_ai.operation.name': 'chat',
        'gen_ai.request.model': 'deepseek-chat',
        'gen_ai.agent.name': 'planner',
        'gen_ai.tool.name': 'search',
        'error.type': 'rate_limit',
        'gen_ai.usage.input_tokens': '10',
        'gen_ai.usage.output_tokens': '5',
    }
    span = {
        'spanId': 's1',
        'parentSpanId': 'p1',
        'name': 'span-name',
        'status': {'code': 1},
        'startTimeUnixNano': '1000000',
        'endTimeUnixNano': '2000000',
    }
    labels, cells = module.expected_span(span, 'trace-1', attrs)
    assert labels == {
        'traceElement': 'span',
        'traceId': 'trace-1',
        'spanId': 's1',
        'name': 'span-name',
        'operation': 'chat',
        'status': 'ok',
        'contentLevel': 'metadata',
        'parentSpanId': 'p1',
        'model': 'deepseek-chat',
        'agent': 'planner',
        'toolName': 'search',
        'errorType': 'rate_limit',
        'inputTokens': '10',
        'outputTokens': '5',
        'durationMs': '1',
    }
    assert cells == {
        'ordinal': '',
        'traceId': 'trace-1',
        'spanId': 's1',
        'parentSpanId': 'p1',
        'operation': 'chat',
        'status': 'ok',
        'durationMs': '1',
    }

    bare = {'spanId': 's2', 'name': 'chat', 'status': None}
    labels, cells = module.expected_span(bare, 'trace-2', {})
    assert labels == {
        'traceElement': 'span',
        'traceId': 'trace-2',
        'spanId': 's2',
        'name': 'chat',
        'operation': 'chat',
        'status': 'unset',
        'contentLevel': 'metadata',
    }
    assert cells == {
        'ordinal': '',
        'traceId': 'trace-2',
        'spanId': 's2',
        'parentSpanId': '',
        'operation': 'chat',
        'status': 'unset',
        'durationMs': '',
    }


def _otlp_document() -> dict:
    return {
        'resourceSpans': [
            {
                'resource': {
                    'attributes': [{'key': 'service.name', 'value': {'stringValue': 'svc'}}]
                },
                'scopeSpans': [
                    {
                        'scope': {'name': 'scope', 'version': '1.2.3'},
                        'spans': [
                            {
                                'traceId': 't1',
                                'spanId': 'root',
                                'name': 'invoke_agent',
                                'startTimeUnixNano': '1000000',
                                'endTimeUnixNano': '3000000',
                                'status': {'code': 1},
                                'attributes': [
                                    {
                                        'key': 'gen_ai.operation.name',
                                        'value': {'stringValue': 'invoke_agent'},
                                    },
                                    {
                                        'key': 'gen_ai.usage.input_tokens',
                                        'value': {'intValue': '10'},
                                    },
                                ],
                            },
                            {
                                'traceId': 't1',
                                'spanId': 'child',
                                'parentSpanId': 'missing',
                                'name': 'chat',
                                'startTimeUnixNano': '1500000',
                                'endTimeUnixNano': '2000000',
                                'status': {'code': 2},
                                'attributes': [
                                    {
                                        'key': 'gen_ai.input.messages',
                                        'value': {'stringValue': 'secret'},
                                    }
                                ],
                            },
                        ],
                    }
                ],
            }
        ]
    }


def test_trace_expected_from_otlp_aggregates_header_fields() -> None:
    module = _load()
    document = _otlp_document()
    expected, header, provenance = module.trace_expected_from_otlp(document)
    assert provenance == {'service': 'svc', 'scope': 'scope', 'scopeVersion': '1.2.3'}
    assert [item['spanId'] for item in expected] == ['root', 'child']
    assert expected[0]['orphan'] is False
    assert expected[1]['orphan'] is True
    assert expected[1]['labels']['orphan'] == 'true'
    assert header == {
        'traceElement': 'header',
        'spanCount': '2',
        'traceCount': '1',
        'errorCount': '1',
        'orphanCount': '1',
        'contentLevel': 'metadata',
        'traceId': 't1',
        'durationMs': '2',
        'inputTokens': '10',
        'contentOmitted': '1',
    }

    multi = _otlp_document()
    multi['resourceSpans'][0]['scopeSpans'][0]['spans'][1]['traceId'] = 't2'
    _, header_multi, _ = module.trace_expected_from_otlp(multi)
    assert header_multi['traceCount'] == '2'
    assert 'traceId' not in header_multi

    empty = module.trace_expected_from_otlp({'resourceSpans': []})
    assert empty[0] == []
    assert empty[1] == {
        'traceElement': 'header',
        'spanCount': '0',
        'traceCount': '0',
        'errorCount': '0',
        'orphanCount': '0',
        'contentLevel': 'metadata',
    }
    assert empty[2] == {'service': None, 'scope': None, 'scopeVersion': None}


def test_trace_readback_otlp_compares_header_labels_and_positional_cells() -> None:
    module = _load()
    document = _otlp_document()
    expected, header, _ = module.trace_expected_from_otlp(document)
    text = json.dumps(document)
    chunks = [
        {'id': 'trace-header', 'kind': 'block', 'span': {'start': 0, 'end': 0}, 'text': '', 'labels': header},
        {
            'id': 'span-1',
            'kind': 'row',
            'span': {'start': 0, 'end': 0},
            'text': '',
            'labels': expected[0]['labels'],
            'cells': {**expected[0]['cells'], 'ordinal': '1'},
        },
        {
            'id': 'span-2',
            'kind': 'row',
            'span': {'start': 0, 'end': 0},
            'text': '',
            'labels': expected[1]['labels'],
            'cells': {**expected[1]['cells'], 'ordinal': '2'},
        },
    ]
    readback = module.trace_readback_otlp(text, {'chunks': chunks})
    assert readback['header'] is True
    assert readback['expectedSpans'] == 2
    assert readback['spansMatched'] == 2
    assert readback['cellsMatched'] == 2
    assert readback['contentOmitted'] == 1
    assert readback['durationMs'] == '2'
    assert readback['isomorphic'] is True

    swapped = [chunks[0], {**chunks[1], 'cells': {**chunks[1]['cells'], 'ordinal': '2'}}, chunks[2]]
    bad = module.trace_readback_otlp(text, {'chunks': swapped})
    assert bad['cellsMatched'] == -1
    assert bad['isomorphic'] is False

    no_header = module.trace_readback_otlp(text, {'chunks': chunks[1:]})
    assert no_header['header'] is False
    assert no_header['isomorphic'] is False


def test_trace_readback_jsonl_requires_one_plain_span_per_line() -> None:
    module = _load()
    lines = [
        {'traceId': 't', 'spanId': 's1', 'name': 'invoke_agent', 'status': 'ok'},
        {
            'traceId': 't',
            'spanId': 's2',
            'name': 'chat',
            'status': 'error',
            'attributes': {'gen_ai.usage.output_tokens': 4, 'gen_ai.input.messages': 'secret'},
        },
    ]
    text = '\n'.join(json.dumps(line) for line in lines) + '\n'
    chunks = []
    for index, line in enumerate(module.jsonl_spans(text)):
        attrs, _ = module.read_attrs(line.get('attributes'))
        labels, cells = module.expected_span(line, line['traceId'], attrs)
        chunks.append(
            {
                'id': f'span-{index + 1}',
                'kind': 'row',
                'span': {'start': 0, 'end': 0},
                'text': '',
                'labels': labels,
                'cells': {**cells, 'ordinal': str(index + 1)},
            }
        )
    readback = module.trace_readback_jsonl(text, {'chunks': chunks})
    assert readback == {
        'header': True,
        'expectedSpans': 2,
        'spansMatched': 2,
        'cellsMatched': 2,
        'isomorphic': True,
    }
    with_header = module.trace_readback_jsonl(
        text, {'chunks': [{'id': 'h', 'labels': {'traceElement': 'header', 'spanCount': '2'}}] + chunks}
    )
    assert with_header['header'] is False
    assert with_header['isomorphic'] is False


def _codegraph_fixture() -> tuple[dict, list[dict]]:
    node = {
        'id': 'n1',
        'qualifiedName': 'pkg.f',
        'kind': 'function',
        'language': 'typescript',
        'file': 'src/a.ts',
        'startLine': 1,
        'endLine': 3,
        'startColumn': 0,
        'endColumn': 20,
        'signature': 'f(): number',
        'doc': 'Adds one.',
    }
    edge = {
        'source': 'n1',
        'target': 'n1',
        'kind': 'calls',
        'resolution': 'exact',
        'confidence': 0.75,
        'resolvedBy': 'exact-match',
        'callSite': {'file': 'src/a.ts', 'startLine': 2, 'startColumn': 4},
    }
    envelope = {
        'schemaVersion': 1,
        'generatedBy': 'tool@1.0.0',
        'language': 'typescript',
        'repo': 'demo',
        'revision': 'abc123',
        'generatedAt': '2026-01-01T00:00:00Z',
        'nodes': [node],
        'edges': [edge],
    }
    header_labels = {
        'graphElement': 'header',
        'schemaVersion': '1',
        'nodeCount': '1',
        'edgeCount': '1',
        'generatedBy': 'tool@1.0.0',
        'language': 'typescript',
        'repo': 'demo',
        'revision': 'abc123',
        'generatedAt': '2026-01-01T00:00:00Z',
    }
    node_labels = {
        'graphElement': 'node',
        'symbolId': 'n1',
        'qualifiedName': 'pkg.f',
        'kind': 'function',
        'language': 'typescript',
        'file': 'src/a.ts',
        'startLine': '1',
        'endLine': '3',
        'startColumn': '0',
        'endColumn': '20',
        'signature': 'f(): number',
        'doc': 'Adds one.',
    }
    edge_labels = {
        'graphElement': 'edge',
        'source': 'n1',
        'target': 'n1',
        'kind': 'calls',
        'resolution': 'exact',
        'confidence': '0.75',
        'resolvedBy': 'exact-match',
        'callSiteFile': 'src/a.ts',
        'callSiteStartLine': '2',
        'callSiteStartColumn': '4',
    }
    chunks = [
        {'id': 'header', 'labels': header_labels, 'text': '{}'},
        {'id': 'node-1', 'labels': node_labels, 'text': json.dumps(node)},
        {'id': 'edge-1', 'labels': edge_labels, 'text': json.dumps(edge)},
    ]
    return envelope, chunks


def test_codegraph_readback_reconstructs_nodes_edges_and_header() -> None:
    module = _load()
    envelope, chunks = _codegraph_fixture()
    text = json.dumps(envelope)
    readback = module.codegraph_readback(text, {'chunks': chunks})
    assert readback == {
        'header': True,
        'expectedNodes': 1,
        'expectedEdges': 1,
        'nodesMatched': 1,
        'edgesMatched': 1,
        'anchorsParseAsSourceObjects': 2,
        'isomorphic': True,
        'edgesByKind': {'calls': 1},
        'provenance': {'generatedBy': 'tool@1.0.0', 'repo': 'demo', 'revision': 'abc123'},
    }

    wrong_kind = json.loads(json.dumps(chunks))
    wrong_kind[1]['labels']['kind'] = 'class'
    bad_node = module.codegraph_readback(text, {'chunks': wrong_kind})
    assert bad_node['nodesMatched'] == 0
    assert bad_node['isomorphic'] is False

    wrong_header = json.loads(json.dumps(chunks))
    wrong_header[0]['labels']['nodeCount'] = '9'
    bad_header = module.codegraph_readback(text, {'chunks': wrong_header})
    assert bad_header['header'] is False
    assert bad_header['isomorphic'] is False

    unparsable_anchor = json.loads(json.dumps(chunks))
    unparsable_anchor[2]['text'] = 'not json'
    bad_anchor = module.codegraph_readback(text, {'chunks': unparsable_anchor})
    assert bad_anchor['anchorsParseAsSourceObjects'] == 1
    assert bad_anchor['isomorphic'] is False


def test_canonical_helpers_tolerate_missing_optional_fields() -> None:
    module = _load()
    assert module.canonical_node({'id': 'n', 'qualifiedName': 'q', 'kind': 'class'}) == {
        'symbolId': 'n',
        'qualifiedName': 'q',
        'kind': 'class',
        'language': None,
        'file': None,
        'startLine': None,
        'endLine': None,
        'startColumn': None,
        'endColumn': None,
        'signature': None,
        'doc': None,
    }
    assert module.canonical_edge({'source': 'a', 'target': 'b', 'kind': 'imports'}) == {
        'source': 'a',
        'target': 'b',
        'kind': 'imports',
        'resolution': None,
        'confidence': None,
        'resolvedBy': None,
        'callSiteFile': None,
        'callSiteStartLine': None,
        'callSiteStartColumn': None,
    }
    assert module.node_from_labels({'symbolId': 'n', 'startLine': '4'})['startLine'] == 4
    assert module.edge_from_labels({'confidence': '0.25', 'callSiteStartLine': '8', 'callSiteStartColumn': '2'}) == {
        'source': None,
        'target': None,
        'kind': None,
        'resolution': None,
        'confidence': 0.25,
        'resolvedBy': None,
        'callSiteFile': None,
        'callSiteStartLine': 8,
        'callSiteStartColumn': 2,
    }


def test_render_prints_one_line_per_fixture_and_the_totals() -> None:
    module = _load()
    reading = {
        'fixtures': {
            'sample.json': {
                'formatId': 'codegraph',
                'chunks': 3,
                'refusals': 0,
                'readback': {'isomorphic': True},
                'detection': {
                    'detected': 'codegraph',
                    'confidence': 0.93,
                    'byFileName': 'codegraph',
                    'runnersUp': [{'formatId': 'trig', 'confidence': 0.9}],
                },
            }
        },
        'totals': {
            'fixtures': 1,
            'chunks': 3,
            'refusals': 0,
            'spanContractViolations': 0,
            'isomorphic': True,
        },
    }
    text = module.render(reading)
    assert text.startswith('Derived input read-back')
    assert 'sample.json' in text
    assert 'detected codegraph at 0.93' in text
    assert 'totals: fixtures 1, chunks 3, refusals 0, span contract violations 0, isomorphic True' in text


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_decodes_every_third_party_fixture(reading: dict) -> None:
    assert reading['source'] == 'tools/fixtures/derived: third-party generated fixtures'
    assert reading['decoders'] == ['codegraph', 'agent-trace']
    assert reading['totals'] == {
        'fixtures': 3,
        'chunks': 29,
        'refusals': 0,
        'spanContractViolations': 0,
        'isomorphic': True,
    }
    assert reading['crossShape'] == {'otlpMatchesJsonlSpans': True, 'spans': 4}
    assert len(reading['invariants']) == 5
    assert len(reading['knownLimits']) == 2

    codegraph = reading['fixtures']['codegraph-sample.json']
    assert codegraph['formatId'] == 'codegraph'
    assert codegraph['chars'] == 5449
    assert codegraph['chunks'] == 20
    assert codegraph['refusals'] == 0
    assert codegraph['kinds'] == {'block': 1, 'symbol': 19}
    assert codegraph['spanContractViolations'] == []
    assert codegraph['detection'] == {
        'detected': 'codegraph',
        'confidence': 0.93,
        'byFileName': 'codegraph',
        'runnersUp': [{'formatId': 'trig', 'confidence': 0.9}],
    }
    assert codegraph['readback'] == {
        'header': True,
        'expectedNodes': 7,
        'expectedEdges': 12,
        'nodesMatched': 7,
        'edgesMatched': 12,
        'anchorsParseAsSourceObjects': 19,
        'isomorphic': True,
        'edgesByKind': {'calls': 4, 'contains': 5, 'imports': 3},
        'provenance': {
            'generatedBy': '@colbymchenry/codegraph@1.6.7',
            'repo': 'cortex-codegraph-fixture',
            'revision': '8dd6a80',
        },
    }

    otlp = reading['fixtures']['agent-trace-sample.otlp.json']
    assert otlp['formatId'] == 'agent-trace'
    assert otlp['chars'] == 5882
    assert otlp['chunks'] == 5
    assert otlp['refusals'] == 0
    assert otlp['kinds'] == {'block': 1, 'row': 4}
    assert otlp['spanContractViolations'] == []
    assert otlp['detection'] == {
        'detected': 'agent-trace',
        'confidence': 0.93,
        'byFileName': 'agent-trace',
        'runnersUp': [{'formatId': 'trig', 'confidence': 0.9}],
    }
    assert otlp['readback'] == {
        'header': True,
        'expectedSpans': 4,
        'spansMatched': 4,
        'cellsMatched': 4,
        'contentOmitted': 2,
        'durationMs': '1.04',
        'isomorphic': True,
        'provenance': {
            'service': 'cortex-agent-demo',
            'scope': 'cortex-demo-agent',
            'scopeVersion': '1.0.0',
        },
    }

    jsonl = reading['fixtures']['agent-trace-sample.jsonl']
    assert jsonl['formatId'] == 'agent-trace'
    assert jsonl['chars'] == 1689
    assert jsonl['chunks'] == 4
    assert jsonl['refusals'] == 0
    assert jsonl['kinds'] == {'row': 4}
    assert jsonl['spanContractViolations'] == []
    assert jsonl['detection'] == {
        'detected': 'agent-trace',
        'confidence': 0.96,
        'byFileName': 'agent-trace',
        'runnersUp': [
            {'formatId': 'trig', 'confidence': 0.9},
            {'formatId': 'jsonl', 'confidence': 0.7},
        ],
    }
    assert jsonl['readback'] == {
        'header': True,
        'expectedSpans': 4,
        'spansMatched': 4,
        'cellsMatched': 4,
        'isomorphic': True,
    }


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['source'] == 'tools/fixtures/derived: third-party generated fixtures'
    assert evidence['decoders'] == ['codegraph', 'agent-trace']
    assert evidence['totals'] == {
        'fixtures': 3,
        'chunks': 29,
        'refusals': 0,
        'spanContractViolations': 0,
        'isomorphic': True,
    }
    assert evidence['crossShape'] == {'otlpMatchesJsonlSpans': True, 'spans': 4}
    assert evidence['fixtures']['codegraph-sample.json']['readback'] == {
        'header': True,
        'expectedNodes': 7,
        'expectedEdges': 12,
        'nodesMatched': 7,
        'edgesMatched': 12,
        'anchorsParseAsSourceObjects': 19,
        'isomorphic': True,
        'edgesByKind': {'calls': 4, 'contains': 5, 'imports': 3},
        'provenance': {
            'generatedBy': '@colbymchenry/codegraph@1.6.7',
            'repo': 'cortex-codegraph-fixture',
            'revision': '8dd6a80',
        },
    }
    assert evidence['fixtures']['agent-trace-sample.otlp.json']['readback']['isomorphic'] is True
    assert evidence['fixtures']['agent-trace-sample.otlp.json']['readback']['contentOmitted'] == 2
    assert evidence['fixtures']['agent-trace-sample.jsonl']['readback']['isomorphic'] is True
    assert evidence['fixtures']['agent-trace-sample.jsonl']['detection'] == {
        'detected': 'agent-trace',
        'confidence': 0.96,
        'byFileName': 'agent-trace',
        'runnersUp': [
            {'formatId': 'trig', 'confidence': 0.9},
            {'formatId': 'jsonl', 'confidence': 0.7},
        ],
    }
