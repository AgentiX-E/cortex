#!/usr/bin/env python3
"""SKOS and SHACL reading for the `cortex-io` domain projections over Turtle.

The two decoders are projections: `skos` turns a SKOS Turtle vocabulary into scheme, collection
and concept chunks, and `shacl` turns a SHACL shapes graph into shape chunks. Neither format has
a conformance suite that tests a *projection* (the W3C SHACL Core suite tests validation, not
shape extraction; the W3C SKOS data-model test-suite page is an unfinished TODO list), so this
tool measures what can be measured rigorously:

## SHACL — the W3C SHACL Core (and SHACL 1.2 Core) suites as fixture corpus

Both suites are committed fixtures under `tools/fixtures/shacl-core` and `shacl12-core` (snapshot
by `tools/shacl-core-snapshot.py`). Every `.ttl` file is read twice through the built package:

1. through the `turtle` decoder, whose triples are the oracle for the shape projection. That the
   Turtle reader itself reads the corpus faithfully is pinned separately: the snapshot manifest
   records the statement count `rdflib` derived, and the reader's statement count must equal it
   (a file that repeats a triple states it twice while `rdflib`'s graph collapses it — the reader's
   unique-triple count must equal the manifest count in that case, which is how the single
   differing file is explained rather than waived);
2. through the `shacl` decoder, whose chunks must be exactly the shape projection of those
   triples: one chunk per shape, `shape-N` in document order, `shapeKind` and every SHACL
   predicate's local name with its sorted values, `( item item )` for list heads and
   `text@language` for tagged literals.

In addition, every named shape is checked against `rdflib`'s own parse of the same file: the
parameter names must agree, and every parameter whose objects are all IRIs or literals must agree
value for value (blank-node values are compared only through the Turtle oracle because `rdflib`
assigns blank labels of its own).

Detection is checked too: a file that declares shapes must probe as `shacl` (0.96, over
`turtle`'s 0.95 hint), a file that declares none must not produce a chunk, and the shapes the
`shacl` probe claims must be the files the projection finds shapes in (a report-only file may
still probe `shacl` and decode empty; that list is printed, not hidden).

## SKOS — Skosmos's test vocabularies as fixture corpus

Skosmos (NatLibFi) is the reference SKOS publishing platform; its test vocabulary directory is
the closest thing the domain has to an operational SKOS corpus, and one of its files (`yso.ttl`)
is a real extract of the Finnish YSO ontology (14,087 statements, 3 schemes, 284 concepts
including SKOS-XL labels). `tools/fixtures/skos/manifest.json` records commit, path and SHA-256
of each file. For every fixture:

- `rdflib` computes the expected projection independently: concepts (typed or stated), label
  literals sorted and qualified by language, relations with the SKOS inverse/symmetric entailments,
  scheme titles/descriptions/top concepts/concept counts, collections with `skos:member` and
  `skos:memberList` membership;
- the `skos` decoder's chunks must carry exactly those labels (as a dict, so nothing is split on
  the join separator), anchored to the code-point slice the statements occupy;
- the `turtle` decoder's statement count must equal `rdflib`'s unique-triple count;
- the probe must choose `skos` (0.96) over `turtle` (0.95).

The reading is written by `--write` to JSON so `tools/__tests__/test_skos_shacl_suite.py` can pin
it against the copy committed in `cortex-docs/evidence/skos-shacl.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures'
SKOS_DIR = FIXTURES / 'skos'
SHACL_DIRS = {'core': FIXTURES / 'shacl-core', 'core12': FIXTURES / 'shacl12-core'}

RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
RDF_FIRST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#first'
RDF_REST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest'
RDF_NIL = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil'
SKOS_NS = 'http://www.w3.org/2004/02/skos/core#'
SKOSXL_NS = 'http://www.w3.org/2008/05/skos-xl#'
SH_NS = 'http://www.w3.org/ns/shacl#'
RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label'
RDFS_COMMENT = 'http://www.w3.org/2000/01/rdf-schema#comment'
DCT_TITLE = 'http://purl.org/dc/terms/title'
DCT_DESCRIPTION = 'http://purl.org/dc/terms/description'
DC_TITLE = 'http://purl.org/dc/elements/1.1/title'
DC_DESCRIPTION = 'http://purl.org/dc/elements/1.1/description'
OWL_DEPRECATED = 'http://www.w3.org/2002/07/owl#deprecated'

CHUNK_KINDS = frozenset({'block', 'row', 'symbol'})

#: SHACL predicates that do not make their subject a shape: the validation-report half and the
#: SHACL 1.2 `sh:shape` data annotation (which points a resource at a shape, it is not a shape).
SH_NON_SHAPE = frozenset(
    {
        'conforms',
        'result',
        'detail',
        'focusNode',
        'resultPath',
        'resultSeverity',
        'resultMessage',
        'sourceConstraint',
        'sourceConstraintComponent',
        'sourceShape',
        'value',
        'shape',
    }
)
SH_NODE_SHAPE = SH_NS + 'NodeShape'
SH_PROPERTY_SHAPE = SH_NS + 'PropertyShape'
SHAPE_TYPES = frozenset({SH_NODE_SHAPE, SH_PROPERTY_SHAPE})

SKOS = SKOS_NS
SKOS_CONCEPT_PREDICATES = frozenset(
    {SKOS + name for name in (
        'prefLabel',
        'altLabel',
        'hiddenLabel',
        'definition',
        'scopeNote',
        'notation',
        'broader',
        'narrower',
        'related',
        'broaderTransitive',
        'narrowerTransitive',
        'relatedTransitive',
        'exactMatch',
        'closeMatch',
        'broadMatch',
        'narrowMatch',
        'relatedMatch',
        'inScheme',
        'topConceptOf',
        'note',
        'changeNote',
        'editorialNote',
        'example',
        'historyNote',
    )}
    | {
        SKOSXL_NS + 'prefLabel',
        SKOSXL_NS + 'altLabel',
        SKOSXL_NS + 'hiddenLabel',
    }
)
SKOS_TITLE_PREDICATES = frozenset(
    {SKOS + 'prefLabel', RDFS_LABEL, DCT_TITLE, DC_TITLE}
)
SKOS_DESCRIPTION_PREDICATES = frozenset(
    {RDFS_COMMENT, DCT_DESCRIPTION, DC_DESCRIPTION}
)
SKOS_SYMMETRIC = {
    SKOS + 'broader': 'narrower',
    SKOS + 'narrower': 'broader',
    SKOS + 'related': 'related',
    SKOS + 'exactMatch': 'exactMatch',
    SKOS + 'closeMatch': 'closeMatch',
    SKOS + 'broadMatch': 'narrowMatch',
    SKOS + 'narrowMatch': 'broadMatch',
    SKOS + 'relatedMatch': 'relatedMatch',
    SKOS + 'hasTopConcept': 'topConceptOf',
    SKOS + 'topConceptOf': 'hasTopConcept',
    SKOS + 'member': 'memberOf',
}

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
      labels: chunk.labels ?? {},
    })),
    refusals: outcome.refusals,
    probeNoHint: probe({}),
    probeFileName: probe({ fileName: job.fileName }),
  };
});
process.stdout.write(JSON.stringify(out));
"""


def rdflib() -> Any:
    """The `rdflib` module with literal normalisation off, so lexical forms stay as written."""
    import logging
    import warnings

    import rdflib as module

    module.NORMALIZE_LITERALS = False
    logging.getLogger('rdflib.term').setLevel(logging.ERROR)
    warnings.filterwarnings('ignore', module='rdflib')
    return module


def js_sort(values: Any) -> list[str]:
    """Sort strings the way the decoder does: by UTF-16 code units, deduplicated."""
    return sorted({str(value) for value in values}, key=lambda text: text.encode('utf-16-be'))


def qualified(text: str, language: str | None) -> str:
    """A literal as the labels print it: its text, plus `@language` when tagged."""
    return f'{text}@{language}' if language else text


# --------------------------------------------------------------------------------------
# Job construction and the Node driver


def skos_jobs() -> list[dict[str, str]]:
    """Every SKOS fixture, decoded once as `skos` and once as `turtle` (statement cross-check)."""
    jobs: list[dict[str, str]] = []
    for path in sorted(SKOS_DIR.glob('*.ttl')):
        text = path.read_text(encoding='utf-8')
        name = path.name
        jobs.append({'key': f'skos:{name}', 'formatId': 'skos', 'text': text, 'fileName': name, 'uri': f'file:///{name}'})
        jobs.append({'key': f'turtle:skos:{name}', 'formatId': 'turtle', 'text': text, 'fileName': name, 'uri': f'file:///{name}'})
    return jobs


def shacl_files(suite: str) -> list[str]:
    """The `.ttl` files the suite's snapshot manifest lists, in sorted order."""
    manifest = json.loads((SHACL_DIRS[suite] / 'manifest.json').read_text(encoding='utf-8'))
    return sorted(rel for rel in manifest['files'] if rel.endswith('.ttl'))


def shacl_jobs(suite: str) -> list[dict[str, str]]:
    """Every SHACL suite file, decoded as `shacl` and as `turtle` (the projection oracle)."""
    root = SHACL_DIRS[suite]
    jobs: list[dict[str, str]] = []
    for rel in shacl_files(suite):
        text = (root / 'source' / rel).read_text(encoding='utf-8')
        name = rel.rsplit('/', 1)[-1]
        jobs.append({'key': f'shacl:{suite}:{rel}', 'formatId': 'shacl', 'text': text, 'fileName': name, 'uri': f'file:///{rel}'})
        jobs.append({'key': f'turtle:shacl:{suite}:{rel}', 'formatId': 'turtle', 'text': text, 'fileName': name, 'uri': f'file:///{rel}'})
    return jobs


def run_node(jobs: list[dict[str, str]]) -> dict[str, dict]:
    """Decode every job through the built package in one Node process."""
    done = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=json.dumps(jobs),
        capture_output=True,
        text=True,
        timeout=600,
    )
    if done.returncode != 0:
        raise RuntimeError(f'node driver failed ({done.returncode}): {done.stderr[:2000]}')
    return {row['key']: row for row in json.loads(done.stdout)}


def winner_of(probes: list[dict], detector_order: list[str]) -> dict:
    """The pick `ingest` makes: highest confidence, ties to the earlier-registered detector."""
    best: dict | None = None
    for probe in probes:
        rank = (probe['confidence'], -detector_order.index(probe['id']))
        if best is None or rank > best[0]:
            best = (rank, probe)
    if best is None:
        return {'winner': None, 'confidence': 0.0, 'runnersUp': []}
    ordered = sorted(probes, key=lambda probe: (-probe['confidence'], detector_order.index(probe['id'])))
    runners = [
        {'formatId': probe['formatId'], 'confidence': probe['confidence']}
        for probe in ordered
        if probe is not best[1]
    ]
    return {'winner': best[1]['formatId'], 'confidence': best[1]['confidence'], 'runnersUp': runners}


def detection_of(decoded: dict) -> dict:
    """The probe result for a file name hint (`name.ttl`), as `ingest` would pick it."""
    return winner_of(decoded['probeFileName'], decoded['detectorOrder'])


def check_chunks(text: str, chunks: list[dict]) -> list[str]:
    """The chunk contract: unique ids, closed kinds, spans inside the text, text equals the slice."""
    violations: list[str] = []
    seen: set[str] = set()
    length = len(text)
    for chunk in chunks:
        chunk_id = chunk['id']
        if chunk_id in seen:
            violations.append(f'duplicate chunk id {chunk_id}')
        seen.add(chunk_id)
        if chunk['kind'] not in CHUNK_KINDS:
            violations.append(f'{chunk_id}: unknown kind {chunk["kind"]}')
        start, end = chunk['span']['start'], chunk['span']['end']
        if not 0 <= start <= end <= length:
            violations.append(f'{chunk_id}: span [{start}, {end}) outside 0..{length}')
        elif text[start:end] != chunk['text']:
            violations.append(f'{chunk_id}: text is not the code-point slice')
    return violations


# --------------------------------------------------------------------------------------
# SKOS: expected projection from rdflib


def literal_fields() -> list[tuple[str, str]]:
    """(expected label key, SKOS local name) for the literal fields, in the decoder's order."""
    return [
        ('prefLabel', 'prefLabel'),
        ('altLabel', 'altLabel'),
        ('hiddenLabel', 'hiddenLabel'),
        ('definition', 'definition'),
        ('scopeNote', 'scopeNote'),
        ('notation', 'notation'),
    ]


def skos_entailments(triples: list[tuple[str, str, str]]) -> dict[str, dict[str, set[str]]]:
    """Inverse and symmetric edges stated anywhere in the graph, keyed by the entailed property."""
    edges: dict[str, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
    for subject, predicate, obj in triples:
        target = SKOS_SYMMETRIC.get(predicate)
        if target is not None:
            edges[target][obj].add(subject)
    return edges


def skos_projection(triples: list[tuple[str, str, str]], literals: dict[tuple[str, str, str], tuple[str, str | None]]) -> dict:
    """The expected SKOS projection of a parsed graph; mirrors `src/ingestion/rdf/skos.ts`."""
    subject_triples: dict[str, list[tuple[str, str, str]]] = {}
    for triple in triples:
        subject_triples.setdefault(triple[0], []).append(triple)
    edges = skos_entailments(triples)

    def objects(subject: str, predicate: str) -> list[str]:
        return [triple[2] for triple in subject_triples.get(subject, []) if triple[1] == predicate]

    def literal_values(subject: str, predicate: str) -> list[str]:
        values = []
        for triple in subject_triples.get(subject, []):
            if triple[1] == predicate and triple in literals:
                text, language = literals[triple]
                values.append(qualified(text, language))
        return js_sort(values)

    schemes: list[str] = []
    collections: list[str] = []
    concepts: list[str] = []
    for subject, own in subject_triples.items():
        types = {obj for pred, obj in ((triple[1], triple[2]) for triple in own) if pred == RDF_TYPE}
        if SKOS + 'ConceptScheme' in types:
            schemes.append(subject)
        elif SKOS + 'Collection' in types or SKOS + 'OrderedCollection' in types:
            collections.append(subject)
        elif SKOS + 'Concept' in types or any(triple[1] in SKOS_CONCEPT_PREDICATES for triple in own):
            concepts.append(subject)
        elif any(triple[1] in (SKOS + 'member', SKOS + 'memberList') for triple in own):
            collections.append(subject)

    member_of_from_lists: dict[str, set[str]] = defaultdict(set)
    collection_labels: dict[str, dict[str, str]] = {}
    collection_members: dict[str, list[str]] = {}
    for subject in collections:
        own = subject_triples[subject]
        labels: dict[str, str] = {'skosElement': 'collection', 'collectionIri': subject}
        pref = js_sort(
            qualified(*literals[triple])
            for triple in own
            if triple[1] in (SKOS + 'prefLabel', RDFS_LABEL) and triple in literals
        )
        if pref:
            labels['prefLabel'] = ', '.join(pref)
        members: list[str] = []
        ordered = SKOS + 'OrderedCollection' in {triple[2] for triple in own if triple[1] == RDF_TYPE}
        for triple in own:
            if triple[1] == SKOS + 'member':
                members.append(triple[2])
            if triple[1] == SKOS + 'memberList':
                ordered = True
                for item in rdf_list_items(subject_triples, triple[2]) or []:
                    members.append(item[2])
                    member_of_from_lists[item[2]].add(subject)
        unique = js_sort(members)
        if unique:
            labels['member'] = ', '.join(unique)
        if ordered:
            labels['ordered'] = 'true'
        collection_labels[subject] = labels
        collection_members[subject] = unique

    concept_labels: dict[str, dict[str, str]] = {}
    concept_schemes: dict[str, set[str]] = {}
    for subject in concepts:
        own = subject_triples[subject]
        labels: dict[str, str] = {'skosElement': 'concept', 'conceptIri': subject}
        for label_key, local in literal_fields():
            collected = [
                triple
                for triple in own
                if triple[1] == SKOS + local and triple in literals
            ]
            if local in ('prefLabel', 'altLabel', 'hiddenLabel'):
                for target in objects(subject, SKOSXL_NS + local):
                    for form in subject_triples.get(target, []):
                        if form[1] == SKOSXL_NS + 'literalForm' and form in literals:
                            collected.append(form)
            if collected:
                labels[label_key] = ', '.join(
                    js_sort(qualified(*literals[triple]) for triple in collected)
                )

        def relation(local: str) -> list[str]:
            entailed = edges[local].get(subject, set()) if local in edges else set()
            stated = [triple[2] for triple in own if triple[1] == SKOS + local]
            return js_sort(stated + list(entailed))

        for local in (
            'broader',
            'narrower',
            'related',
            'exactMatch',
            'closeMatch',
            'broadMatch',
            'narrowMatch',
            'relatedMatch',
        ):
            values = relation(local)
            if values:
                labels[local] = ', '.join(values)
        top_concept_of = relation('topConceptOf')
        in_scheme = js_sort(
            [triple[2] for triple in own if triple[1] == SKOS + 'inScheme'] + top_concept_of
        )
        if top_concept_of:
            labels['topConceptOf'] = ', '.join(top_concept_of)
        if in_scheme:
            labels['inScheme'] = ', '.join(in_scheme)
        member_of = js_sort(
            list(edges['memberOf'].get(subject, set())) + list(member_of_from_lists.get(subject, set()))
        )
        if member_of:
            labels['memberOf'] = ', '.join(member_of)
        if any(
            triple[1] == OWL_DEPRECATED and triple in literals and literals[triple][0] == 'true'
            for triple in own
        ):
            labels['deprecated'] = 'true'
        concept_labels[subject] = labels
        concept_schemes[subject] = set(in_scheme)

    scheme_labels: dict[str, dict[str, str]] = {}
    for subject in schemes:
        own = subject_triples[subject]
        labels: dict[str, str] = {'skosElement': 'scheme', 'schemeIri': subject}
        titles = js_sort(
            qualified(*literals[triple])
            for triple in own
            if triple[1] in SKOS_TITLE_PREDICATES and triple in literals
        )
        if titles:
            labels['title'] = ', '.join(titles)
        descriptions = js_sort(
            qualified(*literals[triple])
            for triple in own
            if triple[1] in SKOS_DESCRIPTION_PREDICATES and triple in literals
        )
        if descriptions:
            labels['description'] = ', '.join(descriptions)
        top = js_sort(
            [triple[2] for triple in own if triple[1] == SKOS + 'hasTopConcept']
            + list(edges['hasTopConcept'].get(subject, set()))
        )
        if top:
            labels['topConcept'] = ', '.join(top)
        labels['conceptCount'] = str(sum(1 for concept in concepts if subject in concept_schemes[concept]))
        scheme_labels[subject] = labels

    return {
        'schemes': scheme_labels,
        'collections': collection_labels,
        'concepts': concept_labels,
        'collectionMembers': collection_members,
    }


def rdf_list_items(subject_triples: dict[str, list[tuple[str, str, str]]], head: str) -> list[tuple[str, str, str]] | None:
    """The rdf:first cells of the list headed at `head`, or None when `head` is not a list.

    Operates on the triple list form `(subject, predicate, object)` as the Turtle oracle returns
    it, and mirrors `rdfListItems` in `src/ingestion/rdf/turtle.ts` (a cycle stops).
    """
    entry = subject_triples.get(head, [])
    first = next((triple for triple in entry if triple[1] == RDF_FIRST), None)
    if first is None:
        return None
    cells: list[tuple[str, str, str]] = []
    seen: set[str] = set()
    node = head
    while node != RDF_NIL and node not in seen:
        seen.add(node)
        entry = subject_triples.get(node, [])
        cell = next((triple for triple in entry if triple[1] == RDF_FIRST), None)
        if cell is None:
            break
        cells.append(cell)
        rest = next((triple for triple in entry if triple[1] == RDF_REST), None)
        if rest is None:
            break
        node = rest[2]
    return cells


def rdflib_graph_of(path: Path) -> tuple[Any, list[tuple[str, str, str]], dict[tuple[str, str, str], tuple[str, str | None]]]:
    """Parse a Turtle file with rdflib into triple texts plus literal lexical forms."""
    module = rdflib()
    graph = module.Graph()
    graph.parse(path, format='turtle')
    triples: list[tuple[str, str, str]] = []
    literals: dict[tuple[str, str, str], tuple[str, str | None]] = {}
    seen: set[tuple[str, str, str]] = set()
    for subject, predicate, obj in graph:
        if isinstance(obj, module.Literal):
            if obj.language:
                object_text = f'{str(obj)}@{obj.language}'
            elif obj.datatype:
                object_text = f'{str(obj)}^^{obj.datatype}'
            else:
                object_text = str(obj)
        else:
            object_text = str(obj)
        triple = (str(subject), str(predicate), object_text)
        if triple in seen:
            continue
        seen.add(triple)
        triples.append(triple)
        if isinstance(obj, module.Literal):
            literals[triple] = (str(obj), obj.language)
    return graph, triples, literals


def skos_fixture_reading(name: str, decoded: dict, turtle_decoded: dict) -> dict:
    """One SKOS fixture: expected labels from rdflib against the decoder's chunks."""
    path = SKOS_DIR / name
    text = path.read_text(encoding='utf-8')
    graph, triples, literals = rdflib_graph_of(path)
    expected = skos_projection(triples, literals)
    kinds = {
        'scheme': expected['schemes'],
        'collection': expected['collections'],
        'concept': expected['concepts'],
    }
    expected_count = sum(len(table) for table in kinds.values())
    chunks = decoded['chunks']
    mismatches: list[str] = []
    matched = 0
    actual_by_element: dict[str, list[dict]] = defaultdict(list)
    for chunk in chunks:
        element = chunk['labels'].get('skosElement')
        if element not in kinds:
            mismatches.append(f'{chunk["id"]}: unexpected skosElement {element}')
            continue
        actual_by_element[element].append(chunk)
    for element, table in kinds.items():
        by_iri: dict[str, dict] = {}
        for chunk in actual_by_element[element]:
            iri = chunk['labels'].get(f'{element}Iri')
            if iri in by_iri:
                mismatches.append(f'{chunk["id"]}: duplicate {element} {iri}')
            by_iri[iri] = chunk
        for iri, labels in table.items():
            chunk = by_iri.pop(iri, None)
            if chunk is None:
                mismatches.append(f'missing {element} chunk for {iri}')
                continue
            if chunk['labels'] == labels:
                matched += 1
            else:
                mismatches.append(
                    f'{element} {iri}: labels differ: {json.dumps(chunk["labels"], sort_keys=True)}'
                )
        for iri, chunk in by_iri.items():
            mismatches.append(f'{chunk["id"]}: unexpected {element} {iri}')
    violations = check_chunks(text, chunks)
    unique_turtle = {
        (
            chunk['labels']['subject'],
            chunk['labels']['predicate'],
            chunk['labels']['object'],
            chunk['labels'].get('objectDatatype', ''),
            chunk['labels'].get('objectLanguage', ''),
        )
        for chunk in turtle_decoded['chunks']
    }
    statement_match = len(unique_turtle) == len(graph)
    return {
        'key': name,
        'file': f'tools/fixtures/skos/{name}',
        'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
        'bytes': path.stat().st_size,
        'statements': len(turtle_decoded['chunks']),
        'uniqueStatements': len(unique_turtle),
        'rdflibStatements': len(graph),
        'statementMatch': statement_match,
        'schemes': len(expected['schemes']),
        'collections': len(expected['collections']),
        'concepts': len(expected['concepts']),
        'chunks': len(chunks),
        'refusals': len(decoded['refusals']),
        'matched': matched,
        'expected': expected_count,
        'violations': violations,
        'mismatches': mismatches[:10],
        'readback': not mismatches and not violations and matched == expected_count,
        'detection': detection_of(decoded),
    }


# --------------------------------------------------------------------------------------
# SHACL: expected projection from the Turtle oracle


def turtle_triples(chunks: list[dict]) -> list[tuple[str, str, str, str, str | None, int, int]]:
    """The Turtle decoder's chunks as (subject, predicate, object, kind, language, start, end)."""
    rows = []
    for chunk in chunks:
        labels = chunk['labels']
        rows.append(
            (
                labels['subject'],
                labels['predicate'],
                labels['object'],
                labels['objectKind'],
                labels.get('objectLanguage'),
                chunk['span']['start'],
                chunk['span']['end'],
            )
        )
    return rows


def format_turtle_object(
    index: dict[str, list[tuple[str, str, str, str, str | None, int, int]]],
    row: tuple[str, str, str, str, str | None, int, int],
) -> str:
    """Format one object as the `shacl` decoder does: `@language` literals, `( item )` lists."""
    _subject, _predicate, obj, kind, language, _start, _end = row
    if kind == 'literal':
        return f'{obj}@{language}' if language else obj
    if kind == 'blank':
        items = list_cells(index, obj)
        if items is not None:
            return '( ' + ' '.join(format_turtle_object(index, cell) for cell in items) + ' )'
    return obj


def list_cells(
    index: dict[str, list[tuple[str, str, str, str, str | None, int, int]]], head: str
) -> list[tuple[str, str, str, str, str | None, int, int]] | None:
    """The rdf:first cells of the list headed at `head` over Turtle-decoder rows."""
    entry = index.get(head, [])
    first = next((row for row in entry if row[1] == RDF_FIRST), None)
    if first is None:
        return None
    cells = []
    seen: set[str] = set()
    node = head
    while node != RDF_NIL and node not in seen:
        seen.add(node)
        entry = index.get(node, [])
        cell = next((row for row in entry if row[1] == RDF_FIRST), None)
        if cell is None:
            break
        cells.append(cell)
        rest = next((row for row in entry if row[1] == RDF_REST), None)
        if rest is None:
            break
        node = rest[2]
    return cells


def shacl_projection(
    rows: list[tuple[str, str, str, str, str | None, int, int]],
) -> list[tuple[str, dict[str, str]]]:
    """Expected `(shapeId, labels)` pairs ordered by the first SHACL statement each shape makes."""
    index: dict[str, list[tuple[str, str, str, str, str | None, int, int]]] = {}
    for row in rows:
        index.setdefault(row[0], []).append(row)
    collected: list[tuple[int, int, str, dict[str, str]]] = []
    for order, (subject, own) in enumerate(index.items()):
        statements = [
            row
            for row in own
            if (row[1] == RDF_TYPE and row[2] in SHAPE_TYPES)
            or (row[1].startswith(SH_NS) and row[1][len(SH_NS) :] not in SH_NON_SHAPE)
        ]
        if not statements:
            continue
        types = {row[2] for row in statements if row[1] == RDF_TYPE}
        params: dict[str, set[str]] = defaultdict(set)
        for row in statements:
            if row[1] == RDF_TYPE:
                continue
            params[row[1][len(SH_NS) :]].add(format_turtle_object(index, row))
        explicit_node = SH_NODE_SHAPE in types
        explicit_property = SH_PROPERTY_SHAPE in types
        has_path = 'path' in params
        node = explicit_node or (not explicit_property and not has_path)
        prop = explicit_property or has_path
        kind = 'both' if node and prop else 'node' if node else 'property'
        labels: dict[str, str] = {
            'shaclElement': 'shape',
            'shapeId': subject,
            'shapeKind': kind,
        }
        for name in sorted(params):
            labels[name] = ', '.join(js_sort(params[name]))
        start = min(row[5] for row in statements)
        collected.append((start, order, subject, labels))
    collected.sort(key=lambda item: (item[0], item[1]))
    return [(subject, labels) for _start, _order, subject, labels in collected]


def shacl_rdflib_named_shapes(graph: Any) -> tuple[set[str], dict[str, set[str]], dict[str, dict[str, list[str]]]]:
    """Named shapes, their parameter names and their non-blank parameter values, via rdflib."""
    module = rdflib()
    shapes: set[str] = set()
    names: dict[str, set[str]] = defaultdict(set)
    values: dict[str, dict[str, list[str]]] = defaultdict(lambda: defaultdict(list))
    for subject, predicate, obj in graph:
        subject_text = str(subject)
        predicate_text = str(predicate)
        if isinstance(subject, module.BNode):
            continue
        if predicate_text == RDF_TYPE and str(obj) in SHAPE_TYPES:
            shapes.add(subject_text)
            continue
        if not predicate_text.startswith(SH_NS):
            continue
        local = predicate_text[len(SH_NS) :]
        if local in SH_NON_SHAPE:
            continue
        shapes.add(subject_text)
        names[subject_text].add(local)
        if isinstance(obj, module.Literal):
            values[subject_text][local].append(qualified(str(obj), obj.language))
        elif isinstance(obj, module.URIRef):
            values[subject_text][local].append(str(obj))
    return shapes, names, values


def shacl_rdflib_check(graph: Any, chunks_by_id: dict[str, dict[str, str]]) -> dict:
    """Compare named shapes' parameter names (and non-blank values) against the decoder."""
    shapes, names, values = shacl_rdflib_named_shapes(graph)
    shapes_compared = 0
    values_compared = 0
    mismatches: list[str] = []
    for shape in sorted(shapes):
        labels = chunks_by_id.get(shape)
        if labels is None:
            mismatches.append(f'missing named shape chunk for {shape}')
            continue
        shapes_compared += 1
        actual_names = set(labels) - {'shaclElement', 'shapeId', 'shapeKind'}
        if actual_names != names[shape]:
            mismatches.append(f'{shape}: parameter names differ: {sorted(actual_names)} vs {sorted(names[shape])}')
        for local, expected in values[shape].items():
            values_compared += 1
            actual = labels.get(local)
            # Blank-node objects are excluded on the rdflib side (rdflib renames them), so the
            # observed value list may carry extra `_:label` entries beside the named ones.
            if actual is None or not set(expected) <= set(actual.split(', ')):
                mismatches.append(
                    f'{shape} {local}: {actual!r} vs {", ".join(js_sort(expected))!r}'
                )
    return {
        'shapes': len(shapes),
        'shapesCompared': shapes_compared,
        'valuesCompared': values_compared,
        'mismatches': mismatches[:10],
        'matched': not mismatches,
    }


def shacl_suite_reading(suite: str, decoded: dict[str, dict]) -> dict:
    """One SHACL suite: projection read-back, statement counts, rdflib check and detection."""
    root = SHACL_DIRS[suite]
    manifest = json.loads((root / 'manifest.json').read_text(encoding='utf-8'))
    files = shacl_files(suite)
    totals = {
        'files': len(files),
        'parsed': 0,
        'unparsed': 0,
        'withShapes': 0,
        'empty': 0,
        'chunks': 0,
        'shapesMatched': 0,
        'violations': 0,
        'statementMatch': 0,
        'statementMismatch': 0,
        'detectedShapes': 0,
        'emptyAfterDetection': 0,
    }
    mismatches: list[str] = []
    unparsed: list[str] = []
    statement_mismatches: list[dict] = []
    missed_shapes: list[str] = []
    empty_detected: list[str] = []
    rdflib_totals = {'shapes': 0, 'shapesCompared': 0, 'valuesCompared': 0, 'mismatches': 0, 'skipped': 0}
    rdflib_mismatches: list[str] = []
    for rel in files:
        text = (root / 'source' / rel).read_text(encoding='utf-8')
        shacl = decoded[f'shacl:{suite}:{rel}']
        turtle = decoded[f'turtle:shacl:{suite}:{rel}']
        if turtle['refusals'] or any(refusal['reason'] == 'decode-failed' for refusal in shacl['refusals']):
            totals['unparsed'] += 1
            unparsed.append(rel)
            continue
        totals['parsed'] += 1
        rows = turtle_triples(turtle['chunks'])
        expected = shacl_projection(rows)
        chunks = shacl['chunks']
        totals['chunks'] += len(chunks)
        totals['violations'] += len(check_chunks(text, chunks))
        if expected:
            totals['withShapes'] += 1
        else:
            totals['empty'] += 1
        if len(expected) == len(chunks) and all(
            chunk['id'] == f'shape-{index + 1}'
            and chunk['labels'] == labels
            and chunk['kind'] == 'symbol'
            and text[chunk['span']['start'] : chunk['span']['end']] == chunk['text']
            for index, (chunk, (shape_id, labels)) in enumerate(zip(chunks, expected))
        ):
            totals['shapesMatched'] += len(expected)
        else:
            totals['shapesMatched'] += sum(
                1
                for index, (chunk, (shape_id, labels)) in enumerate(zip(chunks, expected))
                if chunk['labels'] == labels
            )
            mismatches.append(rel)
        unique_triples = {
            (row[0], row[1], row[2], row[3], row[4]) for row in rows
        }
        recorded = manifest['files'][rel]['statements']
        if len(rows) == recorded or len(unique_triples) == recorded:
            totals['statementMatch'] += 1
        else:
            totals['statementMismatch'] += 1
            statement_mismatches.append({'file': rel, 'statements': len(rows), 'unique': len(unique_triples), 'manifest': recorded})
        detection = detection_of(shacl)
        has_shapes = bool(expected)
        if has_shapes and detection['winner'] == 'shacl':
            totals['detectedShapes'] += 1
        elif has_shapes:
            missed_shapes.append(rel)
        if detection['winner'] == 'shacl' and not has_shapes:
            totals['emptyAfterDetection'] += 1
            empty_detected.append(rel)
        try:
            graph, _triples, _literals = rdflib_graph_of(root / 'source' / rel)
        except Exception:  # noqa: BLE001 - rdflib cannot parse some RDF 1.2 documents
            rdflib_totals['skipped'] += 1
            continue
        by_id = {chunk['labels'].get('shapeId', ''): chunk['labels'] for chunk in chunks}
        check = shacl_rdflib_check(graph, by_id)
        rdflib_totals['shapes'] += check['shapes']
        rdflib_totals['shapesCompared'] += check['shapesCompared']
        rdflib_totals['valuesCompared'] += check['valuesCompared']
        rdflib_totals['mismatches'] += len(check['mismatches'])
        rdflib_mismatches.extend(f'{rel}: {message}' for message in check['mismatches'])
    totals['readback'] = (
        totals['shapesMatched'] == totals['chunks']
        and totals['violations'] == 0
        and not mismatches
    )
    return {
        'files': totals['files'],
        'parsed': totals['parsed'],
        'unparsed': totals['unparsed'],
        'unparsedFiles': unparsed,
        'withShapes': totals['withShapes'],
        'empty': totals['empty'],
        'chunks': totals['chunks'],
        'shapesMatched': totals['shapesMatched'],
        'violations': totals['violations'],
        'readback': totals['readback'],
        'mismatches': mismatches[:10],
        'statementMatch': totals['statementMatch'],
        'statementMismatch': totals['statementMismatch'],
        'statementMismatches': statement_mismatches,
        'detectedShapes': totals['detectedShapes'],
        'missedShapes': missed_shapes,
        'emptyAfterDetection': totals['emptyAfterDetection'],
        'emptyDetectionFiles': empty_detected,
        'rdflib': {
            **rdflib_totals,
            'mismatchList': rdflib_mismatches[:10],
            'matched': rdflib_totals['mismatches'] == 0,
        },
    }


# --------------------------------------------------------------------------------------
# Reading, rendering, CLI


def build_reading() -> dict:
    """Decode both corpora and verify them; returns the reading the evidence file records."""
    jobs = skos_jobs() + shacl_jobs('core') + shacl_jobs('core12')
    decoded = run_node(jobs)
    skos_fixtures = []
    for path in sorted(SKOS_DIR.glob('*.ttl')):
        name = path.name
        skos_fixtures.append(
            skos_fixture_reading(name, decoded[f'skos:{name}'], decoded[f'turtle:skos:{name}'])
        )
    skos_totals = {
        'fixtures': len(skos_fixtures),
        'schemes': sum(fixture['schemes'] for fixture in skos_fixtures),
        'collections': sum(fixture['collections'] for fixture in skos_fixtures),
        'concepts': sum(fixture['concepts'] for fixture in skos_fixtures),
        'chunks': sum(fixture['chunks'] for fixture in skos_fixtures),
        'violations': sum(len(fixture['violations']) for fixture in skos_fixtures),
        'readback': all(fixture['readback'] for fixture in skos_fixtures),
        'statementMatch': all(fixture['statementMatch'] for fixture in skos_fixtures),
        'detected': sum(1 for fixture in skos_fixtures if fixture['detection']['winner'] == 'skos'),
    }
    return {
        'generatedBy': 'tools/skos-shacl-suite.py',
        'skos': {'fixtures': skos_fixtures, 'totals': skos_totals},
        'shacl': {
            'core': shacl_suite_reading('core', decoded),
            'core12': shacl_suite_reading('core12', decoded),
        },
    }


def render(reading: dict) -> str:
    """The human summary: one block per corpus, ending in the verdict line."""
    skos = reading['skos']
    lines = ['SKOS fixtures (Skosmos test vocabularies, rdflib read-back):']
    for fixture in skos['fixtures']:
        detection = fixture['detection']
        lines.append(
            f"  {fixture['key']}: chunks {fixture['chunks']}, concepts {fixture['concepts']}, "
            f"schemes {fixture['schemes']}, collections {fixture['collections']}, "
            f"statements {fixture['statements']}/{fixture['rdflibStatements']}, "
            f"matched {fixture['matched']}/{fixture['expected']}, "
            f"detected {detection['winner']} {detection['confidence']}"
        )
    totals = skos['totals']
    lines.append(
        f"  totals: fixtures {totals['fixtures']}, concepts {totals['concepts']}, "
        f"schemes {totals['schemes']}, collections {totals['collections']}, chunks {totals['chunks']}, "
        f"readback {totals['readback']}, statements {totals['statementMatch']}, detected {totals['detected']}"
    )
    for suite in ('core', 'core12'):
        block = reading['shacl'][suite]
        lines.append(f'SHACL {suite} suite (W3C data-shapes fixtures):')
        lines.append(
            f"  files {block['files']}, parsed {block['parsed']}, unparsed {block['unparsed']}, "
            f"with shapes {block['withShapes']}, empty {block['empty']}, chunks {block['chunks']}, "
            f"shapes matched {block['shapesMatched']}/{block['chunks']}, violations {block['violations']}, "
            f"statement match {block['statementMatch']}, detected {block['detectedShapes']}, "
            f"missed {len(block['missedShapes'])}, empty after detection {block['emptyAfterDetection']}"
        )
        lines.append(
            f"  rdflib named shapes {block['rdflib']['shapes']}, compared {block['rdflib']['shapesCompared']}, "
            f"values compared {block['rdflib']['valuesCompared']}, mismatches {block['rdflib']['mismatches']}"
        )
    return '\n'.join(lines)


def passed(reading: dict) -> bool:
    """True when every claim the reading makes holds; core is the acceptance target."""
    skos = reading['skos']['totals']
    core = reading['shacl']['core']
    core12 = reading['shacl']['core12']
    return (
        skos['readback']
        and skos['statementMatch']
        and skos['detected'] == skos['fixtures']
        and core['readback']
        and core['unparsed'] == 0
        and core['statementMismatch'] == 0
        and not core['missedShapes']
        and core['emptyAfterDetection'] == 0
        and core['rdflib']['matched']
        and core12['readback']
        and core12['statementMismatch'] == 0
        and not core12['missedShapes']
        and core12['emptyAfterDetection'] == 0
        and core12['rdflib']['matched']
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Read SKOS and SHACL fixtures through cortex-io.')
    parser.add_argument('--json', action='store_true', help='print the reading as JSON')
    parser.add_argument('--write', metavar='PATH', help='write the reading to PATH as JSON')
    args = parser.parse_args(argv)
    reading = build_reading()
    if args.write:
        Path(args.write).write_text(json.dumps(reading, indent=1, sort_keys=True) + '\n', encoding='utf-8')
    if args.json:
        print(json.dumps(reading, indent=1, sort_keys=True))
    else:
        print(render(reading))
        print('verdict:', 'pass' if passed(reading) else 'fail')
    return 0 if passed(reading) else 1


if __name__ == '__main__':
    sys.exit(main())
