"""The DISO-OAEI Task 1 preparation script: reference parsing, dataset assembly, CLI.

The converters are exercised on miniature ontologies built in a temporary directory, so the
tests need no public archive; the six-pair table, the equivalence filter and the refusal to
silently skip a missing reference are pinned here.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "tools" / "diso-prepare.py"


def _load():
    spec = importlib.util.spec_from_file_location("tool_diso_prepare", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


TINY_OWL = """<?xml version="1.0"?>
<rdf:RDF
    xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
    xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
    xmlns:owl="http://www.w3.org/2002/07/owl#"
    xml:base="http://{name}.example#">
  <owl:Class rdf:ID="Thing"/>
  <owl:Class rdf:ID="Other"/>
</rdf:RDF>
"""


def _write_ontologies(directory: Path, names: tuple[str, ...]) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    for name in names:
        (directory / f"{name}.owl").write_text(TINY_OWL.format(name=name), encoding="utf-8")


def _reference(name: str, cells: str) -> str:
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<rdf:RDF xmlns="http://knowledgeweb.semanticweb.org/heterogeneity/alignment" '
        'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n'
        "<Alignment><map>\n"
        f"{cells}"
        "</map></Alignment></rdf:RDF>\n"
    )


CELL = (
    "<Cell><entity1 rdf:resource=\"http://{name}#Thing\"/>"
    "<entity2 rdf:resource=\"http://{other}#Thing\"/>{relation}</Cell>\n"
)


def test_the_pair_table_names_six_pairs_and_seven_ontologies() -> None:
    module = _load()
    assert len(module.PAIRS) == 6
    ids = [pair[0] for pair in module.PAIRS]
    assert ids == [
        "thinkhome-brick",
        "brick-smartenv",
        "city-brick",
        "jc3iedm-mio",
        "jc3iedm-brick",
        "jc3iedm-facility",
    ]
    assert module.ONTOLOGY_NAMES == (
        "brick",
        "city",
        "facility",
        "jc3iedm",
        "mio",
        "smartenv",
        "thinkhome",
    )


def test_parse_reference_keeps_equivalence_only_dedupes_and_sorts(tmp_path: Path) -> None:
    module = _load()
    path = tmp_path / "x.silver.rdf"
    path.write_text(
        _reference(
            "x",
            CELL.format(name="a", other="b", relation="<relation>=</relation>")
            + CELL.format(name="a", other="b", relation="")
            + CELL.format(name="a", other="c", relation="<relation>&lt;</relation>")
            + '<Cell><entity1 rdf:resource="http://a#Z"/>'
            '<entity2 rdf:resource="http://b#Z"/><relation>==</relation></Cell>\n'
            + '<Cell><entity1 rdf:resource="http://a#Y"/>'
            '<entity2 rdf:resource="http://b#Y"/><relation>equivalence</relation></Cell>\n',
        ),
        encoding="utf-8",
    )
    assert module.parse_equivalence_reference(path) == [
        {"source": "http://a#Thing", "target": "http://b#Thing"},
        {"source": "http://a#Y", "target": "http://b#Y"},
        {"source": "http://a#Z", "target": "http://b#Z"},
    ]


def test_parse_reference_refuses_an_unpaired_cell(tmp_path: Path) -> None:
    module = _load()
    path = tmp_path / "broken.rdf"
    path.write_text(
        _reference("x", '<Cell><entity1 rdf:resource="http://a#A"/></Cell>\n'),
        encoding="utf-8",
    )
    with pytest.raises(SystemExit, match="lacks entity1 or entity2"):
        module.parse_equivalence_reference(path)


def _scaffold(tmp_path: Path):
    ontologies = tmp_path / "ontologies"
    rplus = tmp_path / "rplus"
    rapprox = tmp_path / "rapprox"
    _write_ontologies(ontologies, _load().ONTOLOGY_NAMES)
    rplus.mkdir()
    rapprox.mkdir()
    module = _load()
    for pid, source, target in module.PAIRS:
        (rplus / f"{pid}.silver.rdf").write_text(
            _reference(pid, CELL.format(name=source, other=target, relation="")),
            encoding="utf-8",
        )
        (rapprox / f"{pid}.silver.unrepaired.rdf").write_text(
            _reference(
                pid,
                CELL.format(name=source, other=target, relation="")
                + '<Cell><entity1 rdf:resource="http://'
                + source
                + '#Other"/><entity2 rdf:resource="http://'
                + target
                + '#Other"/></Cell>\n',
            ),
            encoding="utf-8",
        )
    return ontologies, rplus, rapprox


def test_build_carries_both_references_for_every_pair(tmp_path: Path) -> None:
    ontologies, rplus, rapprox = _scaffold(tmp_path)
    module = _load()
    payload = module.build(ontologies, rplus, rapprox)
    assert sorted(payload["ontologies"]) == list(module.ONTOLOGY_NAMES)
    assert [case["id"] for case in payload["cases"]] == sorted(pair[0] for pair in module.PAIRS)
    thinkhome = next(case for case in payload["cases"] if case["id"] == "thinkhome-brick")
    assert thinkhome["source"] == "thinkhome"
    assert thinkhome["target"] == "brick"
    assert thinkhome["rplus"] == [
        {"source": "http://thinkhome#Thing", "target": "http://brick#Thing"}
    ]
    assert len(thinkhome["rapprox"]) == 2


def test_build_refuses_a_missing_reference_file(tmp_path: Path) -> None:
    ontologies, rplus, rapprox = _scaffold(tmp_path)
    (rapprox / "city-brick.silver.unrepaired.rdf").unlink()
    module = _load()
    with pytest.raises(SystemExit, match="missing reference file"):
        module.build(ontologies, rplus, rapprox)


def test_main_writes_the_canonical_fixture_and_reports_counts(tmp_path: Path) -> None:
    ontologies, rplus, rapprox = _scaffold(tmp_path)
    module = _load()
    out = tmp_path / "cases.json"
    module.main(
        [
            "--ontologies",
            str(ontologies),
            "--rplus",
            str(rplus),
            "--rapprox",
            str(rapprox),
            "--out",
            str(out),
        ]
    )
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert len(payload["cases"]) == 6
    assert sum(len(case["rplus"]) for case in payload["cases"]) == 6
    assert sum(len(case["rapprox"]) for case in payload["cases"]) == 12
    text = out.read_text(encoding="utf-8")
    assert text == json.dumps(payload, indent=2, ensure_ascii=False, sort_keys=True) + "\n"


INDIVIDUAL_OWL = """<?xml version="1.0"?>
<rdf:RDF
    xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
    xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
    xmlns:owl="http://www.w3.org/2002/07/owl#"
    xml:base="http://{name}.example#">
  <owl:Class rdf:ID="Thing"/>
  <owl:Class rdf:about="http://{name}.example#Code">
    <owl:oneOf rdf:parseType="Collection">
      <rdf:Description rdf:about="http://{name}.example#Zulu"/>
      <rdf:Description rdf:about="http://{name}.example#Alpha"/>
    </owl:oneOf>
  </owl:Class>
  <owl:NamedIndividual rdf:about="http://{name}.example#alpha">
    <rdf:type rdf:resource="http://{name}.example#Thing"/>
    <rdfs:label>Alpha</rdfs:label>
  </owl:NamedIndividual>
  <owl:NamedIndividual rdf:about="http://{name}.example#abw">
    <rdfs:label>ABW</rdfs:label>
    <rdfs:comment>Aruba</rdfs:comment>
  </owl:NamedIndividual>
  <owl:NamedIndividual rdf:about="http://{name}.example#long">
    <rdfs:comment>This long multi word sentence is not an alias because it exceeds the eighty character cap.</rdfs:comment>
  </owl:NamedIndividual>
</rdf:RDF>
"""


def test_extract_individuals_reads_named_and_enumerated_entities(tmp_path: Path) -> None:
    module = _load()
    directory = tmp_path / "ontologies"
    directory.mkdir()
    (directory / "x.owl").write_text(INDIVIDUAL_OWL.format(name="x"), encoding="utf-8")
    individuals = module.extract_individuals(directory, "x")
    # Enumerated members (owl:oneOf) and named individuals both count; classes never do.
    assert [entry["id"] for entry in individuals] == [
        "http://x.example#Alpha",
        "http://x.example#Zulu",
        "http://x.example#abw",
        "http://x.example#alpha",
        "http://x.example#long",
    ]
    named = next(entry for entry in individuals if entry["id"] == "http://x.example#alpha")
    assert named == {
        "id": "http://x.example#alpha",
        "label": "Alpha",
        "types": ["http://x.example#Thing"],
    }
    # An enumerated member carries no label and no type beyond owl:NamedIndividual, so only its
    # identifier is recorded; the entry is minimal rather than filled with empty fields.
    enumerated = next(entry for entry in individuals if entry["id"] == "http://x.example#Zulu")
    assert enumerated == {"id": "http://x.example#Zulu"}
    # A short single-line comment is an alternate name; a sentence-length comment is not.
    aliased = next(entry for entry in individuals if entry["id"] == "http://x.example#abw")
    assert aliased == {"id": "http://x.example#abw", "label": "ABW", "aliases": ["Aruba"]}
    long_comment = next(entry for entry in individuals if entry["id"] == "http://x.example#long")
    assert long_comment == {"id": "http://x.example#long"}


def test_build_carries_individuals_for_every_ontology(tmp_path: Path) -> None:
    module = _load()
    ontologies, rplus, rapprox = _scaffold(tmp_path)
    (ontologies / "brick.owl").write_text(INDIVIDUAL_OWL.format(name="brick"), encoding="utf-8")
    payload = module.build(ontologies, rplus, rapprox)
    for ontology in payload["ontologies"].values():
        assert isinstance(ontology["individuals"], list)
    assert [entry["id"] for entry in payload["ontologies"]["brick"]["individuals"]] == [
        "http://brick.example#Alpha",
        "http://brick.example#Zulu",
        "http://brick.example#abw",
        "http://brick.example#alpha",
        "http://brick.example#long",
    ]


def test_build_carries_class_notes_from_the_ontology(tmp_path: Path) -> None:
    module = _load()
    ontologies, rplus, rapprox = _scaffold(tmp_path)
    (ontologies / "brick.owl").write_text(
        """<?xml version="1.0"?>
        <rdf:RDF
            xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
            xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
            xmlns:owl="http://www.w3.org/2002/07/owl#"
            xmlns:skos="http://www.w3.org/2004/02/skos/core#"
            xml:base="http://brick.example#">
          <owl:Class rdf:ID="Thing">
            <skos:definition>A thing.</skos:definition>
          </owl:Class>
        </rdf:RDF>
        """,
        encoding="utf-8",
    )
    payload = module.build(ontologies, rplus, rapprox)
    classes = {
        entry["id"]: entry for entry in payload["ontologies"]["brick"]["document"]["classes"]
    }
    assert classes["http://brick.example#Thing"]["note"] == "A thing."


def test_extract_individuals_prefers_the_english_label_over_other_languages(tmp_path: Path) -> None:
    module = _load()
    directory = tmp_path / "ontologies"
    directory.mkdir()
    (directory / "multi.owl").write_text(
        """<?xml version="1.0"?>
        <rdf:RDF
            xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
            xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
            xmlns:owl="http://www.w3.org/2002/07/owl#"
            xml:base="http://multi.example#">
          <owl:NamedIndividual rdf:about="http://multi.example#second">
            <rdfs:label xml:lang="es">Segundo</rdfs:label>
            <rdfs:label xml:lang="en">Second</rdfs:label>
          </owl:NamedIndividual>
        </rdf:RDF>
        """,
        encoding="utf-8",
    )
    individuals = module.extract_individuals(directory, "multi")
    assert individuals == [{"id": "http://multi.example#second", "label": "Second"}]


def test_build_carries_class_alt_labels_only_for_ontologies_that_declare_them(tmp_path: Path) -> None:
    module = _load()
    ontologies, rplus, rapprox = _scaffold(tmp_path)
    (ontologies / 'facility.owl').write_text(
        """<?xml version="1.0"?>
        <rdf:RDF
            xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
            xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
            xmlns:owl="http://www.w3.org/2002/07/owl#"
            xmlns:skos="http://www.w3.org/2004/02/skos/core#"
            xml:base="http://facility.example#">
          <owl:Class rdf:ID="Seat">
            <rdfs:label>Seat of Local Government</rdfs:label>
            <skos:altLabel>Town Hall</skos:altLabel>
          </owl:Class>
        </rdf:RDF>
        """,
        encoding="utf-8",
    )
    payload = module.build(ontologies, rplus, rapprox)
    assert payload["ontologies"]["facility"]["classAliases"] == {
        "http://facility.example#Seat": ["Town Hall"]
    }
    assert "classAliases" not in payload["ontologies"]["brick"]
