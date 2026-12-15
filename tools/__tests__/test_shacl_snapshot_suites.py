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
    assert set(module.SUITES) == {'core', 'core12'}
    core, core12 = module.SUITES['core'], module.SUITES['core12']
    assert core['fixture'] == 'shacl-core'
    assert core12['fixture'] == 'shacl12-core'
    assert core['base'] != core12['base']
    assert core12['prefix'] == 'shacl12-test-suite/tests/core/'
    assert module.DEFAULT_SUITE == 'core'


def test_committed_fixtures_match_their_manifests() -> None:
    module = _load()
    assert module.main(['--suite', 'core']) == 0
    assert module.main(['--suite', 'core12']) == 0


def test_core12_manifest_records_the_unconvertible_files_instead_of_hiding_them() -> None:
    module = _load()
    manifest = json.loads((module.ROOT / 'tools' / 'fixtures' / 'shacl12-core' / 'manifest.json').read_text())
    assert len(manifest['files']) == 187
    assert len(manifest['unconvertible']) == 10
    # The annotation syntax and triple terms are RDF 1.2 Turtle, which rdflib 7.5 does not parse;
    # these are the names the split report has to keep visible as its excluded denominator.
    assert 'misc/deactivated-003.ttl' in manifest['unconvertible']
    assert 'property/nodeKind-002.ttl' in manifest['unconvertible']
    assert all(entry['error'] and entry['blob'] for entry in manifest['unconvertible'].values())
    assert 'unconvertible' not in json.loads(
        (module.ROOT / 'tools' / 'fixtures' / 'shacl-core' / 'manifest.json').read_text()
    )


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
