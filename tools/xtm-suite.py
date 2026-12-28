#!/usr/bin/env python3
"""Structural read-back for the `xtm` input decoding over the CXTM XTM 2.0/2.1 test suite.

The `xtm` reader decodes Topic Maps XML (ISO/IEC 13250-3) 2.0 and 2.1 documents. The acceptance
corpus is the XTM input suite of `heuer/cxtm` (public domain): 161 valid documents (`xtm2/in`
and `xtm21/in`, including `.sub` merge-map companions) and 13 invalid documents
(`xtm2/invalid` and `xtm21/invalid`), plus two probes (an XTM 1.0 document and plain prose).
This script reads that corpus back through the built `cortex-io` registry and checks it the way
the other suites do:

1. **Reference corpus.** `tools/fixtures/xtm/` carries every corpus file and `manifest.json`
   records each file's size and SHA-256.
2. **Independent projection.** Python's `xml.etree.ElementTree` parses every valid document and
   projects it into the document model the adapter's labels carry (document item identifiers and
   merge maps, topics with identities, types, names, variants and occurrences, associations with
   typed roles), resolving references against the document base with `urllib.parse.urljoin`.
   The chunk labels are compared as parsed JSON values.
3. **Chunk contract.** Every decoded document is checked for unique ids, in-bounds code-point
   spans, `text` equal to the source slice, non-decreasing span starts and parseable JSON labels.
4. **Refusal cases.** Every invalid document is refused with a single `decode-failed` refusal
   whose message names the broken data-model constraint.
5. **Detection matrix.** Every valid `.xtm` file is detected as `xtm` by name (0.97) and every
   valid file by content (0.96); `xtm` wins selection over the generic XML detector; the two
   probes and a sample of other suites' fixtures must not be claimed.

The reading is written to JSON so `tools/__tests__/test_xtm_suite.py` can pin it against the
copy committed in `cortex-docs/evidence/xtm.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urljoin

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'xtm'

XTM = 'http://www.topicmaps.org/xtm/'
XSD = 'http://www.w3.org/2001/XMLSchema#'
XSD_STRING = f'{XSD}string'
XSD_ANY_URI = f'{XSD}anyURI'

# The invalid corpus files and the constraint message each must be refused with.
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

PROBE_FILES = ('probes/plain.txt', 'probes/xtm10.xml')

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const input = JSON.parse(readFileSync(0, 'utf8'));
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
const resolved = registry.resolve('xtm', '1');
if (!resolved.ok) throw new Error(resolved.refusal.detail);
const decode = resolved.value.decoder;
const results = input.jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const outcome = job.decode
    ? decode.decode({ ref: { uri: job.base, tenant: 'T', workspace: 'W' }, bytes })
    : null;
  return {
    name: job.name,
    noHint: job.decode ? probeOf(bytes, {}) : [],
    fileName: job.decode ? probeOf(bytes, { fileName: job.fileName }) : [],
    chunks: outcome
      ? outcome.chunks.map((chunk) => ({
          id: chunk.id,
          span: chunk.span,
          text: chunk.text,
          labels: chunk.labels ?? {},
        }))
      : null,
    refusals: outcome ? outcome.refusals : null,
  };
});
const probes = input.probes.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  return {
    name: job.name,
    noHint: probeOf(bytes, {}),
    fileName: probeOf(bytes, { fileName: job.fileName }),
  };
});
process.stdout.write(JSON.stringify({ results, probes }));
"""


class OracleReject(Exception):
    pass


def reject(message: str) -> None:
    raise OracleReject(message)


def local(tag: str) -> str:
    return tag.split('}', 1)[1] if '}' in tag else tag


def kids(elem: ET.Element, name: str) -> list[ET.Element]:
    return [child for child in elem if isinstance(child.tag, str) and local(child.tag) == name]


def resolve(base: str, href: str) -> str:
    return urljoin(base, href)


def ref_of(elem: ET.Element, base: str) -> dict[str, str]:
    kind = {
        'topicRef': 'topic',
        'subjectIdentifierRef': 'si',
        'subjectLocatorRef': 'sl',
    }.get(local(elem.tag))
    if kind is None:
        reject(f'unsupported topic reference <{local(elem.tag)}>')
    href = elem.attrib.get('href')
    if href is None:
        reject(f'<{local(elem.tag)}> needs an href attribute')
    return {'k': kind, 'v': resolve(base, href)}


REF_TAGS = ('topicRef', 'subjectIdentifierRef', 'subjectLocatorRef')


def refs_in(container: ET.Element, base: str) -> list[dict[str, str]]:
    return [
        ref_of(child, base)
        for child in container
        if isinstance(child.tag, str) and local(child.tag) in REF_TAGS
    ]


def type_refs(elem: ET.Element, base: str) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for type_elem in kids(elem, 'type'):
        out.extend(refs_in(type_elem, base))
    return out


def scope_refs(elem: ET.Element, base: str) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for scope_elem in kids(elem, 'scope'):
        out.extend(refs_in(scope_elem, base))
    return out


def resource_of(elem: ET.Element, base: str) -> tuple[str, str]:
    data = kids(elem, 'resourceData')
    refs = kids(elem, 'resourceRef')
    if len(data) == 1 and not refs:
        datatype = data[0].attrib.get('datatype', XSD_STRING)
        value = ''.join(data[0].itertext())
        if datatype == XSD_ANY_URI:
            value = resolve(base, value)
        return value, datatype
    if len(refs) == 1 and not data:
        href = refs[0].attrib.get('href')
        if href is None:
            reject('<resourceRef> needs an href attribute')
        return resolve(base, href), XSD_ANY_URI
    reject(f'<{local(elem.tag)}> needs exactly one resource')


def variant_of(elem: ET.Element, base: str) -> dict[str, object]:
    value, datatype = resource_of(elem, base)
    return {'value': value, 'datatype': datatype, 'scope': scope_refs(elem, base)}


def name_of(elem: ET.Element, base: str) -> dict[str, object]:
    values = kids(elem, 'value')
    if len(values) != 1:
        reject('<name> needs exactly one value element')
    return {
        'value': ''.join(values[0].itertext()),
        'types': type_refs(elem, base),
        'scope': scope_refs(elem, base),
        'variants': [variant_of(child, base) for child in kids(elem, 'variant')],
    }


def occurrence_of(elem: ET.Element, base: str) -> dict[str, object]:
    value, datatype = resource_of(elem, base)
    return {
        'value': value,
        'datatype': datatype,
        'types': type_refs(elem, base),
        'scope': scope_refs(elem, base),
    }


def topic_of(elem: ET.Element, base: str, ordinal: int) -> dict[str, object]:
    topic: dict[str, object] = {'ordinal': ordinal}
    identifier = elem.attrib.get('id')
    if identifier is not None:
        topic['id'] = identifier
    topic['itemIdentities'] = [
        resolve(base, child.attrib['href']) for child in kids(elem, 'itemIdentity')
    ]
    topic['subjectIdentifiers'] = [
        resolve(base, child.attrib['href']) for child in kids(elem, 'subjectIdentifier')
    ]
    topic['subjectLocators'] = [
        resolve(base, child.attrib['href']) for child in kids(elem, 'subjectLocator')
    ]
    types: list[dict[str, str]] = []
    for instance_of in kids(elem, 'instanceOf'):
        types.extend(refs_in(instance_of, base))
    topic['types'] = types
    topic['names'] = [name_of(child, base) for child in kids(elem, 'name')]
    topic['occurrences'] = [occurrence_of(child, base) for child in kids(elem, 'occurrence')]
    return topic


def role_of(elem: ET.Element, base: str) -> dict[str, object]:
    refs = refs_in(elem, base)
    if len(refs) != 1:
        reject('<role> needs exactly one topic reference')
    return {'types': type_refs(elem, base), 'player': refs[0]}


def association_of(elem: ET.Element, base: str, ordinal: int) -> dict[str, object]:
    return {
        'ordinal': ordinal,
        'types': type_refs(elem, base),
        'scope': scope_refs(elem, base),
        'roles': [role_of(child, base) for child in kids(elem, 'role')],
    }


def oracle_document(text: str, base: str) -> dict[str, object]:
    root = ET.fromstring(text)
    if local(root.tag) != 'topicMap':
        return {'failure': f'root element is <{local(root.tag)}>, not <topicMap>'}
    document: dict[str, object] = {
        'version': root.attrib.get('version'),
        'itemIdentities': [],
        'mergeMaps': [],
        'topics': [],
        'associations': [],
    }
    item_identities: list[str] = []
    merge_maps: list[str] = []
    topics: list[dict[str, object]] = []
    associations: list[dict[str, object]] = []
    for child in root:
        if not isinstance(child.tag, str):
            continue
        name = local(child.tag)
        if name == 'itemIdentity':
            item_identities.append(resolve(base, child.attrib['href']))
        elif name == 'mergeMap':
            merge_maps.append(resolve(base, child.attrib['href']))
        elif name == 'topic':
            topics.append(topic_of(child, base, len(topics) + 1))
        elif name == 'association':
            associations.append(association_of(child, base, len(associations) + 1))
    document['itemIdentities'] = item_identities
    document['mergeMaps'] = merge_maps
    document['topics'] = topics
    document['associations'] = associations
    return document


# ---------------------------------------------------------------- reading assembly


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fixture_paths() -> list[str]:
    paths = []
    for path in sorted(FIXTURES.rglob('*')):
        if not path.is_file() or path.name == 'manifest.json':
            continue
        paths.append(path.relative_to(FIXTURES).as_posix())
    return paths


def non_xtm_samples() -> list[tuple[str, bytes]]:
    """Borrow small fixture files from other suites plus the two probes to test false claims."""
    samples: list[tuple[str, bytes]] = []
    for rel in PROBE_FILES:
        samples.append((rel, (FIXTURES / rel).read_bytes()))
    for suite in ('rif', 'swrl', 'skos', 'r2rml', 'okf', 'shacl'):
        base = REPO / 'tools' / 'fixtures' / suite
        if not base.exists():
            continue
        for path in sorted(base.rglob('*')):
            if not path.is_file() or path.name == 'manifest.json':
                continue
            if path.suffix.lower() not in ('.rif', '.swrl', '.swrlx', '.ttl', '.rdf', '.xml', '.json', '.txt', '.md'):
                continue
            data = path.read_bytes()
            if 0 < len(data) <= 60000:
                samples.append((f'{suite}/{path.relative_to(base).as_posix()}', data))
            if len(samples) >= 82:
                break
        if len(samples) >= 82:
            break
    return samples[:82]


def run_node(jobs: list[dict[str, object]], probes: list[tuple[str, bytes]]) -> dict[str, object]:
    probe_jobs = [
        {
            'name': name,
            'fileName': name.rsplit('/', 1)[-1],
            'text': data.decode('utf-8', errors='replace'),
        }
        for name, data in probes
    ]
    payload = json.dumps({'jobs': jobs, 'probes': probe_jobs})
    completed = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=payload,
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise RuntimeError(f'node driver failed: {completed.stderr[-2000:]}')
    return json.loads(completed.stdout)


JSON_LABEL_KEYS = (
    'xtmItemIdentities',
    'xtmMergeMaps',
    'xtmSubjectIdentifiers',
    'xtmSubjectLocators',
    'xtmTypes',
    'xtmNames',
    'xtmOccurrences',
    'xtmRoles',
    'xtmScope',
)


def chunk_violations(text: str, chunks: list[dict[str, object]]) -> dict[str, int]:
    violations = {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
    seen: set[str] = set()
    previous_start = -1
    for chunk in chunks:
        identifier = str(chunk['id'])
        if identifier in seen:
            violations['ids'] += 1
        seen.add(identifier)
        start = int(chunk['span']['start'])
        end = int(chunk['span']['end'])
        if start < 0 or end < start or end > len(text) or text[start:end] != chunk['text']:
            violations['span'] += 1
        if start < previous_start:
            violations['order'] += 1
        previous_start = start
        labels = chunk['labels']
        try:
            for key in JSON_LABEL_KEYS:
                if key in labels:
                    json.loads(labels[key])
        except json.JSONDecodeError:
            violations['labels'] += 1
    return violations


def document_from_chunks(chunks: list[dict[str, object]]) -> dict[str, object]:
    document: dict[str, object] = {
        'version': None,
        'itemIdentities': [],
        'mergeMaps': [],
        'topics': [],
        'associations': [],
    }
    topics: list[dict[str, object]] = []
    associations: list[dict[str, object]] = []
    for chunk in chunks:
        labels = chunk['labels']
        kind = labels.get('xtmElement')
        if kind == 'topicMap':
            document['version'] = labels.get('xtmVersion')
            document['itemIdentities'] = json.loads(labels.get('xtmItemIdentities', '[]'))
            document['mergeMaps'] = json.loads(labels.get('xtmMergeMaps', '[]'))
        elif kind == 'topic':
            topic: dict[str, object] = {'ordinal': int(labels.get('xtmIndex', '0'))}
            if 'xtmId' in labels:
                topic['id'] = labels['xtmId']
            topic['itemIdentities'] = json.loads(labels.get('xtmItemIdentities', '[]'))
            topic['subjectIdentifiers'] = json.loads(labels.get('xtmSubjectIdentifiers', '[]'))
            topic['subjectLocators'] = json.loads(labels.get('xtmSubjectLocators', '[]'))
            topic['types'] = json.loads(labels.get('xtmTypes', '[]'))
            topic['names'] = json.loads(labels.get('xtmNames', '[]'))
            topic['occurrences'] = json.loads(labels.get('xtmOccurrences', '[]'))
            topics.append(topic)
        elif kind == 'association':
            associations.append(
                {
                    'ordinal': int(labels.get('xtmIndex', '0')),
                    'types': json.loads(labels.get('xtmTypes', '[]')),
                    'scope': json.loads(labels.get('xtmScope', '[]')),
                    'roles': json.loads(labels.get('xtmRoles', '[]')),
                }
            )
    document['topics'] = topics
    document['associations'] = associations
    return document


def build_reading() -> dict[str, object]:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    valid_paths = list(manifest['valid'])
    invalid_paths = list(manifest['invalid'])
    by_path = {entry['path']: entry for entry in manifest['files']}
    paths = fixture_paths()
    texts: dict[str, str] = {}
    jobs: list[dict[str, object]] = []
    for rel in paths:
        texts[rel] = (FIXTURES / rel).read_text(encoding='utf-8-sig')
        jobs.append(
            {
                'name': rel,
                'text': texts[rel],
                'fileName': rel.rsplit('/', 1)[-1],
                'base': f'https://example.org/xtm/{rel}',
                'decode': True,
            }
        )
    samples = non_xtm_samples()
    payload = run_node(jobs, samples)
    results = {item['name']: item for item in payload['results']}

    totals: dict[str, int] = {
        'fixtures': len(paths),
        'valid': len(valid_paths),
        'invalid': len(invalid_paths),
        'probes': len(PROBE_FILES),
        'sha256Matches': sum(
            1 for rel in paths if sha256_hex((FIXTURES / rel).read_bytes()) == by_path[rel]['sha256']
        ),
        'decodedFiles': 0,
        'receivedTopics': 0,
        'receivedAssociations': 0,
        'refusals': 0,
        'oracleChecks': 0,
        'oracleEqual': 0,
        'oracleMismatches': 0,
        'refusalChecks': 0,
        'refusalMatches': 0,
        'spanViolations': 0,
        'idViolations': 0,
        'orderViolations': 0,
        'labelViolations': 0,
        'nameDetected': 0,
        'contentDetected': 0,
        'winnerXtm': 0,
        'winnerMismatches': 0,
        'nonXtmClaims': 0,
        'nonXtmProbeCount': len(samples),
    }
    tokens: dict[str, int] = {
        'topics': 0,
        'associations': 0,
        'names': 0,
        'variants': 0,
        'occurrences': 0,
        'roles': 0,
        'subjectIdentifiers': 0,
        'subjectLocators': 0,
        'itemIdentities': 0,
        'mergeMaps': 0,
    }
    records: list[dict[str, object]] = []

    for rel in valid_paths + invalid_paths:
        item = results[rel]
        chunks = item['chunks'] or []
        refusals = item['refusals'] or []
        violations = chunk_violations(texts[rel], chunks)
        totals['spanViolations'] += violations['span']
        totals['idViolations'] += violations['ids']
        totals['orderViolations'] += violations['order']
        totals['labelViolations'] += violations['labels']
        no_hint = item['noHint']
        file_hint = item['fileName']
        xtm_no_hint = next((p for p in no_hint if p['formatId'] == 'xtm'), None)
        xtm_file_hint = next((p for p in file_hint if p['formatId'] == 'xtm'), None)
        if rel in valid_paths:
            if xtm_file_hint is not None and xtm_file_hint['confidence'] == 0.97:
                totals['nameDetected'] += 1
            if xtm_no_hint is not None and xtm_no_hint['confidence'] == 0.96:
                totals['contentDetected'] += 1
            probes = no_hint if xtm_no_hint is not None else file_hint
            winner = None
            for probe in probes:
                if winner is None or probe['confidence'] > winner['confidence']:
                    winner = probe
            ok_winner = winner is not None and winner['formatId'] == 'xtm'
            totals['winnerXtm'] += 1 if ok_winner else 0
            totals['winnerMismatches'] += 0 if ok_winner else 1
        if chunks:
            totals['decodedFiles'] += 1
        for refusal in refusals:
            totals['refusals'] += 1
        detail = refusals[0]['detail'] if refusals else None
        record: dict[str, object] = {
            'path': rel,
            'chunks': len(chunks),
            'refusals': [str(r['detail']) for r in refusals],
            'failure': detail if not chunks and refusals else None,
            'detected': xtm_no_hint is not None,
            'fileNameHint': xtm_file_hint is not None,
            'violations': violations,
        }

        if rel in valid_paths:
            totals['oracleChecks'] += 1
            projected = document_from_chunks(chunks)
            for chunk in chunks:
                labels = chunk['labels']
                kind = labels.get('xtmElement')
                if kind == 'topic':
                    totals['receivedTopics'] += 1
                elif kind == 'association':
                    totals['receivedAssociations'] += 1
            for topic in projected['topics']:
                tokens['topics'] += 1
                tokens['subjectIdentifiers'] += len(topic['subjectIdentifiers'])
                tokens['subjectLocators'] += len(topic['subjectLocators'])
                tokens['itemIdentities'] += len(topic['itemIdentities'])
                for name in topic['names']:
                    tokens['names'] += 1
                    tokens['variants'] += len(name['variants'])
                tokens['occurrences'] += len(topic['occurrences'])
            tokens['associations'] += len(projected['associations'])
            for association in projected['associations']:
                tokens['roles'] += len(association['roles'])
            tokens['itemIdentities'] += len(projected['itemIdentities'])
            tokens['mergeMaps'] += len(projected['mergeMaps'])
            try:
                oracle = oracle_document(texts[rel], f'https://example.org/xtm/{rel}')
            except (ET.ParseError, KeyError, OracleReject) as exc:
                oracle = {'failure': str(exc)}
            if oracle == projected:
                totals['oracleEqual'] += 1
            else:
                totals['oracleMismatches'] += 1
                record['oracleMismatch'] = {'oracle': oracle, 'projected': projected}
        elif rel in invalid_paths:
            totals['refusalChecks'] += 1
            expected = EXPECTED_REFUSALS[rel]
            if (
                not chunks
                and len(refusals) == 1
                and refusals[0]['reason'] == 'decode-failed'
                and str(detail).startswith('xtm: ')
                and expected in str(detail)
            ):
                totals['refusalMatches'] += 1
            else:
                record['refusalMismatch'] = {
                    'expected': expected,
                    'refusals': record['refusals'],
                }

        records.append(record)

    for rel in PROBE_FILES:
        item = results[rel]
        chunks = item['chunks'] or []
        refusals = item['refusals'] or []
        detail = refusals[0]['detail'] if refusals else None
        xtm_no_hint = next((p for p in item['noHint'] if p['formatId'] == 'xtm'), None)
        xtm_file_hint = next((p for p in item['fileName'] if p['formatId'] == 'xtm'), None)
        records.append(
            {
                'path': rel,
                'chunks': len(chunks),
                'refusals': [str(r['detail']) for r in refusals],
                'failure': detail if not chunks and refusals else None,
                'detected': xtm_no_hint is not None,
                'fileNameHint': xtm_file_hint is not None,
                'violations': chunk_violations(texts[rel], chunks),
            }
        )

    for item in payload['probes']:
        for key in ('noHint', 'fileName'):
            if any(p['formatId'] == 'xtm' for p in item[key]):
                totals['nonXtmClaims'] += 1

    reading: dict[str, object] = {
        'totals': totals,
        'tokens': tokens,
        'records': records,
        'expectedRefusals': EXPECTED_REFUSALS,
        'nonXtmSample': [name for name, _ in samples],
        'knownLimits': [
            'The reader is the XTM syntax layer with the data-model constraints; it does not implement the TMDM merge/clustering algorithm or compare CXTM canonical output.',
            'mergeMap hrefs are recorded, not loaded: an external merge document is a separate source.',
            'resourceData with datatype xsd:anyType (embedded XML) is refused by name.',
            'XTM 1.0 (ISO 13250:2000, namespace .../xtm/1.0/) is a different syntax and is not read.',
            'The heuer/cxtm suite is a community XTM input/refusal corpus, not a W3C conformance suite.',
        ],
    }
    return reading


def passed(reading: dict[str, object]) -> bool:
    totals = reading['totals']
    expected = {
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
    }
    for key, value in expected.items():
        if totals[key] != value:
            return False
    tokens = reading['tokens']
    for key, value in {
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
    }.items():
        if tokens[key] != value:
            return False
    return True


def render(reading: dict[str, object]) -> str:
    totals = reading['totals']
    tokens = reading['tokens']
    lines = [
        (
            f"fixtures {totals['fixtures']} (valid {totals['valid']}, invalid {totals['invalid']}, "
            f"probes {totals['probes']}): sha256 matches {totals['sha256Matches']}/{totals['fixtures']}"
        ),
        (
            f"decoded files {totals['decodedFiles']}, topics {totals['receivedTopics']}, "
            f"associations {totals['receivedAssociations']}, refusals {totals['refusals']}"
        ),
        (
            f"oracle equal {totals['oracleEqual']}/{totals['oracleChecks']}, refusals matched "
            f"{totals['refusalMatches']}/{totals['refusalChecks']}"
        ),
        (
            f"span violations {totals['spanViolations']}, id {totals['idViolations']}, order "
            f"{totals['orderViolations']}, labels {totals['labelViolations']}"
        ),
        (
            f"detection: name {totals['nameDetected']}, content {totals['contentDetected']}, xtm "
            f"wins {totals['winnerXtm']} (mismatches {totals['winnerMismatches']}), non-xtm claims "
            f"{totals['nonXtmClaims']} of {totals['nonXtmProbeCount']}"
        ),
        (
            f"tokens: names {tokens['names']}, variants {tokens['variants']}, occurrences "
            f"{tokens['occurrences']}, roles {tokens['roles']}, subject identifiers "
            f"{tokens['subjectIdentifiers']}, subject locators {tokens['subjectLocators']}, item "
            f"identities {tokens['itemIdentities']}, merge maps {tokens['mergeMaps']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='XTM read-back suite')
    parser.add_argument('--write', metavar='PATH', help='write the reading JSON to PATH')
    parser.add_argument('--json', action='store_true', help='print the reading JSON')
    args = parser.parse_args()
    reading = build_reading()
    if args.json:
        print(json.dumps(reading, indent=1, ensure_ascii=False))
    else:
        print(render(reading))
    if args.write:
        out = Path(args.write)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(reading, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
    return 0 if passed(reading) else 1


if __name__ == '__main__':
    sys.exit(main())
