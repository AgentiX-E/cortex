"""The SKOS/SHACL read-back suite and the helpers that compute it.

`tools/skos-shacl-suite.py` decodes the Skosmos SKOS fixtures and the two W3C SHACL
suites with the built `cortex-io` registry and checks the chunk contract plus the
projection labels against independent oracles (`rdflib` for SKOS and rdflib
cross-checks over the Turtle decoder for SHACL). The helper tests run everywhere; the
live reading is skipped by name when the built package is unavailable, while the
committed reading in `cortex-docs/evidence/skos-shacl.json` is always asserted.
"""

from __future__ import annotations

import copy
import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'skos-shacl-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'skos-shacl.json'


def _load():
    spec = importlib.util.spec_from_file_location('tool_skos_shacl_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def test_check_chunks_accepts_well_formed_spans_and_reports_violations() -> None:
    module = _load()
    text = 'abcdef'
    good = [
        {'id': 'a', 'kind': 'block', 'span': {'start': 0, 'end': 3}, 'text': 'abc'},
        {'id': 'b', 'kind': 'symbol', 'span': {'start': 3, 'end': 6}, 'text': 'def'},
    ]
    assert module.check_chunks(text, good) == []

    duplicate = [good[0], {**good[1], 'id': 'a'}]
    assert module.check_chunks(text, duplicate) == ['duplicate chunk id a']

    unknown = [{**good[0], 'kind': 'note'}]
    assert module.check_chunks(text, unknown) == ['a: unknown kind note']

    outside = [{**good[0], 'span': {'start': 2, 'end': 9}, 'text': 'cdefg'}]
    assert module.check_chunks(text, outside) == ['a: span [2, 9) outside 0..6']

    backwards = [{**good[0], 'span': {'start': 4, 'end': 3}, 'text': ''}]
    assert module.check_chunks(text, backwards) == ['a: span [4, 3) outside 0..6']

    mismatch = [{**good[0], 'text': 'xyz'}]
    assert module.check_chunks(text, mismatch) == ['a: text is not the code-point slice']


def test_winner_of_and_detection_of_pick_highest_confidence_then_registration() -> None:
    module = _load()
    order = ['first', 'second', 'third']
    tied = [
        {'id': 'second', 'confidence': 0.96, 'formatId': 'skos'},
        {'id': 'first', 'confidence': 0.96, 'formatId': 'shacl'},
    ]
    assert module.winner_of(tied, order) == {
        'winner': 'shacl',
        'confidence': 0.96,
        'runnersUp': [{'formatId': 'skos', 'confidence': 0.96}],
    }
    higher = [
        {'id': 'first', 'confidence': 0.95, 'formatId': 'turtle'},
        {'id': 'third', 'confidence': 0.96, 'formatId': 'skos'},
    ]
    assert module.winner_of(higher, order) == {
        'winner': 'skos',
        'confidence': 0.96,
        'runnersUp': [{'formatId': 'turtle', 'confidence': 0.95}],
    }
    assert module.winner_of([], order) == {'winner': None, 'confidence': 0.0, 'runnersUp': []}

    decoded = {
        'detectorOrder': ['skos-detector', 'turtle-detector', 'shacl-detector'],
        'probeFileName': [
            {'id': 'turtle-detector', 'formatId': 'turtle', 'confidence': 0.95},
            {'id': 'shacl-detector', 'formatId': 'shacl', 'confidence': 0.96},
            {'id': 'skos-detector', 'formatId': 'skos', 'confidence': 0.96},
        ],
    }
    assert module.detection_of(decoded) == {
        'winner': 'skos',
        'confidence': 0.96,
        'runnersUp': [
            {'formatId': 'shacl', 'confidence': 0.96},
            {'formatId': 'turtle', 'confidence': 0.95},
        ],
    }


def test_js_sort_orders_by_utf16_code_units_and_deduplicates() -> None:
    module = _load()
    assert module.js_sort(['b', 'A', 'a', 'A']) == ['A', 'a', 'b']
    assert module.js_sort([]) == []
    # U+FFFD (UTF-16 FFFD) sorts after U+1F600 (UTF-16 D83D DE00), the reverse of code-point order.
    assert module.js_sort(['\ufffd', '\U0001f600']) == ['\U0001f600', '\ufffd']
    assert module.qualified('chat', 'en') == 'chat@en'
    assert module.qualified('chat', None) == 'chat'


def test_skos_entailments_maps_inverse_and_symmetric_edges() -> None:
    module = _load()
    skos = module.SKOS_NS
    triples = [
        ('s', skos + 'broader', 't'),
        ('s', skos + 'related', 'u'),
        ('s', skos + 'exactMatch', 'v'),
        ('s', skos + 'closeMatch', 'w'),
        ('s', skos + 'broadMatch', 'x'),
        ('s', skos + 'narrowMatch', 'y'),
        ('s', skos + 'relatedMatch', 'z'),
        ('s', skos + 'hasTopConcept', 'c'),
        ('s', skos + 'topConceptOf', 't2'),
        ('s', skos + 'member', 'm'),
        ('s', 'http://example.org/unrelated', 'ignored'),
    ]
    edges = module.skos_entailments(triples)

    def normalized(local: str) -> dict[str, set[str]]:
        return {key: set(value) for key, value in edges[local].items()}

    assert normalized('narrower') == {'t': {'s'}}
    assert normalized('broader') == {}
    assert normalized('related') == {'u': {'s'}}
    assert normalized('exactMatch') == {'v': {'s'}}
    assert normalized('closeMatch') == {'w': {'s'}}
    assert normalized('narrowMatch') == {'x': {'s'}}
    assert normalized('broadMatch') == {'y': {'s'}}
    assert normalized('relatedMatch') == {'z': {'s'}}
    assert normalized('topConceptOf') == {'c': {'s'}}
    assert normalized('hasTopConcept') == {'t2': {'s'}}
    assert normalized('memberOf') == {'m': {'s'}}
    assert 'http://example.org/unrelated' not in edges


def test_skos_projection_builds_schemes_collections_concepts_and_entailments() -> None:
    module = _load()
    skos = module.SKOS_NS
    skosxl = module.SKOSXL_NS
    rdf_type = module.RDF_TYPE
    rdf_first = module.RDF_FIRST
    rdf_rest = module.RDF_REST
    rdf_nil = module.RDF_NIL
    scheme, c1, c2, l1, coll, list1, list2 = 'ex:scheme', 'ex:c1', 'ex:c2', 'ex:l1', 'ex:coll', 'ex:list1', 'ex:list2'
    literals: dict[tuple[str, str, str], tuple[str, str | None]] = {}
    triples: list[tuple[str, str, str]] = []

    def add(subject: str, predicate: str, obj: str) -> None:
        triples.append((subject, predicate, obj))

    def literal(subject: str, predicate: str, text: str, language: str | None = None) -> None:
        suffix = f'@{language}' if language else ''
        triple = (subject, predicate, f'{text}{suffix}')
        triples.append(triple)
        literals[triple] = (text, language)

    add(scheme, rdf_type, skos + 'ConceptScheme')
    literal(scheme, skos + 'prefLabel', 'Scheme', 'en')
    literal(scheme, module.DCT_TITLE, 'Scheme Title')
    add(scheme, skos + 'hasTopConcept', c1)

    add(c1, rdf_type, skos + 'Concept')
    literal(c1, skos + 'prefLabel', 'One', 'en')
    literal(c1, skos + 'altLabel', 'Uno', 'es')
    add(c1, skos + 'inScheme', scheme)
    add(c1, skos + 'broader', c2)
    deprecated = (c1, module.OWL_DEPRECATED, 'true^^http://www.w3.org/2001/XMLSchema#boolean')
    triples.append(deprecated)
    literals[deprecated] = ('true', None)

    literal(c2, skos + 'prefLabel', 'Two', 'fi')
    add(c2, skos + 'topConceptOf', scheme)
    add(c2, skos + 'narrower', c1)
    add(c2, skosxl + 'prefLabel', l1)
    add(l1, rdf_type, skosxl + 'Label')
    literal(l1, skosxl + 'literalForm', 'Two XL', 'en')

    add(coll, rdf_type, skos + 'Collection')
    literal(coll, skos + 'prefLabel', 'Coll', 'en')
    add(coll, skos + 'memberList', list1)
    add(list1, rdf_first, c1)
    add(list1, rdf_rest, list2)
    add(list2, rdf_first, c2)
    add(list2, rdf_rest, rdf_nil)

    projection = module.skos_projection(triples, literals)
    assert projection['schemes'] == {
        scheme: {
            'skosElement': 'scheme',
            'schemeIri': scheme,
            'title': 'Scheme Title, Scheme@en',
            'topConcept': 'ex:c1, ex:c2',
            'conceptCount': '2',
        }
    }
    assert projection['collections'] == {
        coll: {
            'skosElement': 'collection',
            'collectionIri': coll,
            'prefLabel': 'Coll@en',
            'member': 'ex:c1, ex:c2',
            'ordered': 'true',
        }
    }
    assert projection['concepts'] == {
        c1: {
            'skosElement': 'concept',
            'conceptIri': c1,
            'prefLabel': 'One@en',
            'altLabel': 'Uno@es',
            'broader': 'ex:c2',
            'topConceptOf': 'ex:scheme',
            'inScheme': 'ex:scheme',
            'memberOf': 'ex:coll',
            'deprecated': 'true',
        },
        c2: {
            'skosElement': 'concept',
            'conceptIri': c2,
            'prefLabel': 'Two XL@en, Two@fi',
            'narrower': 'ex:c1',
            'topConceptOf': 'ex:scheme',
            'inScheme': 'ex:scheme',
            'memberOf': 'ex:coll',
        },
    }
    assert projection['collectionMembers'] == {coll: ['ex:c1', 'ex:c2']}


def test_skos_projection_member_statement_and_ordered_collection_type() -> None:
    module = _load()
    skos = module.SKOS_NS
    scheme, c1, coll, ordered = 'ex:scheme', 'ex:c1', 'ex:coll', 'ex:ordered'
    triples = [
        (scheme, module.RDF_TYPE, skos + 'ConceptScheme'),
        (c1, module.RDF_TYPE, skos + 'Concept'),
        (c1, skos + 'inScheme', scheme),
        (coll, skos + 'member', c1),
        (ordered, module.RDF_TYPE, skos + 'OrderedCollection'),
        (ordered, skos + 'member', c1),
    ]
    projection = module.skos_projection(triples, {})
    assert projection['collections'] == {
        coll: {
            'skosElement': 'collection',
            'collectionIri': coll,
            'member': 'ex:c1',
        },
        ordered: {
            'skosElement': 'collection',
            'collectionIri': ordered,
            'member': 'ex:c1',
            'ordered': 'true',
        },
    }
    assert projection['concepts'][c1]['memberOf'] == 'ex:coll, ex:ordered'
    assert projection['schemes'][scheme]['conceptCount'] == '1'


def test_rdf_list_items_and_rdflib_list_cycles_stop() -> None:
    module = _load()
    first = module.RDF_FIRST
    rest = module.RDF_REST
    nil = module.RDF_NIL
    by_subject: dict[str, list[tuple[str, str, str]]] = {
        'head': [('head', first, 'a'), ('head', rest, 'node2')],
        'node2': [('node2', first, 'b'), ('node2', rest, nil)],
    }
    cells = module.rdf_list_items(by_subject, 'head')
    assert [cell[2] for cell in cells or []] == ['a', 'b']
    assert module.rdf_list_items(by_subject, 'missing') is None

    # A head without rdf:first is not a list; a cycle terminates after its first cell.
    assert module.rdf_list_items({'x': [('x', rest, nil)]}, 'x') is None
    cycle: dict[str, list[tuple[str, str, str]]] = {
        'h': [('h', first, 'v'), ('h', rest, 'h')],
    }
    assert [cell[2] for cell in module.rdf_list_items(cycle, 'h') or []] == ['v']


def test_turtle_rows_format_literals_lists_and_plain_objects() -> None:
    module = _load()
    sh = module.SH_NS
    rows = [
        ('ex:s', sh + 'targetNode', 'ex:a', 'iri', None, 0, 1),
        ('ex:s', sh + 'name', 'label', 'literal', 'en', 2, 3),
        ('ex:s', sh + 'in', '_:list', 'blank', None, 4, 5),
        ('_:list', module.RDF_FIRST, 'ex:a', 'iri', None, 5, 6),
        ('_:list', module.RDF_REST, '_:tail', 'blank', None, 6, 7),
        ('_:tail', module.RDF_FIRST, 'two', 'literal', None, 7, 8),
        ('_:tail', module.RDF_REST, module.RDF_NIL, 'iri', None, 8, 9),
        ('ex:s', sh + 'node', '_:anon', 'blank', None, 9, 10),
    ]
    index: dict[str, list[tuple[str, str, str, str, str | None, int, int]]] = {}
    for row in rows:
        index.setdefault(row[0], []).append(row)
    assert module.format_turtle_object(index, rows[0]) == 'ex:a'
    assert module.format_turtle_object(index, rows[1]) == 'label@en'
    assert module.format_turtle_object(index, rows[2]) == '( ex:a two )'
    assert module.format_turtle_object(index, rows[7]) == '_:anon'
    assert [cell[2] for cell in module.list_cells(index, '_:list') or []] == ['ex:a', 'two']
    assert module.list_cells(index, '_:anon') is None


def test_shacl_projection_reads_kinds_params_lists_and_skips_non_shapes() -> None:
    module = _load()
    sh = module.SH_NS
    rdf_type = module.RDF_TYPE

    def row(subject: str, predicate: str, obj: str, kind: str = 'iri', language: str | None = None, start: int = 0):
        return (subject, predicate, obj, kind, language, start, start + 1)

    rows = [
        # ex:node: typed NodeShape with two targets, a list `sh:in`, and a description.
        row('ex:node', rdf_type, sh + 'NodeShape', start=20),
        row('ex:node', sh + 'targetNode', 'ex:a', start=21),
        row('ex:node', sh + 'targetNode', 'ex:b', start=22),
        row('ex:node', sh + 'in', '_:list', 'blank', start=23),
        row('_:list', module.RDF_FIRST, 'ex:a', start=24),
        row('_:list', module.RDF_REST, module.RDF_NIL, start=25),
        row('ex:node', sh + 'description', 'desc', 'literal', 'en', start=26),
        # ex:property: untyped, carries sh:path → property shape.
        row('ex:property', sh + 'path', 'ex:p', start=30),
        row('ex:property', sh + 'class', 'ex:C', start=31),
        # ex:typed-property: typed PropertyShape.
        row('ex:typed-property', rdf_type, sh + 'PropertyShape', start=40),
        row('ex:typed-property', sh + 'path', 'ex:q', start=41),
        # ex:both: typed NodeShape and carries a path.
        row('ex:both', rdf_type, sh + 'NodeShape', start=50),
        row('ex:both', sh + 'path', 'ex:r', start=51),
        # ex:report: only validation-report predicates → not a shape.
        row('ex:report', rdf_type, sh + 'ValidationReport', start=5),
        row('ex:report', sh + 'conforms', 'false', 'literal', None, start=6),
        # ex:data: SHACL 1.2 sh:shape annotation on a data resource → not a shape.
        row('ex:data', rdf_type, 'http://www.w3.org/2000/01/rdf-schema#Resource', start=1),
        row('ex:data', sh + 'shape', 'ex:node', start=2),
    ]
    projection = module.shacl_projection(rows)
    assert [shape_id for shape_id, _labels in projection] == [
        'ex:node',
        'ex:property',
        'ex:typed-property',
        'ex:both',
    ]
    labels = dict(projection)
    assert labels['ex:node'] == {
        'shaclElement': 'shape',
        'shapeId': 'ex:node',
        'shapeKind': 'node',
        'description': 'desc@en',
        'in': '( ex:a )',
        'targetNode': 'ex:a, ex:b',
    }
    assert labels['ex:property'] == {
        'shaclElement': 'shape',
        'shapeId': 'ex:property',
        'shapeKind': 'property',
        'class': 'ex:C',
        'path': 'ex:p',
    }
    assert labels['ex:typed-property']['shapeKind'] == 'property'
    assert labels['ex:typed-property']['path'] == 'ex:q'
    assert labels['ex:both']['shapeKind'] == 'both'
    assert labels['ex:both']['path'] == 'ex:r'


def test_rdflib_graph_of_keeps_same_lexical_literals_with_different_languages(
    tmp_path: Path,
) -> None:
    module = _load()
    path = tmp_path / 'labels.ttl'
    path.write_text(
        '@prefix ex: <http://example.org/> .\n'
        '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .\n'
        'ex:c skos:altLabel "Aarhus"@en, "Aarhus"@sv, "Aarhus" .\n',
        encoding='utf-8',
    )
    _graph, triples, literals = module.rdflib_graph_of(path)
    assert len(triples) == 3
    values = {literals[triple] for triple in triples}
    assert values == {('Aarhus', None), ('Aarhus', 'en'), ('Aarhus', 'sv')}


def test_render_prints_one_line_per_corpus_and_totals() -> None:
    module = _load()
    reading = {
        'skos': {
            'fixtures': [
                {
                    'key': 'sample.ttl',
                    'chunks': 4,
                    'concepts': 3,
                    'schemes': 1,
                    'collections': 0,
                    'statements': 10,
                    'rdflibStatements': 10,
                    'matched': 4,
                    'expected': 4,
                    'detection': {'winner': 'skos', 'confidence': 0.96},
                }
            ],
            'totals': {
                'fixtures': 1,
                'concepts': 3,
                'schemes': 1,
                'collections': 0,
                'chunks': 4,
                'readback': True,
                'statementMatch': True,
                'detected': 1,
            },
        },
        'shacl': {
            'core': {
                'files': 2,
                'parsed': 2,
                'unparsed': 0,
                'withShapes': 1,
                'empty': 1,
                'chunks': 2,
                'shapesMatched': 2,
                'violations': 0,
                'statementMatch': 2,
                'detectedShapes': 1,
                'missedShapes': [],
                'emptyAfterDetection': 0,
                'rdflib': {'shapes': 1, 'shapesCompared': 1, 'valuesCompared': 2, 'mismatches': 0},
            },
            'core12': {
                'files': 2,
                'parsed': 1,
                'unparsed': 1,
                'withShapes': 1,
                'empty': 0,
                'chunks': 2,
                'shapesMatched': 2,
                'violations': 0,
                'statementMatch': 1,
                'detectedShapes': 1,
                'missedShapes': [],
                'emptyAfterDetection': 0,
                'rdflib': {'shapes': 1, 'shapesCompared': 1, 'valuesCompared': 2, 'mismatches': 0},
            },
        },
    }
    text = module.render(reading)
    assert text.startswith('SKOS fixtures')
    assert 'sample.ttl: chunks 4, concepts 3, schemes 1, collections 0, statements 10/10, matched 4/4, detected skos 0.96' in text
    assert 'totals: fixtures 1, concepts 3, schemes 1, collections 0, chunks 4, readback True, statements True, detected 1' in text
    assert 'SHACL core suite' in text and 'SHACL core12 suite' in text
    assert 'shapes matched 2/2, violations 0, statement match 2, detected 1, missed 0, empty after detection 0' in text
    assert 'rdflib named shapes 1, compared 1, values compared 2, mismatches 0' in text


def _passing_reading() -> dict:
    return {
        'skos': {
            'totals': {
                'readback': True,
                'statementMatch': True,
                'detected': 8,
                'fixtures': 8,
            }
        },
        'shacl': {
            'core': {
                'readback': True,
                'unparsed': 0,
                'statementMismatch': 0,
                'missedShapes': [],
                'emptyAfterDetection': 0,
                'rdflib': {'matched': True},
            },
            'core12': {
                'readback': True,
                'statementMismatch': 0,
                'missedShapes': [],
                'emptyAfterDetection': 0,
                'rdflib': {'matched': True},
            },
        },
    }


def test_passed_requires_every_corpus_claim() -> None:
    module = _load()
    assert module.passed(_passing_reading()) is True

    mutations = [
        ('skos', ('totals', 'readback'), False),
        ('skos', ('totals', 'statementMatch'), False),
        ('skos', ('totals', 'detected'), 7),
        ('core', 'readback', False),
        ('core', 'unparsed', 1),
        ('core', 'statementMismatch', 1),
        ('core', 'missedShapes', ['x.ttl']),
        ('core', 'emptyAfterDetection', 1),
        ('core12', 'readback', False),
        ('core12', 'statementMismatch', 1),
        ('core12', 'missedShapes', ['x.ttl']),
        ('core12', 'emptyAfterDetection', 1),
    ]
    for section, key, value in mutations:
        reading = copy.deepcopy(_passing_reading())
        if section == 'skos':
            table, field = key
            reading['skos'][table][field] = value
        else:
            reading['shacl'][section][key] = value
        assert module.passed(reading) is False, (section, key, value)
    for section in ('core', 'core12'):
        reading = copy.deepcopy(_passing_reading())
        reading['shacl'][section]['rdflib']['matched'] = False
        assert module.passed(reading) is False
    # core12 may keep RDF 1.2 files unparsed: that alone does not fail the suite.
    reading = copy.deepcopy(_passing_reading())
    reading['shacl']['core12']['unparsed'] = 10
    assert module.passed(reading) is True


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_decodes_every_skos_fixture(reading: dict) -> None:
    assert reading['generatedBy'] == 'tools/skos-shacl-suite.py'
    assert reading['skos']['totals'] == {
        'fixtures': 8,
        'schemes': 10,
        'collections': 5,
        'concepts': 336,
        'chunks': 351,
        'violations': 0,
        'readback': True,
        'statementMatch': True,
        'detected': 8,
    }
    fixtures = {fixture['key']: fixture for fixture in reading['skos']['fixtures']}
    assert set(fixtures) == {
        'groups.ttl',
        'mapping.ttl',
        'multiple-schemes.ttl',
        'nolang.ttl',
        'test-hierarchy.ttl',
        'test.ttl',
        'xl.ttl',
        'yso.ttl',
    }
    for fixture in fixtures.values():
        assert fixture['readback'] is True
        assert fixture['statementMatch'] is True
        assert fixture['violations'] == []
        assert fixture['mismatches'] == []
        assert fixture['refusals'] == 0
        assert fixture['matched'] == fixture['expected']
        assert fixture['detection']['winner'] == 'skos'
        assert fixture['detection']['confidence'] == 0.96
        assert fixture['detection']['runnersUp'] == [{'formatId': 'turtle', 'confidence': 0.95}]
    yso = fixtures['yso.ttl']
    assert yso['chunks'] == 284
    assert yso['concepts'] == 280
    assert yso['schemes'] == 3
    assert yso['collections'] == 1
    assert yso['statements'] == 14087
    assert yso['rdflibStatements'] == 14087
    assert fixtures['xl.ttl']['chunks'] == 2
    assert fixtures['groups.ttl']['collections'] == 4


def test_live_reading_decodes_both_shacl_suites(reading: dict) -> None:
    core = reading['shacl']['core']
    assert {
        key: value
        for key, value in core.items()
        if key.endswith('Files') or key in {'mismatches', 'statementMismatches'}
    } == {
        'unparsedFiles': [],
        'statementMismatches': [],
        'emptyDetectionFiles': [],
        'mismatches': [],
    }
    assert core['files'] == 121
    assert core['parsed'] == 121
    assert core['unparsed'] == 0
    assert core['withShapes'] == 99
    assert core['empty'] == 22
    assert core['chunks'] == 355
    assert core['shapesMatched'] == 355
    assert core['violations'] == 0
    assert core['readback'] is True
    assert core['statementMatch'] == 121
    assert core['statementMismatch'] == 0
    assert core['detectedShapes'] == 99
    assert core['missedShapes'] == []
    assert core['emptyAfterDetection'] == 0
    assert core['emptyDetectionFiles'] == []
    assert core['rdflib'] == {
        'shapes': 176,
        'shapesCompared': 176,
        'valuesCompared': 328,
        'mismatches': 0,
        'skipped': 0,
        'mismatchList': [],
        'matched': True,
    }

    core12 = reading['shacl']['core12']
    assert core12['files'] == 197
    assert core12['parsed'] == 197
    assert core12['unparsed'] == 0
    assert core12['unparsedFiles'] == []
    assert core12['withShapes'] == 174
    assert core12['empty'] == 23
    assert core12['chunks'] == 552
    assert core12['shapesMatched'] == 552
    assert core12['violations'] == 0
    assert core12['readback'] is True
    assert core12['statementMatch'] == 197
    assert core12['statementMismatch'] == 0
    assert core12['detectedShapes'] == 174
    assert core12['missedShapes'] == []
    assert core12['emptyAfterDetection'] == 0
    assert core12['emptyDetectionFiles'] == []
    assert core12['rdflib'] == {
        'shapes': 301,
        'shapesCompared': 301,
        'valuesCompared': 553,
        'mismatches': 0,
        'skipped': 10,
        'mismatchList': [],
        'matched': True,
    }


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['generatedBy'] == 'tools/skos-shacl-suite.py'
    assert evidence['skos']['totals'] == {
        'fixtures': 8,
        'schemes': 10,
        'collections': 5,
        'concepts': 336,
        'chunks': 351,
        'violations': 0,
        'readback': True,
        'statementMatch': True,
        'detected': 8,
    }
    fixtures = {fixture['key']: fixture for fixture in evidence['skos']['fixtures']}
    assert fixtures['yso.ttl']['chunks'] == 284
    assert fixtures['yso.ttl']['concepts'] == 280
    assert fixtures['yso.ttl']['bytes'] == 355567
    assert fixtures['yso.ttl']['sha256'] == (
        'a248095a20692350896490b64757067d6775d95fea896563ad545f225b146aa2'
    )
    assert fixtures['yso.ttl']['matched'] == 284
    assert evidence['shacl']['core']['chunks'] == 355
    assert evidence['shacl']['core']['readback'] is True
    assert evidence['shacl']['core']['rdflib'] == {
        'shapes': 176,
        'shapesCompared': 176,
        'valuesCompared': 328,
        'mismatches': 0,
        'skipped': 0,
        'mismatchList': [],
        'matched': True,
    }
    assert evidence['shacl']['core12']['chunks'] == 552
    assert evidence['shacl']['core12']['parsed'] == 197
    assert evidence['shacl']['core12']['unparsed'] == 0
    assert evidence['shacl']['core12']['rdflib']['matched'] is True
    # rdflib 7.6 cannot read the 10 SHACL 1.2 files that use RDF 1.2 triple terms; cortex-io now
    # parses them, so those files are skipped by the oracle and the remaining 301 shapes still
    # compare with 0 mismatches.
    assert evidence['shacl']['core12']['rdflib']['skipped'] == 10
