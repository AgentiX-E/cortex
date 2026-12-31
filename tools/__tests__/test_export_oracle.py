#!/usr/bin/env python3
"""The export acceptance reading: the eight exporter gaps read back by foreign implementations.

`tools/export-oracle.py` hands every exporter that used to rest only on in-repository byte tests
to an independent reader (`OWL API`, `rdflib`, `pyshacl`, Python's `csv`, an independent TSV
unescaper and the official OBO Graphs JSON Schema). These tests run the readers that need no JVM
on every checkout, keep the OWL API half opt-in (`CORTEX_OWLAPI_LIVE=1` with a JDK and the
libraries listed in `tools/owlapi-oracle/OWLOracle.java`), and pin the committed reading in
`cortex-docs/evidence/export-acceptance.json` so a dropped format or a changed OWL summary fails
here instead of drifting silently.
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'export-oracle.py'
DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'export-acceptance.json'

EXPECTED_FORMATS = [
    'owl-functional',
    'owl-xml',
    'manchester',
    'skos',
    'shacl',
    'csv',
    'tsv',
    'obo-graphs-json',
]

EXPECTED_OWL_SUMMARY = {
    'ontology': 'http://example.org/onto',
    'classes': 3,
    'objectProperties': 1,
    'dataProperties': 1,
    'annotationProperties': 3,
    'individuals': 1,
    'subclassAxioms': 1,
    'disjointAxioms': 1,
    'annotationAssertions': 3,
    'functionalObject': 1,
    'functionalData': 1,
    'objectDomain': 1,
    'objectRange': 1,
    'dataDomain': 1,
    'dataRange': 1,
    'classAssertions': 1,
    'axiomCount': 21,
}


def _load():
    spec = importlib.util.spec_from_file_location('tool_export_oracle', SCRIPT)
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


@pytest.fixture(scope='module')
def artifacts(tool) -> dict:
    dist = REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js'
    if not dist.is_file():
        pytest.skip('built cortex-io dist unavailable')
    return tool.node_artifacts()


def test_skos_export_is_isomorphic_to_the_input_scheme(tool, artifacts: dict) -> None:
    checks = tool.check_skos(artifacts['skos'], artifacts)
    assert checks == {'triples': 15, 'isomorphic': True}


def test_shacl_export_validates_conforming_and_rejects_violating_data(tool, artifacts: dict) -> None:
    checks = tool.check_shacl(artifacts['shacl'])
    assert checks['conformsConforming'] is True
    assert checks['conformsViolating'] is False
    assert checks['violatedPaths'] == ['email', 'name']
    assert checks['resultNodes'] >= 2


def test_csv_export_round_trips_through_python_csv(tool, artifacts: dict) -> None:
    checks = tool.check_csv(artifacts['csv'], artifacts)
    assert checks == {'rows': 5, 'columns': 3, 'crlf': True}


def test_tsv_export_round_trips_through_the_independent_unescaper(tool, artifacts: dict) -> None:
    checks = tool.check_tsv(artifacts['tsv'], artifacts)
    assert checks == {'rows': 5, 'columns': 3, 'escaped': True}
    assert tool.unescape_tsv(r'a\tb\nc\rd\\e') == 'a\tb\nc\rd\\e'
    assert tool.unescape_tsv('unknown\\x stays') == 'unknown\\x stays'


def test_obo_graphs_export_validates_against_the_official_schema(tool, artifacts: dict) -> None:
    checks = tool.check_obographs(artifacts['oboGraphs'], artifacts)
    assert checks == {'schemaValid': True, 'nodes': 3, 'edges': 2}


def test_obographs_schema_rejects_a_malformed_document(tool, artifacts: dict) -> None:
    """The schema check must fail on a wrong node type, not pass vacuously."""
    document = json.loads(artifacts['oboGraphs'])
    document['graphs'][0]['nodes'][0]['type'] = 42
    with pytest.raises(Exception, match='42|not of type'):
        tool.check_obographs(json.dumps(document), artifacts)


def test_committed_reading_pins_every_gap_format() -> None:
    reading = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert [row['format'] for row in reading['formats']] == EXPECTED_FORMATS
    assert reading['totals'] == {'formats': 8, 'passed': 8, 'notRun': []}
    by_format = {row['format']: row for row in reading['formats']}
    for name in ('owl-functional', 'owl-xml', 'manchester'):
        assert by_format[name]['checks'] == EXPECTED_OWL_SUMMARY
        assert by_format[name]['reader'] == 'OWL API 5.5.0'
    assert reading['readers']['owlapi'] == {'available': True, 'version': '5.5.0'}
    assert by_format['skos']['checks'] == {'triples': 15, 'isomorphic': True}
    assert by_format['csv']['checks'] == {'rows': 5, 'columns': 3, 'crlf': True}
    assert by_format['tsv']['checks'] == {'rows': 5, 'columns': 3, 'escaped': True}
    assert by_format['obo-graphs-json']['checks'] == {
        'schemaValid': True,
        'nodes': 3,
        'edges': 2,
    }


def _owl_live_ready(tool) -> bool:
    return (
        os.environ.get('CORTEX_OWLAPI_LIVE') == '1'
        and tool.find_jdk() is not None
        and tool.find_owlapi() is not None
    )


@pytest.mark.skipif(os.environ.get('CORTEX_OWLAPI_LIVE') != '1', reason='OWL API run is opt-in')
def test_owl_exports_parse_with_owl_api(tool, artifacts: dict) -> None:
    if not _owl_live_ready(tool):
        pytest.skip('JDK or OWL API libraries are unavailable')
    owl = tool.owl_readings(artifacts)
    assert owl['available'] is True
    for name in ('owl-functional', 'owl-xml', 'manchester'):
        assert owl['summaries'][name] == EXPECTED_OWL_SUMMARY


@pytest.mark.skipif(os.environ.get('CORTEX_OWLAPI_LIVE') != '1', reason='OWL API run is opt-in')
def test_live_regeneration_matches_committed_reading(tool, artifacts: dict) -> None:
    if not _owl_live_ready(tool):
        pytest.skip('JDK or OWL API libraries are unavailable')
    reading = tool.build_reading(artifacts)
    assert tool.render(reading) == COMMITTED.read_text(encoding='utf-8')
