#!/usr/bin/env python3
"""Structural read-back for the `okf` input decoding of Open Knowledge Format v0.3 documents.

Open Knowledge Format ships no conformance suite. The acceptance method replaces one with three
checks that do not certify themselves:

1. **Reference corpus.** `tools/fixtures/okf/` carries every Markdown document of the four bundles
   in the specification repository (open-knowledge-format/open-knowledge-format, commit recorded
   in `manifest.json`, Apache-2.0) and the six concepts of the official reference bundle
   (`okf-v0-3-reference-bundle.zip`). Every frontmatter and body is parsed independently here:
   PyYAML with only the null resolver (all other scalars stay strings, as the specification's YAML
   1.2 core schema reads them) and a hand-written section/link scanner following the same
   CommonMark heading and inline-link rules the reader implements.
2. **Structural read-back.** Every fixture is decoded by the built `cortex-io` registry; the
   script checks the chunk contract (unique ids, spans in bounds, `text` equals the code-point
   slice) and compares the emitted labels — the concept block, one symbol per `sources[]` entry,
   the preamble and heading sections — with the independent projection. `index.md` and `log.md`
   are not concepts (no `type`): they must be refused by the okf decoder and never claimed by the
   okf detector.
3. **Exporter symmetry.** `exportKnowledge(…, 'okf')` renders a bundle; every exported concept
   file decodes back through the okf adapter to the labels projected from the model (the
   exporter-supported subset: `type`, title, description, resource, tags, sources, usage_window,
   generated, verified, status, superseded_by, stale_after), and the bundle `index.md`/`log.md`
   do not read as concepts.

The reading is written to JSON so `tools/__tests__/test_okf_suite.py` can pin it against the copy
committed in `cortex-docs/evidence/okf.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'okf'

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry, exportKnowledge } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const jobs = JSON.parse(readFileSync(0, 'utf8'));
const detectorOrder = registry.detectors().map((detector) => detector.id);
const probeOf = (bytes, hint) =>
  registry
    .detectors()
    .map((detector) => ({ id: detector.id, result: detector.probe(bytes, hint) }))
    .filter((entry) => entry.result.ok)
    .map((entry) => ({
      id: entry.id,
      formatId: entry.result.formatId,
      confidence: entry.result.confidence,
    }));
const okfHintName = (fileName) =>
  fileName.endsWith('.md') ? `${fileName.slice(0, -3)}.okf.md` : `${fileName}.okf.md`;
const decoded = jobs.map((job) => {
  const resolved = registry.resolve(job.formatId, '1');
  if (!resolved.ok) return { key: job.key, resolveFailure: resolved.refusal };
  const bytes = new TextEncoder().encode(job.text);
  const outcome = resolved.value.decoder.decode(
    { ref: { uri: job.uri, tenant: 'T', workspace: 'W' }, bytes },
    { sourceHash: 'h', graph: 'g' },
  );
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
    probeNoHint: probeOf(bytes, {}),
    probeFileName: probeOf(bytes, { fileName: job.fileName }),
    probeOkfHint: probeOf(bytes, { fileName: okfHintName(job.fileName) }),
  };
});
const okfDoc = {
  kind: 'okf',
  bundle: {
    title: 'Round trip bundle',
    description: 'Exported by the OKF suite',
    license: 'Apache-2.0',
    concepts: [
      {
        slug: 'metrics/monthly-revenue',
        type: 'metric',
        title: 'Monthly Recurring Revenue',
        description: 'Recognized revenue for one month.',
        resource: '/metrics/mrr.md',
        tags: ['finance', 'revenue'],
        sources: [
          {
            resource: '/tables/orders.md',
            id: 'orders',
            title: 'Orders table',
            author: 'team:data-platform',
            usageCount: 3,
            lastModified: '2026-06-30T00:00:00Z',
          },
          { resource: '/policies/revenue.md', author: 'human:jsmith@acme' },
        ],
        usageWindow: { from: '2026-01-01', to: '2026-06-30' },
        generated: { by: 'tool:okf-export', at: '2026-07-01T00:00:00Z' },
        verified: [
          { by: 'human:jsmith@acme', at: '2026-07-02T00:00:00Z' },
          { by: 'tool:linter', at: '2026-07-01T12:00:00Z' },
        ],
        status: 'stable',
        staleAfter: '2026-12-31T00:00:00Z',
        body: '# Definition\n\nSee [the policy](/policies/revenue.md) and [orders](/tables/orders.md#schema).\n',
      },
      {
        slug: 'notes/draft-glossary',
        type: 'Term',
        title: 'Gross margin',
        tags: ['finance'],
        generated: { by: 'human:jsmith@acme' },
        status: 'draft',
        supersededBy: 'notes/gross-margin.md',
        body: 'Gross margin is revenue minus cost of goods sold.\n',
      },
    ],
    log: [
      { date: '2026-07-02', entries: ['Added the MRR metric.', 'Recorded the gross margin note.'] },
    ],
  },
};
const exported = exportKnowledge(okfDoc, 'okf');
const roundtrip = Object.keys(exported.files)
  .sort()
  .map((path) => {
    const bytes = new TextEncoder().encode(exported.files[path]);
    const resolved = registry.resolve('okf', '1');
    const outcome = resolved.value.decoder.decode(
      { ref: { uri: `https://example.invalid/okf-export/${path}`, tenant: 'T', workspace: 'W' }, bytes },
      { sourceHash: 'h', graph: 'g' },
    );
    return {
      path,
      chunks: outcome.chunks.map((chunk) => ({ id: chunk.id, kind: chunk.kind, labels: chunk.labels ?? {} })),
      refusals: outcome.refusals,
      probeNoHint: probeOf(bytes, {}),
      probeFileName: probeOf(bytes, { fileName: path.split('/').pop() }),
    };
  });
const syntheticTexts = {
  plainMarkdown: '# Notes\n\nNo frontmatter here.\n',
  yamlWithoutType: '---\ntitle: Only a title\n---\n\nBody prose.\n',
};
const synthetic = Object.fromEntries(
  Object.entries(syntheticTexts).map(([key, text]) => {
    const bytes = new TextEncoder().encode(text);
    return [key, { okfNoHint: probeOf(bytes, {}), okfFileName: probeOf(bytes, { fileName: 'note.md' }) }];
  }),
);
process.stdout.write(
  JSON.stringify({
    decoded,
    export: {
      entry: exported.entry,
      files: Object.keys(exported.files).sort(),
      texts: exported.files,
      model: okfDoc.bundle.concepts,
    },
    roundtrip,
    synthetic,
  }),
);
"""


def _load_yaml(text: str):
    import yaml

    class OkfLoader(yaml.SafeLoader):
        pass

    OkfLoader.yaml_implicit_resolvers = {}
    OkfLoader.add_implicit_resolver(
        'tag:yaml.org,2002:null',
        re.compile(r'^(?:~|null|Null|NULL|)$'),
        list('~nN') + [''],
    )
    return yaml.load(text, Loader=OkfLoader)


HEADING = re.compile(r'^(#{1,6})\s+(.+?)\s*$')
LINK = re.compile(r'!?\[([^\]]*)\]\(([^)]*)\)')
DATE_ONLY = re.compile(r'^(\d{4})-(\d{2})-(\d{2})$')
DATE_TIME = re.compile(
    r'^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:([Zz])|([+-])(\d{2}):(\d{2}))$'
)


def lines_of(text: str) -> list[tuple[int, int, str]]:
    """Lines as (start, end, text) with Python code-point indices and the trailing CR removed."""
    lines: list[tuple[int, int, str]] = []
    start = 0
    for index in range(len(text) + 1):
        if index != len(text) and text[index] != '\n':
            continue
        if index == len(text) and start == index:
            break
        end = index
        if end > start and text[end - 1] == '\r':
            end -= 1
        lines.append((start, end, text[start:end]))
        start = index + 1
    return lines


def closing_line(lines: list[tuple[int, int, str]]) -> int:
    if not lines or lines[0][2].strip() != '---':
        return -1
    for index in range(1, len(lines)):
        if lines[index][2].strip() == '---':
            return index
    return -1


def frontmatter_of(text: str):
    """The parsed frontmatter mapping of a concept document, or None when it is not one."""
    lines = lines_of(text)
    closing = closing_line(lines)
    if closing == -1:
        return None
    body_start = lines[1][0] if len(lines) > 1 else 0
    fm_text = text[body_start : lines[closing][0]]
    try:
        root = _load_yaml(fm_text)
    except Exception:
        return None
    if not isinstance(root, dict):
        return None
    return root


def scalar_text(value):
    """Text of a scalar the way the reader projects it: None for blank/null/non-scalars."""
    if value is None or isinstance(value, (list, dict)):
        return None
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, (int, float)):
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        return str(value)
    if isinstance(value, str):
        return None if value.strip() == '' else value
    return None


def field_text(node, key):
    if not isinstance(node, dict):
        return None
    return scalar_text(node.get(key))


def list_items(node) -> list:
    if node is None:
        return []
    if isinstance(node, list):
        return node
    return [node]


def tags_of(node) -> list[str]:
    values: list[str] = []
    for item in list_items(node):
        if isinstance(item, (list, dict)) or item is None:
            continue
        text = scalar_text(item)
        if text is not None:
            values.append(text)
    return values


def strings_of(node) -> list[str]:
    return tags_of(node)


def parameter_names_of(node) -> list[str]:
    names: list[str] = []
    for item in list_items(node):
        name = field_text(item, 'name')
        if name is not None:
            names.append(name)
    return names


def verifications_of(node) -> list[dict]:
    events = []
    for item in list_items(node):
        by = field_text(item, 'by')
        at = field_text(item, 'at')
        if by is not None and at is not None:
            events.append({'by': by, 'at': at})
    return events


def _timestamp_ms(raw: str) -> int | None:
    from datetime import datetime, timezone

    date = DATE_ONLY.match(raw)
    if date is not None:
        try:
            moment = datetime(
                int(date.group(1)), int(date.group(2)), int(date.group(3)), tzinfo=timezone.utc
            )
        except ValueError:
            return None
        return int(moment.timestamp() * 1000)
    stamp = DATE_TIME.match(raw)
    if stamp is None:
        return None
    hour, minute, second = int(stamp.group(4)), int(stamp.group(5)), int(stamp.group(6))
    if hour > 23 or minute > 59 or second > 59:
        return None
    offset_minutes = 0
    if stamp.group(7) is None:
        off_hour, off_minute = int(stamp.group(9)), int(stamp.group(10))
        if off_hour > 23 or off_minute > 59:
            return None
        sign = -1 if stamp.group(8) == '-' else 1
        offset_minutes = sign * (off_hour * 60 + off_minute)
    try:
        moment = datetime(
            int(stamp.group(1)),
            int(stamp.group(2)),
            int(stamp.group(3)),
            hour,
            minute,
            second,
            tzinfo=timezone.utc,
        )
    except ValueError:
        return None
    return int(moment.timestamp() * 1000) - offset_minutes * 60_000


def trust_tier_of(verified: list[dict], generated_at: str | None) -> str:
    if generated_at is None:
        current = verified
    else:
        generated = _timestamp_ms(generated_at)
        if generated is None:
            current = []
        else:
            current = [
                event
                for event in verified
                if (at := _timestamp_ms(event['at'])) is not None and at >= generated
            ]
    if not current:
        return 'unverified'
    return 'human-reviewed' if any(event['by'].startswith('human:') for event in current) else 'machine-confirmed'


def link_targets_of(text: str) -> list[str]:
    targets: set[str] = set()
    for match in LINK.finditer(text):
        if match.group(0).startswith('!'):
            continue
        inner = match.group(2).strip()
        if inner.startswith('<'):
            close = inner.find('>')
            raw = inner if close == -1 else inner[1:close]
        else:
            space = re.search(r'\s', inner)
            raw = inner if space is None else inner[: space.start()]
        hash_at = raw.find('#')
        target = raw if hash_at == -1 else raw[:hash_at]
        if target != '':
            targets.add(target)
    return sorted(targets)


def sections_of(text: str, lines: list[tuple[int, int, str]], body_start: int) -> list[dict]:
    sections: list[dict] = []
    opened: dict | None = None

    def flush():
        nonlocal opened
        if opened is None:
            return
        last = None
        for line in opened['lines']:
            if line[2].strip() != '':
                last = line
        if last is None:
            opened = None
            return
        first = opened['lines'][0]
        span = (first[0], last[1])
        links = link_targets_of(text[span[0] : span[1]])
        section: dict = {'links': links}
        if opened['heading'] is not None:
            section['heading'] = opened['heading']
            section['level'] = opened['level']
        sections.append(section)
        opened = None

    for line in lines[body_start:]:
        heading = HEADING.match(line[2])
        if heading is not None:
            flush()
            opened = {'heading': heading.group(2), 'level': len(heading.group(1)), 'lines': [line]}
            continue
        if opened is None:
            opened = {'heading': None, 'level': None, 'lines': []}
        opened['lines'].append(line)
    flush()
    return sections


def concept_labels_of(root: dict) -> tuple[dict[str, str], dict]:
    tags = tags_of(root.get('tags'))
    verified = verifications_of(root.get('verified'))
    generated = root.get('generated')
    generated_by = field_text(generated, 'by')
    generated_at = field_text(generated, 'at')
    usage_window = root.get('usage_window')
    executor = root.get('executor')
    attester = root.get('attester')
    concept = {
        'type': field_text(root, 'type'),
        'title': field_text(root, 'title'),
        'description': field_text(root, 'description'),
        'resource': field_text(root, 'resource'),
        'tags': tags,
        'status': field_text(root, 'status'),
        'supersededBy': field_text(root, 'superseded_by'),
        'staleAfter': field_text(root, 'stale_after'),
        'generatedBy': generated_by,
        'generatedAt': generated_at,
        'verified': verified,
        'trustTier': trust_tier_of(verified, generated_at),
        'runtime': field_text(root, 'runtime'),
        'parameters': parameter_names_of(root.get('parameters')),
        'computation': field_text(root, 'computation'),
        'executorResource': field_text(executor, 'resource'),
        'executorReceipt': strings_of(executor.get('receipt')) if isinstance(executor, dict) else [],
        'attesterResource': field_text(attester, 'resource'),
        'usageFrom': field_text(usage_window, 'from'),
        'usageTo': field_text(usage_window, 'to'),
    }
    labels: dict[str, str] = {
        'okfElement': 'concept',
        'okfType': concept['type'],
        'trustTier': concept['trustTier'],
    }
    if concept['title'] is not None:
        labels['title'] = concept['title']
    if concept['description'] is not None:
        labels['description'] = concept['description']
    if concept['resource'] is not None:
        labels['resource'] = concept['resource']
    if tags:
        labels['tags'] = ', '.join(tags)
    if concept['status'] is not None:
        labels['status'] = concept['status']
    if concept['supersededBy'] is not None:
        labels['supersededBy'] = concept['supersededBy']
    if concept['staleAfter'] is not None:
        labels['staleAfter'] = concept['staleAfter']
    if concept['generatedBy'] is not None:
        labels['generatedBy'] = concept['generatedBy']
    if concept['generatedAt'] is not None:
        labels['generatedAt'] = concept['generatedAt']
    if verified:
        labels['verifiedBy'] = ', '.join(event['by'] for event in verified)
        labels['verifiedAt'] = ', '.join(event['at'] for event in verified)
    if concept['runtime'] is not None:
        labels['runtime'] = concept['runtime']
    if concept['parameters']:
        labels['parameters'] = ', '.join(concept['parameters'])
    if concept['computation'] is not None:
        labels['computation'] = concept['computation']
    if concept['executorResource'] is not None:
        labels['executorResource'] = concept['executorResource']
    if concept['executorReceipt']:
        labels['executorReceipt'] = ', '.join(concept['executorReceipt'])
    if concept['attesterResource'] is not None:
        labels['attesterResource'] = concept['attesterResource']
    if concept['usageFrom'] is not None:
        labels['usageFrom'] = concept['usageFrom']
    if concept['usageTo'] is not None:
        labels['usageTo'] = concept['usageTo']
    return labels, concept


def sources_projection(root: dict) -> tuple[list[tuple[str, dict[str, str]]], list[str]]:
    chunks: list[tuple[str, dict[str, str]]] = []
    refusals: list[str] = []
    ordinal = 0
    for item in list_items(root.get('sources')):
        ordinal += 1
        resource = field_text(item, 'resource')
        if not isinstance(item, dict) or resource is None:
            refusals.append(f'okf: source {ordinal} needs a non-blank resource')
            continue
        labels = {
            'okfElement': 'source',
            'sourceIndex': str(ordinal),
            'sourceResource': resource,
        }
        for key, source_key in (
            ('id', 'sourceId'),
            ('title', 'sourceTitle'),
            ('author', 'sourceAuthor'),
            ('usage_count', 'sourceUsageCount'),
            ('last_modified', 'sourceLastModified'),
        ):
            value = field_text(item, key)
            if value is not None:
                labels[source_key] = value
        window = item.get('usage_window')
        usage_from = field_text(window, 'from')
        usage_to = field_text(window, 'to')
        if usage_from is not None:
            labels['sourceUsageFrom'] = usage_from
        if usage_to is not None:
            labels['sourceUsageTo'] = usage_to
        chunks.append((f'source-{ordinal}', labels))
    return chunks, refusals


def oracle_of(text: str) -> dict:
    """The independent projection of one fixture text into expected chunks and refusals."""
    if text.strip() == '':
        return {'ok': False, 'refusals': ['okf source has no content']}
    lines = lines_of(text)
    if not lines or lines[0][2].strip() != '---':
        return {'ok': False, 'refusals': ['okf: the document does not start with a frontmatter line']}
    closing = closing_line(lines)
    if closing == -1:
        return {'ok': False, 'refusals': ['okf: the frontmatter block is not closed']}
    fm_text = text[lines[1][0] : lines[closing][0]]
    try:
        root = _load_yaml(fm_text)
    except Exception as error:  # pragma: no cover - fixtures parse cleanly
        return {'ok': False, 'refusals': [f'okf: frontmatter is not readable YAML: {error}']}
    if not isinstance(root, dict):
        return {'ok': False, 'refusals': ['okf: the frontmatter is not a YAML mapping']}
    type_text = field_text(root, 'type')
    if type_text is None:
        return {'ok': False, 'refusals': ['okf: the frontmatter needs a non-blank type']}
    labels, concept = concept_labels_of(root)
    source_chunks, refusals = sources_projection(root)
    chunks: list[tuple[str, dict[str, str]]] = [('concept', labels)]
    chunks.extend(source_chunks)
    headings = 0
    for section in sections_of(text, lines, closing + 1):
        if section.get('heading') is None:
            section_id = 'preamble'
            section_labels = {'region': 'preamble'}
        else:
            section_id = f'section-{headings}'
            headings += 1
            section_labels = {'heading': section['heading'], 'level': str(section['level'])}
        if section['links']:
            section_labels['links'] = ', '.join(section['links'])
        chunks.append((section_id, section_labels))
    return {
        'ok': True,
        'chunks': [{'id': chunk_id, 'labels': chunk_labels} for chunk_id, chunk_labels in chunks],
        'refusals': refusals,
        'concept': concept,
    }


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


def winner_of(probes: list[dict], detector_order: list[str]) -> dict | None:
    best = None
    for probe in probes:
        rank = (probe['confidence'], -detector_order.index(probe['id']))
        if best is None or rank > best[0]:
            best = (rank, probe)
    return None if best is None else best[1]


def detection_of(decoded: dict) -> dict:
    no_hint = decoded['probeNoHint']
    by_name = decoded['probeFileName']
    by_okf_hint = decoded['probeOkfHint']
    chosen = winner_of(no_hint, decoded['detectorOrder'])
    named = winner_of(by_name, decoded['detectorOrder'])
    hinted = winner_of(by_okf_hint, decoded['detectorOrder'])
    okf_no_hint = next((probe for probe in no_hint if probe['formatId'] == 'okf'), None)
    okf_named = next((probe for probe in by_name if probe['formatId'] == 'okf'), None)
    okf_hinted = next((probe for probe in by_okf_hint if probe['formatId'] == 'okf'), None)
    runners_up = sorted(
        (
            {'formatId': probe['formatId'], 'confidence': probe['confidence']}
            for probe in no_hint
            if chosen is None or probe['id'] != chosen['id']
        ),
        key=lambda row: (-row['confidence'], row['formatId']),
    )
    return {
        'detected': chosen['formatId'] if chosen is not None else None,
        'confidence': chosen['confidence'] if chosen is not None else None,
        'byFileName': named['formatId'] if named is not None else None,
        'byFileNameConfidence': named['confidence'] if named is not None else None,
        'byOkfFileName': hinted['formatId'] if hinted is not None else None,
        'okfNoHint': okf_no_hint['confidence'] if okf_no_hint is not None else None,
        'okfByName': okf_named['confidence'] if okf_named is not None else None,
        'okfByOkfName': okf_hinted['confidence'] if okf_hinted is not None else None,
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


def refusal_details(decoded: dict) -> list[str]:
    return [refusal['detail'] for refusal in decoded['refusals']]


def readback_of(text: str, decoded: dict) -> dict:
    oracle = oracle_of(text)
    if not oracle['ok']:
        return {
            'expectedChunks': 0,
            'actualChunks': len(decoded['chunks']),
            'unitsMatched': 0,
            'labelsEqual': False,
            'refusalsEqual': False,
            'isomorphic': False,
        }
    expected = oracle['chunks']
    actual = [{'id': chunk['id'], 'labels': chunk['labels']} for chunk in decoded['chunks']]
    matched = 0
    for left, right in zip(expected, actual):
        if left == right:
            matched += 1
    return {
        'expectedChunks': len(expected),
        'actualChunks': len(actual),
        'unitsMatched': matched,
        'labelsEqual': expected == actual,
        'refusalsEqual': oracle['refusals'] == refusal_details(decoded),
        'isomorphic': expected == actual
        and oracle['refusals'] == refusal_details(decoded)
        and len(decoded['chunks']) > 0,
    }


def model_labels(model: dict) -> dict:
    """The labels an exported concept must decode to, projected from the exporter's model."""
    tags = list(model.get('tags') or [])
    sources = list(model.get('sources') or [])
    usage = model.get('usageWindow') or {}
    generated = model.get('generated') or {}
    verified = list(model.get('verified') or [])
    concept = {
        'type': model['type'],
        'title': model.get('title'),
        'description': model.get('description'),
        'resource': model.get('resource'),
        'tags': tags,
        'status': model.get('status'),
        'supersededBy': model.get('supersededBy'),
        'staleAfter': model.get('staleAfter'),
        'generatedBy': generated.get('by'),
        'generatedAt': generated.get('at'),
        'verified': verified,
        'trustTier': trust_tier_of(verified, generated.get('at')),
        'usageFrom': usage.get('from'),
        'usageTo': usage.get('to'),
    }
    labels: dict[str, str] = {
        'okfElement': 'concept',
        'okfType': concept['type'],
        'trustTier': concept['trustTier'],
    }
    for key, label in (
        ('title', 'title'),
        ('description', 'description'),
        ('resource', 'resource'),
        ('status', 'status'),
        ('supersededBy', 'supersededBy'),
        ('staleAfter', 'staleAfter'),
        ('generatedBy', 'generatedBy'),
        ('generatedAt', 'generatedAt'),
        ('usageFrom', 'usageFrom'),
        ('usageTo', 'usageTo'),
    ):
        value = concept[key]
        if value is not None:
            labels[label] = value
    if tags:
        labels['tags'] = ', '.join(tags)
    if verified:
        labels['verifiedBy'] = ', '.join(event['by'] for event in verified)
        labels['verifiedAt'] = ', '.join(event['at'] for event in verified)
    source_chunks = []
    for index, source in enumerate(sources, start=1):
        source_labels = {
            'okfElement': 'source',
            'sourceIndex': str(index),
            'sourceResource': source['resource'],
        }
        for model_key, label in (
            ('id', 'sourceId'),
            ('title', 'sourceTitle'),
            ('author', 'sourceAuthor'),
        ):
            value = source.get(model_key)
            if value is not None:
                source_labels[label] = value
        if source.get('usageCount') is not None:
            source_labels['sourceUsageCount'] = str(source['usageCount'])
        if source.get('lastModified') is not None:
            source_labels['sourceLastModified'] = source['lastModified']
        source_chunks.append({'id': f'source-{index}', 'labels': source_labels})
    return {'chunk': {'id': 'concept', 'labels': labels}, 'sources': source_chunks}


def exporter_checks(result: dict) -> dict:
    export = result['export']
    roundtrip = {row['path']: row for row in result['roundtrip']}
    models = {f"concepts/{model['slug']}.md": model for model in export['model']}
    concept_rows = []
    for path, model in models.items():
        row = roundtrip.get(path)
        if row is None:
            concept_rows.append({'path': path, 'present': False, 'labelsEqual': False})
            continue
        expected = model_labels(model)
        actual = [{'id': chunk['id'], 'labels': chunk['labels']} for chunk in row['chunks']]
        prefix_equal = actual[: 1 + len(expected['sources'])] == [
            expected['chunk'],
            *expected['sources'],
        ]
        concept_rows.append(
            {
                'path': path,
                'present': True,
                'chunks': len(actual),
                'conceptAndSourcesEqual': prefix_equal,
                'refusals': len(row['refusals']),
                'detectedOkf': winner_of(row['probeNoHint'], ['markdown-detector', 'okf-detector']) is not None,
                'okfNoHint': next(
                    (p['confidence'] for p in row['probeNoHint'] if p['formatId'] == 'okf'), None
                ),
                'labels': [chunk['labels'] for chunk in actual],
            }
        )
    index_row = roundtrip.get('index.md')
    log_row = roundtrip.get('log.md')
    index_text = export['texts'].get('index.md', '')
    log_text = export['texts'].get('log.md', '')
    index_detected = (
        winner_of(index_row['probeFileName'], ['markdown-detector', 'okf-detector'])
        if index_row is not None
        else None
    )
    log_detected = (
        winner_of(log_row['probeFileName'], ['markdown-detector', 'okf-detector'])
        if log_row is not None
        else None
    )
    return {
        'entry': export['entry'],
        'files': export['files'],
        'concepts': concept_rows,
        'indexHasVersion': 'okf_version: "0.3"' in index_text,
        'indexHasType': frontmatter_of(index_text) is not None and 'type' in frontmatter_of(index_text),
        'indexRefusedByOkf': index_row is not None and len(index_row['chunks']) == 0,
        'indexDetectedBy': index_detected['formatId'] if index_detected is not None else None,
        'logHasNoFrontmatter': frontmatter_of(log_text) is None,
        'logRefusedByOkf': log_row is not None and len(log_row['chunks']) == 0,
        'logDetectedBy': log_detected['formatId'] if log_detected is not None else None,
        'labelsEqual': all(row.get('conceptAndSourcesEqual') for row in concept_rows)
        and all(row.get('present') for row in concept_rows),
        'roundtripRefusals': sum(row.get('refusals', 0) for row in concept_rows),
        'allDetectedOkf': all(row.get('okfNoHint') == 0.97 for row in concept_rows),
    }


def build_reading() -> dict:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    entries = manifest['files']
    raw: dict[str, bytes] = {}
    for entry in entries:
        raw[entry['path']] = (FIXTURES / entry['path']).read_bytes()
    jobs = [
        {
            'key': entry['path'],
            'formatId': 'okf',
            'fileName': entry['path'].rsplit('/', 1)[-1],
            'uri': f"https://example.invalid/okf/{entry['path']}",
            'text': raw[entry['path']].decode('utf-8'),
        }
        for entry in entries
    ]
    result = run_node(jobs)
    decoded = {row['key']: row for row in result['decoded']}
    fixtures: dict[str, dict] = {}
    span_problems: dict[str, list[str]] = {}
    for entry in entries:
        path = entry['path']
        text = raw[path].decode('utf-8')
        row = decoded[path]
        problems = check_chunks(text, row)
        span_problems[path] = problems
        readback = readback_of(text, row)
        fixtures[path] = {
            'bundle': entry['bundle'],
            'concept': entry['concept'],
            'bytes': entry['bytes'],
            'sha256': entry['sha256'],
            'sha256Matches': hashlib.sha256(raw[path]).hexdigest() == entry['sha256'],
            'chars': len(text),
            'chunks': len(row['chunks']),
            'kinds': dict(sorted(Counter(chunk['kind'] for chunk in row['chunks']).items())),
            'refusals': len(row['refusals']),
            'detection': detection_of(row),
            'spanContractViolations': problems,
            'readback': readback,
        }
    concepts = {path: fixture for path, fixture in fixtures.items() if fixture['concept']}
    non_concepts = {path: fixture for path, fixture in fixtures.items() if not fixture['concept']}
    exporter = exporter_checks(result)
    synthetic = result['synthetic']
    synthetic_okf_claims = sum(
        1
        for row in synthetic.values()
        for probes in row.values()
        if any(probe['formatId'] == 'okf' for probe in probes)
    )
    totals = {
        'fixtures': len(fixtures),
        'concepts': len(concepts),
        'nonConcepts': len(non_concepts),
        'chunks': sum(fixture['chunks'] for fixture in fixtures.values()),
        'sourceChunks': sum(fixture['kinds'].get('symbol', 0) for fixture in concepts.values()),
        'sectionChunks': sum(fixture['kinds'].get('block', 0) - 1 for fixture in concepts.values()),
        'refusals': sum(fixture['refusals'] for fixture in concepts.values()),
        'nonConceptRefusals': sum(
            fixture['refusals'] for fixture in fixtures.values() if not fixture['concept']
        ),
        'spanContractViolations': sum(len(value) for value in span_problems.values()),
        'isomorphic': sum(1 for fixture in concepts.values() if fixture['readback']['isomorphic']),
        'conceptsDetectedOkf': sum(
            1 for fixture in concepts.values() if fixture['detection']['detected'] == 'okf'
        ),
        'conceptsDetectedOkfByContent': sum(
            1 for fixture in concepts.values() if fixture['detection']['okfNoHint'] == 0.97
        ),
        'conceptsDetectedOkfByHint': sum(
            1 for fixture in concepts.values() if fixture['detection']['okfByOkfName'] == 0.98
        ),
        'nonConceptsNamedMarkdown': sum(
            1 for fixture in non_concepts.values() if fixture['detection']['byFileName'] == 'markdown'
        ),
        'okfClaimsOnNonConcepts': sum(
            1
            for fixture in non_concepts.values()
            if fixture['detection']['okfNoHint'] is not None
            or fixture['detection']['okfByName'] is not None
            or fixture['chunks'] != 0
        ),
        'sha256Matches': sum(1 for fixture in fixtures.values() if fixture['sha256Matches']),
        'syntheticOkfClaims': synthetic_okf_claims,
        'conceptFiles': len(exporter['concepts']),
        'exporterLabelsEqual': exporter['labelsEqual'],
    }
    return {
        'generatedBy': 'tools/okf-suite.py',
        'source': (
            'tools/fixtures/okf: open-knowledge-format/open-knowledge-format bundles at commit '
            f"{manifest['source']['commit']} ({manifest['source']['license']}) plus the "
            f"{manifest['referenceBundle']['name']} bundle ({manifest['referenceBundle']['url']})"
        ),
        'decoders': ['okf'],
        'fixtures': fixtures,
        'exporter': exporter,
        'synthetic': synthetic,
        'totals': totals,
        'invariants': [
            'every chunk id is unique and every chunk text equals the code-point slice its span names',
            'every concept decodes with no refusal and its concept, source and section labels equal the projection computed here from PyYAML and the CommonMark scan',
            'each sources[] entry without a resource is a named refusal, keeping the ordinal of the entries that follow',
            'the trust tier is recomputed from verified and generated.at by the reference implementation rules and equals the label',
            'every concept file is detected as okf at 0.97 by content and 0.98 under a .okf.md hint; index.md and log.md are never claimed by okf',
            'no plain Markdown or YAML frontmatter without type is claimed by the okf detector',
            'sha256 of every committed fixture matches the manifest',
            'exported concepts decode back to the labels projected from the exporter model, and index.md/log.md are not concepts',
        ],
        'knownLimits': [
            'OKF ships no conformance suite; the official bundles and reference bundle plus this independent projection replace one',
            'the fixture frontmatter stays inside the supported YAML subset (plain scalars, one-line flow collections, folded plain scalars); block scalars, anchors, aliases and quoted keys are refused by the reader and absent here',
            'blank lines inside a folded plain scalar collapse into one space because the reader skips blank lines, unlike YAML newline folding; no fixture depends on it',
            'links are inline [text](target) with the fragment removed; images, reference-style links and wikilinks are not projected',
            'stale_after staleness is not computed (a decoder has no clock); the raw value is carried as staleAfter',
            'the exporter model has no runtime/parameters/computation/executor/attester fields, so the round-trip covers the exporter-supported subset',
            'index.md and log.md are read by the Markdown adapter, as SPEC.md §3 requires',
        ],
    }


def passed(reading: dict) -> bool:
    totals = reading['totals']
    fixtures_ok = all(
        fixture['readback']['isomorphic']
        for fixture in reading['fixtures'].values()
        if fixture['concept']
    )
    non_concepts_ok = all(
        fixture['chunks'] == 0 and fixture['refusals'] == 1
        for fixture in reading['fixtures'].values()
        if not fixture['concept']
    )
    exporter = reading['exporter']
    exporter_ok = (
        exporter['entry'] == 'index.md'
        and exporter['indexHasVersion']
        and exporter['indexHasType'] is False
        and exporter['indexRefusedByOkf']
        and exporter['logHasNoFrontmatter']
        and exporter['logRefusedByOkf']
        and exporter['indexDetectedBy'] == 'markdown'
        and exporter['logDetectedBy'] == 'markdown'
        and exporter['labelsEqual']
        and exporter['roundtripRefusals'] == 0
        and exporter['allDetectedOkf']
    )
    return (
        totals['refusals'] == 0
        and totals['spanContractViolations'] == 0
        and totals['isomorphic'] == totals['concepts']
        and totals['conceptsDetectedOkf'] == totals['concepts']
        and totals['conceptsDetectedOkfByContent'] == totals['concepts']
        and totals['conceptsDetectedOkfByHint'] == totals['concepts']
        and totals['nonConceptRefusals'] == totals['nonConcepts']
        and totals['nonConceptsNamedMarkdown'] == totals['nonConcepts']
        and totals['okfClaimsOnNonConcepts'] == 0
        and totals['sha256Matches'] == totals['fixtures']
        and totals['syntheticOkfClaims'] == 0
        and fixtures_ok
        and non_concepts_ok
        and exporter_ok
    )


def render(reading: dict) -> str:
    totals = reading['totals']
    lines = ['OKF v0.3 read-back (cortex-io okf decoder vs official bundles)']
    lines.append(
        f"  fixtures {totals['fixtures']} (concepts {totals['concepts']}, "
        f"index/log {totals['nonConcepts']}), chunks {totals['chunks']} "
        f"(concepts {totals['concepts']}, sources {totals['sourceChunks']}, "
        f"sections {totals['sectionChunks']}), "
        f"concept refusals {totals['refusals']}, non-concept refusals {totals['nonConceptRefusals']}"
    )
    lines.append(
        f"  isomorphic {totals['isomorphic']}/{totals['concepts']}, "
        f"detected okf {totals['conceptsDetectedOkf']}/{totals['concepts']} "
        f"(content 0.97: {totals['conceptsDetectedOkfByContent']}, hint 0.98: "
        f"{totals['conceptsDetectedOkfByHint']}), "
        f"non-concepts named markdown {totals['nonConceptsNamedMarkdown']}/{totals['nonConcepts']}, "
        f"okf claims on non-concepts {totals['okfClaimsOnNonConcepts']}"
    )
    lines.append(
        f"  span contract violations {totals['spanContractViolations']}, "
        f"sha256 matches {totals['sha256Matches']}/{totals['fixtures']}, "
        f"synthetic okf claims {totals['syntheticOkfClaims']}"
    )
    exporter = reading['exporter']
    lines.append(
        f"  exporter: files {len(exporter['files'])}, concept files {totals['conceptFiles']}, "
        f"labels equal {exporter['labelsEqual']}, refusals {exporter['roundtripRefusals']}, "
        f"index version {exporter['indexHasVersion']}, index detected by {exporter['indexDetectedBy']}, "
        f"log detected by {exporter['logDetectedBy']}"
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
