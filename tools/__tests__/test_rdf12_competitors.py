#!/usr/bin/env python3
"""The RDF 1.2 competitor reading: graph-level comparisons with Jena and rdflib.

`tools/rdf12-competitors.py` scores two RDF 1.2 measurements against the competitors:

* `c14n` -- each oracle reads one of the 82 canonical N-Triples/N-Quads inputs with its own
  parser and writes the same syntax; the bytes are compared with the expected canonical file
  (`exact`), plus a trailing-newline-tolerant reading (`normalised`);
* `rdfxml12` -- each oracle parses the 29 RDF/XML 1.2 eval inputs, writes N-Triples, and that
  graph is compared with the expected `.nt` by blank-node isomorphism; the 2 negative syntax
  inputs are recorded by rejection.

The committed reading in `cortex-docs/evidence/rdf12-competitors.json` is what the documents
cite; these tests pin the comparison helpers, the committed totals and the manifest case counts.
The live oracle run needs a JDK 21, Jena and rdflib and is opt-in through
`CORTEX_COMPETITOR_LIVE=1`.
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'rdf12-competitors.py'
W3C_SCRIPT = REPO / 'tools' / 'w3c-rdf12-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'rdf12-competitors.json'


def _load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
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
    return _load(SCRIPT, 'tool_rdf12_competitors')


@pytest.fixture(scope='module')
def w3c():
    return _load(W3C_SCRIPT, 'tool_w3c_rdf12_suite_competitors')


@pytest.fixture(scope='module')
def corpus(w3c):
    root = w3c.locate_suite()
    if root is None:
        pytest.skip('w3c/rdf-tests is not available: set W3C_RDF_TESTS or allow the download')
    return root


def test_normalised_bytes_tolerates_only_a_trailing_newline(tool):
    assert tool.normalised_bytes(b'a\n') == b'a\n'
    assert tool.normalised_bytes(b'a') == b'a\n'
    assert tool.normalised_bytes(b'a\n\n') == b'a\n'
    # An interior newline difference is not forgiven.
    assert tool.normalised_bytes(b'a\nb') == b'a\nb\n'


def test_score_c14n_counts_exact_normalised_and_parse_errors(tmp_path, tool):
    expected = tmp_path / 'expected.nt'
    expected.write_bytes(b'<http://x/s> <http://x/p> "o" .\n')
    cases = [
        {'key': 't:exact', 'suite': 'rdf-n-triples', 'resultPath': str(expected)},
        {'key': 't:newline', 'suite': 'rdf-n-triples', 'resultPath': str(expected)},
        {'key': 't:error', 'suite': 'rdf-n-triples', 'resultPath': str(expected)},
        {'key': 'q:exact', 'suite': 'rdf-n-quads', 'resultPath': str(expected)},
    ]
    produced = {
        't:exact': {'ok': True, 'bytes': b'<http://x/s> <http://x/p> "o" .\n'},
        't:newline': {'ok': True, 'bytes': b'<http://x/s> <http://x/p> "o" .\n\n'},
        't:error': {'ok': False, 'detail': 'boom'},
        'q:exact': {'ok': True, 'bytes': b'<http://x/s> <http://x/p> "o" .\n'},
    }
    row = tool.score_c14n(cases, produced)
    assert row['cases'] == 4
    assert (row['parsed'], row['exact'], row['normalised']) == (3, 2, 3)
    assert row['bySuite']['rdf-n-triples'] == {
        'cases': 3, 'parsed': 2, 'exact': 1, 'normalised': 2,
    }
    assert row['bySuite']['rdf-n-quads'] == {
        'cases': 1, 'parsed': 1, 'exact': 1, 'normalised': 1,
    }
    kinds = {(sample['id'], sample['kind']) for sample in row['samples']}
    assert ('t:newline', 'trailing-newline') in kinds
    assert ('t:error', 'parse-error') in kinds


def test_score_rdfxml12_compares_graphs_and_records_negative_rejections(tmp_path, tool, w3c):
    expected = tmp_path / 'expected.nt'
    expected.write_text('<http://x/s> <http://x/p> "o" .\n', encoding='utf-8')
    cases = [
        {'id': 'a', 'resultPath': str(expected)},
        {'id': 'b', 'resultPath': str(expected)},
        {'id': 'c', 'resultPath': str(expected)},
    ]
    produced = {
        'a': {'ok': True, 'bytes': b'<http://x/s> <http://x/p> "o" .\n'},
        'b': {'ok': True, 'bytes': b'_:b0 <http://x/p> "o" .\n_:b1 <http://x/q> "v" .\n'},
        'c': {'ok': False, 'detail': 'rejected'},
    }
    rejected = {'cases': 2, 'rejected': 1}
    row = tool.score_rdfxml12(cases, produced, rejected, w3c)
    assert row['cases'] == 3
    assert row['parsed'] == 2
    assert row['isomorphic'] == 1
    assert row['negativeSyntax'] == {'cases': 2, 'rejected': 1}
    assert [sample['id'] for sample in row['samples']] == ['b', 'c']
    assert row['samples'][0]['kind'] == 'not-isomorphic'
    assert row['samples'][1]['kind'] == 'parse-error'


def test_oracle_versions_records_absent_oracles_by_name(tool):
    versions = tool.oracle_versions(None)
    assert versions['rdflib'] == {'available': True, 'version': tool.rdflib.__version__}
    assert versions['jena']['available'] is False
    assert 'reason' in versions['jena']
    assert versions['rdf4j']['available'] is False
    assert 'RDF 1.2' in versions['rdf4j']['reason']


def test_manifest_cases_match_the_reading(corpus, tool, w3c):
    cases = w3c.c14n_cases(corpus)
    assert len(cases) == 82
    assert sum(1 for case in cases if case['suite'] == 'rdf-n-triples') == 41
    assert sum(1 for case in cases if case['suite'] == 'rdf-n-quads') == 41
    eval_cases, negative_cases = tool.rdfxml12_cases(corpus, w3c)
    assert len(eval_cases) == 29
    assert len(negative_cases) == 2


def test_committed_evidence_records_both_readings():
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    c14n = evidence['c14n']
    assert c14n['cases'] == 82
    assert set(c14n['oracles']) == {'jena', 'rdflib'}
    jena = c14n['oracles']['jena']
    assert (jena['parsed'], jena['exact'], jena['normalised']) == (82, 64, 64)
    assert jena['bySuite']['rdf-n-triples']['exact'] == 31
    assert jena['bySuite']['rdf-n-quads']['exact'] == 33
    rdflib = c14n['oracles']['rdflib']
    assert (rdflib['parsed'], rdflib['exact'], rdflib['normalised']) == (66, 20, 44)
    assert rdflib['bySuite']['rdf-n-triples']['exact'] == 20
    assert rdflib['bySuite']['rdf-n-quads']['normalised'] == 24
    for oracle in (jena, rdflib):
        assert sum(row['cases'] for row in oracle['bySuite'].values()) == 82
        assert sum(row['exact'] for row in oracle['bySuite'].values()) == oracle['exact']

    graphs = evidence['rdfxml12']
    assert graphs['cases'] == 29
    assert graphs['negativeSyntaxCases'] == 2
    jena_graphs = graphs['oracles']['jena']
    assert (jena_graphs['parsed'], jena_graphs['isomorphic']) == (29, 27)
    assert jena_graphs['negativeSyntax'] == {'cases': 2, 'rejected': 2}
    assert [sample['id'] for sample in jena_graphs['samples']] == [
        'rdf12-xml-dir-02',
        'rdf12-xml-tt-01',
    ]
    rdflib_graphs = graphs['oracles']['rdflib']
    assert (rdflib_graphs['parsed'], rdflib_graphs['isomorphic']) == (23, 2)
    assert rdflib_graphs['negativeSyntax'] == {'cases': 2, 'rejected': 0}
    assert evidence['oracles']['rdf4j']['available'] is False


@pytest.mark.skipif(
    os.environ.get('CORTEX_COMPETITOR_LIVE') != '1',
    reason='set CORTEX_COMPETITOR_LIVE=1 to run the RDF 1.2 oracles',
)
def test_live_reading_matches_the_committed_evidence(corpus, tool, w3c):
    reading = tool.measure(Path(corpus), w3c)
    committed = json.loads(COMMITTED.read_text(encoding='utf-8'))
    for section in ('c14n', 'rdfxml12'):
        for oracle, row in reading[section].get('oracles', {}).items():
            for key in ('cases', 'parsed', 'exact', 'normalised', 'isomorphic'):
                if key in row:
                    assert row[key] == committed[section]['oracles'][oracle][key], (section, oracle, key)
