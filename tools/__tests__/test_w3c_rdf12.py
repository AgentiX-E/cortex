"""The W3C RDF 1.2 suite reading: the surface additions on top of the RDF 1.1 suite.

`tools/w3c-rdf-suite.py` reads the RDF 1.1 suites. `tools/w3c-rdf12-suite.py` reads the five
RDF 1.2 syntax suites whose surface `cortex-io` accepts: `rdf-turtle`, `rdf-trig`,
`rdf-n-triples`, `rdf-n-quads` and `rdf-xml` under `rdf/rdf12`, where the positive, negative and
eval cases add triple terms, reified triples, annotations, directional language tags and the
`VERSION` directive. The expected `.nt`/`.nq` result files use that surface too, so the oracle
cannot be `rdflib`; the tool carries a small reader for the result grammar and a blank-node
isomorphism search that sees blank nodes inside triple terms and as graph names. It also round
trips every eval result through `convertUpload` and the four RDF 1.2 writers, so the export side
is scored with the same expected graphs. The `c14n` manifests of the N-Triples and N-Quads suites
(41 cases each) are scored by uploading each input and comparing the `canonical` variant output
byte for byte with the expected canonical file.

The suite is downloaded on demand and the live tests skip by name when it cannot be reached; the
committed reading in `cortex-docs/evidence/w3c-rdf12-suite.json` then remains the assertion that
runs. The helper tests need no suite and run everywhere.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'w3c-rdf12-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'w3c-rdf12-suite.json'

SUITE_TOTALS = {
    'rdf-turtle': {'total': 109, 'positive': 41, 'negative': 36, 'eval': 32},
    'rdf-trig': {'total': 64, 'positive': 24, 'negative': 14, 'eval': 26},
    'rdf-n-triples': {'total': 34, 'positive': 8, 'negative': 26, 'eval': 0},
    'rdf-n-quads': {'total': 31, 'positive': 7, 'negative': 24, 'eval': 0},
    'rdf-xml': {'total': 31, 'positive': 0, 'negative': 2, 'eval': 29},
}

EXPORT_TOTAL = 87
EXPORT_FEATURES = {'tripleTerms': 80, 'directions': 4, 'plain': 3}


def _load():
    spec = importlib.util.spec_from_file_location('tool_w3c_rdf12_suite', SCRIPT)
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
    return module.build_reading(root)


def test_result_reader_parses_triple_terms_and_directions(tmp_path: Path) -> None:
    module = _load()
    result = tmp_path / 'expected.nt'
    result.write_text(
        '<http://x/s> <http://x/p> <<( <http://x/a> <http://x/b> "o"@en--ltr )>> .\n'
        '_:b <http://x/p> "plain"^^<http://www.w3.org/2001/XMLSchema#string> .\n'
        '<http://x/s> <http://x/p> "bonjour"@fr .\n',
        encoding='utf-8',
    )
    quads = module.parse_result_file(result, dataset=False)
    assert len(quads) == 3
    subject, predicate, obj, graph = quads[0]
    assert (subject, predicate, graph) == (('I', 'http://x/s'), ('I', 'http://x/p'), None)
    assert obj == (
        'T',
        ('I', 'http://x/a'),
        ('I', 'http://x/b'),
        ('L', 'o', module.RDF_DIR_LANG_STRING, 'en', 'ltr'),
    )
    assert quads[1][0] == ('B', 'b')
    assert quads[1][2] == ('L', 'plain', module.XSD_STRING, '', '')
    assert quads[2][2] == ('L', 'bonjour', module.RDF_LANG_STRING, 'fr', '')


def test_result_reader_reads_quads_and_refuses_a_graph_in_a_triple_result(tmp_path: Path) -> None:
    module = _load()
    result = tmp_path / 'expected.nq'
    result.write_text(
        '<http://x/s> <http://x/p> <<( _:a <http://x/v> "o" )>> <http://x/g> .\n'
        '_:b <http://x/p> "d" _:graph .\n',
        encoding='utf-8',
    )
    quads = module.parse_result_file(result, dataset=True)
    assert quads[0][3] == ('I', 'http://x/g')
    assert quads[0][2] == ('T', ('B', 'a'), ('I', 'http://x/v'), ('L', 'o', module.XSD_STRING, '', ''))
    assert quads[1][3] == ('B', 'graph')
    triple_only = tmp_path / 'expected.nt'
    triple_only.write_text('<http://x/s> <http://x/p> "d" <http://x/g> .\n', encoding='utf-8')
    with pytest.raises(module.ResultSyntaxError):
        module.parse_result_file(triple_only, dataset=False)


def test_quads_of_labels_rebuilds_directions_and_triple_terms() -> None:
    module = _load()
    labels = [
        {
            'subject': '_:s',
            'predicate': 'http://x/p',
            'objectKind': 'triple',
            'object': '<<( <http://x/a> <http://x/b> "o"@en--ltr )>>',
            'objectTriple': json.dumps(
                {
                    'subject': {'kind': 'iri', 'text': 'http://x/a'},
                    'predicate': {'kind': 'iri', 'text': 'http://x/b'},
                    'object': {
                        'kind': 'literal',
                        'text': 'o',
                        'language': 'en',
                        'direction': 'ltr',
                    },
                }
            ),
        },
        {
            'subject': 'http://x/s',
            'predicate': 'http://x/p',
            'objectKind': 'literal',
            'object': 'bonjour',
            'objectDatatype': module.RDF_DIR_LANG_STRING,
            'objectLanguage': 'fr',
            'objectDirection': 'rtl',
            'graph': '_:g',
            'graphKind': 'blank',
        },
    ]
    quads = module.quads_of_labels(labels)
    assert quads[0][0] == ('B', 's')
    assert quads[0][2] == (
        'T',
        ('I', 'http://x/a'),
        ('I', 'http://x/b'),
        ('L', 'o', module.RDF_DIR_LANG_STRING, 'en', 'ltr'),
    )
    assert quads[1][2] == ('L', 'bonjour', module.RDF_DIR_LANG_STRING, 'fr', 'rtl')
    assert quads[1][3] == ('B', 'g')


def test_quads_isomorphic_maps_blank_nodes_inside_triple_terms_and_graph_names() -> None:
    module = _load()
    left = [
        (('B', 's'), ('I', 'http://x/p'), ('T', ('B', 'a'), ('I', 'http://x/v'), ('L', 'o', module.XSD_STRING, '', '')), None),
        (('B', 't'), ('I', 'http://x/q'), ('I', 'http://x/o'), ('B', 'g')),
        (('I', 'http://x/s'), ('I', 'http://x/p'), ('B', 'g'), None),
    ]
    right = [
        (('B', 's2'), ('I', 'http://x/p'), ('T', ('B', 'a2'), ('I', 'http://x/v'), ('L', 'o', module.XSD_STRING, '', '')), None),
        (('B', 't2'), ('I', 'http://x/q'), ('I', 'http://x/o'), ('B', 'g2')),
        (('I', 'http://x/s'), ('I', 'http://x/p'), ('B', 'g2'), None),
    ]
    assert module.quads_isomorphic(left, right)
    # A blank node shared between a triple term and the asserted triples must move together: a
    # mapping that splits it is rejected.
    split = [
        (('B', 's2'), ('I', 'http://x/p'), ('T', ('B', 'a2'), ('I', 'http://x/v'), ('L', 'o', module.XSD_STRING, '', '')), None),
        (('B', 't2'), ('I', 'http://x/q'), ('I', 'http://x/o'), ('B', 'g2')),
        (('I', 'http://x/s'), ('I', 'http://x/p'), ('B', 'a2'), None),
    ]
    assert not module.quads_isomorphic(left, split)
    mismatched = [
        (('B', 's2'), ('I', 'http://x/p'), ('T', ('B', 'a2'), ('I', 'http://x/v'), ('L', 'o', module.RDF_LANG_STRING, 'en', '')), None),
        (('B', 't2'), ('I', 'http://x/q'), ('I', 'http://x/o'), ('B', 'g2')),
        (('I', 'http://x/s'), ('I', 'http://x/p'), ('B', 'g2'), None),
    ]
    assert not module.quads_isomorphic(left, mismatched)


def test_quads_isomorphic_compares_graphs_as_sets() -> None:
    module = _load()
    quad = (('I', 'http://x/s'), ('I', 'http://x/p'), ('I', 'http://x/o'), None)
    reified = (('B', 'r'), ('I', 'http://x/reifies'), ('I', 'http://x/t'), None)
    assert module.quads_isomorphic([quad, quad, reified], [quad, reified])
    assert module.quads_isomorphic([quad, reified], [quad, quad, reified])
    assert not module.quads_isomorphic([quad], [reified])


def test_manifest_classification_reads_the_trs_manifest_shape(tmp_path: Path) -> None:
    module = _load()
    suite = tmp_path / 'rdf' / 'rdf12' / 'suite'
    (suite / 'syntax').mkdir(parents=True)
    (suite / 'syntax' / 'pos.ttl').write_text('@prefix : <http://x/> .\n:s :p <<( :a :b :c )>> .', encoding='utf-8')
    (suite / 'syntax' / 'manifest.ttl').write_text(
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix rdft: <http://www.w3.org/ns/rdftest#> .\n'
        '@prefix trs: <https://w3c.github.io/rdf-tests/rdf/rdf12/rdf-turtle/syntax#> .\n'
        'trs:manifest a mf:Manifest ;\n'
        '  mf:assumedTestBase <https://w3c.example/rdf12/rdf-turtle/syntax/> ;\n'
        '  mf:entries ( <#pos> <#neg> <#eval> ) .\n'
        '<#pos> a rdft:TestTurtlePositiveSyntax ; mf:name "pos" ; mf:action <pos.ttl> .\n'
        '<#neg> a rdft:TestTurtleNegativeSyntax ; mf:name "neg" ; mf:action <neg.ttl> .\n',
        encoding='utf-8',
    )
    cases = {case['id']: case for case in module.read_manifest_entries(suite / 'syntax' / 'manifest.ttl')}
    assert cases['pos']['kind'] == 'positive'
    assert cases['pos']['uri'] == 'https://w3c.example/rdf12/rdf-turtle/syntax/pos.ttl'
    assert cases['pos']['actionPath'].endswith('/syntax/pos.ttl')
    assert cases['neg']['kind'] == 'negative'
    assert cases['eval']['kind'] is None
    (suite / 'manifest.ttl').write_text(
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix trs: <https://w3c.github.io/rdf-tests/rdf/rdf12/rdf-turtle#> .\n'
        'trs:manifest a mf:Manifest ;\n'
        '  mf:include ( <syntax/manifest.ttl> <c14n/manifest.ttl> ) .\n',
        encoding='utf-8',
    )
    manifests, skipped = module.suite_manifests(tmp_path, 'suite')
    assert [path.name for path in manifests] == ['manifest.ttl']
    assert manifests[0].parent.name == 'syntax'
    assert skipped == ['c14n']


def test_c14n_cases_read_the_positive_c14n_entries(tmp_path: Path) -> None:
    module = _load()
    c14n = tmp_path / 'rdf' / 'rdf12' / 'rdf-n-triples' / 'c14n'
    c14n.mkdir(parents=True)
    (c14n / 'one.nt').write_text('<http://x/s> <http://x/p> "o" .\n', encoding='utf-8')
    (c14n / 'one-c14n.nt').write_text('<http://x/s> <http://x/p> "o" .\n', encoding='utf-8')
    (c14n / 'manifest.ttl').write_text(
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix rdft: <http://www.w3.org/ns/rdftest#> .\n'
        '@prefix : <https://w3c.example/rdf12/rdf-n-triples/c14n#> .\n'
        ':manifest a mf:Manifest ;\n'
        '  mf:assumedTestBase <https://w3c.example/rdf12/rdf-n-triples/c14n/> ;\n'
        '  mf:entries ( :one ) .\n'
        ':one a rdft:TestNTriplesPositiveC14N ; mf:name "one" ; mf:action <one.nt> ; mf:result <one-c14n.nt> .\n',
        encoding='utf-8',
    )
    cases = module.c14n_cases(tmp_path)
    assert len(cases) == 1
    assert cases[0]['decoder'] == 'ntriples'
    assert cases[0]['kind'] == 'c14n'
    assert cases[0]['key'] == 'rdf-n-triples:one'
    assert cases[0]['actionPath'].endswith('/c14n/one.nt')
    assert cases[0]['resultPath'].endswith('/c14n/one-c14n.nt')


def test_decoders_read_the_rdf12_suites(reading: dict) -> None:
    decoding = reading['decoding']
    assert set(decoding) == set(SUITE_TOTALS)
    for suite, expected in SUITE_TOTALS.items():
        row = decoding[suite]
        assert row['total'] == expected['total'], suite
        assert row['passed'] == expected['total'], suite
        for kind in ('positive', 'negative', 'eval'):
            assert row[kind]['total'] == expected[kind], (suite, kind)
            assert row[kind]['passed'] == expected[kind], (suite, kind)
        assert row['positive']['failures'] == {}
        assert row['negative']['failures'] == {}
        assert row['eval']['failures'] == {}
    # c14n is measured by its own section, so the decode rows no longer record it as skipped.
    assert decoding['rdf-n-triples']['skipped'] == []
    assert decoding['rdf-n-quads']['skipped'] == []
    assert reading['totals']['decode'] == {'cases': 269, 'passed': 269}
    export = reading['export']
    assert export['cases'] == EXPORT_TOTAL
    assert export['formats'] == ['turtle', 'trig', 'ntriples', 'nquads']
    assert export['features'] == EXPORT_FEATURES
    for fmt, row in export['byFormat'].items():
        assert row['total'] == EXPORT_TOTAL, fmt
        assert row['passed'] == EXPORT_TOTAL, fmt
        assert row['refused'] == 1, fmt
        assert row['failures'] == {}, fmt
    assert reading['totals']['export'] == {'cases': 348, 'passed': 348}
    c14n = reading['c14n']
    assert c14n['cases'] == 82
    assert c14n['passed'] == 82
    assert {suite: (row['total'], row['passed']) for suite, row in c14n['bySuite'].items()} == {
        'rdf-n-triples': (41, 41),
        'rdf-n-quads': (41, 41),
    }
    for suite, row in c14n['bySuite'].items():
        assert row['failures'] == {}, suite
    assert reading['totals']['c14n'] == {'cases': 82, 'passed': 82}


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['source'] == 'w3c/rdf-tests rdf/rdf12'
    for suite, expected in SUITE_TOTALS.items():
        row = evidence['decoding'][suite]
        assert row['total'] == expected['total'], suite
        assert row['passed'] == expected['total'], suite
        for kind in ('positive', 'negative', 'eval'):
            assert row[kind]['total'] == expected[kind], (suite, kind)
            assert row[kind]['passed'] == expected[kind], (suite, kind)
    assert evidence['totals']['decode'] == {'cases': 269, 'passed': 269}
    export = evidence['export']
    assert export['cases'] == EXPORT_TOTAL
    assert export['features'] == EXPORT_FEATURES
    assert evidence['totals']['export'] == {'cases': 348, 'passed': 348}
    assert evidence['totals']['c14n'] == {'cases': 82, 'passed': 82}
    assert evidence['c14n']['cases'] == 82
    assert evidence['c14n']['passed'] == 82
    assert evidence['totals']['decode']['passed'] == sum(
        row['passed'] for row in evidence['decoding'].values()
    )


def test_feature_flags_see_triple_terms_and_directions() -> None:
    module = _load()
    plain = (('I', 'http://x/s'), ('I', 'http://x/p'), ('L', 'v', module.XSD_STRING, '', ''), None)
    directional = (
        ('I', 'http://x/s'),
        ('I', 'http://x/p'),
        ('L', 'v', module.RDF_DIR_LANG_STRING, 'ar', 'rtl'),
        None,
    )
    nested = (
        ('I', 'http://x/s'),
        ('I', 'http://x/p'),
        (
            'T',
            ('I', 'http://x/a'),
            ('I', 'http://x/b'),
            ('L', 'v', module.RDF_DIR_LANG_STRING, 'ar', 'ltr'),
        ),
        None,
    )
    assert module._feature_flags([plain]) == (False, False)
    assert module._feature_flags([directional]) == (False, True)
    assert module._feature_flags([nested]) == (True, True)


def test_committed_evidence_agrees_with_a_live_reading(reading: dict) -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    for suite, row in reading['decoding'].items():
        recorded = evidence['decoding'][suite]
        assert row['passed'] == recorded['passed'], suite
        for kind in ('positive', 'negative', 'eval'):
            assert row[kind]['passed'] == recorded[kind]['passed'], (suite, kind)
        assert row['skipped'] == recorded['skipped'], suite
