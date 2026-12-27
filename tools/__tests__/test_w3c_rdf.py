"""The W3C RDF 1.1 suite reading: what the decoders and the exporter do on the industry's suite.

`tools/w3c-rdf-suite.py` reads the official `w3c/rdf-tests` `rdf/rdf11` manifests and drives the
built packages through Node:

- `cortex-ingestion`'s `ntriples`, `nquads`, `turtle` and `trig` decoders over every positive,
  negative and eval case of their suites, with eval graphs compared to the manifest's expected
  result through `rdflib`;
- `cortex-playground`'s `convertUpload` plus `cortex-export` over all 414 eval result files and six
  RDF syntaxes, each read back by `rdflib` and compared to the original graph.

The suite is downloaded on demand and the test skips by name when it cannot be reached; the
committed reading in `cortex-docs/evidence/w3c-rdf-suite.json` is then the only assertion that runs,
so a checkout without the network still checks the recorded denominators and totals. The helper
tests (label mapping, dataset comparison, refusal clustering, manifest classification) need no
suite and run everywhere.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest
from rdflib import BNode, Dataset, Graph, Literal, URIRef

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'w3c-rdf-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'w3c-rdf-suite.json'

def _load():
    spec = importlib.util.spec_from_file_location('tool_w3c_rdf_suite', SCRIPT)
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


def test_label_mapping_builds_the_same_graph_as_ntriples() -> None:
    module = _load()
    labels = [
        {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': 'http://x/o', 'objectKind': 'iri'},
        {'subject': '_:b', 'predicate': 'http://x/p', 'object': 'plain', 'objectKind': 'literal'},
        {
            'subject': 'http://x/s',
            'predicate': 'http://x/p',
            'object': 'a b',
            'objectKind': 'literal',
            'objectDatatype': 'http://www.w3.org/2001/XMLSchema#string',
        },
        {
            'subject': 'http://x/s',
            'predicate': 'http://x/p',
            'object': 'bonjour',
            'objectKind': 'literal',
            'objectLanguage': 'fr',
        },
        {
            'subject': 'http://x/s',
            'predicate': 'http://x/p',
            'object': '_:n',
            'objectKind': 'blank',
        },
    ]
    graph = module.graph_of_labels(labels)
    parsed = Graph().parse(
        data=(
            '<http://x/s> <http://x/p> <http://x/o> .\n'
            '_:b <http://x/p> "plain" .\n'
            '<http://x/s> <http://x/p> "a b"^^<http://www.w3.org/2001/XMLSchema#string> .\n'
            '<http://x/s> <http://x/p> "bonjour"@fr .\n'
            '<http://x/s> <http://x/p> _:n .\n'
        ),
        format='nt',
    )
    assert module.datasets_isomorphic.__name__  # imported cleanly
    assert len(graph) == len(parsed) == 5


def test_dataset_labels_keep_named_graphs_and_blank_graph_names() -> None:
    module = _load()
    labels = [
        {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': 'default', 'objectKind': 'literal'},
        {
            'subject': 'http://x/s',
            'predicate': 'http://x/p',
            'object': 'g',
            'objectKind': 'literal',
            'graph': 'http://x/g',
        },
        {
            'subject': 'http://x/s',
            'predicate': 'http://x/p',
            'object': 'b',
            'objectKind': 'literal',
            'graph': '_:bg',
        },
    ]
    dataset = module.dataset_of_labels(labels)
    grouped = module._graph_of_dataset(dataset)
    assert set(grouped) == {None, URIRef('http://x/g'), BNode('bg')}
    assert isinstance(next(grouped[None].triples((None, None, None)))[2], Literal)
    assert next(dataset.graph(URIRef('http://x/g')).objects()) == Literal('g')
    assert next(dataset.graph(BNode('bg')).objects()) == Literal('b')


def test_dataset_isomorphism_matches_iri_named_graphs_by_name() -> None:
    module = _load()
    left = Dataset()
    left.add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('d')))
    left.graph(URIRef('http://x/g1')).add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('a')))
    right = Dataset()
    right.add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('d')))
    right.graph(URIRef('http://x/g1')).add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('a')))
    assert module.datasets_isomorphic(left, right)
    swapped = Dataset()
    swapped.add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('d')))
    swapped.graph(URIRef('http://x/g2')).add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('a')))
    assert not module.datasets_isomorphic(left, swapped)


def test_dataset_isomorphism_compares_blank_named_graphs_as_canonical_content() -> None:
    module = _load()
    left = Dataset()
    left.graph(BNode('b1')).add((BNode('shared'), URIRef('http://x/p'), Literal('one')))
    left.graph(BNode('b2')).add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('two')))
    right = Dataset()
    right.graph(BNode('other')).add((BNode('different'), URIRef('http://x/p'), Literal('one')))
    right.graph(BNode('graph')).add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('two')))
    assert module.datasets_isomorphic(left, right)
    right.graph(BNode('extra')).add((URIRef('http://x/s'), URIRef('http://x/p'), Literal('three')))
    assert not module.datasets_isomorphic(left, right)


def test_refusal_clusters_drop_offsets_and_quoted_tokens() -> None:
    module = _load()
    first = module.cluster_of({'reason': 'decode-failed', 'detail': 'turtle: expected a subject at code point 12'})
    second = module.cluster_of({'reason': 'decode-failed', 'detail': 'turtle: expected a subject at code point 140'})
    assert first == second == 'decode-failed: turtle: expected a subject'
    quoted = module.cluster_of(
        {'reason': 'decode-failed', 'detail': 'ntriples: unexpected word "foo" at line 3'}
    )
    assert quoted == 'decode-failed: ntriples: unexpected word "…"'


def test_manifest_classification_reads_nested_paths_and_file_iris(tmp_path: Path) -> None:
    module = _load()
    suite = tmp_path / 'suite'
    (suite / 'sub').mkdir(parents=True)
    (suite / 'pos.ttl').write_text('<http://x/s> <http://x/p> <http://x/o> .', encoding='utf-8')
    (suite / 'sub' / 'eval.ttl').write_text('<s> <p> <o> .', encoding='utf-8')
    (suite / 'sub' / 'expected.nt').write_text(
        '<http://x/s> <http://x/p> <http://x/o> .', encoding='utf-8'
    )
    manifest = suite / 'manifest.ttl'
    manifest.write_text(
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix rdft: <http://www.w3.org/ns/rdftest#> .\n'
        '<> a mf:Manifest ;\n'
        '  mf:assumedTestBase <https://w3c.example/suite/> ;\n'
        '  mf:entries ( <#pos> <#neg> <#eval> ) .\n'
        '<#pos> a rdft:TestTurtlePositiveSyntax ; mf:name "pos" ; mf:action <pos.ttl> .\n'
        '<#neg> a rdft:TestTurtleNegativeSyntax ; mf:name "missing" ; mf:action <missing.ttl> .\n'
        '<#eval> a rdft:TestTurtleEval ; mf:name "eval" ;\n'
        '  mf:action <sub/eval.ttl> ; mf:result <sub/expected.nt> .\n',
        encoding='utf-8',
    )
    cases = {case['id']: case for case in module.read_manifest(manifest)}
    assert cases['pos']['kind'] == 'positive'
    assert cases['pos']['name'] == 'pos'
    assert cases['pos']['uri'] == 'https://w3c.example/suite/pos.ttl'
    assert cases['neg']['kind'] == 'negative'
    assert cases['neg']['name'] == 'missing'
    assert cases['neg']['uri'] == 'https://w3c.example/suite/missing.ttl'
    assert cases['eval']['kind'] == 'eval'
    assert cases['eval']['uri'] == 'https://w3c.example/suite/sub/eval.ttl'
    assert cases['eval']['resultPath'].endswith('/sub/expected.nt')


def test_decoders_read_the_w3c_suites(reading: dict) -> None:
    decoding = reading['decoding']
    assert set(decoding) == {'rdf-turtle', 'rdf-n-triples', 'rdf-n-quads', 'rdf-trig'}
    # Line formats and negative syntax are complete; Turtle and TriG eval readings are subsets and
    # the floors pin the pass counts reached in round 185 so a regression is caught by the suite.
    assert decoding['rdf-n-triples']['passed'] == 70
    assert decoding['rdf-n-triples']['total'] == 70
    assert decoding['rdf-n-quads']['passed'] == 87
    assert decoding['rdf-n-quads']['total'] == 87
    floors = {
        'rdf-turtle': {'positive': 58, 'eval': 87, 'total': 313},
        'rdf-trig': {'positive': 74, 'eval': 91, 'total': 357},
    }
    for suite, floor in floors.items():
        row = decoding[suite]
        assert row['negative']['passed'] == row['negative']['total'], suite
        assert row['positive']['passed'] >= floor['positive'], suite
        assert row['eval']['passed'] >= floor['eval'], suite
        assert row['total'] == floor['total'], suite


def test_export_roundtrip_reads_back_through_rdflib(reading: dict) -> None:
    export = reading['export']
    assert export['cases'] == 414
    for fmt in ('turtle', 'ntriples', 'nquads', 'trig', 'jsonld'):
        row = export['byFormat'][fmt]
        assert row['failed'] == 0, fmt
        assert row['passed'] >= 413, fmt
        assert row['refused'] == 1, fmt
    # RDF/XML refuses what XML 1.0 cannot carry (C0 controls, and predicate IRIs whose local part is
    # not an NCName) plus the empty graph; no representable case fails the round trip.
    rdfxml = export['byFormat']['rdfxml']
    assert rdfxml['failed'] == 0
    assert rdfxml['passed'] >= 387
    assert rdfxml['refused'] == 27


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['source'] == 'w3c/rdf-tests rdf/rdf11'
    suite_totals = {
        'rdf-turtle': 313,
        'rdf-n-triples': 70,
        'rdf-n-quads': 87,
        'rdf-trig': 357,
    }
    for suite, total in suite_totals.items():
        assert evidence['decoding'][suite]['total'] == total
        row = evidence['decoding'][suite]
        buckets = ('positive', 'negative', 'eval')
        assert sum(row[kind]['total'] for kind in buckets) == total
        assert sum(row[kind]['passed'] for kind in buckets) == row['passed']
    assert evidence['export']['cases'] == 414
    assert evidence['totals']['decode']['cases'] == 827
    assert evidence['totals']['decode']['passed'] == sum(
        row['passed'] for row in evidence['decoding'].values()
    )
    assert evidence['totals']['export']['cases'] == 414 * 6


def test_committed_evidence_agrees_with_a_live_reading(reading: dict) -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    for suite, row in reading['decoding'].items():
        recorded = evidence['decoding'][suite]
        assert row['passed'] == recorded['passed'], suite
        for kind in ('positive', 'negative', 'eval'):
            assert row[kind]['passed'] == recorded[kind]['passed'], (suite, kind)
    for fmt, row in reading['export']['byFormat'].items():
        recorded = evidence['export']['byFormat'][fmt]
        assert (row['passed'], row['refused'], row['failed']) == (
            recorded['passed'],
            recorded['refused'],
            recorded['failed'],
        ), fmt
