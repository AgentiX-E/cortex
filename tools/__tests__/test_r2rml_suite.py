"""The R2RML read-back suite and the helpers that compute it.

`tools/r2rml-suite.py` decodes the W3C RDB2RDF R2RML test-case mappings with the built
`cortex-io` registry, compares the projection labels against an independent rdflib projection,
checks the detection matrix over the non-mapping fixtures and synthetic probes, and lifts the
character-column official cases through the playground's portal materialiser. The helper tests
run everywhere; the live reading is skipped by name when the built packages are unavailable,
while the committed reading in `cortex-docs/evidence/r2rml.json` is always asserted.
"""

from __future__ import annotations

import copy
import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'r2rml-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'r2rml.json'

TOTALS = {
    'fixtures': 189,
    'mappingDocuments': 63,
    'refusedDocuments': 6,
    'negativeDocumentCases': 7,
    'documentsWithMaps': 57,
    'triplesMaps': 69,
    'predicateObjectMaps': 139,
    'referencingObjects': 5,
    'graphMaps': 8,
    'joins': 4,
    'classes': 12,
    'sqlQueries': 17,
    'tableNames': 52,
    'templates': 71,
    'columns': 111,
    'constants': 171,
    'chunks': 69,
    'refusals': 7,
    'spanContractViolations': 0,
    'isomorphic': 57,
    'labelsEqual': 57,
    'conceptsDetectedR2rmlByContent': 63,
    'conceptsDetectedR2rmlByHint': 63,
    'sha256Matches': 189,
    'nonMappingR2rmlClaims': 0,
    'syntheticR2rmlClaims': 0,
    'materialisationCases': 50,
    'materialisationMatched': 4,
    'materialisationSkipped': 46,
    'materialisationMismatched': 0,
    'materialisationErrored': 0,
}

MATCHED_PATHS = (
    'D000-1table1column0rows/r2rml.ttl',
    'D001-1table1column1row/r2rmla.ttl',
    'D004-1table2columns1row/r2rmla.ttl',
    'D020-1table1column5rows/r2rmla.ttl',
)


def _load():
    spec = importlib.util.spec_from_file_location('tool_r2rml_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def test_json_text_and_sorted_unique_deduplicate_and_sort_by_code_points() -> None:
    module = _load()
    assert module.json_text({'kind': 'column', 'value': 'Name'}) == '{"kind":"column","value":"Name"}'
    assert module.json_text({'value': 'é'}) == '{"value":"é"}'
    items = [
        {'kind': 'constant-iri', 'value': 'http://example.org/b'},
        {'kind': 'column', 'value': 'Name'},
        {'kind': 'constant-iri', 'value': 'http://example.org/b'},
        {'kind': 'constant-iri', 'value': 'http://example.org/a'},
    ]
    assert module.sorted_unique(items) == [
        {'kind': 'column', 'value': 'Name'},
        {'kind': 'constant-iri', 'value': 'http://example.org/a'},
        {'kind': 'constant-iri', 'value': 'http://example.org/b'},
    ]
    assert module.sorted_unique([]) == []


def _graph(text: str):
    from rdflib import Graph

    graph = Graph()
    graph.parse(data=text, format='turtle')
    return graph


PREFIXES = (
    '@prefix rr: <http://www.w3.org/ns/r2rml#> .\n'
    '@prefix ex: <http://example.org/> .\n'
)


def test_oracle_labels_projects_triples_maps_and_counts_term_kinds() -> None:
    module = _load()
    text = PREFIXES + (
        '<http://example.org/TM> a rr:TriplesMap ;\n'
        '  rr:logicalTable [ rr:tableName "Student" ] ;\n'
        '  rr:subjectMap [ rr:template "http://example.org/Student/{ID}" ; rr:class ex:Student ; '
        'rr:class ex:Person ; rr:graph ex:g ] ;\n'
        '  rr:predicateObjectMap [ rr:predicate ex:name ; rr:objectMap [ rr:column "Name" ] ] ;\n'
        '  rr:predicateObjectMap [ rr:predicateMap [ rr:constant ex:p ] ; '
        'rr:objectMap [ rr:parentTriplesMap <http://example.org/Other> ; '
        'rr:joinCondition [ rr:child "ID" ; rr:parent "ID" ] ] ] .\n'
    )
    labels, counts = module.oracle_labels(_graph(text))
    assert labels == {
        'http://example.org/TM': {
            'r2rmlElement': 'triplesMap',
            'triplesMapId': 'http://example.org/TM',
            'logicalTable': '{"kind":"tableName","value":"Student"}',
            'subject': '{"kind":"template","value":"http://example.org/Student/{ID}"}',
            'subjectClass': 'http://example.org/Person, http://example.org/Student',
            'subjectGraphs': '[{"kind":"constant-iri","value":"http://example.org/g"}]',
            'predicateObjectMaps': (
                '[{"predicates":[{"kind":"constant-iri","value":"http://example.org/name"}],'
                '"objects":[{"kind":"column","value":"Name"}],"graphs":[]},'
                '{"predicates":[{"kind":"constant-iri","value":"http://example.org/p"}],'
                '"objects":[{"ref":"http://example.org/Other",'
                '"joins":[{"child":"ID","parent":"ID"}]}],"graphs":[]}]'
            ),
        }
    }
    assert counts == {
        'triplesMaps': 1,
        'predicateObjectMaps': 2,
        'referencingObjects': 1,
        'graphMaps': 1,
        'joins': 1,
        'classes': 2,
        'sqlQueries': 0,
        'tableNames': 1,
        'templates': 1,
        'columns': 1,
        'constants': 3,
    }

    with_base, _ = module.oracle_labels(_graph(text), 'http://example.org/doc.ttl')
    assert with_base['http://example.org/TM']['r2rmlBase'] == 'http://example.org/doc.ttl'


def test_oracle_labels_projects_sql_query_literals_and_blank_term_maps() -> None:
    module = _load()
    text = PREFIXES + (
        '<http://example.org/TM> rr:logicalTable '
        '[ rr:sqlQuery "SELECT id FROM t" ; rr:sqlVersion rr:SQL2008 ] ;\n'
        '  rr:subjectMap [ rr:column "id" ; rr:termType rr:IRI ] ;\n'
        '  rr:predicateObjectMap [ rr:predicate ex:p ; rr:graph ex:g ; '
        'rr:object "hello"@en ; rr:object "5"^^<http://www.w3.org/2001/XMLSchema#integer> ; '
        'rr:objectMap [ rr:constant "label" ] ] .\n'
    )
    labels, counts = module.oracle_labels(_graph(text))
    entry = labels['http://example.org/TM']
    assert entry['logicalTable'] == '{"kind":"sqlQuery","value":"SELECT id FROM t","sqlVersion":"http://www.w3.org/ns/r2rml#SQL2008"}'
    assert entry['subject'] == '{"kind":"column","value":"id","termType":"IRI"}'
    assert json.loads(entry['predicateObjectMaps']) == [
        {
            'predicates': [{'kind': 'constant-iri', 'value': 'http://example.org/p'}],
            'objects': [
                {'datatype': 'http://www.w3.org/2001/XMLSchema#integer', 'kind': 'constant-literal', 'value': '5'},
                {'kind': 'constant-literal', 'language': 'en', 'value': 'hello'},
                {'kind': 'constant-literal', 'value': 'label'},
            ],
            'graphs': [{'kind': 'constant-iri', 'value': 'http://example.org/g'}],
        }
    ]
    assert counts['sqlQueries'] == 1
    assert counts['constants'] == 5
    assert counts['graphMaps'] == 0


def test_oracle_labels_refuses_malformed_mapping_graphs_by_name() -> None:
    module = _load()
    cases = [
        (
            '<http://example.org/TM> a rr:TriplesMap .',
            'has no logical table',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ ] ; rr:subjectMap [ rr:constant ex:s ] .',
            'has no table name or SQL query',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ rr:tableName "t" ] .',
            'has no subject map',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ rr:tableName "t" ] ; '
            'rr:subjectMap [ ] .',
            'does not state exactly one of constant, column, template',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ rr:tableName "t" ] ; '
            'rr:subjectMap [ rr:column "a" ; rr:template "{a}" ] .',
            'does not state exactly one of constant, column, template',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ rr:tableName "t" ] ; '
            'rr:subjectMap [ rr:constant _:b ] .',
            'has a blank constant',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ rr:tableName "t" ] ; '
            'rr:subjectMap [ rr:constant ex:s ] ; rr:predicateObjectMap [ rr:predicate ex:p ; '
            'rr:object _:b ] .',
            'object of',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ rr:tableName "t" ] ; '
            'rr:subjectMap [ rr:constant ex:s ] ; rr:predicateObjectMap [ rr:predicate ex:p ] .',
            'needs a predicate and an object',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ rr:tableName "t" ] ; '
            'rr:subjectMap [ rr:constant ex:s ] ; rr:predicateObjectMap [ rr:predicate ex:p ; '
            'rr:objectMap [ rr:parentTriplesMap <http://example.org/O> ; rr:joinCondition [ rr:child "a" ] ] ] .',
            'needs child and parent',
        ),
        (
            '<http://example.org/TM> rr:logicalTable [ rr:tableName "t" ] ; '
            'rr:subjectMap [ rr:constant ex:s ] ; rr:predicateObjectMap [ rr:predicate ex:p ; '
            'rr:objectMap [ rr:column "a" ] ] .',
            None,
        ),
    ]
    for body, expected in cases:
        if expected is None:
            continue
        with pytest.raises(ValueError, match=expected):
            module.oracle_labels(_graph(PREFIXES + body))
    # A blank-node triples map is not an IRI and is refused.
    blank = PREFIXES + '[ a rr:TriplesMap ; rr:logicalTable [ rr:tableName "t" ] ] .'
    with pytest.raises(ValueError, match='is not an IRI'):
        module.oracle_labels(_graph(blank))


def test_document_base_resolves_each_directive_against_the_previous() -> None:
    module = _load()
    assert module.document_base('', 'http://example.org/dir/doc.ttl') == 'http://example.org/dir/doc.ttl'
    assert (
        module.document_base('@base <http://example.org/base/> .\n', 'http://example.org/doc.ttl')
        == 'http://example.org/base/'
    )
    assert (
        module.document_base('@base <sub/> .\n', 'http://example.org/dir/doc.ttl')
        == 'http://example.org/dir/sub/'
    )
    assert (
        module.document_base('@base <http://a.example/x/> .\nBASE <y/> .\n', 'http://example.org/doc.ttl')
        == 'http://a.example/x/y/'
    )
    assert (
        module.document_base('Base <http://upper.example/> .\n', 'http://example.org/doc.ttl')
        == 'http://upper.example/'
    )
    # A base inside a comment or literal is not a directive.
    assert (
        module.document_base('# @base <http://commented.example/> .\n', 'http://example.org/doc.ttl')
        == 'http://example.org/doc.ttl'
    )


def test_ntriples_terms_splits_iris_literals_escapes_and_graph_names() -> None:
    module = _load()
    assert module.ntriples_terms('<http://example.org/s> <http://example.org/p> "o" .') == [
        '<http://example.org/s>',
        '<http://example.org/p>',
        '"o"',
    ]
    assert module.ntriples_terms('<http://example.org/s> <http://example.org/p> "o"@en .') == [
        '<http://example.org/s>',
        '<http://example.org/p>',
        '"o"@en',
    ]
    assert module.ntriples_terms(
        '<http://example.org/s> <http://example.org/p> "5"^^<http://www.w3.org/2001/XMLSchema#integer> .'
    ) == [
        '<http://example.org/s>',
        '<http://example.org/p>',
        '"5"^^<http://www.w3.org/2001/XMLSchema#integer>',
    ]
    assert module.ntriples_terms(
        '<http://example.org/s> <http://example.org/p> "a \\"b\\" c" <http://example.org/g> .'
    ) == [
        '<http://example.org/s>',
        '<http://example.org/p>',
        '"a \\"b\\" c"',
        '<http://example.org/g>',
    ]
    assert module.ntriples_terms('_:b <http://example.org/p> "x" .') == [
        '_:b',
        '<http://example.org/p>',
        '"x"',
    ]
    assert module.ntriples_terms(' .') == []
    assert module.ntriples_terms('') == []


def test_expected_triples_drops_graph_names_and_refuses_short_lines() -> None:
    module = _load()
    text = (
        '# comment\n'
        '\n'
        '<http://example.org/s> <http://example.org/p> "o"@en <http://example.org/g> .\r\n'
        '<http://example.org/s> <http://example.org/p> "o"@en .\n'
    )
    assert module.expected_triples(text) == {'<http://example.org/s> <http://example.org/p> "o"@en .'}
    assert module.expected_triples('') == set()
    with pytest.raises(ValueError, match='not an N-Quad'):
        module.expected_triples('<http://example.org/s> <http://example.org/p> .\n')


def test_sqlite_database_reports_char_only_rows_nulls_and_errors(tmp_path: Path) -> None:
    module = _load()
    char = tmp_path / 'char.sql'
    char.write_text(
        'CREATE TABLE "Student" ("ID" VARCHAR(50) PRIMARY KEY, "Name" CHAR(30));\n'
        "INSERT INTO \"Student\" VALUES ('1', 'Alice');\n"
        "INSERT INTO \"Student\" VALUES ('2', NULL);\n",
        encoding='utf-8',
    )
    database, error = module.sqlite_database(char)
    assert error is None
    assert database == {
        'tables': [
            {
                'name': 'Student',
                'rows': [{'ID': '1', 'Name': 'Alice'}, {'ID': '2', 'Name': ''}],
            }
        ],
        'charOnly': True,
    }

    typed = tmp_path / 'typed.sql'
    typed.write_text(
        'CREATE TABLE t (id VARCHAR(4), age INTEGER);\nINSERT INTO t VALUES (\'1\', 30);\n',
        encoding='utf-8',
    )
    database, error = module.sqlite_database(typed)
    assert error is None
    assert database == {'tables': [{'name': 't', 'rows': [{'id': '1', 'age': '30'}]}], 'charOnly': False}

    broken = tmp_path / 'broken.sql'
    broken.write_text('CREATE NAMESPACE x;\n', encoding='utf-8')
    database, error = module.sqlite_database(broken)
    assert database is None
    assert error is not None


def test_detection_of_picks_the_r2rml_and_turtle_entries() -> None:
    module = _load()
    probes = {
        'noHint': [
            {'id': 'json-detector', 'formatId': 'json', 'confidence': 0.8},
            {'id': 'turtle-detector', 'formatId': 'turtle', 'confidence': 0.9},
            {'id': 'r2rml-detector', 'formatId': 'r2rml', 'confidence': 0.96},
        ],
        'fileName': [
            {'id': 'turtle-detector', 'formatId': 'turtle', 'confidence': 0.97},
        ],
        'r2rmlName': [
            {'id': 'r2rml-detector', 'formatId': 'r2rml', 'confidence': 0.97},
        ],
    }
    assert module.detection_of(probes) == {
        'noHint': [
            {'id': 'json-detector', 'formatId': 'json', 'confidence': 0.8},
            {'id': 'turtle-detector', 'formatId': 'turtle', 'confidence': 0.9},
            {'id': 'r2rml-detector', 'formatId': 'r2rml', 'confidence': 0.96},
        ],
        'fileName': [{'id': 'turtle-detector', 'formatId': 'turtle', 'confidence': 0.97}],
        'r2rmlName': [{'id': 'r2rml-detector', 'formatId': 'r2rml', 'confidence': 0.97}],
        'r2rmlByContent': True,
        'r2rmlByHint': True,
        'contentConfidence': 0.96,
        'hintConfidence': 0.97,
        'runnerUp': 'turtle',
        'runnerUpConfidence': 0.9,
    }
    empty = {'noHint': [], 'fileName': [], 'r2rmlName': []}
    assert module.detection_of(empty) == {
        'noHint': [],
        'fileName': [],
        'r2rmlName': [],
        'r2rmlByContent': False,
        'r2rmlByHint': False,
        'contentConfidence': None,
        'hintConfidence': None,
        'runnerUp': None,
        'runnerUpConfidence': None,
    }


def _detection(**overrides: object) -> dict[str, object]:
    detection: dict[str, object] = {
        'noHint': [],
        'fileName': [],
        'r2rmlName': [],
        'r2rmlByContent': True,
        'r2rmlByHint': True,
        'contentConfidence': 0.96,
        'hintConfidence': 0.97,
        'runnerUp': 'turtle',
        'runnerUpConfidence': 0.9,
    }
    detection.update(overrides)
    return detection


def _passing_reading() -> dict:
    documents: list[dict[str, object]] = []
    for index in range(63):
        refused = index < 6
        document: dict[str, object] = {
            'path': f'D{index:03d}/r2rml.ttl',
            'negative': 'refused' if refused else None,
            'chunks': 0 if refused else 1,
            'refusals': [],
            'detection': _detection(),
        }
        if refused:
            document['refusedAsExpected'] = True
        else:
            document['labelsEqual'] = True
            document['idsSequential'] = True
            document['spanContractViolations'] = 0
        documents.append(document)
    cases: list[dict[str, object]] = [
        {'path': path, 'expected': path.replace('r2rml', 'mapped').replace('.ttl', '.nq'), 'status': 'matched'}
        for path in MATCHED_PATHS
    ]
    cases.extend(
        {'path': f'D{index:03d}/r2rml.ttl', 'status': 'skipped'} for index in range(46)
    )
    return {
        'documents': documents,
        'materialisation': {
            'cases': cases,
            'skipReasons': {'database has non-character columns': 43},
        },
        'totals': dict(TOTALS),
    }


def test_passed_requires_every_claim() -> None:
    module = _load()
    assert module.passed(_passing_reading()) is True

    totals_mutations = {
        'mappingDocuments': 62,
        'refusedDocuments': 5,
        'documentsWithMaps': 56,
        'negativeDocumentCases': 6,
        'triplesMaps': 68,
        'predicateObjectMaps': 138,
        'refusals': 6,
        'spanContractViolations': 1,
        'isomorphic': 56,
        'labelsEqual': 56,
        'conceptsDetectedR2rmlByContent': 62,
        'conceptsDetectedR2rmlByHint': 62,
        'nonMappingR2rmlClaims': 1,
        'syntheticR2rmlClaims': 1,
        'sha256Matches': 188,
        'materialisationCases': 49,
        'materialisationMatched': 3,
        'materialisationSkipped': 45,
        'materialisationMismatched': 1,
        'materialisationErrored': 1,
    }
    for key, value in totals_mutations.items():
        reading = _passing_reading()
        reading['totals'][key] = value
        assert module.passed(reading) is False, key

    truncated = _passing_reading()
    truncated['documents'] = truncated['documents'][:-1]
    assert module.passed(truncated) is False

    detection_mutations = {
        'r2rmlByContent': False,
        'contentConfidence': 0.95,
        'r2rmlByHint': False,
        'hintConfidence': 0.96,
        'runnerUp': 'jsonld',
    }
    for key, value in detection_mutations.items():
        reading = _passing_reading()
        reading['documents'][10]['detection'] = _detection(**{key: value})
        assert module.passed(reading) is False, key

    positive_mutations = {
        'labelsEqual': False,
        'idsSequential': False,
        'spanContractViolations': 1,
        'refusals': ['triplesMap-1: bad'],
    }
    for key, value in positive_mutations.items():
        reading = _passing_reading()
        reading['documents'][10][key] = value
        assert module.passed(reading) is False, key

    refused_mutations = {'refusedAsExpected': False, 'chunks': 1}
    for key, value in refused_mutations.items():
        reading = _passing_reading()
        reading['documents'][0][key] = value
        assert module.passed(reading) is False, key

    unmatched = _passing_reading()
    unmatched['materialisation']['cases'][0]['status'] = 'skipped'
    assert module.passed(unmatched) is False

    reasons = _passing_reading()
    reasons['materialisation']['skipReasons'] = {'database has non-character columns': 42}
    assert module.passed(reasons) is False


def test_render_prints_each_section_and_the_verdict() -> None:
    module = _load()
    reading = _passing_reading()
    reading['documents'][0]['detection'] = _detection()
    text = module.render(reading)
    assert text.startswith(
        'fixtures 189 (mapping documents 63: 57 decoded, 6 structurally refused, 7 document-level negatives)'
    )
    assert 'triples maps 69, predicate-object maps 139, chunks 69, refusals 7' in text
    assert 'span contract violations 0, isomorphic documents 57/57, labels equal 57' in text
    assert 'detected as r2rml by content 63/63 (0.96), by .r2rml.ttl name 63/63 (0.97)' in text
    assert 'non-mapping r2rml claims 0, synthetic r2rml claims 0, sha256 matches 189/189' in text
    assert 'materialisation cases 50: matched 4, skipped 46, mismatched 0, errored 0' in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(reading)
    broken['totals']['refusals'] = 1
    assert module.render(broken).endswith('verdict: fail')


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    if not (REPO / 'packages' / 'cortex-playground' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-playground is not available')
    return _load().build_reading()


def test_live_reading_decodes_the_w3c_r2rml_corpus(reading: dict) -> None:
    assert reading['generatedBy'] == 'tools/r2rml-suite.py'
    assert reading['decoder'] == 'r2rml'
    assert reading['fixtures'] == {
        'total': 189,
        'kinds': {'sql': 26, 'direct': 24, 'manifest': 26, 'expected': 50, 'mapping': 63},
    }
    assert reading['totals'] == TOTALS
    assert len(reading['documents']) == 63
    refused = [document for document in reading['documents'] if document['negative'] == 'refused']
    assert len(refused) == 6
    for document in refused:
        assert document['expectedRefusal'] in document['refusals'][0]['detail']
    assert len(reading['nonMapping']) == 50
    assert all(entry['claimedByR2rml'] is False for entry in reading['nonMapping'])
    assert [entry['name'] for entry in reading['synthetic']] == [
        'plainTurtle',
        'namespaceOnlyInComment',
        'unrelatedTerm',
        'termInLiteral',
        'trigGraphBlock',
    ]
    assert all(entry['claimedByR2rml'] is False for entry in reading['synthetic'])

    materialisation = reading['materialisation']
    assert materialisation['skipReasons'] == {
        'blank-node term maps are not lifted': 1,
        'database has non-character columns': 43,
        'graph maps are not lifted': 1,
        'sqlQuery is not lifted': 2,
    }
    cases = {case['path']: case for case in materialisation['cases']}
    assert len(cases) == 50
    matched = sorted(path for path, case in cases.items() if case['status'] == 'matched')
    assert matched == sorted(MATCHED_PATHS)
    for path in matched:
        assert cases[path]['expectedCount'] == cases[path]['actualCount']
    assert all(case['status'] == 'skipped' for path, case in cases.items() if path not in MATCHED_PATHS)
    assert reading['invariants']


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['generatedBy'] == 'tools/r2rml-suite.py'
    assert evidence['decoder'] == 'r2rml'
    assert evidence['source']['name'] == 'W3C RDB2RDF Working Group R2RML and Direct Mapping Test Cases'
    assert evidence['source']['specification'] == (
        'R2RML: RDB to RDF Mapping Language (W3C Recommendation 2012-09-27)'
    )
    assert evidence['source']['license'] == 'W3C Document License'
    assert evidence['totals'] == TOTALS
    assert evidence['fixtures'] == {
        'total': 189,
        'kinds': {'sql': 26, 'direct': 24, 'manifest': 26, 'expected': 50, 'mapping': 63},
    }
    assert evidence['materialisation']['skipReasons'] == {
        'blank-node term maps are not lifted': 1,
        'database has non-character columns': 43,
        'graph maps are not lifted': 1,
        'sqlQuery is not lifted': 2,
    }
    assert len(evidence['materialisation']['cases']) == 50
    assert len(evidence['documents']) == 63
    assert len(evidence['knownLimits']) == 6
    assert len(evidence['invariants']) == 10
