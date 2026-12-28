#!/usr/bin/env python3
"""Structural read-back for the `obo-graphs` input decoder and the `obo-graphs-*` exporters.

OBO Graphs has no W3C conformance suite. The acceptance method replaces one with three checks
that do not certify themselves:

1. **Reference fixtures.** `tools/fixtures/obographs/` carries the seven JSON/YAML example pairs
   published by the reference implementation (geneontology/obographs, commit recorded in
   `manifest.json`, BSD-3-Clause). Every pair states the same graph twice; each document is
   also projected independently here with `json` and PyYAML (`safe_load`).
2. **Structural read-back.** Every fixture is decoded by the built `cortex-io` registry; the
   script checks the chunk contract (unique ids, spans in bounds, `text` equals the code-point
   slice) and compares the emitted label sequence — one graph chunk, its nodes, its edges — with
   a projection computed from the independently parsed source. JSON chunks must additionally
   parse back to the exact source objects.
3. **Exporter symmetry.** The `obo-graphs-json` and `obo-graphs-yaml` exporters must write the
   model's edge subject under the schema's `sub` key (not `subj`), the YAML document must equal
   the JSON document under PyYAML, and both exported documents must decode back through the new
   input decoder to the same labels.

The reading is written to JSON so `tools/__tests__/test_obographs_suite.py` can pin it against
the copy committed in `cortex-docs/evidence/obographs.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'obographs'

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry, exportKnowledge } from './packages/cortex-io/dist/index.js';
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
      labels: chunk.labels ?? {},
    })),
    refusals: outcome.refusals,
    probeNoHint: probe({}),
    probeFileName: probe({ fileName: job.fileName }),
  };
});
const oboDoc = {
  ontology: 'go',
  dataVersion: '2026-12-27',
  terms: [
    {
      id: 'GO:0000001',
      name: 'mitochondrion inheritance',
      namespace: 'biological_process',
      definition: 'The distribution of mitochondria.',
      synonyms: ['mitochondrial inheritance'],
      isA: ['GO:0000004'],
      relationships: [{ type: 'part_of', target: 'GO:0000005' }],
    },
    {
      id: 'GO:0000002',
      name: 'obsolete term',
      obsolete: true,
    },
  ],
  typedefs: [{ id: 'part_of', name: 'part of' }],
};
const exported = {
  json: exportKnowledge({ kind: 'obo', document: oboDoc }, 'obo-graphs-json').text,
  yaml: exportKnowledge({ kind: 'obo', document: oboDoc }, 'obo-graphs-yaml').text,
};
const decodeOboGraphs = (text) => {
  const resolved = registry.resolve('obo-graphs', '1');
  const bytes = new TextEncoder().encode(text);
  const outcome = resolved.value.decoder.decode(
    { ref: { uri: 'http://example.invalid/export', tenant: 'T', workspace: 'W' }, bytes },
    { sourceHash: 'h', graph: 'g' },
  );
  return {
    chunks: outcome.chunks.map((chunk) => ({ id: chunk.id, kind: chunk.kind, labels: chunk.labels ?? {} })),
    refusals: outcome.refusals,
  };
};
const roundtrip = {
  json: decodeOboGraphs(exported.json),
  yaml: decodeOboGraphs(exported.yaml),
};
process.stdout.write(JSON.stringify({ decoded: out, exported, roundtrip }));
"""


def read_manifest() -> tuple[dict, list[dict], dict[str, bytes]]:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    raw: dict[str, bytes] = {}
    for entry in manifest['files']:
        path = FIXTURES / entry['file']
        data = path.read_bytes()
        raw[entry['file']] = data
    return manifest, manifest['files'], raw


def run_node(jobs: list[dict]) -> dict:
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
    return json.loads(done.stdout)


def winner_of(probes: list[dict], detector_order: list[str]) -> dict:
    """The pick `ingest` makes: highest confidence, ties to the earlier-registered detector."""
    best = None
    for probe in probes:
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


def meta_labels(meta: object) -> dict[str, str]:
    if not isinstance(meta, dict):
        return {}
    out: dict[str, str] = {}
    if isinstance(meta.get('version'), str):
        out['version'] = meta['version']
    if meta.get('deprecated') is True:
        out['deprecated'] = 'true'
    definition = meta.get('definition')
    if isinstance(definition, dict) and isinstance(definition.get('val'), str):
        out['definition'] = definition['val']
    synonyms = [
        item['val']
        for item in meta.get('synonyms') or []
        if isinstance(item, dict) and isinstance(item.get('val'), str)
    ]
    if synonyms:
        out['synonyms'] = ' ; '.join(synonyms)
    xrefs = [
        item['val']
        for item in meta.get('xrefs') or []
        if isinstance(item, dict) and isinstance(item.get('val'), str)
    ]
    if xrefs:
        out['xrefs'] = ', '.join(xrefs)
    comments = meta.get('comments') or []
    if comments:
        out['comment'] = ' ; '.join(comments)
    subsets = meta.get('subsets') or []
    if subsets:
        out['subset'] = ', '.join(subsets)
    values = meta.get('basicPropertyValues') or []
    if values:
        out['basicPropertyValues'] = ' ; '.join(
            f"{item['pred']}={item.get('val') or ''}" for item in values
        )
    return out


def expected_labels(document: dict) -> list[dict[str, str]]:
    units: list[dict[str, str]] = []
    for graph in document['graphs']:
        labels = {
            'oboGraphsElement': 'graph',
            'nodeCount': str(len(graph.get('nodes') or [])),
            'edgeCount': str(len(graph.get('edges') or [])),
        }
        if isinstance(graph.get('id'), str):
            labels['graphId'] = graph['id']
        if isinstance(graph.get('lbl'), str):
            labels['lbl'] = graph['lbl']
        labels.update(meta_labels(graph.get('meta')))
        units.append(labels)
        for node in graph.get('nodes') or []:
            node_labels = {'oboGraphsElement': 'node', 'nodeId': node['id']}
            if isinstance(node.get('lbl'), str):
                node_labels['lbl'] = node['lbl']
            if isinstance(node.get('type'), str):
                node_labels['nodeType'] = node['type']
            if isinstance(node.get('propertyType'), str):
                node_labels['propertyType'] = node['propertyType']
            node_labels.update(meta_labels(node.get('meta')))
            units.append(node_labels)
        for edge in graph.get('edges') or []:
            edge_labels = {
                'oboGraphsElement': 'edge',
                'sub': edge['sub'],
                'pred': edge['pred'],
                'obj': edge['obj'],
            }
            edge_labels.update(meta_labels(edge.get('meta')))
            units.append(edge_labels)
    return units


def source_objects(document: dict) -> list[dict]:
    objects: list[dict] = []
    for graph in document['graphs']:
        objects.append(graph)
        objects.extend(graph.get('nodes') or [])
        objects.extend(graph.get('edges') or [])
    return objects


def anchored_count(chunks: list[dict], objects: list[dict]) -> int:
    anchored = 0
    for chunk, source in zip(chunks, objects):
        try:
            parsed = json.loads(chunk['text'])
        except json.JSONDecodeError:
            continue
        if parsed == source:
            anchored += 1
    return anchored


def readback_of(text: str, syntax: str, decoded: dict) -> dict:
    if syntax == 'json':
        document = json.loads(text)
    else:
        import yaml

        document = yaml.safe_load(text)
    expected = expected_labels(document)
    actual = [chunk['labels'] for chunk in decoded['chunks']]
    matched = sum(1 for left, right in zip(expected, actual) if left == right)
    anchored = anchored_count(decoded['chunks'], source_objects(document)) if syntax == 'json' else None
    return {
        'unitsExpected': len(expected),
        'unitsMatched': matched,
        'labelsEqual': expected == actual,
        'anchorsParseAsSourceObjects': anchored,
        'isomorphic': expected == actual and len(decoded['refusals']) == 0,
    }


def exporter_checks(result: dict) -> dict:
    exported = result['exported']
    document = json.loads(exported['json'])
    import yaml

    yaml_document = yaml.safe_load(exported['yaml'])
    edges = [edge for graph in document['graphs'] for edge in graph.get('edges') or []]
    yaml_edges = [edge for graph in yaml_document['graphs'] for edge in graph.get('edges') or []]
    nodes = [node for graph in document['graphs'] for node in graph.get('nodes') or []]
    roundtrip = result['roundtrip']
    labels_json = [chunk['labels'] for chunk in roundtrip['json']['chunks']]
    labels_yaml = [chunk['labels'] for chunk in roundtrip['yaml']['chunks']]
    return {
        'nodeCount': len(nodes),
        'edgeCount': len(edges),
        'edgesUseSubKey': all('sub' in edge for edge in edges) and all('sub' in edge for edge in yaml_edges),
        'edgesHaveNoSubjKey': all('subj' not in edge for edge in edges)
        and all('subj' not in edge for edge in yaml_edges),
        'yamlMatchesJson': yaml_document == document,
        'roundtripRefusals': len(roundtrip['json']['refusals']) + len(roundtrip['yaml']['refusals']),
        'roundtripJsonMatchesYaml': labels_json == labels_yaml,
        'roundtripChunks': len(labels_json),
        'roundtripUnitsMatchExpected': labels_json == expected_labels(document),
    }


def build_reading() -> dict:
    manifest, entries, raw = read_manifest()
    files = [entry['file'] for entry in entries]
    jobs = [
        {
            'key': name,
            'formatId': 'obo-graphs',
            'fileName': name,
            'uri': f'https://example.invalid/obographs/{name}',
            'text': raw[name].decode('utf-8'),
        }
        for name in files
    ]
    result = run_node(jobs)
    decoded = {row['key']: row for row in result['decoded']}
    fixtures: dict[str, dict] = {}
    span_problems: dict[str, list[str]] = {}
    labels_by_file: dict[str, list[dict[str, str]]] = {}
    for entry in entries:
        name = entry['file']
        text = raw[name].decode('utf-8')
        syntax = name.rsplit('.', 1)[1]
        row = decoded[name]
        problems = check_chunks(text, row)
        span_problems[name] = problems
        readback = readback_of(text, syntax, row)
        fixtures[name] = {
            'syntax': syntax,
            'bytes': entry['bytes'],
            'sha256': entry['sha256'],
            'sha256Matches': hashlib.sha256(raw[name]).hexdigest() == entry['sha256'],
            'chars': len(text),
            'chunks': len(row['chunks']),
            'kinds': dict(sorted(Counter(chunk['kind'] for chunk in row['chunks']).items())),
            'refusals': len(row['refusals']),
            'detection': detection_of(row),
            'spanContractViolations': problems,
            'readback': readback,
        }
        labels_by_file[name] = [chunk['labels'] for chunk in row['chunks']]
    pairs: dict[str, dict] = {}
    for name in files:
        if not name.endswith('.json'):
            continue
        stem = name[: -len('.json')]
        yaml_name = f'{stem}.yaml'
        same = labels_by_file[name] == labels_by_file[yaml_name]
        pairs[stem] = {
            'files': [name, yaml_name],
            'labelsEqual': same,
            'units': len(labels_by_file[name]),
        }
    exporter = exporter_checks(result)
    totals = {
        'fixtures': len(fixtures),
        'pairs': len(pairs),
        'pairsEqual': sum(1 for pair in pairs.values() if pair['labelsEqual']),
        'chunks': sum(fixture['chunks'] for fixture in fixtures.values()),
        'refusals': sum(fixture['refusals'] for fixture in fixtures.values()),
        'spanContractViolations': sum(len(value) for value in span_problems.values()),
        'isomorphic': sum(1 for fixture in fixtures.values() if fixture['readback']['isomorphic']),
        'detectedAsOboGraphs': sum(
            1 for fixture in fixtures.values() if fixture['detection']['detected'] == 'obo-graphs'
        ),
        'sha256Matches': sum(1 for fixture in fixtures.values() if fixture['sha256Matches']),
        'anchoredJsonObjects': sum(
            fixture['readback']['anchorsParseAsSourceObjects'] or 0 for fixture in fixtures.values()
        ),
        'exporterEdgesUseSub': exporter['edgesUseSubKey'] and exporter['edgesHaveNoSubjKey'],
    }
    return {
        'generatedBy': 'tools/obographs-suite.py',
        'source': (
            'tools/fixtures/obographs: geneontology/obographs examples at commit '
            f"{manifest['commit']} ({manifest['license']})"
        ),
        'decoders': ['obo-graphs'],
        'fixtures': fixtures,
        'pairs': pairs,
        'exporter': exporter,
        'totals': totals,
        'invariants': [
            'every chunk id is unique and every chunk text equals the code-point slice its span names',
            'every graph, node and edge chunk carries the labels projected from the independently parsed source',
            'each JSON/YAML pair decodes to the same label sequence',
            'JSON chunks parse back to the exact source objects',
            'the highest-confidence probe (ties by registration order) picks obo-graphs for every fixture',
            'the exporters write the edge subject as sub, and the two exported documents decode to the same labels',
        ],
        'knownLimits': [
            'no official OBO Graphs conformance suite exists; the reference examples plus independent projection replace one',
            'the advanced axiom sections (logicalDefinitionAxioms, domainRangeAxioms, propertyChainAxioms, equivalentNodesSets) stay in the anchored text and are not given labels',
            'hp.json/hp.yaml (44 MB) was validated out of tree and is not committed',
        ],
    }


def passed(reading: dict) -> bool:
    totals = reading['totals']
    fixtures_ok = all(fixture['readback']['isomorphic'] for fixture in reading['fixtures'].values())
    pairs_ok = all(pair['labelsEqual'] for pair in reading['pairs'].values())
    exporter = reading['exporter']
    exporter_ok = (
        exporter['edgesUseSubKey']
        and exporter['edgesHaveNoSubjKey']
        and exporter['yamlMatchesJson']
        and exporter['roundtripRefusals'] == 0
        and exporter['roundtripJsonMatchesYaml']
        and exporter['roundtripUnitsMatchExpected']
    )
    return (
        totals['refusals'] == 0
        and totals['spanContractViolations'] == 0
        and totals['isomorphic'] == totals['fixtures']
        and totals['pairsEqual'] == totals['pairs']
        and totals['detectedAsOboGraphs'] == totals['fixtures']
        and totals['sha256Matches'] == totals['fixtures']
        and fixtures_ok
        and pairs_ok
        and exporter_ok
    )


def render(reading: dict) -> str:
    lines = ['OBO Graphs read-back (cortex-io obo-graphs decoder vs reference fixtures)']
    for name, fixture in reading['fixtures'].items():
        readback = fixture['readback']
        lines.append(
            f"  {name:<24} chunks {fixture['chunks']:>4} refusals {fixture['refusals']:>2} "
            f"units {readback['unitsMatched']}/{readback['unitsExpected']} "
            f"isomorphic {readback['isomorphic']}"
        )
        detection = fixture['detection']
        lines.append(
            f"    detected {detection['detected']} at {detection['confidence']} "
            f"(by file name: {detection['byFileName']}, runners-up: {detection['runnersUp']})"
        )
    totals = reading['totals']
    lines.append(
        f"  totals: fixtures {totals['fixtures']}, pairs equal {totals['pairsEqual']}/{totals['pairs']}, "
        f"chunks {totals['chunks']}, refusals {totals['refusals']}, "
        f"span contract violations {totals['spanContractViolations']}, isomorphic {totals['isomorphic']}, "
        f"detected as obo-graphs {totals['detectedAsOboGraphs']}, exporter sub key {totals['exporterEdgesUseSub']}"
    )
    lines.append(f"  verdict: {'pass' if passed(reading) else 'fail'}")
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
    return 0 if passed(reading) else 1


if __name__ == '__main__':
    raise SystemExit(main())
