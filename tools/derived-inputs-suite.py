#!/usr/bin/env python3
"""Structural read-back for the two derived inputs (`codegraph`, `agent-trace`).

Neither format has a W3C conformance suite: they are exchange shapes produced by third-party
analysers and runtimes. The acceptance method replaces a suite with two checks that do not
certify themselves:

1. **Third-party fixtures.** `tools/fixtures/derived/` carries a code graph exported from a real
   `@colbymchenry/codegraph` index (via `tools/codegraph-export.py`) and an OTLP JSON trace
   serialised by the real OpenTelemetry JS SDK (`otlp-transformer`'s `JsonTraceSerializer`), plus
   a flat JSONL projection of the same spans. Provenance is read back from the fixtures
   themselves (the tool version recorded in the index, the resource/scope names in the export).
2. **Structural isomorphism read-back.** Every fixture is decoded by the built `cortex-io`
   registry; the script checks the chunk contract (unique ids, spans in bounds, `text` equals the
   code-point slice) and then reconstructs the graph / trace from the emitted labels and cells,
   comparing it with an independently parsed copy of the source. Detection is checked as well:
   the highest-confidence probe (ties by registration order, the rule `ingest` uses) must pick
   the expected format.

The reading is written to JSON so `tools/__tests__/test_derived_inputs.py` can pin it against the
copy committed in `cortex-docs/evidence/derived-inputs.json`.
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'derived'

FIXTURE_FORMATS = (
    ('codegraph-sample.json', 'codegraph'),
    ('agent-trace-sample.otlp.json', 'agent-trace'),
    ('agent-trace-sample.jsonl', 'agent-trace'),
)

#: Attribute keys the decoder treats as content and never copies into labels or cells.
CONTENT_ATTRIBUTES = frozenset(
    {
        'gen_ai.input.messages',
        'gen_ai.output.messages',
        'gen_ai.request.messages',
        'gen_ai.response.messages',
        'gen_ai.system_instructions',
        'gen_ai.tool.call.arguments',
        'gen_ai.tool.call.result',
        'gen_ai.prompt',
        'gen_ai.completion',
        'gen_ai.content.prompt',
        'gen_ai.content.completion',
        'input.value',
        'output.value',
    }
)

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const jobs = JSON.parse(readFileSync(0, 'utf8'));
const detectorOrder = registry.detectors().map((detector) => detector.id);
const out = jobs.map((job) => {
  const resolved = registry.resolve(job.formatId, '1');
  if (!resolved.ok) return { key: job.key, resolveFailure: resolved.refusal };
  const bytes = new TextEncoder().encode(job.text);
  const outcome = resolved.value.decoder.decode(
    { ref: { uri: job.uri, tenant: 'T', workspace: 'W' }, bytes },
    { sourceHash: 'h', graph: 'g' },
  );
  const probe = (hint) =>
    registry
      .detectors()
      .map((detector) => ({ id: detector.id, result: detector.probe(bytes, hint) }))
      .filter((entry) => entry.result.ok)
      .map((entry) => ({
        id: entry.id,
        formatId: entry.result.formatId,
        confidence: entry.result.confidence,
      }));
  return {
    key: job.key,
    detectorOrder,
    chunks: outcome.chunks.map((chunk) => ({
      id: chunk.id,
      kind: chunk.kind,
      span: chunk.span,
      text: chunk.text,
      cells: chunk.cells ?? null,
      labels: chunk.labels ?? {},
    })),
    refusals: outcome.refusals,
    probeNoHint: probe({}),
    probeFileName: probe({ fileName: job.fileName }),
  };
});
process.stdout.write(JSON.stringify(out));
"""


def read_jobs() -> list[dict]:
    jobs = []
    for name, format_id in FIXTURE_FORMATS:
        jobs.append(
            {
                'key': name,
                'formatId': format_id,
                'fileName': name,
                'uri': f'https://example.invalid/derived/{name}',
                'text': (FIXTURES / name).read_text(encoding='utf-8'),
            }
        )
    return jobs


def run_node(jobs: list[dict]) -> dict[str, dict]:
    done = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=json.dumps(jobs),
        capture_output=True,
        text=True,
        timeout=180,
    )
    if done.returncode != 0:
        raise RuntimeError(f'node driver failed ({done.returncode}): {done.stderr[:2000]}')
    return {row['key']: row for row in json.loads(done.stdout)}


def winner_of(probes: list[dict], detector_order: list[str]) -> dict:
    """The pick `ingest` makes: highest confidence, ties to the earlier-registered detector."""
    best = None
    for index, probe in enumerate(probes):
        rank = (probe['confidence'], -detector_order.index(probe['id']))
        if best is None or rank > best[0]:
            best = (rank, probe)
    assert best is not None
    return best[1]


def detection_of(decoded: dict) -> dict:
    probes = decoded['probeNoHint']
    chosen = winner_of(probes, decoded['detectorOrder'])
    by_file = winner_of(decoded['probeFileName'], decoded['detectorOrder'])
    runners_up = sorted(
        (
            {'formatId': probe['formatId'], 'confidence': probe['confidence']}
            for probe in probes
            if probe['id'] != chosen['id']
        ),
        key=lambda row: (-row['confidence'], row['formatId']),
    )
    return {
        'detected': chosen['formatId'],
        'confidence': chosen['confidence'],
        'byFileName': by_file['formatId'],
        'runnersUp': runners_up,
    }


def check_chunks(text: str, decoded: dict) -> list[str]:
    if 'resolveFailure' in decoded:
        return [f"resolve failed: {decoded['resolveFailure']}"]
    problems: list[str] = []
    seen: set[str] = set()
    for chunk in decoded['chunks']:
        if chunk['id'] in seen:
            problems.append(f"duplicate chunk id {chunk['id']}")
        seen.add(chunk['id'])
        span = chunk['span']
        if not (0 <= span['start'] <= span['end'] <= len(text)):
            problems.append(f"{chunk['id']}: span {span} outside 0..{len(text)}")
            continue
        if text[span['start'] : span['end']] != chunk['text']:
            problems.append(f"{chunk['id']}: text does not equal the span slice")
        if chunk['kind'] not in ('block', 'turn', 'row', 'symbol'):
            problems.append(f"{chunk['id']}: unknown chunk kind {chunk['kind']}")
    return problems


def _label_key(item: dict) -> str:
    return json.dumps(item, sort_keys=True)


def _matched(left: list[dict], right: list[dict]) -> int:
    return sum((Counter(map(_label_key, left)) & Counter(map(_label_key, right))).values())


def canonical_node(node: dict) -> dict:
    return {
        'symbolId': node.get('id'),
        'qualifiedName': node.get('qualifiedName'),
        'kind': node.get('kind'),
        'language': node.get('language'),
        'file': node.get('file'),
        'startLine': node.get('startLine'),
        'endLine': node.get('endLine'),
        'startColumn': node.get('startColumn'),
        'endColumn': node.get('endColumn'),
        'signature': node.get('signature'),
        'doc': node.get('doc'),
    }


def node_from_labels(labels: dict) -> dict:
    def opt_int(key: str):
        return int(labels[key]) if key in labels else None

    return {
        'symbolId': labels.get('symbolId'),
        'qualifiedName': labels.get('qualifiedName'),
        'kind': labels.get('kind'),
        'language': labels.get('language'),
        'file': labels.get('file'),
        'startLine': opt_int('startLine'),
        'endLine': opt_int('endLine'),
        'startColumn': opt_int('startColumn'),
        'endColumn': opt_int('endColumn'),
        'signature': labels.get('signature'),
        'doc': labels.get('doc'),
    }


def canonical_edge(edge: dict) -> dict:
    call = edge.get('callSite') or {}
    return {
        'source': edge.get('source'),
        'target': edge.get('target'),
        'kind': edge.get('kind'),
        'resolution': edge.get('resolution'),
        'confidence': edge.get('confidence'),
        'resolvedBy': edge.get('resolvedBy'),
        'callSiteFile': call.get('file'),
        'callSiteStartLine': call.get('startLine'),
        'callSiteStartColumn': call.get('startColumn'),
    }


def edge_from_labels(labels: dict) -> dict:
    return {
        'source': labels.get('source'),
        'target': labels.get('target'),
        'kind': labels.get('kind'),
        'resolution': labels.get('resolution'),
        'confidence': float(labels['confidence']) if 'confidence' in labels else None,
        'resolvedBy': labels.get('resolvedBy'),
        'callSiteFile': labels.get('callSiteFile'),
        'callSiteStartLine': int(labels['callSiteStartLine']) if 'callSiteStartLine' in labels else None,
        'callSiteStartColumn': (
            int(labels['callSiteStartColumn']) if 'callSiteStartColumn' in labels else None
        ),
    }


def codegraph_readback(text: str, decoded: dict) -> dict:
    envelope = json.loads(text)
    chunks = decoded['chunks']
    header_chunks = [c for c in chunks if c['labels'].get('graphElement') == 'header']
    node_chunks = [c for c in chunks if c['labels'].get('graphElement') == 'node']
    edge_chunks = [c for c in chunks if c['labels'].get('graphElement') == 'edge']
    expected_nodes = [canonical_node(node) for node in envelope['nodes']]
    actual_nodes = [node_from_labels(chunk['labels']) for chunk in node_chunks]
    expected_edges = [canonical_edge(edge) for edge in envelope['edges']]
    actual_edges = [edge_from_labels(chunk['labels']) for chunk in edge_chunks]
    header = header_chunks[0]['labels'] if len(header_chunks) == 1 else {}
    expected_header = {
        'graphElement': 'header',
        'schemaVersion': str(envelope['schemaVersion']),
        'nodeCount': str(len(envelope['nodes'])),
        'edgeCount': str(len(envelope['edges'])),
        'generatedBy': envelope.get('generatedBy'),
        'language': envelope.get('language'),
        'repo': envelope.get('repo'),
        'revision': envelope.get('revision'),
        'generatedAt': envelope.get('generatedAt'),
    }
    expected_header = {key: value for key, value in expected_header.items() if value is not None}
    source_objects = {
        json.dumps(item, sort_keys=True): index
        for index, item in enumerate(envelope['nodes'] + envelope['edges'])
    }
    anchored = 0
    for chunk in node_chunks + edge_chunks:
        try:
            parsed = json.loads(chunk['text'])
        except json.JSONDecodeError:
            continue
        if json.dumps(parsed, sort_keys=True) in source_objects:
            anchored += 1
    nodes_matched = _matched(expected_nodes, actual_nodes)
    edges_matched = _matched(expected_edges, actual_edges)
    return {
        'header': len(header_chunks) == 1 and header == expected_header,
        'expectedNodes': len(expected_nodes),
        'expectedEdges': len(expected_edges),
        'nodesMatched': nodes_matched,
        'edgesMatched': edges_matched,
        'anchorsParseAsSourceObjects': anchored,
        'isomorphic': (
            nodes_matched == len(expected_nodes)
            and edges_matched == len(expected_edges)
            and len(actual_nodes) == len(expected_nodes)
            and len(actual_edges) == len(expected_edges)
            and anchored == len(expected_nodes) + len(expected_edges)
            and len(header_chunks) == 1
            and header == expected_header
        ),
        'edgesByKind': dict(sorted(Counter(edge['kind'] for edge in envelope['edges']).items())),
        'provenance': {
            'generatedBy': envelope.get('generatedBy'),
            'repo': envelope.get('repo'),
            'revision': envelope.get('revision'),
        },
    }


def _js_number(value: float | int) -> str:
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, float):
        return repr(value)
    return str(value)


def otlp_scalar(value) -> str | None:
    if not isinstance(value, dict):
        return None
    if isinstance(value.get('stringValue'), str):
        return value['stringValue']
    if isinstance(value.get('intValue'), (int, str)) and not isinstance(value.get('intValue'), bool):
        return str(value['intValue'])
    if isinstance(value.get('doubleValue'), (int, float)) and not isinstance(
        value.get('doubleValue'), bool
    ):
        return _js_number(value['doubleValue'])
    if isinstance(value.get('boolValue'), bool):
        return 'true' if value['boolValue'] else 'false'
    return None


def plain_scalar(value) -> str | None:
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, (int, float)):
        return _js_number(value)
    return None


def read_attrs(raw) -> tuple[dict[str, str], int]:
    attrs: dict[str, str] = {}
    omitted = 0
    if isinstance(raw, list):
        for entry in raw:
            if not isinstance(entry, dict) or not isinstance(entry.get('key'), str):
                continue
            key = entry['key']
            if key in CONTENT_ATTRIBUTES:
                omitted += 1
                continue
            scalar = otlp_scalar(entry.get('value'))
            if scalar is not None:
                attrs[key] = scalar
        return attrs, omitted
    if isinstance(raw, dict):
        for key, value in raw.items():
            if key in CONTENT_ATTRIBUTES:
                omitted += 1
                continue
            scalar = plain_scalar(value)
            if scalar is not None:
                attrs[key] = scalar
    return attrs, omitted


def status_of(raw) -> str:
    if raw is None:
        return 'unset'
    if isinstance(raw, str):
        return raw
    code = raw.get('code') if isinstance(raw, dict) else None
    if code is None or code == 0:
        return 'unset'
    if code == 1:
        return 'ok'
    if code == 2:
        return 'error'
    raise ValueError(f'invalid OTLP status code {code!r}')


def nanos_of(value) -> int | None:
    if value is None:
        return None
    return int(value)


def format_ms(diff_nanos: int) -> str:
    millis = diff_nanos / 1_000_000
    rounded = math.floor(millis * 1000 + 0.5) / 1000
    return _js_number(rounded)


def span_duration(span: dict) -> str | None:
    start = nanos_of(span.get('startTimeUnixNano'))
    end = nanos_of(span.get('endTimeUnixNano'))
    if start is None or end is None or end < start:
        return None
    return format_ms(end - start)


def first_present(attrs: dict[str, str], *keys: str) -> str | None:
    for key in keys:
        value = attrs.get(key)
        if value is not None and value != '':
            return value
    return None


def token_of(attrs: dict[str, str], key: str) -> int | None:
    raw = attrs.get(key)
    if raw is None or not raw.isdigit():
        return None
    return int(raw)


def expected_span(span: dict, trace_id: str, attrs: dict[str, str]) -> tuple[dict, dict]:
    name = span['name']
    operation = first_present(attrs, 'gen_ai.operation.name') or name
    status = status_of(span.get('status'))
    duration = span_duration(span)
    labels = {
        'traceElement': 'span',
        'traceId': trace_id,
        'spanId': span['spanId'],
        'name': name,
        'operation': operation,
        'status': status,
        'contentLevel': 'metadata',
    }
    if span.get('parentSpanId'):
        labels['parentSpanId'] = span['parentSpanId']
    model = first_present(attrs, 'gen_ai.request.model', 'gen_ai.response.model')
    if model is not None:
        labels['model'] = model
    agent = first_present(attrs, 'gen_ai.agent.name')
    if agent is not None:
        labels['agent'] = agent
    tool = first_present(attrs, 'gen_ai.tool.name')
    if tool is not None:
        labels['toolName'] = tool
    error_type = first_present(attrs, 'error.type')
    if error_type is not None:
        labels['errorType'] = error_type
    input_tokens = token_of(attrs, 'gen_ai.usage.input_tokens')
    if input_tokens is not None:
        labels['inputTokens'] = str(input_tokens)
    output_tokens = token_of(attrs, 'gen_ai.usage.output_tokens')
    if output_tokens is not None:
        labels['outputTokens'] = str(output_tokens)
    if duration is not None:
        labels['durationMs'] = duration
    cells = {
        'ordinal': '',
        'traceId': trace_id,
        'spanId': span['spanId'],
        'parentSpanId': span.get('parentSpanId') or '',
        'operation': operation,
        'status': status,
        'durationMs': duration or '',
    }
    return labels, cells


def flatten_otlp(document: dict) -> tuple[list[dict], dict]:
    spans: list[dict] = []
    service = None
    scope_name = None
    scope_version = None
    for resource in document.get('resourceSpans', []):
        for attribute in resource.get('resource', {}).get('attributes', []):
            if attribute.get('key') == 'service.name':
                service = otlp_scalar(attribute.get('value'))
        for scope in resource.get('scopeSpans', []):
            info = scope.get('scope', {})
            scope_name = info.get('name', scope_name)
            scope_version = info.get('version', scope_version)
            for span in scope.get('spans', []):
                spans.append(span)
    return spans, {'service': service, 'scope': scope_name, 'scopeVersion': scope_version}


def trace_expected_from_otlp(document: dict) -> tuple[list[dict], dict, dict]:
    spans, provenance = flatten_otlp(document)
    expected: list[dict] = []
    trace_ids: set[str] = set()
    span_ids = {span['spanId'] for span in spans}
    total_input = 0
    total_output = 0
    seen_input = False
    seen_output = False
    content_omitted = 0
    error_count = 0
    orphan_count = 0
    starts: list[int] = []
    ends: list[int] = []
    for span in spans:
        attrs, omitted = read_attrs(span.get('attributes'))
        content_omitted += omitted
        labels, cells = expected_span(span, span.get('traceId', ''), attrs)
        parent = span.get('parentSpanId')
        orphan = bool(parent) and parent not in span_ids
        if orphan:
            labels['orphan'] = 'true'
            orphan_count += 1
        expected.append(
            {
                'traceId': span.get('traceId', ''),
                'spanId': span['spanId'],
                'parentSpanId': parent or '',
                'labels': labels,
                'cells': cells,
                'orphan': orphan,
                'inputTokens': token_of(attrs, 'gen_ai.usage.input_tokens'),
                'outputTokens': token_of(attrs, 'gen_ai.usage.output_tokens'),
            }
        )
        trace_ids.add(span.get('traceId', ''))
        if labels['status'] == 'error':
            error_count += 1
        input_value = token_of(attrs, 'gen_ai.usage.input_tokens')
        if input_value is not None:
            total_input += input_value
            seen_input = True
        output_value = token_of(attrs, 'gen_ai.usage.output_tokens')
        if output_value is not None:
            total_output += output_value
            seen_output = True
        start = nanos_of(span.get('startTimeUnixNano'))
        end = nanos_of(span.get('endTimeUnixNano'))
        if start is not None:
            starts.append(start)
        if end is not None:
            ends.append(end)
    header = {
        'traceElement': 'header',
        'spanCount': str(len(spans)),
        'traceCount': str(len(trace_ids)),
        'errorCount': str(error_count),
        'orphanCount': str(orphan_count),
        'contentLevel': 'metadata',
    }
    if len(trace_ids) == 1:
        header['traceId'] = next(iter(trace_ids))
    if starts and ends and max(ends) >= min(starts):
        header['durationMs'] = format_ms(max(ends) - min(starts))
    if seen_input:
        header['inputTokens'] = str(total_input)
    if seen_output:
        header['outputTokens'] = str(total_output)
    if content_omitted:
        header['contentOmitted'] = str(content_omitted)
    return expected, header, provenance


def compare_span_chunks(chunks: list[dict], expected: list[dict]) -> tuple[int, int]:
    labelled = [chunk for chunk in chunks if chunk['labels'].get('traceElement') == 'span']
    labels_matched = _matched(
        [item['labels'] for item in expected], [chunk['labels'] for chunk in labelled]
    )
    cells_matched = _matched(
        [{**item['cells'], 'ordinal': ''} for item in expected],
        [{**chunk['cells'], 'ordinal': ''} for chunk in labelled],
    )
    # Ordinals are positional, so they are excluded from the multiset key and checked in order.
    ordered = all(
        chunk['cells'] is not None and chunk['cells'].get('ordinal') == str(index + 1)
        for index, chunk in enumerate(labelled)
    )
    return labels_matched, cells_matched if ordered else -1


def trace_readback_otlp(text: str, decoded: dict) -> dict:
    document = json.loads(text)
    expected, expected_header, provenance = trace_expected_from_otlp(document)
    chunks = decoded['chunks']
    header_chunks = [chunk for chunk in chunks if chunk['labels'].get('traceElement') == 'header']
    labels_matched, cells_matched = compare_span_chunks(chunks, expected)
    header = header_chunks[0]['labels'] if len(header_chunks) == 1 else {}
    return {
        'header': len(header_chunks) == 1 and header == expected_header,
        'expectedSpans': len(expected),
        'spansMatched': labels_matched,
        'cellsMatched': cells_matched,
        'contentOmitted': int(expected_header.get('contentOmitted', '0')),
        'durationMs': expected_header.get('durationMs'),
        'isomorphic': (
            len(header_chunks) == 1
            and header == expected_header
            and labels_matched == len(expected)
            and cells_matched == len(expected)
        ),
        'provenance': provenance,
    }


def jsonl_spans(text: str) -> list[dict]:
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def trace_readback_jsonl(text: str, decoded: dict) -> dict:
    lines = jsonl_spans(text)
    expected: list[dict] = []
    for span in lines:
        attrs, _ = read_attrs(span.get('attributes'))
        labels, cells = expected_span(span, span.get('traceId', ''), attrs)
        expected.append({'labels': labels, 'cells': cells})
    chunks = decoded['chunks']
    header_chunks = [chunk for chunk in chunks if chunk['labels'].get('traceElement') == 'header']
    labels_matched, cells_matched = compare_span_chunks(chunks, expected)
    return {
        'header': not header_chunks,
        'expectedSpans': len(expected),
        'spansMatched': labels_matched,
        'cellsMatched': cells_matched,
        'isomorphic': (
            not header_chunks and labels_matched == len(expected) and cells_matched == len(expected)
        ),
    }


def build_reading() -> dict:
    jobs = read_jobs()
    decoded_by_key = run_node(jobs)
    by_key = {job['key']: job for job in jobs}
    fixtures: dict[str, dict] = {}
    span_problems: dict[str, list[str]] = {}
    for name, format_id in FIXTURE_FORMATS:
        text = by_key[name]['text']
        decoded = decoded_by_key[name]
        problems = check_chunks(text, decoded)
        span_problems[name] = problems
        entry = {
            'formatId': format_id,
            'chars': len(text),
            'chunks': len(decoded['chunks']),
            'refusals': len(decoded['refusals']),
            'kinds': dict(sorted(Counter(chunk['kind'] for chunk in decoded['chunks']).items())),
            'detection': detection_of(decoded),
            'spanContractViolations': problems,
        }
        if format_id == 'codegraph':
            entry['readback'] = codegraph_readback(text, decoded)
        elif name.endswith('.jsonl'):
            entry['readback'] = trace_readback_jsonl(text, decoded)
        else:
            entry['readback'] = trace_readback_otlp(text, decoded)
        fixtures[name] = entry
    otlp_labels = sorted(
        _label_key(chunk['labels'])
        for chunk in decoded_by_key['agent-trace-sample.otlp.json']['chunks']
        if chunk['labels'].get('traceElement') == 'span'
    )
    jsonl_labels = sorted(
        _label_key(chunk['labels'])
        for chunk in decoded_by_key['agent-trace-sample.jsonl']['chunks']
        if chunk['labels'].get('traceElement') == 'span'
    )
    cross_shape = otlp_labels == jsonl_labels
    all_isomorphic = all(fixture['readback']['isomorphic'] for fixture in fixtures.values())
    return {
        'source': 'tools/fixtures/derived: third-party generated fixtures',
        'decoders': ['codegraph', 'agent-trace'],
        'fixtures': fixtures,
        'crossShape': {
            'otlpMatchesJsonlSpans': cross_shape,
            'spans': len(jsonl_labels),
        },
        'totals': {
            'fixtures': len(fixtures),
            'chunks': sum(fixture['chunks'] for fixture in fixtures.values()),
            'refusals': sum(fixture['refusals'] for fixture in fixtures.values()),
            'spanContractViolations': sum(len(value) for value in span_problems.values()),
            'isomorphic': all_isomorphic and cross_shape,
        },
        'invariants': [
            'every chunk id is unique',
            'every chunk text equals the code-point slice its span names',
            'codegraph node/edge labels reconstruct the source envelope exactly and header labels equal the envelope header',
            'agent-trace span labels and cells equal an independent parse of the OTLP JSON and of the JSONL projection',
            'the highest-confidence probe (ties by registration order) picks the expected format',
        ],
        'knownLimits': [
            'no official conformance suite exists for either format; third-party fixtures plus structural read-back replace a suite',
            'fixtures depend on the producers recorded in each readback provenance block',
        ],
    }


def render(reading: dict) -> str:
    lines = ['Derived input read-back (cortex-io codegraph and agent-trace decoders vs source fixtures)']
    for name, fixture in reading['fixtures'].items():
        readback = fixture['readback']
        lines.append(
            f"  {name:<34} format {fixture['formatId']:<12} chunks {fixture['chunks']:>3} "
            f"refusals {fixture['refusals']:>2} isomorphic {readback['isomorphic']}"
        )
        detection = fixture['detection']
        lines.append(
            f"    detected {detection['detected']} at {detection['confidence']} "
            f"(by file name: {detection['byFileName']}, runners-up: {detection['runnersUp']})"
        )
    totals = reading['totals']
    lines.append(
        f"  totals: fixtures {totals['fixtures']}, chunks {totals['chunks']}, "
        f"refusals {totals['refusals']}, span contract violations {totals['spanContractViolations']}, "
        f"isomorphic {totals['isomorphic']}"
    )
    return '\n'.join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--write', help='write the reading JSON to this path')
    parser.add_argument('--json', action='store_true', help='print the reading JSON instead of text')
    args = parser.parse_args(argv)
    reading = build_reading()
    text = json.dumps(reading, indent=2, sort_keys=True) + '\n'
    if args.write:
        Path(args.write).write_text(text, encoding='utf-8')
    if args.json:
        sys.stdout.write(text)
    else:
        print(render(reading))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
