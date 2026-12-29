#!/usr/bin/env python3
"""Read-back suite for the `biopax` input decoding over the official BioPAX validator corpus.

The `biopax` reader decodes BioPAX Level 3 and Level 2 documents (RDF/XML and Turtle), upgrading
Level 2 terms through Paxtools' published mapping tables. The corpus is the 26 unique `.owl`
documents shipped in the official BioPAX validator repository (MIT), copied byte-for-byte, plus two
constructed Turtle cases and eight non-BioPAX probes. rdflib is an independent RDF/XML + Turtle
parser, so the suite checks the decoder against a foreign implementation rather than against the
same RDF/XML evaluator it reuses from `rdfxml`:

1. **Reference corpus.** `tools/fixtures/biopax/manifest.json` records each file's role, size,
   SHA-256 and source; the 26 validator files are untouched.
2. **Independent projection.** rdflib parses every valid fixture and a separate Python projection
   builds the same canonical label map (Level 3 classes/properties, Level 2 class/property upgrades,
   `DIRECTION` literal upgrade, sorted/deduplicated values, language tags) the chunk labels carry;
   the label maps are compared per entity.
3. **Chunk contract.** Every decoded document is checked for unique sequential ids, in-bounds
   code-point spans, `text` equal to the source slice, non-decreasing span starts and parseable
   JSON labels.
4. **Detection matrix.** Every valid fixture is accepted by content (0.96), wins selection even
   with its `.owl`/`.ttl` file-name hint, and is accepted by the `.biopax.owl` hint (0.97); the
   eight probes and a 100-file sample of the other fixture families must not be claimed.

The reading is written to JSON so `tools/__tests__/test_biopax_suite.py` can pin it against the
copy committed in `cortex-docs/evidence/biopax.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import subprocess
import sys
from pathlib import Path

from rdflib import Graph, Literal, URIRef
from rdflib.namespace import RDF

logging.getLogger('rdflib').setLevel(logging.ERROR)

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'biopax'
BASE = 'https://cortex-e.invalid/biopax/document'
BIO2 = 'http://www.biopax.org/release/biopax-level2.owl#'
BIO3 = 'http://www.biopax.org/release/biopax-level3.owl#'

CLASS_MAP = {
    'publicationXref': 'PublicationXref',
    'relationshipXref': 'RelationshipXref',
    'sequenceInterval': 'SequenceInterval',
    'experimentalForm': 'ExperimentalForm',
    'pathway': 'Pathway',
    'evidence': 'Evidence',
    'bioSource': 'BioSource',
    'dataSource': 'Provenance',
    'deltaGprimeO': 'DeltaG',
    'entity': 'EntityReference',
    'interaction': 'Interaction',
    'conversion': 'Conversion',
    'kPrime': 'KPrime',
    'biochemicalReaction': 'BiochemicalReaction',
    'sequenceSite': 'SequenceSite',
    'transport': 'Transport',
    'pathwayStep': 'PathwayStep',
    'xref': 'Xref',
    'catalysis': 'Catalysis',
    'chemicalStructure': 'ChemicalStructure',
    'control': 'Control',
    'sequenceFeature': 'EntityFeature',
    'physicalInteraction': 'MolecularInteraction',
    'rna': 'RnaRegionReference',
    'dna': 'DnaRegionReference',
    'protein': 'ProteinReference',
    'smallMolecule': 'SmallMoleculeReference',
    'complex': 'Complex',
    'physicalEntity': 'PhysicalEntity',
    'physicalEntityParticipant': 'PhysicalEntity',
    'sequenceParticipant': 'PhysicalEntity',
    'sequenceLocation': 'SequenceLocation',
    'complexAssembly': 'ComplexAssembly',
    'modulation': 'Modulation',
    'transportWithBiochemicalReaction': 'TransportWithBiochemicalReaction',
    'unificationXref': 'UnificationXref',
    'utilityClass': 'UtilityClass',
    'confidence': 'Score',
    'openControlledVocabulary': 'ControlledVocabulary',
}

PROPERTY_MAP = {
    'ID': 'id',
    'DB': 'db',
    'YEAR': 'year',
    'AUTHORS': 'author',
    'DB-VERSION': 'dbVersion',
    'ID-VERSION': 'idVersion',
    'TITLE': 'title',
    'URL': 'url',
    'SOURCE': 'source',
    'NAME': 'standardName',
    'SYNONYMS': 'name',
    'SHORT-NAME': 'displayName',
    'COMMENT': 'comment',
    'AVAILABILITY': 'availability',
    'XREF': 'xref',
    'CELLULAR-LOCATION': 'cellularLocation',
    'PHYSICAL-ENTITY': 'entityReference',
    'SEQUENCE-FEATURE-LIST': 'feature',
    'DATA-SOURCE': 'dataSource',
    'SEQUENCE-INTERVAL-BEGIN': 'sequenceIntervalBegin',
    'SEQUENCE-INTERVAL-END': 'sequenceIntervalEnd',
    'PARTICIPANT': 'experimentalFormEntity',
    'EXPERIMENTAL-FORM': 'experimentalForm',
    'EXPERIMENTAL-FORM-TYPE': 'experimentalFormDescription',
    'ORGANISM': 'organism',
    'PATHWAY-COMPONENTS': 'pathwayComponent',
    'EVIDENCE': 'evidence',
    'PARTICIPANTS': 'participant',
    'CONFIDENCE': 'confidence',
    'EVIDENCE-CODE': 'evidenceCode',
    'TAXON-XREF': 'xref',
    'CELLTYPE': 'cellType',
    'TISSUE': 'tissue',
    'PMG': 'pMg',
    'DELTA-G-PRIME-O': 'deltaGPrime0',
    'IONIC-STRENGTH': 'ionicStrength',
    'PH': 'ph',
    'TEMPERATURE': 'temperature',
    'LEFT': 'left',
    'RIGHT': 'right',
    'SPONTANEOUS': 'spontaneous',
    'INTERACTION-TYPE': 'interactionType',
    'TERM': 'term',
    'K-PRIME': 'kPrime',
    'KEQ': 'kEQ',
    'EC-NUMBER': 'eCNumber',
    'DELTA-S': 'deltaS',
    'DELTA-H': 'deltaH',
    'DELTA-G': 'deltaG',
    'POSITION-STATUS': 'positionStatus',
    'SEQUENCE-POSITION': 'sequencePosition',
    'STEP-INTERACTIONS': 'stepProcess',
    'NEXT-STEP': 'nextStep',
    'CHEMICAL-FORMULA': 'chemicalFormula',
    'MOLECULAR-WEIGHT': 'molecularWeight',
    'STRUCTURE': 'structure',
    'CONTROL-TYPE': 'controlType',
    'CONTROLLER': 'controller',
    'CONTROLLED': 'controlled',
    'DIRECTION': 'catalysisDirection',
    'COFACTOR': 'cofactor',
    'STRUCTURE-DATA': 'structureData',
    'STRUCTURE-FORMAT': 'structureFormat',
    'FEATURE-LOCATION': 'featureLocation',
    'FEATURE-TYPE': 'featureLocationType',
    'SEQUENCE': 'sequence',
    'COMPONENTS': 'component',
    'CONFIDENCE-VALUE': 'value',
    'RELATIONSHIP-TYPE': 'relationshipType',
    'STOICHIOMETRIC-COEFFICIENT': 'stoichiometricCoefficient',
}

DIRECTION_VALUES = {
    'PHYSIOL-LEFT-TO-RIGHT': 'LEFT-TO-RIGHT',
    'PHYSIOL-RIGHT-TO-LEFT': 'RIGHT-TO-LEFT',
    'IRREVERSIBLE-LEFT-TO-RIGHT': 'LEFT-TO-RIGHT',
    'IRREVERSIBLE-RIGHT-TO-LEFT': 'RIGHT-TO-LEFT',
    'L-R': 'LEFT-TO-RIGHT',
    'R-L': 'RIGHT-TO-LEFT',
}

EXPECTED_TOTALS = {
    'fixtures': 36,
    'valid': 28,
    'probes': 8,
    'sha256Matches': 36,
    'decodedFiles': 28,
    'entities': 1387,
    'refusals': 0,
    'oracleChecks': 28,
    'oracleEqual': 28,
    'oracleMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'contentDetected': 28,
    'fileNameWinner': 28,
    'winnerMismatches': 0,
    'hintDetected': 28,
    'nonBiopaxClaims': 0,
    'nonBiopaxProbeCount': 108,
}

EXPECTED_TOKENS = {
    'entities': 1387,
    'validatorEntities': 1379,
    'turtleEntities': 8,
    'level2Files': 3,
    'level2Entities': 1190,
    'level3Entities': 197,
    'classAssignments': 1387,
    'propertyLabels': 3154,
    'largestFileEntities': 1133,
}

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const detectors = registry.detectors();
const input = JSON.parse(readFileSync(0, 'utf8'));
const probeAll = (bytes, hint) =>
  detectors
    .map((detector) => ({ id: detector.id, result: detector.probe(bytes, hint) }))
    .filter((entry) => entry.result.ok)
    .map((entry) => ({
      id: entry.id,
      formatId: entry.result.formatId,
      confidence: entry.result.confidence,
    }));
const resolved = registry.resolve('biopax', '1');
if (!resolved.ok) throw new Error(resolved.refusal.detail);
const jobs = input.jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const out = {
    name: job.name,
    noHint: probeAll(bytes, {}),
    fileName: probeAll(bytes, { fileName: job.fileName }),
    hinted: probeAll(bytes, { fileName: 'fixture.biopax.owl' }),
  };
  if (job.decode) {
    const decoded = resolved.value.decoder.decode({
      ref: { uri: job.base, tenant: 'T', workspace: 'W' },
      bytes,
    });
    out.chunks = decoded.chunks.map((chunk) => ({
      id: chunk.id,
      span: chunk.span,
      text: chunk.text,
      labels: chunk.labels ?? {},
    }));
    out.refusals = decoded.refusals;
  }
  return out;
});
process.stdout.write(JSON.stringify({ jobs }));
"""


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def level_of(iri: str):
    if iri.startswith(BIO3):
        return 3
    if iri.startswith(BIO2):
        return 2
    return None


def value_of(obj) -> str:
    if isinstance(obj, Literal):
        language = obj.language
        return f'{str(obj)}@{language}' if language else str(obj)
    return str(obj)


def oracle_labels(text: str, fmt: str) -> dict[str, dict[str, str]]:
    """Project a parsed graph with rdflib into the canonical label map the decoder emits."""
    graph = Graph()
    graph.parse(data=text, format=fmt, publicID=BASE)
    drafts: dict[str, dict[str, object]] = {}
    for subject, predicate, obj in graph:
        s = str(subject)
        p = str(predicate)
        if predicate == RDF.type:
            if not isinstance(obj, URIRef):
                continue
            level = level_of(str(obj))
            if level is None:
                continue
            namespace = BIO3 if level == 3 else BIO2
            local = str(obj)[len(namespace):]
            if local == '':
                continue
            draft = drafts.setdefault(s, {'classes': set(), 'levels': set(), 'props': {}})
            draft['levels'].add(level)
            draft['classes'].add(CLASS_MAP.get(local, local) if level == 2 else local)
            continue
        level = level_of(p)
        if level is None:
            continue
        namespace = BIO3 if level == 3 else BIO2
        local = p[len(namespace):]
        if local == '':
            continue
        term = PROPERTY_MAP.get(local, local) if level == 2 else local
        value = value_of(obj)
        if level == 2 and local == 'DIRECTION' and isinstance(obj, Literal):
            value = DIRECTION_VALUES.get(str(obj), value)
        draft = drafts.setdefault(s, {'classes': set(), 'levels': set(), 'props': {}})
        props = draft['props']
        props.setdefault(term, set()).add(value)

    result: dict[str, dict[str, str]] = {}
    for subject, draft in drafts.items():
        classes = draft['classes']
        if not classes:
            continue
        levels = draft['levels']
        labels = {
            'biopaxElement': 'entity',
            'biopaxClass': ', '.join(sorted(classes)),
            'biopaxIri': subject,
            'biopaxLevel': '3' if 3 in levels else '2',
        }
        for term in sorted(draft['props']):
            labels[term] = ', '.join(sorted(draft['props'][term]))
        result[subject] = labels
    return result


def chunk_violations(text: str, chunks: list[dict]) -> dict[str, int]:
    chars = list(text)
    span = ids = order = labels = 0
    seen: set[str] = set()
    previous_start = -1
    for index, chunk in enumerate(chunks):
        chunk_span = chunk.get('span') or {}
        start = chunk_span.get('start')
        end = chunk_span.get('end')
        if (
            not isinstance(start, int)
            or not isinstance(end, int)
            or start < 0
            or end < start
            or end > len(chars)
            or ''.join(chars[start:end]) != chunk.get('text')
        ):
            span += 1
        if isinstance(start, int):
            if start < previous_start:
                order += 1
            previous_start = max(previous_start, start)
        chunk_id = chunk.get('id')
        if not isinstance(chunk_id, str) or chunk_id in seen or chunk_id != f'entity-{index + 1}':
            ids += 1
        if isinstance(chunk_id, str):
            seen.add(chunk_id)
        chunk_labels = chunk.get('labels')
        if (
            not isinstance(chunk_labels, dict)
            or chunk_labels.get('biopaxElement') != 'entity'
            or chunk_labels.get('biopaxLevel') not in ('2', '3')
            or not isinstance(chunk_labels.get('biopaxClass'), str)
            or not isinstance(chunk_labels.get('biopaxIri'), str)
        ):
            labels += 1
        elif any(not isinstance(k, str) or not isinstance(v, str) for k, v in chunk_labels.items()):
            labels += 1
    return {'span': span, 'ids': ids, 'order': order, 'labels': labels}


def non_biopax_samples(limit: int = 100) -> list[tuple[str, str]]:
    paths = []
    for path in sorted((REPO / 'tools' / 'fixtures').rglob('*')):
        if not path.is_file() or path.name in ('manifest.json', 'LICENSE.txt'):
            continue
        if 'biopax' in path.relative_to(REPO / 'tools' / 'fixtures').parts:
            continue
        if 0 < path.stat().st_size <= 60000:
            paths.append(path)
    if len(paths) > limit:
        step = len(paths) / limit
        paths = [paths[int(i * step)] for i in range(limit)]
    samples = []
    for path in paths:
        data = path.read_bytes()
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            continue
        samples.append((path.relative_to(REPO / 'tools' / 'fixtures').as_posix(), text))
    return samples


def build_reading() -> dict[str, object]:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    manifest_paths = {entry['path'] for entry in manifest['files']}
    on_disk = {
        path.relative_to(FIXTURES).as_posix()
        for path in FIXTURES.rglob('*')
        if path.is_file() and path.name not in ('manifest.json', 'LICENSE.txt')
    }
    if manifest_paths != on_disk:
        raise SystemExit(f'manifest and disk disagree: {sorted(manifest_paths ^ on_disk)[:5]}')
    sha_matches = sum(
        1
        for entry in manifest['files']
        if (FIXTURES / entry['path']).stat().st_size == entry['bytes']
        and sha256_of(FIXTURES / entry['path']) == entry['sha256']
    )

    jobs = []
    valid_meta = {}
    for entry in manifest['files']:
        rel = entry['path']
        text = (FIXTURES / rel).read_text(encoding='utf-8')
        job = {
            'name': rel,
            'fileName': Path(rel).name,
            'text': text,
            'decode': rel in manifest['valid'],
        }
        if job['decode']:
            job['base'] = BASE
            valid_meta[rel] = ('turtle' if rel.endswith('.ttl') else 'xml', entry['role'])
        jobs.append(job)

    samples = non_biopax_samples()
    for rel, text in samples:
        jobs.append({'name': 'sample:' + rel, 'fileName': Path(rel).name, 'text': text, 'decode': False})

    proc = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=json.dumps({'jobs': jobs}),
        text=True,
        capture_output=True,
        check=True,
    )
    payload = json.loads(proc.stdout)
    results = {item['name']: item for item in payload['jobs']}

    totals = {key: 0 for key in EXPECTED_TOTALS}
    tokens = {key: 0 for key in EXPECTED_TOKENS}
    records = []
    totals['fixtures'] = len(manifest['files'])
    totals['valid'] = len(manifest['valid'])
    totals['probes'] = len(manifest['probes'])
    totals['sha256Matches'] = sha_matches
    totals['nonBiopaxProbeCount'] = len(manifest['probes']) + len(samples)

    failure_details = []
    for rel in manifest['valid']:
        item = results[rel]
        fmt, role = valid_meta[rel]
        text = (FIXTURES / rel).read_text(encoding='utf-8')
        chunks = item.get('chunks') or []
        refusals = item.get('refusals') or []
        violations = chunk_violations(text, chunks)
        expected = oracle_labels(text, fmt)
        actual = {chunk['labels'].get('biopaxIri'): chunk['labels'] for chunk in chunks}
        equal = actual == expected
        if equal:
            totals['oracleEqual'] += 1
        else:
            missing = sorted(set(expected) - set(actual))
            extra = sorted(set(actual) - set(expected))
            differ = sorted(
                key for key in set(expected) & set(actual) if expected[key] != actual[key]
            )
            failure_details.append(
                {
                    'path': rel,
                    'missing': missing[:3],
                    'extra': extra[:3],
                    'differ': differ[:3],
                    'expectedSample': expected[differ[0]] if differ else None,
                    'actualSample': actual[differ[0]] if differ else None,
                }
            )
        totals['oracleChecks'] += 1
        totals['decodedFiles'] += 1 if chunks else 0
        totals['entities'] += len(chunks)
        totals['refusals'] += len(refusals)
        totals['spanViolations'] += violations['span']
        totals['idViolations'] += violations['ids']
        totals['orderViolations'] += violations['order']
        totals['labelViolations'] += violations['labels']
        if any(probe['formatId'] == 'biopax' for probe in item['noHint']):
            totals['contentDetected'] += 1
        winner = None
        for probe in item['fileName']:
            if winner is None or probe['confidence'] > winner['confidence']:
                winner = probe
        if winner is not None and winner['formatId'] == 'biopax':
            totals['fileNameWinner'] += 1
        if any(probe['formatId'] == 'biopax' for probe in item['hinted']):
            totals['hintDetected'] += 1
        files_with_level2 = any(
            chunk['labels'].get('biopaxLevel') == '2' for chunk in chunks
        )
        if files_with_level2:
            tokens['level2Files'] += 1
        for chunk in chunks:
            labels = chunk['labels']
            if labels.get('biopaxLevel') == '2':
                tokens['level2Entities'] += 1
            elif labels.get('biopaxLevel') == '3':
                tokens['level3Entities'] += 1
            tokens['classAssignments'] += len(labels.get('biopaxClass', '').split(', '))
            tokens['propertyLabels'] += max(0, len(labels) - 4)
        if role == 'validator':
            tokens['validatorEntities'] += len(chunks)
        else:
            tokens['turtleEntities'] += len(chunks)
        tokens['entities'] += len(chunks)
        tokens['largestFileEntities'] = max(tokens['largestFileEntities'], len(chunks))
        records.append(
            {
                'path': rel,
                'role': role,
                'chunks': len(chunks),
                'refusals': len(refusals),
                'contentDetected': any(probe['formatId'] == 'biopax' for probe in item['noHint']),
                'fileNameWinner': winner['formatId'] if winner is not None else None,
                'violations': violations,
                'oracleEqual': equal,
            }
        )

    for rel in manifest['probes']:
        item = results[rel]
        claims = [probe for probe in item['noHint'] if probe['formatId'] == 'biopax']
        file_claims = [probe for probe in item['fileName'] if probe['formatId'] == 'biopax']
        totals['nonBiopaxClaims'] += len(claims) + len(file_claims)
        if claims or file_claims:
            failure_details.append({'path': rel, 'claimedBy': 'probe'})
        records.append(
            {
                'path': rel,
                'role': 'probe',
                'chunks': 0,
                'refusals': 0,
                'contentDetected': bool(claims),
                'fileNameWinner': item['fileName'][0]['formatId'] if item['fileName'] else None,
                'violations': {'span': 0, 'ids': 0, 'order': 0, 'labels': 0},
                'oracleEqual': True,
            }
        )

    for rel, _ in samples:
        item = results['sample:' + rel]
        for key in ('noHint', 'fileName'):
            claims = [probe for probe in item[key] if probe['formatId'] == 'biopax']
            if claims:
                totals['nonBiopaxClaims'] += len(claims)
                failure_details.append({'path': rel, 'claimedBy': key})

    totals['oracleMismatches'] = totals['oracleChecks'] - totals['oracleEqual']
    totals['winnerMismatches'] = totals['valid'] - totals['fileNameWinner']

    reading: dict[str, object] = {
        'totals': totals,
        'tokens': tokens,
        'records': records,
        'manifest': manifest,
        'nonBiopaxSample': [name for name, _ in samples],
        'failureDetails': failure_details,
        'knownLimits': [
            'ISO/IEC 24707 is unrelated to BioPAX; BioPAX publishes no conformance test suite of its own. The corpus is the official BioPAX/validator repository (MIT) rule-test and distribution examples.',
            'Level 2 terms are upgraded by name through the Paxtools mapping tables; the reader does not re-model Level 2 participants, stoichiometries or nested participants beyond that rename.',
            'Level 1 is not claimed: a Level 1 document falls through to the generic RDF/XML reader.',
            'owl:imports and external BioPAX ontologies are recorded as data, never fetched; a document that imports another model decodes only its own statements.',
            'Semantic BioPAX validator rules (cardinality, controlled vocabulary lookups, dangling references) are not run by the decoder; the validator test inputs are used as documents, including inputs that violate a rule by design.',
            'The external TTL serialisations are constructed cases; the upstream corpus is RDF/XML only.',
            'RDF/XML requires a base IRI; relative IRIs in a document with no absolute source URI resolve against the fixed synthetic base https://cortex-e.invalid/biopax/document.',
        ],
    }
    return reading


def passed(reading: dict[str, object]) -> bool:
    totals = reading['totals']
    tokens = reading['tokens']
    for key, value in EXPECTED_TOTALS.items():
        if totals.get(key) != value:
            return False
    for key, value in EXPECTED_TOKENS.items():
        if tokens.get(key) != value:
            return False
    return True


def render(reading: dict[str, object]) -> str:
    totals = reading['totals']
    tokens = reading['tokens']
    lines = [
        (
            f"fixtures {totals['fixtures']} (valid {totals['valid']}, probes {totals['probes']}): "
            f"sha256 matches {totals['sha256Matches']}/{totals['fixtures']}"
        ),
        (
            f"decoded files {totals['decodedFiles']}, entities {totals['entities']}, refusals "
            f"{totals['refusals']}"
        ),
        (
            f"oracle equal {totals['oracleEqual']}/{totals['oracleChecks']}, span violations "
            f"{totals['spanViolations']}, id {totals['idViolations']}, order "
            f"{totals['orderViolations']}, labels {totals['labelViolations']}"
        ),
        (
            f"detection: content {totals['contentDetected']}, file-name winner "
            f"{totals['fileNameWinner']} (mismatches {totals['winnerMismatches']}), hinted "
            f"{totals['hintDetected']}, non-biopax claims {totals['nonBiopaxClaims']} of "
            f"{totals['nonBiopaxProbeCount']}"
        ),
        (
            f"tokens: validator/turtle entities {tokens['validatorEntities']}/"
            f"{tokens['turtleEntities']}, level2 files {tokens['level2Files']}, level2/3 entities "
            f"{tokens['level2Entities']}/{tokens['level3Entities']}, class assignments "
            f"{tokens['classAssignments']}, property labels {tokens['propertyLabels']}, largest "
            f"file {tokens['largestFileEntities']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='BioPAX Level 2/3 read-back suite')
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
