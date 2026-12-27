"""The W3C SPARQL results reading for the four result input decoders.

`tools/w3c-sparql-results-suite.py` feeds every result document under `w3c/rdf-tests`' `sparql/` tree
(527 `.srx`, `.srj`, `.csv` and `.tsv` files) to `cortex-io`'s four SPARQL result decoders and compares
the decoded table against an independent Python reading of the same document, with `rdflib` 7.6 as a
third-party oracle for every file it can parse. The helper tests (canonical tokens, the three expected
readers, chunk-table decoding, comparison, rdflib normalisation) need no suite and run everywhere; the
live reading skips by name when the suite is not reachable, while the committed reading in
`cortex-docs/evidence/w3c-sparql-results-suite.json` is always asserted.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'w3c-sparql-results-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'w3c-sparql-results-suite.json'

XSD = 'http://www.w3.org/2001/XMLSchema#'


def _load():
    spec = importlib.util.spec_from_file_location('tool_w3c_sparql_results_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


@pytest.fixture(scope='module')
def reading():
    module = _load()
    root = module.locate_suite()
    if root is None:
        pytest.skip('w3c/rdf-tests is not available: set W3C_RDF_TESTS or allow the download')
    return module.reading(root)


def test_canonical_token_spells_every_term_kind() -> None:
    module = _load()
    assert module.canonical_token(('uri', 'http://x/s')) == '<http://x/s>'
    assert module.canonical_token(('bnode', 'b1')) == '_:b1'
    assert module.canonical_token(('literal', 'plain', None, None, None)) == '"plain"'
    assert (
        module.canonical_token(('literal', 'a\t"b"\\c\n', None, None, None))
        == '"a\\t\\"b\\"\\\\c\\n"'
    )
    assert (
        module.canonical_token(('literal', 'hi', None, 'en', None)) == '"hi"@en'
    )
    assert (
        module.canonical_token(('literal', 'hi', None, 'ar', 'rtl')) == '"hi"@ar--rtl'
    )
    assert (
        module.canonical_token(('literal', '7', XSD + 'integer', None, None))
        == f'"7"^^<{XSD}integer>'
    )
    nested = (
        'triple',
        ('uri', 'http://x/s'),
        ('uri', 'http://x/p'),
        ('triple', ('uri', 'http://x/a'), ('bnode', 'p'), ('literal', 'o', None, None, None)),
    )
    assert module.canonical_token(nested) == (
        '<<( <http://x/s> <http://x/p> <<( <http://x/a> _:p "o" )>> )>>'
    )


def test_cell_token_maps_a_triple_term_to_its_canonical_text() -> None:
    module = _load()
    assert module.cell_token(None) is None
    assert module.cell_token(('uri', 'http://x/s')) == ('uri', 'http://x/s', None, None, None)
    assert module.cell_token(('bnode', 'b1')) == ('bnode', '_:b1', None, None, None)
    assert module.cell_token(('literal', 'hi', None, 'en', 'ltr')) == (
        'literal',
        'hi',
        None,
        'en',
        'ltr',
    )
    triple = ('triple', ('uri', 'http://x/s'), ('uri', 'http://x/p'), ('literal', 'o', None, None, None))
    assert module.cell_token(triple) == (
        'triple',
        '<<( <http://x/s> <http://x/p> "o" )>>',
        None,
        None,
        None,
    )
    with pytest.raises(ValueError):
        module.cell_token(('quad',))


def test_expected_srx_reads_select_and_ask_documents() -> None:
    module = _load()
    select = """<?xml version="1.0"?>
<sparql xmlns="http://www.w3.org/2005/sparql-results#">
  <head><variable name="s"/><variable name="v"/><variable name="t"/></head>
  <results>
    <result>
      <binding name="s"><uri>http://x/s</uri></binding>
      <binding name="v"><literal xml:lang="en">hi</literal></binding>
      <binding name="t"><triple>
        <subject><uri>http://x/a</uri></subject>
        <predicate><uri>http://x/p</uri></predicate>
        <object><literal datatype="http://www.w3.org/2001/XMLSchema#integer">7</literal></object>
      </triple></binding>
    </result>
    <result><binding name="v"><literal>x</literal></binding></result>
  </results>
</sparql>
"""
    table = module.expected_srx(select)
    assert table['kind'] == 'select'
    assert table['vars'] == ['s', 'v', 't']
    assert table['rows'] == [
        [
            ('uri', 'http://x/s', None, None, None),
            ('literal', 'hi', None, 'en', None),
            (
                'triple',
                f'<<( <http://x/a> <http://x/p> "7"^^<{XSD}integer> )>>',
                None,
                None,
                None,
            ),
        ],
        [None, ('literal', 'x', None, None, None), None],
    ]
    ask = """<sparql xmlns="http://www.w3.org/2005/sparql-results#">
      <head/><boolean>false</boolean></sparql>"""
    assert module.expected_srx(ask) == {
        'kind': 'ask',
        'vars': [],
        'rows': None,
        'boolean': False,
    }


def test_expected_srj_reads_bindings_booleans_and_triple_terms() -> None:
    module = _load()
    select = {
        'head': {'vars': ['s', 'v', 't']},
        'results': {
            'bindings': [
                {
                    's': {'type': 'bnode', 'value': 'b0'},
                    'v': {
                        'type': 'literal',
                        'value': 'bonjour',
                        'xml:lang': 'fr',
                        'its:dir': 'ltr',
                    },
                    't': {
                        'type': 'triple',
                        'value': {
                            'subject': {'type': 'uri', 'value': 'http://x/s'},
                            'predicate': {'type': 'uri', 'value': 'http://x/p'},
                            'object': {'type': 'literal', 'value': 'o'},
                        },
                    },
                },
                {'v': {'type': 'literal', 'value': '5', 'datatype': XSD + 'integer'}},
            ]
        },
    }
    table = module.expected_srj(json.dumps(select))
    assert table['vars'] == ['s', 'v', 't']
    assert table['rows'] == [
        [
            ('bnode', '_:b0', None, None, None),
            ('literal', 'bonjour', None, 'fr', 'ltr'),
            ('triple', '<<( <http://x/s> <http://x/p> "o" )>>', None, None, None),
        ],
        [None, ('literal', '5', XSD + 'integer', None, None), None],
    ]
    ask = {'head': {}, 'boolean': True}
    assert module.expected_srj(json.dumps(ask)) == {
        'kind': 'ask',
        'vars': [],
        'rows': None,
        'boolean': True,
    }
    with pytest.raises(ValueError):
        module.expected_srj(
            json.dumps({'head': {'vars': ['x']}, 'results': {'bindings': [{'x': {'type': 'tripleX'}}]}})
        )


def test_parse_tsv_term_reads_typed_plain_and_escaped_terms() -> None:
    module = _load()
    assert module.parse_tsv_term('<http://x/a>') == ('uri', 'http://x/a')
    assert module.parse_tsv_term(r'<http://x/\u0041>') == ('uri', 'http://x/A')
    assert module.parse_tsv_term(r'<http://x/\U0001F600>') == ('uri', 'http://x/😀')
    assert module.parse_tsv_term('_:b1') == ('bnode', 'b1')
    assert module.parse_tsv_term('"hi"@en') == ('literal', 'hi', None, 'en', None)
    assert module.parse_tsv_term('"hi"@ar--rtl') == ('literal', 'hi', None, 'ar', 'rtl')
    assert module.parse_tsv_term(r'"a\tb\n\u0041"') == ('literal', 'a\tb\nA', None, None, None)
    assert module.parse_tsv_term(f'"7"^^<{XSD}integer>') == (
        'literal',
        '7',
        XSD + 'integer',
        None,
        None,
    )
    assert module.parse_tsv_term('true') == ('literal', 'true', XSD + 'boolean', None, None)
    assert module.parse_tsv_term('-3') == ('literal', '-3', XSD + 'integer', None, None)
    assert module.parse_tsv_term('3.50') == ('literal', '3.50', XSD + 'decimal', None, None)
    assert module.parse_tsv_term('1.0e6') == ('literal', '1.0e6', XSD + 'double', None, None)
    for bad in ('<http://x/a', '<http://x/ >', '<http://x/a>extra', '_:', '_:a.', '"open', '"x"@', r'"\q"', 'abc', '"x"^^http://x'):
        with pytest.raises(ValueError):
            module.parse_tsv_term(bad)


def test_expected_tsv_and_csv_read_headers_and_empty_cells(tmp_path: Path) -> None:
    module = _load()
    tsv = '?s\t?v\n<http://x/s>\t"hi"@en\n\t42\n'
    assert module.expected_tsv(tsv) == {
        'kind': 'select',
        'vars': ['s', 'v'],
        'rows': [
            [('uri', 'http://x/s', None, None, None), ('literal', 'hi', None, 'en', None)],
            [None, ('literal', '42', XSD + 'integer', None, None)],
        ],
    }
    csv_text = 's,v\nhttp://x/s,\n,7\n'
    assert module.expected_csv(csv_text) == {
        'kind': 'select',
        'vars': ['s', 'v'],
        'rows': [['http://x/s', ''], ['', '7']],
    }
    unknown = tmp_path / 'x.nq'
    unknown.write_text('', encoding='utf-8')
    with pytest.raises(ValueError):
        module.expected_table(unknown)


def test_decoded_table_reads_the_chunk_shape() -> None:
    module = _load()
    chunks = [
        {'kind': 'block', 'labels': {'role': 'header', 'variables': '["s","v"]'}, 'cells': {}},
        {
            'kind': 'row',
            'labels': {
                'role': 'row',
                's.kind': 'uri',
                'v.kind': 'literal',
                'v.datatype': XSD + 'integer',
                'v.language': '',
                'v.direction': '',
                's': 's',
                'v': 'v',
            },
            'cells': {'s': 'http://x/s', 'v': '7'},
        },
        {'kind': 'row', 'labels': {'role': 'row'}, 'cells': {'s': '', 'v': ''}},
    ]
    assert module.decoded_table(chunks) == {
        'kind': 'select',
        'vars': ['s', 'v'],
        'rows': [
            [('uri', 'http://x/s', None, None, None), ('literal', '7', XSD + 'integer', '', '')],
            [None, None],
        ],
    }
    ask = [
        {'kind': 'block', 'labels': {'role': 'header', 'variables': '[]'}, 'cells': {}},
        {
            'kind': 'row',
            'labels': {'role': 'row', 'boolean.kind': 'boolean'},
            'cells': {'boolean': 'true'},
        },
    ]
    assert module.decoded_table(ask) == {
        'kind': 'ask',
        'vars': [],
        'rows': None,
        'boolean': True,
    }
    with pytest.raises(ValueError):
        module.decoded_table([chunks[0], ask[1], ask[1]])
    with pytest.raises(ValueError):
        module.decoded_table([chunks[0], {'kind': 'row', 'labels': {}, 'cells': {'s': 'loose'}}])
    with pytest.raises(ValueError):
        module.decoded_table([chunks[0], {'kind': 'row', 'labels': {'s.kind': 'quad'}, 'cells': {}}])
    csv_chunks = [
        {'kind': 'block', 'labels': {'role': 'header', 'variables': '["s","v"]'}, 'cells': {}},
        {'kind': 'row', 'labels': {'role': 'row'}, 'cells': {'s': 'http://x/s', 'v': ''}},
    ]
    assert module.decoded_csv(csv_chunks) == {'kind': 'select', 'vars': ['s', 'v'], 'rows': [['http://x/s', '']]}


def test_compare_tables_reports_the_first_mismatch() -> None:
    module = _load()
    left = {'kind': 'select', 'vars': ['s'], 'rows': [[('uri', 'http://x/s', None, None, None)]]}
    right = {'kind': 'select', 'vars': ['s'], 'rows': [[('uri', 'http://x/t', None, None, None)]]}
    assert module.compare_tables(left, left) is None
    assert module.compare_tables(left, {'kind': 'ask', 'vars': [], 'rows': None, 'boolean': True}).startswith(
        'kind '
    )
    assert module.compare_tables(left, {'kind': 'select', 'vars': ['t'], 'rows': left['rows']}).startswith(
        'vars '
    )
    assert module.compare_tables(left, {'kind': 'select', 'vars': ['s'], 'rows': []}).startswith(
        'row count '
    )
    mismatch = module.compare_tables(left, right)
    assert mismatch is not None and mismatch.startswith('row 1:')
    ask = {'kind': 'ask', 'vars': [], 'rows': None, 'boolean': True}
    assert module.compare_tables(ask, dict(ask, boolean=False)).startswith('boolean ')
    assert module.compare_tables(ask, ask) is None


def test_normalise_literal_aligns_rdflib_spellings() -> None:
    module = _load()
    normalise = module._normalise_literal
    assert normalise(None) is None
    assert normalise(('uri', 'http://x/s', None, None, None)) == ('uri', 'http://x/s', None, None, None)
    assert normalise(('literal', '3.0', XSD + 'float', None, None)) == normalise(
        ('literal', '3', XSD + 'float', None, None)
    )
    assert normalise(('literal', '1.0e6', XSD + 'double', None, None)) == normalise(
        ('literal', '1000000.0', XSD + 'double', None, None)
    )
    assert normalise(('literal', 'NaN', XSD + 'double', None, None)) == (
        'literal',
        'nan',
        XSD + 'double',
        None,
        None,
    )
    assert normalise(('literal', '1', XSD + 'boolean', None, None)) == normalise(
        ('literal', 'true', XSD + 'boolean', None, None)
    )
    assert normalise(('literal', 'x', XSD + 'string', None, None)) == ('literal', 'x', None, None, None)
    assert normalise(('literal', '2020-01-01T00:00:00Z', XSD + 'dateTime', None, None)) == normalise(
        ('literal', '2020-01-01T00:00:00+00:00', XSD + 'dateTime', None, None)
    )
    assert normalise(('literal', '2006-08-24Z', XSD + 'date', None, None)) == normalise(
        ('literal', '2006-08-24', XSD + 'date', None, None)
    )
    assert normalise(('literal', 'PT0S', XSD + 'dayTimeDuration', None, None)) == (
        'literal',
        'P0D',
        XSD + 'dayTimeDuration',
        None,
        None,
    )
    assert normalise(('literal', 'xyz', XSD + 'integer', None, None)) == (
        'literal',
        'xyz',
        XSD + 'integer',
        None,
        None,
    )
    assert normalise(('literal', '2.5', XSD + 'decimal', None, None)) == (
        'literal',
        ('num', module.Decimal('2.5')),
        XSD + 'decimal',
        None,
        None,
    )


def test_suite_reading_reaches_every_result_document(reading: dict) -> None:
    assert reading['source'] == 'w3c/rdf-tests sparql results'
    assert reading['total'] == 527
    assert reading['passed'] == 527
    assert reading['byFormat'] == {
        'csv': {'total': 4, 'passed': 4},
        'srj': {'total': 55, 'passed': 55},
        'srx': {'total': 465, 'passed': 465},
        'tsv': {'total': 3, 'passed': 3},
    }
    assert reading['failures'] == []
    rdflib = reading['rdflib']
    assert rdflib['checked'] + rdflib['skipped'] == 523
    assert rdflib['agreed'] == rdflib['checked']
    assert rdflib['diverged'] == []


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['source'] == 'w3c/rdf-tests sparql results'
    assert evidence['reference'] == 'https://github.com/w3c/rdf-tests/tree/main/sparql'
    assert evidence['total'] == 527
    assert evidence['passed'] == 527
    assert evidence['byFormat'] == {
        'csv': {'total': 4, 'passed': 4},
        'srj': {'total': 55, 'passed': 55},
        'srx': {'total': 465, 'passed': 465},
        'tsv': {'total': 3, 'passed': 3},
    }
    assert evidence['failures'] == []
    rdflib = evidence['rdflib']
    assert rdflib['checked'] + rdflib['skipped'] == 523
    assert rdflib['agreed'] == rdflib['checked']
    assert rdflib['diverged'] == []


def test_committed_evidence_agrees_with_a_live_reading(reading: dict) -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert reading['total'] == evidence['total']
    assert reading['passed'] == evidence['passed']
    assert reading['byFormat'] == evidence['byFormat']
    assert reading['rdflib']['checked'] == evidence['rdflib']['checked']
    assert reading['rdflib']['agreed'] == evidence['rdflib']['agreed']
    assert reading['rdflib']['skipped'] == evidence['rdflib']['skipped']
