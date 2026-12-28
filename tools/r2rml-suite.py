#!/usr/bin/env python3
"""Structural read-back for the `r2rml` input decoding over the W3C RDB2RDF test suite.

The W3C RDB2RDF Working Group published the R2RML and Direct Mapping Test Cases together with
the R2RML Recommendation (2012-09-27). The suite is a corpus of 26 databases (D000-D025), each
with a `create.sql` script, one or more `r2rml*.ttl` mapping documents and the expected
`mapped*.nq` outputs, plus a Direct Mapping graph and a manifest per database. This script reads
the mapping half of that corpus back through the built `cortex-io` registry and checks it the way
the other suites do:

1. **Reference corpus.** `tools/fixtures/r2rml/` carries all 189 files (63 mapping documents,
   26 SQL scripts, 50 expected outputs, 26 manifests, 24 direct-mapping graphs) and
   `manifest.json` records the source URL and each file's size and SHA-256.
2. **Independent projection.** `rdflib` parses each mapping document as Turtle and projects it
   into the same labels the `r2rml` adapter emits: one TriplesMap per subject with a
   `rr:logicalTable` or `rr:TriplesMap` type, its logical table, TermMaps, classes, graph maps and
   predicate-object maps (with referencing object maps and join conditions), each list sorted and
   deduplicated by canonical JSON. The chunk labels are compared as strings.
3. **Chunk contract.** Every chunk is checked for unique ids, in-bounds spans, `text` equal to the
   code-point slice and ascending span order.
4. **Detection matrix.** Every mapping document must be detected as `r2rml` (0.96 by content, 0.97
   by `.r2rml.ttl` name) with `turtle` as runner-up, and no test manifest, direct-mapping graph or
   synthetic probe (plain Turtle, comments, unrelated terms, literals, TriG blocks) may be claimed.
5. **Materialisation read-back (portal).** For the official test cases whose `create.sql` loads
   into Python's in-memory SQLite and uses only character columns, the script exports each table
   as rows, calls the playground's `readR2rml` and `materializeR2rml` through a node driver and
   compares the lifted triples with the official `mapped*.nq` expected output. A TriplesMap the
   lift does not execute (`rr:sqlQuery`, blank-node term maps, graph maps, referencing object
   maps, a missing table or a relative IRI without a base) is recorded as skipped with its
   reason, and a database SQLite cannot load or whose columns are not all character is skipped
   too, so the reading states exactly how much of the corpus was executed rather than parsed.

The reading is written to JSON so `tools/__tests__/test_r2rml_suite.py` can pin it against the copy
committed in `cortex-docs/evidence/r2rml.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
from pathlib import Path
from urllib.parse import urljoin

from rdflib import BNode, Graph, Literal, URIRef

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'r2rml'
RR = 'http://www.w3.org/ns/r2rml#'
RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';
import { readR2rml, materializeR2rml } from './packages/cortex-playground/dist/index.js';
const registry = createBuiltinRegistry();
const input = JSON.parse(readFileSync(0, 'utf8'));
const jobs = input.jobs;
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
const r2rmlName = (fileName) =>
  fileName.endsWith('.ttl') ? `${fileName.slice(0, -4)}.r2rml.ttl` : `${fileName}.r2rml.ttl`;
const decoded = jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const probes = {
    noHint: probeOf(bytes, {}),
    fileName: probeOf(bytes, { fileName: job.fileName }),
    r2rmlName: probeOf(bytes, { fileName: r2rmlName(job.fileName) }),
  };
  if (job.probeOnly) return { key: job.key, probes };
  const resolved = registry.resolve('r2rml', '1');
  if (!resolved.ok) return { key: job.key, resolveFailure: resolved.refusal };
  const outcome = resolved.value.decoder.decode(
    { ref: { uri: job.uri, tenant: 'T', workspace: 'W' }, bytes },
    { sourceHash: 'h', graph: 'g' },
  );
  return {
    key: job.key,
    chunks: outcome.chunks.map((chunk) => ({
      id: chunk.id,
      kind: chunk.kind,
      span: chunk.span,
      text: chunk.text,
      labels: chunk.labels ?? {},
    })),
    refusals: outcome.refusals,
    probes,
  };
});
const lifted = Array.isArray(input.lifts) && input.lifts.length > 0
  ? await Promise.all(
      input.lifts.map(async (job) => {
        const reading = await readR2rml(job.mappingFile, new TextEncoder().encode(job.mappingText));
        const result = materializeR2rml(reading, job.tables);
        return {
          key: job.key,
          ok: reading.ok,
          formatId: reading.ok ? reading.formatId : undefined,
          triples: result.ok ? result.triples : [],
          skipped: result.ok ? result.skipped : [],
          error: result.ok ? undefined : result.reason,
        };
      }),
    )
  : [];
process.stdout.write(
  JSON.stringify({ detectorOrder, decoded, lifted: input.lifts ? lifted : undefined }),
);
"""

SYNTHETIC = [
    (
        'plainTurtle',
        '@prefix ex: <http://example.com/> .\nex:a ex:b ex:c .\n',
        'plain.ttl',
    ),
    (
        'namespaceOnlyInComment',
        '@prefix rr: <http://www.w3.org/ns/r2rml#> .\n'
        '# rr:TriplesMap rr:logicalTable rr:subjectMap rr:predicateObjectMap\n'
        '@prefix ex: <http://example.com/> .\nex:a ex:b ex:c .\n',
        'comment.ttl',
    ),
    (
        'unrelatedTerm',
        '@prefix rr: <http://www.w3.org/ns/r2rml#> .\n'
        '@prefix ex: <http://example.com/> .\nex:a rr:Oracle ex:b .\n',
        'oracle.ttl',
    ),
    (
        'termInLiteral',
        '@prefix rr: <http://www.w3.org/ns/r2rml#> .\n'
        '@prefix ex: <http://example.com/> .\n'
        'ex:a ex:b "rr:TriplesMap and rr:logicalTable" .\n',
        'literal.ttl',
    ),
    (
        'trigGraphBlock',
        '@prefix rr: <http://www.w3.org/ns/r2rml#> .\n'
        '@prefix ex: <http://example.com/> .\nex:g { ex:a rr:TriplesMap ex:b . }\n',
        'block.trig',
    ),
]


# The 13 negative test cases of the official suite. Six mappings are structurally invalid on
# their own (a missing or doubled subject map, a literal subject, a literal graph name, an unknown
# RR SQL version, an invalid language tag) and the decoder refuses them; the expected refusal
# substring is recorded here so the reading checks each refusal by name.
REFUSED_NEGATIVE = {
    'D003-1table3columns1row/r2rmla.ttl': 'unknown SQL version',
    'D004-1table2columns1row/r2rmlb.ttl': 'cannot be a literal',
    'D007-1table1primarykey2columns1row/r2rmlh.ttl': 'graph name must be an IRI',
    'D012-2tables2duplicates0nulls/r2rmlc.ttl': 'has no subject map',
    'D012-2tables2duplicates0nulls/r2rmld.ttl': 'more than one subject map',
    'D015-1table3columns1composityeprimarykey3rows2languages/r2rmlb.ttl': 'invalid language tag',
}

# The other seven negative mappings are well-formed documents whose conformance problem needs the
# database schema, a SQL engine or row data (undefined column or table, invalid SQL, duplicate
# select names, data-level IRI errors). The document reader accepts them and the reading records
# them as document-level negatives that are not refused.
DOCUMENT_NEGATIVE = {
    'D002-1table2columns1row/r2rmlc.ttl',
    'D002-1table2columns1row/r2rmle.ttl',
    'D002-1table2columns1row/r2rmlf.ttl',
    'D002-1table2columns1row/r2rmlg.ttl',
    'D002-1table2columns1row/r2rmlh.ttl',
    'D019-1table1primarykey3columns3rows/r2rmlb.ttl',
    'D020-1table1column5rows/r2rmlb.ttl',
}


def json_text(value: object) -> str:
    """Compact canonical JSON with insertion key order, matching JSON.stringify."""
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False)


def sorted_unique(items: list[dict[str, object]]) -> list[dict[str, object]]:
    """Deduplicate by canonical JSON text and sort by it (code points)."""
    by_key: dict[str, dict[str, object]] = {}
    for item in items:
        by_key.setdefault(json_text(item), item)
    return [by_key[key] for key in sorted(by_key)]


def first(graph: object, subject: object, local: str) -> object | None:
    values = list(graph.objects(subject, URIRef(f'{RR}{local}')))  # type: ignore[attr-defined]
    return values[0] if values else None


def term_map_of(graph: object, node: object) -> dict[str, object]:

    constant = first(graph, node, 'constant')
    column = first(graph, node, 'column')
    template = first(graph, node, 'template')
    present = [value for value in (constant, column, template) if value is not None]
    if len(present) != 1:
        raise ValueError(f'term map {node} does not state exactly one of constant, column, template')
    result: dict[str, object] = {}
    language: str | None = None
    datatype: str | None = None
    if constant is not None:
        if isinstance(constant, URIRef):
            result['kind'] = 'constant-iri'
            result['value'] = str(constant)
        elif isinstance(constant, Literal):
            result['kind'] = 'constant-literal'
            result['value'] = str(constant)
            language = constant.language
            datatype = str(constant.datatype) if constant.datatype is not None else None
        else:
            raise ValueError(f'term map {node} has a blank constant')
    else:
        source = column if column is not None else template
        result['kind'] = 'column' if column is not None else 'template'
        result['value'] = str(source)
    term_type = first(graph, node, 'termType')
    if term_type is not None:
        text = str(term_type)
        result['termType'] = text[len(RR) :] if text.startswith(RR) else text
    language_term = first(graph, node, 'language')
    if language_term is not None:
        result['language'] = str(language_term)
    elif language is not None:
        result['language'] = language
    datatype_term = first(graph, node, 'datatype')
    if datatype_term is not None:
        result['datatype'] = str(datatype_term)
    elif datatype is not None:
        result['datatype'] = datatype
    inverse = first(graph, node, 'inverseExpression')
    if inverse is not None:
        result['inverseExpression'] = str(inverse)
    if isinstance(node, BNode):
        return result
    return result


def graph_maps_of(graph: object, node: object) -> list[dict[str, object]]:
    maps: list[dict[str, object]] = []
    for obj in graph.objects(node, URIRef(f'{RR}graph')):  # type: ignore[attr-defined]
        maps.append({'kind': 'constant-iri', 'value': str(obj)})
    for obj in graph.objects(node, URIRef(f'{RR}graphMap')):  # type: ignore[attr-defined]
        maps.append(term_map_of(graph, obj))
    return sorted_unique(maps)


def join_of(graph: object, node: object) -> dict[str, object]:
    child = first(graph, node, 'child')
    parent = first(graph, node, 'parent')
    if child is None or parent is None:
        raise ValueError(f'join condition {node} needs child and parent')
    return {'child': str(child), 'parent': str(parent)}


def reference_of(graph: object, node: object) -> dict[str, object]:
    parent = first(graph, node, 'parentTriplesMap')
    if parent is None:
        raise ValueError(f'reference object map {node} states no parent triples map')
    joins = []
    for condition in graph.objects(node, URIRef(f'{RR}joinCondition')):  # type: ignore[attr-defined]
        joins.append(join_of(graph, condition))
    return {'ref': str(parent), 'joins': sorted_unique(joins)}


def pom_of(graph: object, node: object) -> dict[str, object]:

    predicates: list[dict[str, object]] = []
    objects: list[dict[str, object]] = []
    graphs: list[dict[str, object]] = []
    for obj in graph.objects(node, URIRef(f'{RR}predicate')):  # type: ignore[attr-defined]
        predicates.append({'kind': 'constant-iri', 'value': str(obj)})
    for obj in graph.objects(node, URIRef(f'{RR}predicateMap')):  # type: ignore[attr-defined]
        predicates.append(term_map_of(graph, obj))
    for obj in graph.objects(node, URIRef(f'{RR}object')):  # type: ignore[attr-defined]
        if isinstance(obj, URIRef):
            objects.append({'kind': 'constant-iri', 'value': str(obj)})
        elif isinstance(obj, Literal):
            entry: dict[str, object] = {'kind': 'constant-literal', 'value': str(obj)}
            if obj.language is not None:
                entry['language'] = obj.language
            if obj.datatype is not None:
                entry['datatype'] = str(obj.datatype)
            objects.append(entry)
        else:
            raise ValueError(f'object of {node} is a blank node')
    for obj in graph.objects(node, URIRef(f'{RR}objectMap')):  # type: ignore[attr-defined]
        if (obj, URIRef(f'{RR}parentTriplesMap'), None) in graph:  # type: ignore[operator]
            objects.append(reference_of(graph, obj))
        else:
            objects.append(term_map_of(graph, obj))
    for obj in graph.objects(node, URIRef(f'{RR}graph')):  # type: ignore[attr-defined]
        graphs.append({'kind': 'constant-iri', 'value': str(obj)})
    for obj in graph.objects(node, URIRef(f'{RR}graphMap')):  # type: ignore[attr-defined]
        graphs.append(term_map_of(graph, obj))
    if not predicates or not objects:
        raise ValueError(f'predicate-object map {node} needs a predicate and an object')
    return {
        'predicates': sorted_unique(predicates),
        'objects': sorted_unique(objects),
        'graphs': sorted_unique(graphs),
    }


BASE_DIRECTIVE = re.compile(r'^\s*(?:@base\b|BASE\b)\s*<([^>]*)>', re.IGNORECASE | re.MULTILINE)


def document_base(text: str, initial: str) -> str:
    """The base IRI a Turtle document leaves in force: each base directive resolves against the last."""
    base = initial
    for match in BASE_DIRECTIVE.finditer(text):
        base = urljoin(base, match.group(1))
    return base


def oracle_labels(
    graph: object, base: str | None = None
) -> tuple[dict[str, dict[str, str]], dict[str, int]]:
    """Project a parsed mapping graph into expected labels keyed by triples map id."""

    from rdflib.term import Node

    subjects: set[Node] = set()
    for subject in graph.subjects(URIRef(f'{RR}logicalTable'), None):  # type: ignore[attr-defined]
        subjects.add(subject)
    for subject in graph.subjects(URIRef(RDF_TYPE), URIRef(f'{RR}TriplesMap')):  # type: ignore[attr-defined]
        subjects.add(subject)
    labels_by_id: dict[str, dict[str, str]] = {}
    counts = {
        'triplesMaps': 0,
        'predicateObjectMaps': 0,
        'referencingObjects': 0,
        'graphMaps': 0,
        'joins': 0,
        'classes': 0,
        'sqlQueries': 0,
        'tableNames': 0,
        'templates': 0,
        'columns': 0,
        'constants': 0,
    }
    for subject in sorted(subjects, key=str):
        if not isinstance(subject, URIRef):
            raise ValueError(f'triples map {subject} is not an IRI')
        table_node = first(graph, subject, 'logicalTable')
        if table_node is None:
            raise ValueError(f'triples map {subject} has no logical table')
        query = first(graph, table_node, 'sqlQuery')
        table = first(graph, table_node, 'tableName')
        logical: dict[str, object]
        if query is not None:
            version = first(graph, table_node, 'sqlVersion')
            logical = {'kind': 'sqlQuery', 'value': str(query)}
            if version is not None:
                logical['sqlVersion'] = str(version)
            counts['sqlQueries'] += 1
        elif table is not None:
            logical = {'kind': 'tableName', 'value': str(table)}
            counts['tableNames'] += 1
        else:
            raise ValueError(f'triples map {subject} has no table name or SQL query')
        subject_node = first(graph, subject, 'subjectMap')
        if subject_node is None:
            raise ValueError(f'triples map {subject} has no subject map')
        subject_map = term_map_of(graph, subject_node)
        classes = sorted({str(obj) for obj in graph.objects(subject_node, URIRef(f'{RR}class'))})
        graphs = graph_maps_of(graph, subject_node)
        poms = sorted_unique(
            [pom_of(graph, obj) for obj in graph.objects(subject, URIRef(f'{RR}predicateObjectMap'))]
        )
        labels: dict[str, str] = {
            'r2rmlElement': 'triplesMap',
            'triplesMapId': str(subject),
            'logicalTable': json_text(logical),
            'subject': json_text(subject_map),
        }
        if classes:
            labels['subjectClass'] = ', '.join(classes)
        if graphs:
            labels['subjectGraphs'] = json_text(graphs)
        labels['predicateObjectMaps'] = json_text(poms)
        if base is not None:
            labels['r2rmlBase'] = base
        labels_by_id[str(subject)] = labels
        counts['triplesMaps'] += 1
        counts['predicateObjectMaps'] += len(poms)
        counts['classes'] += len(classes)
        counts['graphMaps'] += len(graphs)
        for term in [subject_map] + graphs:
            kind = term['kind']
            if kind == 'template':
                counts['templates'] += 1
            elif kind == 'column':
                counts['columns'] += 1
            elif kind in ('constant-iri', 'constant-literal'):
                counts['constants'] += 1
        for pom in poms:
            for term in pom['predicates'] + pom['graphs']:  # type: ignore[index]
                kind = term['kind']
                if kind == 'template':
                    counts['templates'] += 1
                elif kind == 'column':
                    counts['columns'] += 1
                elif kind in ('constant-iri', 'constant-literal'):
                    counts['constants'] += 1
            for binding in pom['objects']:  # type: ignore[index]
                if 'ref' in binding:
                    counts['referencingObjects'] += 1
                    counts['joins'] += len(binding['joins'])  # type: ignore[index]
                else:
                    kind = binding['kind']
                    if kind == 'template':
                        counts['templates'] += 1
                    elif kind == 'column':
                        counts['columns'] += 1
                    elif kind in ('constant-iri', 'constant-literal'):
                        counts['constants'] += 1
    return labels_by_id, counts


def run_node(payload: dict[str, object]) -> dict[str, object]:
    completed = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise RuntimeError(f'node driver failed: {completed.stderr[-2000:]}')
    return json.loads(completed.stdout)


def formats_of(probes: list[dict[str, object]]) -> list[dict[str, object]]:
    return [
        {'id': entry['id'], 'formatId': entry['formatId'], 'confidence': entry['confidence']}
        for entry in probes
    ]


def detection_of(probes: dict[str, object]) -> dict[str, object]:
    no_hint = formats_of(probes['noHint'])  # type: ignore[index]
    by_name = formats_of(probes['fileName'])  # type: ignore[index]
    by_r2rml_name = formats_of(probes['r2rmlName'])  # type: ignore[index]
    r2rml_hit = next((entry for entry in no_hint if entry['formatId'] == 'r2rml'), None)
    hint_hit = next((entry for entry in by_r2rml_name if entry['formatId'] == 'r2rml'), None)
    runner_up = next((entry for entry in no_hint if entry['formatId'] == 'turtle'), None)
    return {
        'noHint': no_hint,
        'fileName': by_name,
        'r2rmlName': by_r2rml_name,
        'r2rmlByContent': r2rml_hit is not None,
        'r2rmlByHint': hint_hit is not None,
        'contentConfidence': r2rml_hit['confidence'] if r2rml_hit else None,
        'hintConfidence': hint_hit['confidence'] if hint_hit else None,
        'runnerUp': runner_up['formatId'] if runner_up else None,
        'runnerUpConfidence': runner_up['confidence'] if runner_up else None,
    }



def sqlite_database(sql_path: Path) -> tuple[dict[str, object] | None, str | None]:
    """Load one official create.sql into SQLite and export its tables as row objects.

    Returns the database (tables plus whether every column is a character column) and None, or
    None and the SQLite error when the script uses syntax SQLite does not accept.
    """
    con = sqlite3.connect(':memory:')
    try:
        con.executescript(sql_path.read_text(encoding='utf-8'))
        names = [
            row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        ]
        tables: list[dict[str, object]] = []
        char_only = True
        for name in names:
            quoted = name.replace('"', '""')
            for column in con.execute(f'PRAGMA table_info("{quoted}")'):
                declared = (column[2] or '').upper()
                if not declared.startswith(('VARCHAR', 'CHAR')):
                    char_only = False
            cursor = con.execute(f'SELECT * FROM "{quoted}"')
            columns = [description[0] for description in cursor.description]
            rows = [
                {column: '' if value is None else str(value) for column, value in zip(columns, row)}
                for row in cursor.fetchall()
            ]
            tables.append({'name': name, 'rows': rows})
    except sqlite3.Error as error:
        return None, str(error)
    else:
        return {'tables': tables, 'charOnly': char_only}, None
    finally:
        con.close()


def ntriples_terms(line: str) -> list[str]:
    """Split one N-Triples/N-Quads statement body into its term strings."""
    terms: list[str] = []
    index = 0
    length = len(line)
    while index < length and len(terms) < 4:
        while index < length and line[index].isspace():
            index += 1
        if index >= length or line[index] == '.':
            break
        character = line[index]
        if character == '<':
            end = line.index('>', index)
            terms.append(line[index : end + 1])
            index = end + 1
        elif character == '"':
            end = index + 1
            while end < length:
                if line[end] == '\\':
                    end += 2
                    continue
                if line[end] == '"':
                    break
                end += 1
            end += 1
            if end < length and line[end] == '@':
                while end < length and not line[end].isspace() and line[end] != '.':
                    end += 1
            elif line.startswith('^^', end):
                end = line.index('>', end) + 1
            terms.append(line[index:end])
            index = end
        else:
            end = index
            while end < length and not line[end].isspace():
                end += 1
            terms.append(line[index:end])
            index = end
    return terms


def expected_triples(nq_text: str) -> set[str]:
    """The expected triples of an official mapped*.nq file, graph name dropped, as canonical lines."""
    triples: set[str] = set()
    for raw in nq_text.splitlines():
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        terms = ntriples_terms(line)
        if len(terms) < 3:
            raise ValueError(f'expected output line is not an N-Quad: {raw!r}')
        triples.add(' '.join(terms[:3]) + ' .')
    return triples


def build_reading() -> dict[str, object]:

    manifest = json.loads((FIXTURES / 'manifest.json').read_text())
    entries = manifest['files']
    kinds: dict[str, int] = {}
    jobs: list[dict[str, object]] = []
    mapping_entries: list[dict[str, object]] = []
    other_entries: list[dict[str, object]] = []
    sha_matches = 0
    for entry in entries:
        path = FIXTURES / entry['path']
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        matches = digest == entry['sha256']
        sha_matches += 1 if matches else 0
        kinds[entry['kind']] = kinds.get(entry['kind'], 0) + 1
        if not entry['path'].endswith('.ttl'):
            continue
        text = data.decode('utf-8')
        name = path.name
        uri = f'http://example.org/{name}'
        job = {
            'key': entry['path'],
            'fileName': name,
            'uri': uri,
            'text': text,
            'probeOnly': entry['kind'] != 'mapping',
        }
        jobs.append(job)
        record = {**entry, 'sha256Matches': matches}
        (mapping_entries if entry['kind'] == 'mapping' else other_entries).append(record)

    synthetic_jobs = [
        {'key': f'synthetic/{name}', 'fileName': file_name, 'text': text, 'probeOnly': True}
        for name, text, file_name in SYNTHETIC
    ]

    documents: list[dict[str, object]] = []
    totals = {
        'fixtures': len(entries),
        'mappingDocuments': 0,
        'refusedDocuments': 0,
        'negativeDocumentCases': 0,
        'documentsWithMaps': 0,
        'triplesMaps': 0,
        'predicateObjectMaps': 0,
        'referencingObjects': 0,
        'graphMaps': 0,
        'joins': 0,
        'classes': 0,
        'sqlQueries': 0,
        'tableNames': 0,
        'templates': 0,
        'columns': 0,
        'constants': 0,
        'chunks': 0,
        'refusals': 0,
        'spanContractViolations': 0,
        'isomorphic': 0,
        'labelsEqual': 0,
        'conceptsDetectedR2rmlByContent': 0,
        'conceptsDetectedR2rmlByHint': 0,
        'sha256Matches': sha_matches,
        'nonMappingR2rmlClaims': 0,
        'syntheticR2rmlClaims': 0,
        'materialisationCases': 0,
        'materialisationMatched': 0,
        'materialisationSkipped': 0,
        'materialisationMismatched': 0,
        'materialisationErrored': 0,
    }
    combined: dict[str, int] = {}

    result = run_node({'jobs': jobs + synthetic_jobs})
    decoded = {item['key']: item for item in result['decoded']}  # type: ignore[index]
    detector_order = result['detectorOrder']

    for entry in mapping_entries:
        text = (FIXTURES / entry['path']).read_bytes().decode('utf-8')
        doc_base = document_base(text, f"http://example.org/{(FIXTURES / entry['path']).name}")
        item = decoded[entry['path']]
        if 'resolveFailure' in item:
            raise RuntimeError(f"{entry['path']}: resolve failed: {item['resolveFailure']}")
        chunks = item['chunks']
        refusals = item['refusals']
        if entry['path'] in REFUSED_NEGATIVE:
            expected = REFUSED_NEGATIVE[entry['path']]
            matched = any(expected in refusal['detail'] for refusal in refusals)
            detection = detection_of(item['probes'])
            refused = len(chunks) == 0 and matched
            totals['mappingDocuments'] += 1
            totals['refusedDocuments'] += 1 if refused else 0
            totals['refusals'] += len(refusals)
            totals['conceptsDetectedR2rmlByContent'] += 1 if detection['r2rmlByContent'] else 0
            totals['conceptsDetectedR2rmlByHint'] += 1 if detection['r2rmlByHint'] else 0
            documents.append(
                {
                    'path': entry['path'],
                    'bytes': entry['bytes'],
                    'sha256Matches': entry['sha256Matches'],
                    'negative': 'refused',
                    'expectedRefusal': expected,
                    'chunks': len(chunks),
                    'refusals': refusals,
                    'refusedAsExpected': refused,
                    'detection': detection,
                }
            )
            continue
        violations = 0
        seen: set[str] = set()
        for chunk in chunks:
            start = chunk['span']['start']
            end = chunk['span']['end']
            if not (isinstance(start, int) and isinstance(end, int) and 0 <= start <= end <= len(text)):
                violations += 1
                continue
            if text[start:end] != chunk['text']:
                violations += 1
            if chunk['id'] in seen:
                violations += 1
            seen.add(chunk['id'])
        spans = [(chunk['span']['start'], chunk['span']['end']) for chunk in chunks]
        if any(spans[i] > spans[i + 1] for i in range(len(spans) - 1)):
            violations += 1

        graph = Graph()
        graph.parse(data=text, format='turtle')
        expected, counts = oracle_labels(graph, doc_base)
        actual = {chunk['labels'].get('triplesMapId'): chunk['labels'] for chunk in chunks}
        labels_equal = actual == expected and len(chunks) == len(expected)
        ids_ok = [chunk['id'] for chunk in chunks] == [
            f'triplesMap-{index + 1}' for index in range(len(chunks))
        ]
        detection = detection_of(item['probes'])
        totals['mappingDocuments'] += 1
        totals['documentsWithMaps'] += 1 if labels_equal else 0
        totals['negativeDocumentCases'] += 1 if entry['path'] in DOCUMENT_NEGATIVE else 0
        totals['chunks'] += len(chunks)
        totals['refusals'] += len(refusals)
        totals['spanContractViolations'] += violations
        totals['labelsEqual'] += 1 if labels_equal else 0
        totals['isomorphic'] += 1 if labels_equal and ids_ok and violations == 0 else 0
        totals['conceptsDetectedR2rmlByContent'] += 1 if detection['r2rmlByContent'] else 0
        totals['conceptsDetectedR2rmlByHint'] += 1 if detection['r2rmlByHint'] else 0
        for key, value in counts.items():
            totals[key] += value
            combined[key] = combined.get(key, 0) + value
        documents.append(
            {
                'path': entry['path'],
                'bytes': entry['bytes'],
                'sha256Matches': entry['sha256Matches'],
                'negative': 'document' if entry['path'] in DOCUMENT_NEGATIVE else None,
                'chunks': len(chunks),
                'refusals': refusals,
                'spanContractViolations': violations,
                'labelsEqual': labels_equal,
                'idsSequential': ids_ok,
                'counts': counts,
                'detection': detection,
            }
        )

    non_mapping: list[dict[str, object]] = []
    for entry in other_entries:
        item = decoded[entry['path']]
        probes = item['probes']
        claims = any(
            entry2['formatId'] == 'r2rml'
            for entry2 in formats_of(probes['noHint']) + formats_of(probes['fileName'])
        )
        totals['nonMappingR2rmlClaims'] += 1 if claims else 0
        non_mapping.append(
            {
                'path': entry['path'],
                'kind': entry['kind'],
                'noHint': formats_of(probes['noHint']),
                'fileName': formats_of(probes['fileName']),
                'claimedByR2rml': claims,
            }
        )

    synthetic: list[dict[str, object]] = []
    for name, text, file_name in SYNTHETIC:
        item = decoded[f'synthetic/{name}']
        probes = item['probes']
        claims = any(
            entry2['formatId'] == 'r2rml'
            for entry2 in formats_of(probes['noHint']) + formats_of(probes['fileName'])
        )
        totals['syntheticR2rmlClaims'] += 1 if claims else 0
        synthetic.append(
            {
                'name': name,
                'fileName': file_name,
                'noHint': formats_of(probes['noHint']),
                'fileNameProbe': formats_of(probes['fileName']),
                'claimedByR2rml': claims,
            }
        )

    expected_paths = {entry['path'] for entry in entries if entry['kind'] == 'expected'}
    lift_jobs: list[dict[str, object]] = []
    lift_records: dict[str, dict[str, object]] = {}
    database_cache: dict[str, tuple[dict[str, object] | None, str | None]] = {}
    skip_reasons: dict[str, int] = {}
    for entry in mapping_entries:
        if entry['path'] in REFUSED_NEGATIVE:
            continue
        directory = entry['path'].split('/')[0]
        file_name = os.path.basename(entry['path'])
        expected_rel = directory + '/' + file_name.replace('r2rml', 'mapped').replace('.ttl', '.nq')
        if expected_rel not in expected_paths:
            continue
        totals['materialisationCases'] += 1
        record: dict[str, object] = {'path': entry['path'], 'expected': expected_rel}
        lift_records[entry['path']] = record
        if directory not in database_cache:
            database_cache[directory] = sqlite_database(FIXTURES / directory / 'create.sql')
        database, error = database_cache[directory]
        if database is None:
            record['status'] = 'skipped'
            record['reasons'] = ['database script is outside SQLite']
            skip_reasons['database script is outside SQLite'] = (
                skip_reasons.get('database script is outside SQLite', 0) + 1
            )
            continue
        if not database['charOnly']:
            record['status'] = 'skipped'
            record['reasons'] = ['database has non-character columns']
            skip_reasons['database has non-character columns'] = (
                skip_reasons.get('database has non-character columns', 0) + 1
            )
            continue
        text = (FIXTURES / entry['path']).read_bytes().decode('utf-8')
        lift_jobs.append(
            {
                'key': entry['path'],
                'mappingFile': file_name,
                'mappingText': text,
                'tables': database['tables'],
            }
        )

    if lift_jobs:
        lifted = run_node({'jobs': [], 'lifts': lift_jobs})
        for item in lifted['lifted']:  # type: ignore[index]
            record = lift_records[item['key']]
            if item.get('error') is not None:
                record['status'] = 'errored'
                record['reasons'] = [str(item['error'])]
                continue
            if item['skipped']:
                reasons = [f"{entry['triplesMap'].split('/')[-1]}: {entry['reason']}" for entry in item['skipped']]
                record['status'] = 'skipped'
                record['reasons'] = reasons
                for entry in item['skipped']:
                    skip_reasons[entry['reason']] = skip_reasons.get(entry['reason'], 0) + 1
                continue
            expected = expected_triples((FIXTURES / str(record['expected'])).read_text(encoding='utf-8'))
            actual = set(item['triples'])
            record['expectedCount'] = len(expected)
            record['actualCount'] = len(actual)
            if expected == actual:
                record['status'] = 'matched'
            else:
                record['status'] = 'mismatched'
                record['missing'] = sorted(expected - actual)[:3]
                record['extra'] = sorted(actual - expected)[:3]
    status_key = {
        'matched': 'materialisationMatched',
        'skipped': 'materialisationSkipped',
        'mismatched': 'materialisationMismatched',
        'errored': 'materialisationErrored',
    }
    for record in lift_records.values():
        status = record.get('status')
        if status is None:
            raise RuntimeError(f"no lift outcome for {record['path']}")
        totals[status_key[status]] += 1
    materialisation = {
        'cases': [lift_records[path] for path in sorted(lift_records)],
        'skipReasons': dict(sorted(skip_reasons.items())),
    }

    invariants = [
        'every fixture file matches the manifest sha256',
        'the six structurally invalid negative mappings are refused by name and produce no chunk',
        'the seven schema, SQL or data-level negative mappings are well-formed documents and decode with their oracle labels',
        'every decoded mapping document returns no refusal and satisfies the span contract (unique ids, in-bounds spans, text is the code-point slice, ascending spans)',
        'every decoded mapping document projects its triple maps in sequential ids matching the oracle count',
        'every triple map labels equal the independent rdflib projection',
        'every mapping document is detected as r2rml at 0.96 by content and 0.97 by .r2rml.ttl name, with turtle as runner-up',
        'no manifest.ttl or directGraph.ttl file is claimed by the r2rml detector',
        'no synthetic probe is claimed by the r2rml detector',
        'the character-column official mappings without sqlQuery, graph, reference or blank-node features materialise to exactly the official expected triples; the rest are skipped with their reason',
    ]
    known_limits = [
        'the reader projects mapping documents; it does not execute SQL or materialise graphs inside cortex-io',
        'RML (logical sources over CSV, JSON and XML) is outside the format: only the R2RML vocabulary is read',
        'repeated predicates, objects, graphs and classes are deduplicated and sorted; statement order is not kept',
        'a referencing object map is read as written; join semantics are applied only by the portal materialiser',
        'the oracle uses rdflib at development time; the runtime dependency set is unchanged',
        'the official suite is the W3C Working Group Note snapshot (26 databases, 189 files); the mercurial default branch carries no immutable release tag',
    ]
    return {
        'generatedBy': 'tools/r2rml-suite.py',
        'source': manifest['source'],
        'decoder': 'r2rml',
        'detectorOrder': detector_order,
        'fixtures': {'total': len(entries), 'kinds': kinds},
        'documents': documents,
        'nonMapping': non_mapping,
        'synthetic': synthetic,
        'materialisation': materialisation,
        'totals': totals,
        'invariants': invariants,
        'knownLimits': known_limits,
    }


def passed(reading: dict[str, object]) -> bool:
    totals = reading['totals']  # type: ignore[index]
    if totals['mappingDocuments'] != 63 or totals['refusedDocuments'] != 6:
        return False
    if totals['documentsWithMaps'] != 57 or totals['negativeDocumentCases'] != 7:
        return False
    if totals['triplesMaps'] != 69 or totals['predicateObjectMaps'] != 139:
        return False
    if totals['refusals'] != 7 or totals['spanContractViolations'] != 0:
        return False
    if totals['isomorphic'] != 57 or totals['labelsEqual'] != 57:
        return False
    if totals['conceptsDetectedR2rmlByContent'] != 63:
        return False
    if totals['conceptsDetectedR2rmlByHint'] != 63:
        return False
    if totals['nonMappingR2rmlClaims'] != 0 or totals['syntheticR2rmlClaims'] != 0:
        return False
    if totals['sha256Matches'] != totals['fixtures']:
        return False
    if len(reading['documents']) != 63:  # type: ignore[arg-type]
        return False
    for document in reading['documents']:  # type: ignore[index]
        detection = document['detection']
        if not detection['r2rmlByContent'] or detection['contentConfidence'] != 0.96:
            return False
        if not detection['r2rmlByHint'] or detection['hintConfidence'] != 0.97:
            return False
        if detection['runnerUp'] != 'turtle':
            return False
        if document['negative'] == 'refused':
            if not document['refusedAsExpected'] or document['chunks'] != 0:
                return False
            continue
        if not document['labelsEqual'] or not document['idsSequential']:
            return False
        if document['spanContractViolations'] != 0 or document['refusals']:
            return False
    if totals['materialisationCases'] != 50:
        return False
    if totals['materialisationMatched'] != 4 or totals['materialisationSkipped'] != 46:
        return False
    if totals['materialisationMismatched'] != 0 or totals['materialisationErrored'] != 0:
        return False
    materialisation = reading['materialisation']  # type: ignore[index]
    statuses = {case['path']: case['status'] for case in materialisation['cases']}
    matched_paths = {
        'D000-1table1column0rows/r2rml.ttl',
        'D001-1table1column1row/r2rmla.ttl',
        'D004-1table2columns1row/r2rmla.ttl',
        'D020-1table1column5rows/r2rmla.ttl',
    }
    if any(statuses.get(path) != 'matched' for path in matched_paths):
        return False
    if materialisation['skipReasons'].get('database has non-character columns') != 43:
        return False
    return True


def render(reading: dict[str, object]) -> str:
    totals = reading['totals']  # type: ignore[index]
    lines = [
        (
            f"fixtures {totals['fixtures']} (mapping documents {totals['mappingDocuments']}: "
            f"{totals['documentsWithMaps']} decoded, {totals['refusedDocuments']} structurally refused, "
            f"{totals['negativeDocumentCases']} document-level negatives)"
        ),
        (
            f"triples maps {totals['triplesMaps']}, predicate-object maps {totals['predicateObjectMaps']}, "
            f"chunks {totals['chunks']}, refusals {totals['refusals']}"
        ),
        (
            f"span contract violations {totals['spanContractViolations']}, "
            f"isomorphic documents {totals['isomorphic']}/{totals['documentsWithMaps']}, "
            f"labels equal {totals['labelsEqual']}"
        ),
        (
            f"detected as r2rml by content {totals['conceptsDetectedR2rmlByContent']}/{totals['mappingDocuments']} "
            f"(0.96), by .r2rml.ttl name {totals['conceptsDetectedR2rmlByHint']}/{totals['mappingDocuments']} (0.97)"
        ),
        (
            f"non-mapping r2rml claims {totals['nonMappingR2rmlClaims']}, "
            f"synthetic r2rml claims {totals['syntheticR2rmlClaims']}, "
            f"sha256 matches {totals['sha256Matches']}/{totals['fixtures']}"
        ),
        (
            f"materialisation cases {totals['materialisationCases']}: "
            f"matched {totals['materialisationMatched']}, skipped {totals['materialisationSkipped']}, "
            f"mismatched {totals['materialisationMismatched']}, errored {totals['materialisationErrored']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='R2RML mapping read-back suite')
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
