#!/usr/bin/env python3
"""Export acceptance: the eight exporter gaps read back by foreign implementations.

`tools/io-spectrum-audit.py` records which exporters rest on evidence from outside this
repository. The eight formats this tool covers were gaps after round 231: each was asserted only
against expectations written in this repository. Here every one of them is handed to an
independent reader:

- `owl-functional`, `owl-xml` and `manchester` are parsed by **OWL API 5.5.0** (the reference Java
  implementation) and the signature and axiom counts it reports are recorded. This reader is what
  caught the round-232 defect the old byte tests pinned: the structural syntaxes spell the data
  property declaration `DataProperty` (their `Declaration(DataProperty(...))` / `<DataProperty>`),
  while the RDF type is `owl:DatatypeProperty`; and OWL API's Manchester parser only resolves an
  annotation predicate that the document declares, so annotation properties the model uses but
  does not declare are now declared in all three syntaxes.
- `skos` is parsed by **rdflib** and its graph must be isomorphic to a graph built here from the
  same concept scheme.
- `shacl` is parsed by **rdflib** and validated by **pySHACL 0.40** against a conforming and a
  violating data graph; the report must name the violated property paths.
- `csv` is parsed by Python's `csv` module (RFC 4180 reader) and the cells must equal the table
  the exporter was given, quotes, commas and line breaks included.
- `tsv` is read by an independent unescaper implementing the SPARQL TSV escape contract, and the
  cells must equal the table.
- `obo-graphs-json` is parsed by `json` and validated against the official JSON Schema published
  by geneontology/obographs (`tools/fixtures/obographs-schema/`), and its node and edge counts
  must equal the source document's.

The OWL API half needs a JDK and the OWL API jars (`OWLAPI_LIBS`, default `/tmp/owlapi-libs`); see
`tools/owlapi-oracle/OWLOracle.java` for the dependency list. Without them the tool records the
gap formats that need no JVM and says so; the committed reading in
`cortex-docs/evidence/export-acceptance.json` was produced with the OWL API present and its
readings are pinned by `tools/__tests__/test_export_oracle.py`.
"""

from __future__ import annotations

import argparse
import csv
import importlib.metadata
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from io import StringIO
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DEFAULT_EVIDENCE = next(
    (root / 'evidence' for root in DOCS_ROOTS if (root / 'evidence').is_dir()),
    DOCS_ROOTS[-1] / 'evidence',
)
SCHEMA = REPO / 'tools' / 'fixtures' / 'obographs-schema' / 'obographs-schema.json'
JAVA_SOURCE = REPO / 'tools' / 'owlapi-oracle' / 'OWLOracle.java'
FORMATS = (
    'owl-functional',
    'owl-xml',
    'manchester',
    'skos',
    'shacl',
    'csv',
    'tsv',
    'obo-graphs-json',
)

NODE_DRIVER = r"""
import { iri, literal } from './packages/cortex-core/dist/ontology/index.js';
import { exportKnowledge } from './packages/cortex-io/dist/index.js';

const EX = 'http://example.org/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const t = (name) => iri(name.startsWith('http') ? name : EX + name);

const quads = [
  { s: t('onto'), p: iri(RDF + 'type'), o: iri(OWL + 'Ontology') },
  { s: t('onto'), p: iri(RDFS + 'label'), o: literal('Example ontology') },
  { s: t('Animal'), p: iri(RDF + 'type'), o: iri(OWL + 'Class') },
  { s: t('Animal'), p: iri(RDFS + 'label'), o: literal('Animal') },
  { s: t('Animal'), p: iri(RDFS + 'comment'), o: literal('A creature') },
  { s: t('Cat'), p: iri(RDF + 'type'), o: iri(OWL + 'Class') },
  { s: t('Cat'), p: iri(RDFS + 'subClassOf'), o: t('Animal') },
  { s: t('Dog'), p: iri(RDF + 'type'), o: iri(OWL + 'Class') },
  { s: t('Dog'), p: iri(OWL + 'disjointWith'), o: t('Cat') },
  { s: t('hasPart'), p: iri(RDF + 'type'), o: iri(OWL + 'ObjectProperty') },
  { s: t('hasPart'), p: iri(RDF + 'type'), o: iri(OWL + 'FunctionalProperty') },
  { s: t('hasPart'), p: iri(RDFS + 'domain'), o: t('Animal') },
  { s: t('hasPart'), p: iri(RDFS + 'range'), o: t('Animal') },
  { s: t('age'), p: iri(RDF + 'type'), o: iri(OWL + 'DatatypeProperty') },
  { s: t('age'), p: iri(RDF + 'type'), o: iri(OWL + 'FunctionalProperty') },
  { s: t('age'), p: iri(RDFS + 'domain'), o: t('Animal') },
  { s: t('age'), p: iri(RDFS + 'range'), o: iri(XSD + 'integer') },
  { s: t('note'), p: iri(RDF + 'type'), o: iri(OWL + 'AnnotationProperty') },
  { s: t('felix'), p: iri(RDF + 'type'), o: t('Cat') },
  {
    s: t('felix'),
    p: iri(RDFS + 'label'),
    o: { kind: 'literal', value: 'Felix', datatype: RDF + 'langString', language: 'en' },
  },
];
const graph = { kind: 'graph', quads, prefixes: { ex: EX } };

const skosInput = {
  kind: 'skos',
  scheme: {
    iri: EX + 'scheme',
    title: 'Example scheme',
    description: 'What the scheme covers',
  },
  concepts: [
    {
      iri: EX + 'animal',
      prefLabel: 'Animal',
      altLabels: ['Creature'],
      notation: 'A',
      definition: 'A living thing',
      related: [EX + 'plant'],
    },
    { iri: EX + 'plant', prefLabel: 'Plant', broader: [EX + 'animal'] },
  ],
  language: 'en',
};

const shaclInput = {
  kind: 'shacl',
  shapes: [
    {
      iri: EX + 'PersonShape',
      targetClass: EX + 'Person',
      properties: [
        {
          path: EX + 'name',
          datatype: XSD + 'string',
          minCount: 1,
          maxCount: 1,
        },
        { path: EX + 'email', pattern: '^[^@]+@[^@]+$', nodeKind: 'Literal' },
      ],
    },
  ],
};

const table = {
  kind: 'table',
  columns: ['id', 'note', 'amount'],
  rows: [
    ['1', 'plain, with comma', '2.50'],
    ['2', 'say "hi"', '0'],
    ['3', 'line\nbreak', '7'],
    ['4', 'tab\there', '-1'],
    ['5', '  padded  ', ''],
  ],
};

const oboDocument = {
  ontology: 'go',
  dataVersion: '2026-12-27',
  terms: [
    {
      id: 'GO:0000001',
      name: 'mitochondrion inheritance',
      namespace: 'biological_process',
      definition: 'The distribution of "mitochondria"',
      synonyms: ['mitochondrial inheritance'],
      isA: ['GO:0048308'],
      relationships: [{ type: 'part_of', target: 'GO:0007005' }],
    },
    { id: 'GO:0000002', name: 'obsolete thing', obsolete: true },
  ],
  typedefs: [{ id: 'part_of', name: 'part of' }],
};

process.stdout.write(
  JSON.stringify({
    owl: {
      functional: exportKnowledge(graph, 'owl-functional').text,
      xml: exportKnowledge(graph, 'owl-xml').text,
      manchester: exportKnowledge(graph, 'manchester').text,
    },
    skos: exportKnowledge(skosInput, 'skos').text,
    shacl: exportKnowledge(shaclInput, 'shacl').text,
    csv: exportKnowledge(table, 'csv').text,
    tsv: exportKnowledge(table, 'tsv').text,
    oboGraphs: exportKnowledge({ kind: 'obo', document: oboDocument }, 'obo-graphs-json').text,
    table: { columns: table.columns, rows: table.rows },
    skosInput,
    oboDocument,
  }),
);
"""


def node_artifacts() -> dict:
    """Run the built exporters once and return every document plus the inputs it came from."""
    done = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=str(REPO),
        capture_output=True,
        text=True,
        timeout=120,
    )
    if done.returncode != 0:
        raise RuntimeError(f'node exporter driver failed: {done.stderr.strip()[:2000]}')
    return json.loads(done.stdout)


def _version(distribution: str) -> str:
    return importlib.metadata.version(distribution)


def find_jdk() -> tuple[str, str] | None:
    java = shutil.which('java')
    javac = shutil.which('javac')
    if java is None or javac is None:
        return None
    return java, javac


def find_owlapi() -> Path | None:
    candidates = [os.environ.get('OWLAPI_LIBS'), '/tmp/owlapi-libs']
    for candidate in candidates:
        if candidate and Path(candidate).is_dir():
            if any(Path(candidate).glob('owlapi-distribution-*.jar')):
                return Path(candidate)
    return None


def compile_oracle(javac: str, classpath: str, target: Path) -> bool:
    done = subprocess.run(
        [javac, '-proc:none', '-cp', classpath, '-d', str(target), str(JAVA_SOURCE)],
        capture_output=True,
        text=True,
        timeout=180,
    )
    return done.returncode == 0


def read_owl_document(
    java: str, classpath: str, classes: Path, name: str, fmt: str, path: Path
) -> dict:
    """Ask OWL API to parse one document; a refusal raises with the parser diagnostics."""
    done = subprocess.run(
        [java, '-cp', f'{classes}{os.pathsep}{classpath}', 'OWLOracle', 'read', fmt, str(path)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if done.returncode != 0:
        detail = (done.stderr or done.stdout).strip()
        raise ValueError(f'OWL API refused the {name} export: {detail[-2000:]}')
    return json.loads(done.stdout.strip())


def owl_readings(artifacts: dict) -> dict:
    """Parse the three structural syntaxes with OWL API and return its summaries."""
    jdk = find_jdk()
    libs = find_owlapi()
    if jdk is None or libs is None:
        return {'available': False}
    java, javac = jdk
    classpath = str(libs / '*')
    summaries: dict[str, dict] = {}
    with tempfile.TemporaryDirectory() as scratch:
        classes = Path(scratch) / 'classes'
        classes.mkdir()
        if not compile_oracle(javac, classpath, classes):
            return {'available': False, 'reason': 'javac could not compile OWLOracle.java'}
        files = {
            'owl-functional': ('functional', 'functional.ofn'),
            'owl-xml': ('xml', 'owlxml.owx'),
            'manchester': ('manchester', 'manchester.omn'),
        }
        for name, (fmt, file_name) in files.items():
            text = artifacts['owl'][{'owl-functional': 'functional', 'owl-xml': 'xml', 'manchester': 'manchester'}[name]]
            path = Path(scratch) / file_name
            path.write_text(text, encoding='utf-8')
            summaries[name] = read_owl_document(java, classpath, classes, name, fmt, path)
    jar_name = sorted(libs.glob('owlapi-distribution-*.jar'))[0].name
    return {
        'available': True,
        'version': jar_name.removeprefix('owlapi-distribution-').removesuffix('.jar'),
        'summaries': summaries,
    }


def expected_skos(rdflib, artifacts: dict):
    """Build the RDF graph the SKOS document must state, from the input scheme."""
    from rdflib import Graph, Literal, Namespace, URIRef
    from rdflib.namespace import RDF

    SKOS = Namespace('http://www.w3.org/2004/02/skos/core#')
    scheme = artifacts['skosInput']
    language = scheme.get('language')

    def text(value: str):
        # RDF 1.1 plain literals are xsd:string; rdflib keeps the parsed Turtle spelling
        # (`"..."`, datatype None) so the expectation uses the same form.
        if language is None:
            return Literal(value)
        return Literal(value, lang=language.lower())

    graph = Graph()
    iri = URIRef(scheme['scheme']['iri'])
    graph.add((iri, RDF.type, SKOS.ConceptScheme))
    if schedule := scheme['scheme'].get('title'):
        graph.add((iri, SKOS.prefLabel, text(schedule)))
    if description := scheme['scheme'].get('description'):
        graph.add((iri, SKOS.definition, text(description)))
    for concept in scheme['concepts']:
        node = URIRef(concept['iri'])
        graph.add((node, RDF.type, SKOS.Concept))
        graph.add((node, SKOS.inScheme, iri))
        graph.add((node, SKOS.prefLabel, text(concept['prefLabel'])))
        for alt in concept.get('altLabels', []):
            graph.add((node, SKOS.altLabel, text(alt)))
        if notation := concept.get('notation'):
            graph.add((node, SKOS.notation, Literal(notation)))
        if definition := concept.get('definition'):
            graph.add((node, SKOS.definition, text(definition)))
        for broader in concept.get('broader', []):
            graph.add((node, SKOS.broader, URIRef(broader)))
        for related in concept.get('related', []):
            graph.add((node, SKOS.related, URIRef(related)))
        if not concept.get('broader'):
            graph.add((iri, SKOS.hasTopConcept, node))
    return graph


def check_skos(text: str, artifacts: dict) -> dict:
    """rdflib reads the SKOS Turtle and compares it to the graph built from the input."""
    from rdflib import Graph
    from rdflib.compare import isomorphic

    parsed = Graph().parse(data=text, format='turtle')
    expected = expected_skos(None, artifacts)
    assert isomorphic(parsed, expected), 'the exported SKOS graph differs from the input scheme'
    return {'triples': len(parsed), 'isomorphic': True}


SHACL_CONFORMING = """
@prefix ex: <http://example.org/> .
ex:alice a ex:Person ; ex:name "Alice" ; ex:email "alice@example.org" .
"""

SHACL_VIOLATING = """
@prefix ex: <http://example.org/> .
ex:bob a ex:Person ; ex:name "Bob" , "Robert" ; ex:email "not-an-address" .
"""


def check_shacl(text: str) -> dict:
    """pySHACL validates one conforming and one violating data graph against the exported shapes."""
    from rdflib import Graph, Namespace
    from rdflib.namespace import RDF
    from pyshacl import validate

    SH = Namespace('http://www.w3.org/ns/shacl#')
    shapes = Graph().parse(data=text, format='turtle')
    conforming, conforming_report, _ = validate(
        Graph().parse(data=SHACL_CONFORMING, format='turtle'),
        shacl_graph=shapes,
        inference='none',
    )
    violating, violating_report, _ = validate(
        Graph().parse(data=SHACL_VIOLATING, format='turtle'),
        shacl_graph=shapes,
        inference='none',
    )
    assert conforming is True, f'the conforming data graph was refused: {conforming_report}'
    assert violating is False, 'the violating data graph was accepted'
    results = list(violating_report.subjects(RDF.type, SH.ValidationResult))
    paths = sorted({str(violating_report.value(row, SH.resultPath)) for row in results})
    assert paths == ['http://example.org/email', 'http://example.org/name'], paths
    return {
        'conformsConforming': True,
        'conformsViolating': False,
        'resultNodes': len(results),
        'violatedPaths': [value.removeprefix('http://example.org/') for value in paths],
    }


def check_csv(text: str, artifacts: dict) -> dict:
    """Python's csv reader must return the exporter's table cell for cell."""
    expected = artifacts['table']
    rows = list(csv.reader(StringIO(text, newline='')))
    assert rows[0] == expected['columns'], f'header mismatch: {rows[0]}'
    assert rows[1:] == expected['rows'], f'row mismatch: {rows[1:]}'
    assert text.endswith('\r\n') and '\n' in text.replace('\r\n', '')
    return {
        'rows': len(rows) - 1,
        'columns': len(expected['columns']),
        'crlf': True,
    }


def unescape_tsv(field: str) -> str:
    """Decode the SPARQL TSV escapes: backslash, tab, newline and carriage return."""
    out: list[str] = []
    index = 0
    while index < len(field):
        char = field[index]
        if char == '\\' and index + 1 < len(field):
            following = field[index + 1]
            mapped = {'t': '\t', 'n': '\n', 'r': '\r', '\\': '\\'}.get(following)
            if mapped is not None:
                out.append(mapped)
                index += 2
                continue
        out.append(char)
        index += 1
    return ''.join(out)


def check_tsv(text: str, artifacts: dict) -> dict:
    """An independent unescaper reads the TSV document back into the table it came from."""
    expected = artifacts['table']
    lines = text.split('\n')
    assert lines[-1] == '', 'the document must end with a newline'
    rows = [[unescape_tsv(cell) for cell in line.split('\t')] for line in lines[:-1]]
    assert rows[0] == expected['columns'], f'header mismatch: {rows[0]}'
    assert rows[1:] == expected['rows'], f'row mismatch: {rows[1:]}'
    width = len(expected['columns'])
    assert all(line.count('\t') == width - 1 for line in lines[:-1]), 'a raw tab split a cell'
    return {
        'rows': len(rows) - 1,
        'columns': len(expected['columns']),
        'escaped': True,
    }


def check_obographs(text: str, artifacts: dict) -> dict:
    """Validate the OBO Graphs document against the official JSON Schema."""
    import jsonschema

    schema = json.loads(SCHEMA.read_text(encoding='utf-8'))
    document = json.loads(text)
    # The schema is draft-04 (`id` per subschema, resolved by urn); the 2020-12 validator would
    # treat those ids as plain strings and try to fetch the urn as a URL.
    validator = jsonschema.Draft4Validator(schema)
    validator.validate(document)
    source = artifacts['oboDocument']
    graphs = document['graphs']
    assert len(graphs) == 1, f'expected one graph, found {len(graphs)}'
    nodes = graphs[0].get('nodes', [])
    edges = graphs[0].get('edges', [])
    node_ids = {node['id'] for node in nodes}
    expected_nodes = {term['id'] for term in source['terms']} | {
        typedef['id'] for typedef in source['typedefs']
    }
    assert node_ids == expected_nodes, f'node ids differ: {sorted(node_ids ^ expected_nodes)}'
    assert len(edges) == 2, f'expected the two edges of the source, found {len(edges)}'
    return {
        'schemaValid': True,
        'nodes': len(nodes),
        'edges': len(edges),
    }


def build_reading(artifacts: dict | None = None, owl: dict | None = None) -> dict:
    """Build the whole acceptance reading from freshly exported documents."""
    documents = artifacts if artifacts is not None else node_artifacts()
    owl_state = owl if owl is not None else owl_readings(documents)
    rows = []
    for name in ('owl-functional', 'owl-xml', 'manchester'):
        if not owl_state.get('available'):
            rows.append({'format': name, 'reader': 'owlapi', 'verdict': 'not-run'})
            continue
        summary = owl_state['summaries'][name]
        rows.append(
            {
                'format': name,
                'reader': f"OWL API {owl_state['version']}",
                'verdict': 'pass',
                'checks': summary,
            }
        )
    rows.append(
        {
            'format': 'skos',
            'reader': f'rdflib {_version("rdflib")}',
            'verdict': 'pass',
            'checks': check_skos(documents['skos'], documents),
        }
    )
    rows.append(
        {
            'format': 'shacl',
            'reader': f'pyshacl {_version("pyshacl")}',
            'verdict': 'pass',
            'checks': check_shacl(documents['shacl']),
        }
    )
    rows.append(
        {
            'format': 'csv',
            'reader': f'python csv {platform.python_version()}',
            'verdict': 'pass',
            'checks': check_csv(documents['csv'], documents),
        }
    )
    rows.append(
        {
            'format': 'tsv',
            'reader': f'python tsv unescaper {platform.python_version()}',
            'verdict': 'pass',
            'checks': check_tsv(documents['tsv'], documents),
        }
    )
    rows.append(
        {
            'format': 'obo-graphs-json',
            'reader': f'jsonschema {_version("jsonschema")} against geneontology/obographs schema',
            'verdict': 'pass',
            'checks': check_obographs(documents['oboGraphs'], documents),
        }
    )
    readers = {
        'python': platform.python_version(),
        'rdflib': _version('rdflib'),
        'pyshacl': _version('pyshacl'),
        'jsonschema': _version('jsonschema'),
        'owlapi': {
            'available': bool(owl_state.get('available')),
            **({'version': owl_state['version']} if owl_state.get('available') else {}),
        },
    }
    return {
        'generatedBy': 'tools/export-oracle.py',
        'readers': readers,
        'formats': rows,
        'totals': {
            'formats': len(rows),
            'passed': sum(1 for row in rows if row['verdict'] == 'pass'),
            'notRun': [row['format'] for row in rows if row['verdict'] != 'pass'],
        },
    }


def render(reading: dict) -> str:
    return json.dumps(reading, indent=1, ensure_ascii=False) + '\n'


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--out', type=Path, help='write the reading to this path')
    parser.add_argument('--check', type=Path, help='compare the reading with this committed file')
    parser.add_argument('--no-owl', action='store_true', help='skip the OWL API half')
    args = parser.parse_args(argv)
    artifacts = node_artifacts()
    owl_state = {'available': False} if args.no_owl else owl_readings(artifacts)
    reading = build_reading(artifacts, owl_state)
    text = render(reading)
    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding='utf-8')
        print(f'wrote {args.out}')
    if args.check is not None:
        if not args.check.is_file():
            print(f'no committed reading at {args.check}', file=sys.stderr)
            return 1
        if args.check.read_text(encoding='utf-8') != text:
            print('reading drift: the committed export acceptance differs', file=sys.stderr)
            return 1
        print('matches')
    if args.out is None and args.check is None:
        sys.stdout.write(text)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
