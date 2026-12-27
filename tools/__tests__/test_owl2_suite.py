"""The W3C OWL 2 suite reading and the helpers that compute it.

`tools/owl2-suite.py` feeds every Functional-Style ontology literal of the OWL 2 test-suite
manifest through `cortex-io`'s built `owl-functional` decoder and compares the decoded graph with
the case's RDF/XML ontology literal through `rdflib`, after normalising the two OWL API
serialization artifacts. The helper tests run everywhere; the live reading skips by name when the
manifest is unavailable, while the committed reading in `cortex-docs/evidence/owl2-suite.json` is
always asserted.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'owl2-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'owl2-suite.json'


def _load():
    spec = importlib.util.spec_from_file_location('tool_owl2_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def test_object_of_and_graph_of_labels_map_every_term_kind() -> None:
    from rdflib import BNode, Literal, URIRef

    module = _load()
    graph = module.graph_of_labels(
        [
            {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': 'http://x/o', 'objectKind': 'iri'},
            {'subject': '_:s', 'predicate': 'http://x/p', 'object': '_:o', 'objectKind': 'blank'},
            {'subject': 'http://x/s', 'predicate': 'http://x/q', 'object': 'plain', 'objectKind': 'literal'},
            {
                'subject': 'http://x/s',
                'predicate': 'http://x/q',
                'object': 'bonjour',
                'objectKind': 'literal',
                'objectLanguage': 'fr',
            },
            {
                'subject': 'http://x/s',
                'predicate': 'http://x/q',
                'object': '7',
                'objectKind': 'literal',
                'objectDatatype': 'http://www.w3.org/2001/XMLSchema#integer',
            },
        ]
    )
    assert len(graph) == 5
    assert (URIRef('http://x/s'), URIRef('http://x/p'), URIRef('http://x/o')) in graph
    assert (BNode('s'), URIRef('http://x/p'), BNode('o')) in graph
    assert (URIRef('http://x/s'), URIRef('http://x/q'), Literal('plain')) in graph
    assert (URIRef('http://x/s'), URIRef('http://x/q'), Literal('bonjour', lang='fr')) in graph
    assert (
        URIRef('http://x/s'),
        URIRef('http://x/q'),
        Literal('7', datatype=URIRef('http://www.w3.org/2001/XMLSchema#integer')),
    ) in graph


def test_graph_of_labels_keeps_lexical_forms_when_normalisation_is_off() -> None:
    import rdflib

    module = _load()
    labels = [
        {
            'subject': 'http://x/s',
            'predicate': 'http://x/p',
            'object': 'P2011Y06M28DT00H00M00S',
            'objectKind': 'literal',
            'objectDatatype': 'http://www.w3.org/2001/XMLSchema#duration',
        }
    ]
    default_graph = module.graph_of_labels(labels)
    lexical_graph = module.graph_of_labels(labels, normalize=False)
    assert str(next(default_graph.objects())) == 'P2011Y6M28D'
    assert str(next(lexical_graph.objects())) == 'P2011Y06M28DT00H00M00S'
    assert rdflib.NORMALIZE_LITERALS is True


def test_normalise_serialization_artifacts_rewrites_list_type_and_distinct_members() -> None:
    from rdflib import Graph, URIRef

    module = _load()
    rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
    owl = 'http://www.w3.org/2002/07/owl#'
    graph = Graph()
    graph.add((URIRef('http://x/list'), URIRef(rdf + 'type'), URIRef(rdf + 'List')))
    graph.add((URIRef('http://x/all'), URIRef(owl + 'distinctMembers'), URIRef('http://x/list')))
    module.normalise_serialization_artifacts(graph)
    assert (URIRef('http://x/list'), URIRef(rdf + 'type'), URIRef(rdf + 'List')) not in graph
    assert (URIRef('http://x/all'), URIRef(owl + 'members'), URIRef('http://x/list')) in graph
    assert (URIRef('http://x/all'), URIRef(owl + 'distinctMembers'), URIRef('http://x/list')) not in graph


def _case() -> dict:
    return {
        'id': 'Case-1',
        'kind': 'premise',
        'key': 'Case-1/premise',
        'fs': 'Ontology( Declaration(Class(<http://ex/A>)) )',
        'rdfXml': (
            '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" '
            'xmlns:owl="http://www.w3.org/2002/07/owl#">'
            '<rdf:Description rdf:about="http://ex/A"><rdf:type rdf:resource="http://www.w3.org/2002/07/owl#Class"/></rdf:Description>'
            '</rdf:RDF>'
        ),
    }


def _labels() -> list[dict]:
    return [
        {
            'subject': 'http://ex/A',
            'predicate': 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
            'object': 'http://www.w3.org/2002/07/owl#Class',
            'objectKind': 'iri',
        },
    ]


def test_check_case_passes_on_isomorphic_graph_and_classifies_failures() -> None:
    module = _load()
    case = _case()
    assert module.check_case(case, {'labels': _labels(), 'refusals': []}) == ('pass', 'ok')
    assert module.check_case(case, {'labels': [], 'refusals': [{'reason': 'decode-failed', 'detail': 'x'}]}) == (
        'fail',
        'decode-failed',
    )
    assert module.check_case(case, {'resolveFailure': {'reason': 'unknown-format'}}) == (
        'fail',
        'decode-failed',
    )
    assert module.check_case({**case, 'rdfXml': None}, {'labels': _labels(), 'refusals': []}) == (
        'parse',
        'no-rdf-reference',
    )
    other = {
        'id': 'Case-2',
        'kind': 'premise',
        'key': 'Case-2/premise',
        'fs': case['fs'],
        'rdfXml': case['rdfXml'].replace('http://ex/A', 'http://ex/B'),
    }
    assert module.check_case(other, {'labels': _labels(), 'refusals': []}) == ('fail', 'graph-diff')
    assert module.check_case(
        {**case, 'key': 'FS2RDF-2Dliterals-2Dar/premise', 'rdfXml': 'not xml'},
        {'labels': _labels(), 'refusals': []},
    ) == ('defect', 'reference-parse-error')
    unknown = {**case, 'key': 'Case-3/premise', 'rdfXml': 'not xml'}
    assert module.check_case(unknown, {'labels': _labels(), 'refusals': []}) == (
        'fail',
        'reference-parse-error',
    )


def test_check_case_reports_known_suite_defect_when_shipped_graphs_disagree() -> None:
    module = _load()
    assert 'New-2DFeature-2DKeys-2D007/premise' in module.KNOWN_SUITE_DEFECTS
    case = {
        'id': 'New-2DFeature-2DKeys-2D007',
        'kind': 'premise',
        'key': 'New-2DFeature-2DKeys-2D007/premise',
        'fs': '',
        'rdfXml': _case()['rdfXml'].replace('http://ex/A', 'http://ex/B'),
    }
    labels = _labels()
    assert module.check_case(case, {'labels': labels, 'refusals': []}) == (
        'defect',
        'known-suite-defect',
    )


def test_parse_manifest_reads_case_kinds_and_keeps_missing_references() -> None:
    module = _load()
    manifest = REPO / 'tools' / '__tests__' / '__owl2_manifest_fixture__.rdf'
    manifest.write_text(
        '''<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
         xmlns:test="http://www.w3.org/2007/OWL/testOntology#">
  <test:TestCase rdf:about="http://example.org/t/case1">
    <test:fsPremiseOntology>Ontology()</test:fsPremiseOntology>
    <test:rdfXmlPremiseOntology>&lt;rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/&gt;</test:rdfXmlPremiseOntology>
    <test:fsConclusionOntology>ClassAssertion(:A :a)</test:fsConclusionOntology>
    <test:fsNonConclusionOntology>SubClassOf(:A :B)</test:fsNonConclusionOntology>
  </test:TestCase>
</rdf:RDF>
''',
        encoding='utf-8',
    )
    try:
        rows = module.parse_manifest(manifest)
    finally:
        manifest.unlink()
    assert [row['key'] for row in rows] == [
        'case1/conclusion',
        'case1/nonconclusion',
        'case1/premise',
    ]
    by_key = {row['key']: row for row in rows}
    assert by_key['case1/premise']['kind'] == 'premise'
    assert by_key['case1/premise']['rdfXml'].startswith('<rdf:RDF')
    assert by_key['case1/conclusion']['rdfXml'] is None
    assert by_key['case1/conclusion']['kind'] == 'conclusion'
    assert by_key['case1/nonconclusion']['kind'] == 'nonconclusion'


def test_locate_manifest_accepts_an_explicit_file(tmp_path: Path) -> None:
    module = _load()
    manifest = tmp_path / 'all.rdf'
    manifest.write_text('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/>', encoding='utf-8')
    assert module.locate_manifest(str(manifest)) == manifest


@pytest.fixture(scope='module')
def reading():
    module = _load()
    manifest = module.locate_manifest()
    if manifest is None or not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('OWL 2 test-suite manifest or built cortex-io is not available')
    return module.build_reading(manifest)


def test_live_reading_compares_every_referenced_case(reading: dict) -> None:
    assert reading['decoder'] == 'owl-functional'
    assert reading['scope']['ontologyLiterals'] == 103
    assert reading['scope']['compared'] == 77
    assert reading['total'] == 77
    assert reading['passed'] == 70
    assert reading['failed'] == 0
    assert reading['knownSuiteDefects']['count'] == 7
    assert reading['failures'] == {}
    assert reading['parseOnly']['total'] == 26
    assert reading['parseOnly']['decoded'] == 103
    assert reading['byKind']['premise'] == {
        'total': 83,
        'withReference': 60,
        'passed': 55,
        'knownDefects': 5,
        'parsedNoReference': 23,
    }
    assert reading['byKind']['conclusion']['total'] == 18
    assert reading['byKind']['nonconclusion']['total'] == 2
    assert len(reading['normalisation']) == 2


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['source'] == 'w3c/owl2-test OWL 2 test suite manifest (all.rdf)'
    assert evidence['reference'] == 'https://www.w3.org/2009/11/owl-test/'
    assert evidence['decoder'] == 'owl-functional'
    assert evidence['scope']['ontologyLiterals'] == 103
    assert evidence['scope']['compared'] == 77
    assert evidence['total'] == 77
    assert evidence['passed'] == 70
    assert evidence['failed'] == 0
    assert evidence['knownSuiteDefects']['count'] == 7
    assert [case['key'] for case in evidence['knownSuiteDefects']['cases']] == [
        'FS2RDF-2Dliterals-2Dar/premise',
        'New-2DFeature-2DKeys-2D007/nonconclusion',
        'New-2DFeature-2DKeys-2D007/premise',
        'New-2DFeature-2DObjectPropertyChain-2D001/conclusion',
        'New-2DFeature-2DObjectQCR-2D001/premise',
        'New-2DFeature-2DRational-2D002/premise',
        'New-2DFeature-2DRational-2D003/premise',
    ]
    assert evidence['failures'] == {}
    assert evidence['parseOnly'] == {'total': 26, 'decoded': 103, 'refused': 0}
