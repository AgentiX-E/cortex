#!/usr/bin/env python3
"""The competitor acceptance reading: the W3C corpora through Jena, RDF4J, rdflib and pySHACL.

`tools/competitor-acceptance.py` runs the five W3C RDF 1.1 syntax suites, the four W3C RDF 1.2
syntax suites, the W3C SPARQL query results corpus and the SHACL Core 1.0 and 1.2 fixtures through
`cortex-io` / `cortex-core` and
through the reference implementations, then records how many verdicts agree. The committed reading in
`cortex-docs/evidence/competitor-acceptance.json` is the denominator a reader checks; these
tests pin the helpers that produce it, the committed totals, and the per-case graph resolution
that an external oracle depends on to be asked the same question the suite asks.

The live run needs a JDK, a Jena distribution, RDF4J jars and pySHACL; it is opt-in through
`CORTEX_COMPETITOR_LIVE=1` so a checkout without those toolchains still runs the helpers.
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'competitor-acceptance.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'competitor-acceptance.json'


def _load():
    spec = importlib.util.spec_from_file_location('tool_competitor_acceptance', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


@pytest.fixture(scope='module')
def tool():
    return _load()


def test_refusal_verdicts(tool):
    """`empty` is syntax-valid; any other refusal is the decoder saying the document is invalid."""
    assert tool.verdict_from_refusals([]) is True
    assert tool.verdict_from_refusals(['empty']) is True
    assert tool.verdict_from_refusals(['decode-failed']) is False
    assert tool.verdict_from_refusals(['empty', 'decode-failed']) is False


def test_agreement_counts_kinds_and_samples(tool):
    """Agreement is counted per case kind, and a declined oracle is not a disagreement."""
    rows = [
        {'id': 'a', 'kind': 'positive', 'expected': True, 'cortex': True, 'oracle': True, 'detail': ''},
        {'id': 'b', 'kind': 'positive', 'expected': True, 'cortex': False, 'oracle': True, 'detail': ''},
        {'id': 'c', 'kind': 'negative', 'expected': False, 'cortex': False, 'oracle': False, 'detail': ''},
        {'id': 'd', 'kind': 'negative', 'expected': False, 'cortex': False, 'oracle': True, 'detail': 'lenient'},
        {'id': 'e', 'kind': 'eval', 'expected': True, 'cortex': True, 'oracle': None, 'detail': 'declined'},
    ]
    got = tool.agreement(rows)
    assert got['compared'] == 4
    assert got['agree'] == 2
    assert got['disagree'] == 2
    assert got['declined'] == 1
    assert got['byKind'] == {
        'positive': {'compared': 2, 'agree': 1},
        'negative': {'compared': 2, 'agree': 1},
    }
    assert got['suiteCaseCount'] == 4
    assert got['suiteAgree'] == 3
    assert [sample['id'] for sample in got['samples']] == ['b', 'd']
    assert got['samples'][1]['kind'] == 'negative'
    assert got['samples'][1]['detail'] == 'lenient'


def test_manifest_case_classification_and_uri(tool, tmp_path):
    """A manifest's entries map to positive/negative/eval kinds and to the suite's test base."""
    manifest = tmp_path / 'manifest.ttl'
    manifest.write_text(
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix rdft: <http://www.w3.org/ns/rdftest#> .\n'
        '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .\n'
        '<> a mf:Manifest ;\n'
        '  mf:assumedTestBase <https://w3c.github.io/rdf-tests/rdf/rdf11/rdf-turtle/> ;\n'
        '  mf:entries ( <#ok> <#bad> <#eval> ) .\n'
        '<#ok> a rdft:TestTurtlePositiveSyntax ; mf:action <ok.ttl> .\n'
        '<#bad> a rdft:TestTurtleNegativeSyntax ; mf:action <bad.ttl> .\n'
        '<#eval> a rdft:TestTurtleEval ; mf:action <eval.ttl> ; mf:result <eval.nt> .\n',
        encoding='utf-8',
    )
    cases = tool.read_manifest(manifest)
    by_id = {case['id']: case for case in cases}
    assert {key: value['kind'] for key, value in by_id.items()} == {
        'ok': 'positive', 'bad': 'negative', 'eval': 'eval',
    }
    assert by_id['ok']['uri'] == 'https://w3c.github.io/rdf-tests/rdf/rdf11/rdf-turtle/ok.ttl'
    assert Path(by_id['ok']['path']) == tmp_path / 'ok.ttl'


def test_shacl_case_graphs_resolves_sibling_files_and_defaults(tool):
    """A self-contained case names its own file; a split case names sibling data/shapes files."""
    core = tool.SHACL_FIXTURES['core']
    core_base = json.loads((core / 'manifest.json').read_text())['source']['base']
    data, shapes = tool.shacl_case_graphs(core, core_base, 'node/qualified-001')
    assert data.name == 'qualified-001-data.ttl'
    assert shapes.name == 'qualified-001-shapes.ttl'
    default_data, default_shapes = tool.shacl_case_graphs(core, core_base, 'node/and-001')
    assert default_data == core / 'source' / 'node' / 'and-001.ttl'
    assert default_shapes == default_data

    core12 = tool.SHACL_FIXTURES['core12']
    core12_base = json.loads((core12 / 'manifest.json').read_text())['source']['base']
    c12_data, c12_shapes = tool.shacl_case_graphs(core12, core12_base, 'node/xone-duplicate')
    assert c12_data.name == 'xone-duplicate-data.ttl'
    assert c12_shapes.name == 'xone-duplicate-shapes.ttl'


def test_committed_competitor_reading(tool):
    """The evidence file's counts sum to the corpora it measures and every suite carries oracles."""
    assert COMMITTED.is_file(), f'{COMMITTED} is missing'
    document = json.loads(COMMITTED.read_text(encoding='utf-8'))
    expected_cases = {
        'rdf-turtle': 313, 'rdf-n-triples': 70, 'rdf-n-quads': 87, 'rdf-trig': 357, 'rdf-xml': 166,
    }
    assert document['oracles']['rdflib']['available'] is True
    assert document['oracles']['pyshacl']['available'] is True
    assert document['oracles']['jena']['available'] is True
    assert document['oracles']['rdf4j']['available'] is True
    suites = document['rdf']['suites']
    assert {name: suite['cases'] for name, suite in suites.items()} == expected_cases
    assert all(suite['cortexSuiteAgree'] == suite['cases'] for suite in suites.values())
    assert sum(suite['cases'] for suite in suites.values()) == 993
    for name, suite in suites.items():
        for oracle in ('rdflib', 'jena', 'rdf4j'):
            counts = suite['oracles'][oracle]
            assert counts['compared'] + counts['declined'] == suite['cases'], (name, oracle)
            assert counts['agree'] + counts['disagree'] == counts['compared'], (name, oracle)
            # Positive and eval cases agree with `cortex` up to one known oracle gap (rdflib refuses
            # the NTriples minimal-whitespace case); anything wider would mean a reference parser
            # and the suite disagree on valid input.
            for kind in ('positive', 'eval'):
                bucket = counts['byKind'].get(kind)
                if bucket:
                    assert bucket['agree'] >= bucket['compared'] - 1, (name, oracle, kind)
    shacl = document['shacl']
    assert {name: suite['cases'] for name, suite in shacl.items()} == {'core': 98, 'core12': 173}
    for name, suite in shacl.items():
        assert suite['fixtureFiles'] > 0
        for oracle in ('pyshacl', 'jena'):
            counts = suite['oracles'][oracle]
            assert counts['agree'] + counts['disagree'] == counts['compared']
            assert counts['compared'] + counts['declined'] == suite['cases']
    # The 1.0 suite is the bar every reference implementation is expected to clear.
    assert shacl['core']['oracles']['pyshacl']['agree'] == 98
    assert shacl['core']['oracles']['jena']['agree'] == 98


def test_read_rdf12_syntax_reads_included_manifest(tool, tmp_path):
    """The RDF 1.2 manifest hangs off `mf:include`; syntax cases map to kinds and test-base URIs."""
    suite = tmp_path / 'rdf' / 'rdf12' / 'rdf-turtle'
    (suite / 'syntax').mkdir(parents=True)
    (suite / 'syntax' / 'pos.ttl').write_text(':s :p :o .', encoding='utf-8')
    (suite / 'syntax' / 'manifest.ttl').write_text(
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix rdft: <http://www.w3.org/ns/rdftest#> .\n'
        '@prefix trs: <https://w3c.github.io/rdf-tests/rdf/rdf12/rdf-turtle/syntax#> .\n'
        'trs:manifest a mf:Manifest ;\n'
        '  mf:assumedTestBase <https://w3c.example/rdf12/rdf-turtle/syntax/> ;\n'
        '  mf:entries ( <#pos> <#neg> <#eval> ) .\n'
        '<#pos> a rdft:TestTurtlePositiveSyntax ; mf:action <pos.ttl> .\n'
        '<#neg> a rdft:TestTurtleNegativeSyntax ; mf:action <neg.ttl> .\n'
        '<#eval> a rdft:TestTurtleEval ; mf:action <eval.ttl> ; mf:result <eval.nt> .\n',
        encoding='utf-8',
    )
    (suite / 'manifest.ttl').write_text(
        '@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .\n'
        '@prefix trs: <https://w3c.github.io/rdf-tests/rdf/rdf12/rdf-turtle#> .\n'
        'trs:manifest a mf:Manifest ; mf:include ( <syntax/manifest.ttl> ) .\n',
        encoding='utf-8',
    )
    cases = {case['id']: case for case in tool.read_rdf12_syntax(tmp_path, 'rdf-turtle')}
    assert set(cases) == {'pos', 'neg'}
    assert cases['pos']['kind'] == 'positive'
    assert cases['pos']['uri'] == 'https://w3c.example/rdf12/rdf-turtle/syntax/pos.ttl'
    assert cases['neg']['kind'] == 'negative'
    assert Path(cases['neg']['path']) == suite / 'syntax' / 'neg.ttl'


def test_committed_rdf12_reading(tool):
    """RDF 1.2 syntax acceptance: cortex reads every case and each oracle's distance is recorded."""
    document = json.loads(COMMITTED.read_text(encoding='utf-8'))
    section = document['rdf12']
    assert section['oracles']['rdflib']['available'] is True
    suites = section['suites']
    expected_cases = {
        'rdf-turtle': 77, 'rdf-trig': 38, 'rdf-n-triples': 34, 'rdf-n-quads': 31,
    }
    assert {name: suite['cases'] for name, suite in suites.items()} == expected_cases
    assert sum(suite['cases'] for suite in suites.values()) == 180
    assert all(suite['cortexSuiteAgree'] == suite['cases'] for suite in suites.values())
    for name, suite in suites.items():
        for oracle in ('rdflib', 'jena', 'rdf4j'):
            counts = suite['oracles'][oracle]
            assert counts['compared'] + counts['declined'] == suite['cases'], (name, oracle)
            assert counts['agree'] + counts['disagree'] == counts['compared'], (name, oracle)
    # cortex-io reads every positive and refuses every negative syntax case of the four RDF 1.2
    # suites. Jena 6.4 is closest and still accepts five malformed language tags and two malformed
    # IRIs across the four; RDF4J 5.3.3 does not read triple terms; rdflib 7.6 reads neither
    # triple terms nor direction tags.
    totals = {
        oracle: sum(suite['oracles'][oracle]['agree'] for suite in suites.values())
        for oracle in ('rdflib', 'jena', 'rdf4j')
    }
    assert totals == {'rdflib': 80, 'jena': 166, 'rdf4j': 102}
    assert suites['rdf-turtle']['oracles']['jena']['agree'] == 74
    assert suites['rdf-trig']['oracles']['jena']['agree'] == 35
    assert suites['rdf-n-triples']['oracles']['jena']['agree'] == 30
    assert suites['rdf-n-quads']['oracles']['jena']['agree'] == 27


def test_committed_sparql_results_reading(tool):
    """The result corpus: cortex accepts every document and each oracle's refusal is counted."""
    document = json.loads(COMMITTED.read_text(encoding='utf-8'))
    section = document['sparqlResults']
    assert section['oracles']['rdflib']['available'] is True
    assert section['oracles']['jena']['available'] is True
    assert section['oracles']['rdf4j']['available'] is True
    suites = section['suites']
    expected_cases = {'srx': 465, 'srj': 55, 'csv': 4, 'tsv': 3}
    assert {name: suite['cases'] for name, suite in suites.items()} == expected_cases
    assert sum(suite['cases'] for suite in suites.values()) == 527
    for name, suite in suites.items():
        # Every shipped result document is well formed by construction: a refusal is a failure.
        assert suite['cortexAccepted'] == suite['cases'], name
        assert suite['cortexSuiteAgree'] == suite['cases'], name
        for oracle in ('rdflib', 'jena', 'rdf4j'):
            counts = suite['oracles'][oracle]
            assert counts['compared'] + counts['declined'] == suite['cases'], (name, oracle)
            assert counts['agree'] + counts['disagree'] == counts['compared'], (name, oracle)
    # Jena 6.4 reads every document including the RDF 1.2 triple-term and direction ones; RDF4J
    # 5.3.3 refuses the four JSON results carrying `its:dir`; rdflib 7.6 refuses the 20 documents
    # with RDF 1.2 triple terms (18 JSON, 2 XML).
    assert suites['srx']['oracles']['jena']['agree'] == 465
    assert suites['srj']['oracles']['rdf4j']['agree'] == 51
    assert suites['srj']['oracles']['rdflib']['agree'] == 37
    assert suites['srx']['oracles']['rdflib']['agree'] == 463
    assert sum(suite['oracles']['jena']['agree'] for suite in suites.values()) == 527
    assert sum(suite['oracles']['rdf4j']['agree'] for suite in suites.values()) == 523
    assert sum(suite['oracles']['rdflib']['agree'] for suite in suites.values()) == 507
    # Committed sample details carry no runtime object addresses: the reading is reproducible.
    for suite in suites.values():
        for counts in suite['oracles'].values():
            for sample in counts.get('samples', []):
                assert ' at 0x' not in sample['detail'], sample


def test_collect_result_files_and_rdflib_oracle(tool, tmp_path):
    """Result collection is by extension under `sparql/`; the rdflib oracle reports by exception."""
    root = tmp_path / 'suite'
    (root / 'sparql' / 'sub').mkdir(parents=True)
    good = root / 'sparql' / 'sub' / 'ok.srj'
    good.write_text('{"head": {"vars": ["x"]}, "results": {"bindings": [{"x": {"type": "literal", "value": "a"}}]}}',
                    encoding='utf-8')
    ask = root / 'sparql' / 'ask.srj'
    ask.write_text('{"head": {}, "boolean": true}', encoding='utf-8')
    bad = root / 'sparql' / 'bad.srj'
    bad.write_text('{"head": {"vars": ["x"]}, "results": {"bindings": [', encoding='utf-8')
    ignored = root / 'sparql' / 'notes.txt'
    ignored.write_text('not a result', encoding='utf-8')

    found = tool.collect_result_files(root)
    assert [path.name for path in found] == ['ask.srj', 'bad.srj', 'ok.srj']
    assert tool.rdflib_accepts_result(str(good), 'srj') == (True, '')
    assert tool.rdflib_accepts_result(str(ask), 'srj') == (True, '')
    verdict, detail = tool.rdflib_accepts_result(str(bad), 'srj')
    assert verdict is False and detail != ''
    assert tool.collect_result_files(tmp_path / 'missing') == []


def test_describe_error_strips_object_addresses(tool):
    """lxml element reprs end in `at 0x...`; stripping it keeps evidence byte-stable."""
    error = RuntimeError('unknown binding type <Element {urn:x}triple at 0x7eff7ce71f40>')
    assert tool.describe_error(error) == 'unknown binding type <Element {urn:x}triple>'
    assert tool.describe_error(ValueError('plain')) == 'plain'
    assert len(tool.describe_error(RuntimeError('x' * 400))) == 200


@pytest.mark.skipif(os.environ.get('CORTEX_COMPETITOR_LIVE') != '1',
                    reason='set CORTEX_COMPETITOR_LIVE=1 to rerun the oracles live')
def test_live_competitor_run(tool):
    """Opt-in live rerun: the document produced now must match the committed reading's counts."""
    document = tool.build(tool.locate_w3c_root(None))
    committed = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert document['rdf']['suites'] == committed['rdf']['suites']
    assert document['sparqlResults'] == committed['sparqlResults']
    assert document['shacl'] == committed['shacl']
