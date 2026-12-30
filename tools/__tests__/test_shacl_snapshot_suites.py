"""The suite table and manifest of the SHACL snapshot converter.

The committed fixtures are the input to the 98/98 SHACL 1.0 reading and to the recorded SHACL 1.2
split; a fixture whose digest no longer matches its manifest measures nothing. Both are verified
here on every commit without the network, and the converter's refusal to drop an unparseable file
is pinned so a suite with RDF 1.2 syntax is reported rather than silently shrunk.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'shacl-core-snapshot.py'


def _load():
    spec = importlib.util.spec_from_file_location('tool_shacl_core_snapshot', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def test_suites_have_distinct_fixtures_and_publication_bases() -> None:
    module = _load()
    assert set(module.SUITES) == {'core', 'core12', 'sparql', 'nodeexpr', 'rules'}
    core, core12, sparql, nodeexpr, rules = (
        module.SUITES['core'],
        module.SUITES['core12'],
        module.SUITES['sparql'],
        module.SUITES['nodeexpr'],
        module.SUITES['rules'],
    )
    assert core['fixture'] == 'shacl-core'
    assert core12['fixture'] == 'shacl12-core'
    assert sparql['fixture'] == 'shacl-sparql'
    assert nodeexpr['fixture'] == 'shacl12-node-expr'
    assert rules['fixture'] == 'shacl12-inference-rules'
    assert len({core['base'], core12['base'], sparql['base'], nodeexpr['base'], rules['base']}) == 5
    assert core12['prefix'] == 'shacl12-test-suite/tests/core/'
    assert sparql['prefix'] == 'data-shapes-test-suite/tests/sparql/'
    assert nodeexpr['prefix'] == 'shacl12-test-suite/tests/node-expr/'
    assert rules['prefix'] == 'shacl12-test-suite/tests/inference-rules/'
    assert module.DEFAULT_SUITE == 'core'


def test_committed_fixtures_match_their_manifests() -> None:
    module = _load()
    assert module.main(['--suite', 'core']) == 0
    assert module.main(['--suite', 'core12']) == 0
    assert module.main(['--suite', 'sparql']) == 0
    assert module.main(['--suite', 'nodeexpr']) == 0
    assert module.main(['--suite', 'rules']) == 0


def test_sparql_fixture_carries_the_pre_binding_and_failure_cases() -> None:
    module = _load()
    fixture = module.ROOT / 'tools' / 'fixtures' / 'shacl-sparql'
    manifest = json.loads((fixture / 'manifest.json').read_text())
    assert len(manifest['files']) == 28
    assert 'unconvertible' not in manifest
    assert manifest['source']['suite'] == 'sparql'
    # A `sht:Failure` expectation is the case shape the reader distinguishes from a report; the
    # fixture must keep at least one, or that branch of the reader would be tested only by a
    # synthetic case while the suite stopped asking for it.
    failure = (fixture / 'nt' / 'pre-binding' / 'unsupported-sparql-001.nt').read_text()
    assert '<http://www.w3.org/ns/shacl-test#Failure>' in failure


def test_core12_manifest_converts_every_file_including_rdf12_syntax() -> None:
    module = _load()
    fixture = module.ROOT / 'tools' / 'fixtures' / 'shacl12-core'
    manifest = json.loads((fixture / 'manifest.json').read_text())
    # Every source file converts. The ten RDF 1.2 files that rdflib rejected are now parsed by the
    # pyoxigraph fallback, so the reading's denominator is all 173 cases the suite declares rather
    # than the 163 that happened to parse.
    assert len(manifest['files']) == 197
    assert 'unconvertible' not in manifest
    deactivated = (fixture / 'nt' / 'misc' / 'deactivated-003.nt').read_text()
    assert '<<( <http://example.com/ns#TestShape> <http://www.w3.org/ns/shacl#datatype> ' in deactivated
    directional = (fixture / 'nt' / 'property' / 'uniqueLang-003.nt').read_text()
    assert '"A"@ar--ltr' in directional
    assert 'unconvertible' not in json.loads(
        (module.ROOT / 'tools' / 'fixtures' / 'shacl-core' / 'manifest.json').read_text()
    )


def test_convert_falls_back_for_rdf12_turtle(tmp_path: Path) -> None:
    module = _load()
    source = tmp_path / 'rdf12.ttl'
    source.write_text(
        '@prefix ex: <http://example.test/> .\n'
        '@prefix sh: <http://www.w3.org/ns/shacl#> .\n'
        'ex:s ex:p "A"@ar--ltr {| sh:message "m" |} .\n'
        'ex:r <http://www.w3.org/1999/02/22-rdf-syntax-ns#reifies> <<( ex:s ex:p ex:o )>> .\n',
        encoding='utf-8',
    )
    text, size = module.convert(source, 'rdf12.ttl', 'https://example.test/')
    assert size == 4
    assert '<<( <http://example.test/s> <http://example.test/p> <http://example.test/o> )>>' in text
    assert '"A"@ar--ltr' in text
    assert 'shacl#message> "m"' in text
    # Blank-node labels are content-addressed, so a second conversion produces identical bytes.
    assert module.convert(source, 'rdf12.ttl', 'https://example.test/')[0] == text


def test_build_records_an_unparseable_source_file(tmp_path: Path, monkeypatch) -> None:
    module = _load()
    source = tmp_path / 'source' / 'broken'
    source.mkdir(parents=True)
    (source / 'broken.ttl').write_text('this is not turtle', encoding='utf-8')

    # The failure is injected rather than made by feeding real Turtle: the verify job of
    # `tools/__tests__` runs without rdflib, and a test that needs a converter to prove the
    # recorder works would fail there while passing on a machine that has it installed.
    def refuse(path, relative, base):
        raise ValueError(f'unparseable {relative}')

    monkeypatch.setattr(module, 'convert', refuse)
    manifest = module.build(tmp_path, 'https://example.test/')
    assert manifest['files'] == {}
    assert 'broken/broken.ttl' in manifest['unconvertible']
    assert 'unparseable broken/broken.ttl' in manifest['unconvertible']['broken/broken.ttl']['error']


def test_rules_fixture_covers_the_inference_rules_suite_and_its_rdfs_subsuite() -> None:
    module = _load()
    fixture = module.ROOT / 'tools' / 'fixtures' / 'shacl12-inference-rules'
    manifest = json.loads((fixture / 'manifest.json').read_text())
    assert len(manifest['files']) == 59
    assert 'unconvertible' not in manifest
    assert manifest['source']['suite'] == 'rules'
    assert manifest['source']['directory'] == 'shacl12-test-suite/tests/inference-rules'
    # The fixture keeps the nested rdfs/ subsuite and both expectations an `sht:Infer` entry can
    # carry: a list of triples and a `sht:Failure` marker.
    assert (fixture / 'source' / 'rdfs' / 'rdfs.rules.ttl').exists()
    assert (fixture / 'nt' / 'rdfs' / 'rdfs.rules.nt').exists()
    failure = (fixture / 'nt' / 'rectangle-deactivated.nt').read_text()
    assert 'shacl-test#Infer' in failure
