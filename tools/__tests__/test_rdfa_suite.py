"""The W3C RDFa 1.1 suite reading and the helpers that compute it.

`tools/rdfa-suite.py` feeds every in-scope case of `rdfa/rdfa.github.io`'s RDFa 1.1 test suite
through `cortex-io`'s built `rdfa` decoder and compares the reconstructed graphs with the
manifest oracles through `rdflib`. The helper tests (label mapping, verdict rules, manifest
parsing and scope accounting) need no suite and run everywhere; the live reading skips by name
when the suite is not reachable, while the committed reading in
`cortex-docs/evidence/rdfa-suite.json` is always asserted.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'rdfa-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'rdfa-suite.json'


def _load():
    spec = importlib.util.spec_from_file_location('tool_rdfa_suite', SCRIPT)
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
        pytest.skip('rdfa/rdfa.github.io is not available: set W3C_RDFA_TESTS or allow the download')
    return module.build_reading(root)


def _case(tmp_path: Path, case_id: str, kind: str = 'positive') -> dict:
    action = tmp_path / 'action.html'
    action.write_text('<span property="http://x/p">v</span>', encoding='utf-8')
    return {
        'id': case_id,
        'kind': kind,
        'actionPath': action,
        'resultPath': tmp_path / 'expected.ttl',
    }


def test_graph_of_labels_maps_every_term_kind() -> None:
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
            {
                'subject': 'http://x/s',
                'predicate': 'http://x/q',
                'object': 'untyped',
                'objectKind': 'literal',
                'objectDatatype': 'http://www.w3.org/2001/XMLSchema#string',
            },
        ]
    )
    assert len(graph) == 6
    assert (URIRef('http://x/s'), URIRef('http://x/p'), URIRef('http://x/o')) in graph
    assert (BNode('s'), URIRef('http://x/p'), BNode('o')) in graph
    assert (URIRef('http://x/s'), URIRef('http://x/q'), Literal('plain')) in graph
    assert (URIRef('http://x/s'), URIRef('http://x/q'), Literal('bonjour', lang='fr')) in graph
    assert (
        URIRef('http://x/s'),
        URIRef('http://x/q'),
        Literal('7', datatype=URIRef('http://www.w3.org/2001/XMLSchema#integer')),
    ) in graph
    assert (URIRef('http://x/s'), URIRef('http://x/q'), Literal('untyped')) in graph


def test_graph_of_labels_keeps_lexical_forms_when_normalisation_is_off() -> None:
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
    import rdflib

    assert rdflib.NORMALIZE_LITERALS is True


def test_check_case_positive_passes_on_isomorphic_graph(tmp_path: Path) -> None:
    module = _load()
    case = _case(tmp_path, 'rdfa1.1/html5/0001')
    case['resultPath'].write_text('<http://x/s> <http://x/p> "v" .\n', encoding='utf-8')
    row = {
        'labels': [
            {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': 'v', 'objectKind': 'literal'}
        ]
    }
    assert module.check_case(case, row) == ('pass', 'ok')


def test_check_case_positive_fails_on_graph_or_expected_errors(tmp_path: Path) -> None:
    module = _load()
    case = _case(tmp_path, 'rdfa1.1/html5/0002')
    case['resultPath'].write_text('<http://x/s> <http://x/p> "other" .\n', encoding='utf-8')
    row = {
        'labels': [
            {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': 'v', 'objectKind': 'literal'}
        ]
    }
    assert module.check_case(case, row) == ('fail', 'graph-diff')
    case['resultPath'].write_text('not turtle @@@\n', encoding='utf-8')
    assert module.check_case(case, row) == ('fail', 'expected-parse-error')
    assert module.check_case(case, {'labels': [], 'refusals': [{'reason': 'decode-failed', 'detail': 'x'}]}) == (
        'fail',
        'decode-failed',
    )
    assert module.check_case(case, {'resolveFailure': {'reason': 'unknown-format'}}) == (
        'fail',
        'decode-failed',
    )


def test_check_case_known_suite_defect_requires_the_ask_oracle(tmp_path: Path) -> None:
    module = _load()
    case = _case(tmp_path, 'rdfa1.1-lite/html5/0281')
    case['resultPath'].write_text('not turtle @@@\n', encoding='utf-8')
    sparql = case['actionPath'].with_suffix('.sparql')
    sparql.write_text(
        'PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n'
        'ASK WHERE { <http://x/s> rdf:value "v" }\n',
        encoding='utf-8',
    )
    row = {
        'labels': [
            {'subject': 'http://x/s', 'predicate': 'http://www.w3.org/1999/02/22-rdf-syntax-ns#value', 'object': 'v', 'objectKind': 'literal'}
        ]
    }
    assert module.check_case(case, row) == ('fallback', 'known-suite-defect')
    sparql.write_text(
        'PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n'
        'ASK WHERE { <http://x/other> rdf:value "v" }\n',
        encoding='utf-8',
    )
    assert module.check_case(case, row) == ('fail', 'known-suite-defect-ask-unconfirmed')
    sparql.unlink()
    assert module.check_case(case, row) == ('fail', 'known-suite-defect-ask-unconfirmed')


def test_check_case_negative_uses_the_sparql_ask_answer(tmp_path: Path) -> None:
    module = _load()
    case = _case(tmp_path, 'rdfa1.1/html5/0003', kind='negative')
    sparql = case['actionPath'].with_suffix('.sparql')
    row = {
        'labels': [
            {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': 'v', 'objectKind': 'literal'}
        ]
    }
    sparql.write_text(
        'ASK WHERE { <http://x/s> <http://not-this-predicate> ?o }\n',
        encoding='utf-8',
    )
    assert module.check_case(case, row) == ('pass', 'ok')
    sparql.write_text('ASK WHERE { <http://x/s> <http://x/p> ?o }\n', encoding='utf-8')
    assert module.check_case(case, row) == ('fail', 'negative-ask-true')
    sparql.write_text('this is not sparql\n', encoding='utf-8')
    assert module.check_case(case, row) == ('fail', 'oracle-error')
    sparql.unlink()
    assert module.check_case(case, row) == ('fail', 'oracle-error')


def test_parse_manifest_reads_positive_negative_and_query_params(tmp_path: Path) -> None:
    module = _load()
    manifest = tmp_path / 'manifest.ttl'
    manifest.write_text(
        '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .\n'
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix rdfatest: <http://rdfa.info/vocabs/rdfa-test#> .\n'
        '<#pos> a rdfatest:PositiveEvaluationTest ; mf:name "pos" ;\n'
        '  mf:action <http://rdfa.info/test-suite/test-cases/rdfa1.1/html5/0001.html> ;\n'
        '  mf:result <http://rdfa.info/test-suite/test-cases/rdfa1.1/html5/0001.ttl> .\n'
        '<#neg> a rdfatest:NegativeEvaluationTest ; mf:name "neg" ;\n'
        '  mf:action <http://rdfa.info/test-suite/test-cases/rdfa1.1/html5/0002.html> ;\n'
        '  rdfatest:queryParam "rdfagraph=processor" .\n'
        '<#other> a mf:Manifest ; mf:entries ( <#pos> <#neg> ) .\n',
        encoding='utf-8',
    )
    cases = {case['id']: case for case in module.parse_manifest(manifest, 'rdfa1.1', 'html5')}
    assert set(cases) == {'rdfa1.1/html5/pos', 'rdfa1.1/html5/neg'}
    positive = cases['rdfa1.1/html5/pos']
    assert positive['kind'] == 'positive'
    assert positive['name'] == 'pos'
    assert positive['actionPath'] == tmp_path / '0001.html'
    assert positive['resultPath'] == tmp_path / '0001.ttl'
    assert positive['queryParam'] is None
    negative = cases['rdfa1.1/html5/neg']
    assert negative['kind'] == 'negative'
    assert negative['resultPath'] is None
    assert negative['queryParam'] == 'rdfagraph=processor'


def test_collect_cases_accounts_for_excluded_versions_and_query_params(tmp_path: Path) -> None:
    module = _load()
    case_root = tmp_path / 'test-suite' / 'test-cases'
    template = (
        '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .\n'
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix rdfatest: <http://rdfa.info/vocabs/rdfa-test#> .\n'
        '<#{ident}> a rdfatest:PositiveEvaluationTest ; mf:name "{ident}" ; {extra}\n'
        '  mf:action <http://rdfa.info/test-suite/test-cases/{version}/{host}/{ident}.html> ;\n'
        '  mf:result <http://rdfa.info/test-suite/test-cases/{version}/{host}/{ident}.ttl> .\n'
    )
    for tree in ('rdfa1.1/html5', 'rdfa1.0/html5', 'rdfa1.1-proc/html5', 'rdfa1.1-vocab/html5'):
        directory = case_root / tree
        directory.mkdir(parents=True)
        version, host = tree.split('/')
        (directory / 'manifest.ttl').write_text(
            template.format(ident='one', extra='', version=version, host=host), encoding='utf-8'
        )
    scoped = case_root / 'rdfa1.1' / 'html5' / 'manifest.ttl'
    scoped.write_text(
        template.format(ident='one', extra='', version='rdfa1.1', host='html5') +
        template.format(
            ident='two',
            extra='rdfatest:queryParam "rdfagraph=processor" ;',
            version='rdfa1.1',
            host='html5',
        ),
        encoding='utf-8',
    )
    in_scope, skipped, excluded = module.collect_cases(tmp_path)
    assert [case['id'] for case in in_scope] == ['rdfa1.1/html5/one']
    assert [case['id'] for case in skipped] == ['rdfa1.1/html5/two']
    assert excluded['versions'] == {'rdfa1.0': 1, 'rdfa1.1-proc': 1, 'rdfa1.1-vocab': 1}
    assert excluded['queryParams'] == {'rdfagraph=processor': 1}


def test_live_reading_covers_every_in_scope_case(reading: dict) -> None:
    assert reading['total'] == 1119
    assert reading['passed'] == 1117
    assert reading['failed'] == 2
    assert reading['direct'] == {'passed': 1111, 'failed': 8}
    assert reading['askFallback']['passed'] == 6
    assert sorted(case['id'] for case in reading['askFallback']['cases']) == [
        'rdfa1.1-lite/html5/0281',
        'rdfa1.1-lite/html5/0282',
        'rdfa1.1-lite/xhtml5/0281',
        'rdfa1.1-lite/xhtml5/0282',
        'rdfa1.1/html5-invalid/0280',
        'rdfa1.1/xhtml5-invalid/0280',
    ]
    assert reading['byVersion'] == {
        'rdfa1.1': {'total': 905, 'passed': 903, 'failed': 2},
        'rdfa1.1-lite': {'total': 187, 'passed': 187, 'failed': 0},
        'rdfa1.1-role': {'total': 27, 'passed': 27, 'failed': 0},
    }
    assert reading['failures'] == {
        'graph-diff': {
            'count': 2,
            'samples': ['rdfa1.1/html5-invalid/0295', 'rdfa1.1/xhtml5-invalid/0295'],
        }
    }
    assert [entry['id'] for entry in reading['knownLimitations']] == [
        'rdfa1.1/html5-invalid/0295',
        'rdfa1.1/xhtml5-invalid/0295',
    ]
    assert reading['scope']['instances'] == 1157
    assert reading['scope']['excluded'] == {
        'versions': {'rdfa1.0': 323, 'rdfa1.1-proc': 29, 'rdfa1.1-vocab': 36},
        'queryParams': {'rdfagraph=processor': 20, 'vocab_expansion=true': 18},
    }
    assert sum(row['total'] for row in reading['byHost'].values()) == 1119


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['source'] == 'w3c/rdfa.github.io RDFa 1.1 test suite'
    assert evidence['reference'] == 'https://github.com/rdfa/rdfa.github.io/tree/main/test-suite/test-cases'
    assert evidence['total'] == 1119
    assert evidence['passed'] == 1117
    assert evidence['failed'] == 2
    assert evidence['direct'] == {'passed': 1111, 'failed': 8}
    assert evidence['askFallback']['passed'] == 6
    assert evidence['scope']['instances'] == 1157
    assert evidence['byVersion'] == {
        'rdfa1.1': {'total': 905, 'passed': 903, 'failed': 2},
        'rdfa1.1-lite': {'total': 187, 'passed': 187, 'failed': 0},
        'rdfa1.1-role': {'total': 27, 'passed': 27, 'failed': 0},
    }


def test_committed_evidence_agrees_with_a_live_reading(reading: dict) -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    for key in ('total', 'passed', 'failed', 'direct', 'askFallback', 'byVersion', 'byHost', 'failures'):
        assert reading[key] == evidence[key], key
