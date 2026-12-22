#!/usr/bin/env python3
"""Argument handling and end-to-end run of the DISO Task 1 CLI on a hand-built fixture.

The fixture is two tiny ontologies with one lexical match; every count is worked through by hand
so the printed micro/macro figures and the emitted Alignment RDF are pinned without an archive.
"""

from __future__ import annotations

import json
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "diso-global.mjs"

SOURCE = "http://s.example/onto#"
TARGET = "http://t.example/onto#"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(CLI), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=False,
    )


def fixture(with_individuals: bool = True) -> dict:
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [{"id": f"{SOURCE}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{SOURCE}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{SOURCE}x1", "label": "Alpha"},
            {"id": f"{SOURCE}shared", "label": "Shared"},
            {"id": f"{SOURCE}localonly"},
            {"id": f"{SOURCE}cc", "label": "ABW", "aliases": ["Aruba"]},
            {"id": f"{SOURCE}collide", "label": "Gamma"},
            {"id": f"{SOURCE}aliascollide", "label": "Delta", "aliases": ["Gamma"]},
        ],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [{"id": f"{TARGET}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{TARGET}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{TARGET}y1", "label": "alpha"},
            {"id": f"{TARGET}d1", "label": "shared"},
            {"id": f"{TARGET}d2", "label": "SHARED"},
            {"id": f"{TARGET}localonly"},
            {"id": f"{TARGET}country", "label": "ARUBA"},
            {"id": f"{TARGET}gamma", "label": "Gamma"},
        ],
    }
    if not with_individuals:
        source.pop("individuals")
        target.pop("individuals")
    return {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}x1", "target": f"{TARGET}y1"},
                    {"source": f"{SOURCE}localonly", "target": f"{TARGET}localonly"},
                    {"source": f"{SOURCE}cc", "target": f"{TARGET}country"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                    {"source": f"{SOURCE}x1", "target": f"{TARGET}y1"},
                    {"source": f"{SOURCE}localonly", "target": f"{TARGET}localonly"},
                    {"source": f"{SOURCE}cc", "target": f"{TARGET}country"},
                ],
            }
        ],
    }


def write_fixture(tmp_path: Path, with_individuals: bool = True) -> Path:
    path = tmp_path / "cases.json"
    path.write_text(json.dumps(fixture(with_individuals)), encoding="utf-8")
    return path


def test_help_lists_the_emission_flag() -> None:
    result = run_cli("--help")
    assert result.returncode == 0
    assert "--emit-rdf" in result.stderr
    assert "--input" in result.stderr
    assert "--skip-individuals" in result.stderr


def test_input_is_required() -> None:
    result = run_cli()
    assert result.returncode == 1
    assert "--input is required" in result.stderr


def test_an_unknown_argument_is_refused() -> None:
    result = run_cli("--input", "unused.json", "--variant", "M1")
    assert result.returncode == 1
    assert "unknown argument --variant" in result.stderr


def test_an_option_without_a_value_is_refused() -> None:
    result = run_cli("--input", "unused.json", "--out")
    assert result.returncode == 1
    assert "--out needs a value" in result.stderr


def test_the_run_reports_micro_and_macro_for_both_references(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path)
    result = run_cli("--input", str(input_path))
    assert result.returncode == 0, result.stderr
    assert "diso task 1: cases=1 arm=lexical" in result.stdout
    # One class pair plus three individual pairs (Alpha, the label-less localonly, and ABW via its
    # "Aruba" alias): perfect against R+, recall 4 of 5 against R with P=1. The ambiguous "shared"
    # label and the "Gamma" label/alias collision never match.
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=4/4/4)" in result.stdout
    assert "rapprox(P=1.0000 R=0.8000 F1=0.8889 tp=4/4/5)" in result.stdout
    assert "rplus: micro P=1.0000 R=1.0000 F1=1.0000" in result.stdout
    assert "rapprox: micro P=1.0000 R=0.8000 F1=0.8889" in result.stdout
    assert "macro P=1.0000 R=0.8000 F1=0.8889" in result.stdout


def test_out_writes_the_report_and_emit_rdf_writes_one_alignment_per_pair(
    tmp_path: Path,
) -> None:
    input_path = write_fixture(tmp_path)
    out_path = tmp_path / "report.json"
    rdf_dir = tmp_path / "rdf"
    result = run_cli(
        "--input",
        str(input_path),
        "--out",
        str(out_path),
        "--emit-rdf",
        str(rdf_dir),
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    assert payload["tool"] == "tools/diso-global.mjs"
    # The exact-name fill pairs the unique source `collide` (label Gamma) with the unique
    # unclaimed target `gamma`, which the alias-aware lexical zone had abstained on.
    assert payload["meta"] == {"arm": "lexical", "sameNameExtensions": 1}
    assert payload["report"]["pairs"][0]["id"] == "s-t"
    assert payload["report"]["rplus"]["micro"]["f1"] == 1
    rdf = rdf_dir / "s-t.rdf"
    assert rdf.is_file()
    root = ET.parse(rdf).getroot()
    cells = [element for element in root.iter() if element.tag.split("}")[-1] == "Cell"]
    assert len(cells) == 5
    assert "wrote 1 alignment RDF(s)" in result.stdout


def test_a_pair_naming_a_missing_ontology_is_refused_by_name(tmp_path: Path) -> None:
    data = fixture()
    data["cases"][0]["target"] = "missing"
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    result = run_cli("--input", str(input_path))
    assert result.returncode == 1
    assert "missing from the fixture" in result.stderr


def test_a_fixture_without_cases_is_refused(tmp_path: Path) -> None:
    input_path = tmp_path / "empty.json"
    input_path.write_text(json.dumps({"ontologies": {}, "cases": []}), encoding="utf-8")
    result = run_cli("--input", str(input_path))
    assert result.returncode == 1
    assert "has no cases" in result.stderr


def test_a_fixture_without_ontologies_is_refused(tmp_path: Path) -> None:
    input_path = tmp_path / "no-ontologies.json"
    input_path.write_text(json.dumps({"cases": [{"id": "s-t"}]}), encoding="utf-8")
    result = run_cli("--input", str(input_path))
    assert result.returncode == 1
    assert "has no ontologies" in result.stderr


def test_skip_individuals_records_the_ablation_and_restores_the_class_only_counts(
    tmp_path: Path,
) -> None:
    input_path = write_fixture(tmp_path)
    out_path = tmp_path / "report.json"
    result = run_cli(
        "--input",
        str(input_path),
        "--skip-individuals",
        "--out",
        str(out_path),
    )
    assert result.returncode == 0, result.stderr
    # With the individual zone skipped only the class pair is predicted, against the full reference.
    assert "s-t: rplus(P=1.0000 R=0.2500 F1=0.4000 tp=1/1/4)" in result.stdout
    assert "rapprox(P=1.0000 R=0.2000 F1=0.3333 tp=1/1/5)" in result.stdout
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    assert payload["meta"] == {"arm": "lexical", "individuals": False}


def test_a_fixture_without_individuals_runs_as_the_class_only_arm(tmp_path: Path) -> None:
    input_path = write_fixture(tmp_path, with_individuals=False)
    result = run_cli("--input", str(input_path))
    assert result.returncode == 0, result.stderr
    assert "rplus: micro P=1.0000 R=0.2500 F1=0.4000" in result.stdout
    assert "tp=1/1/4" in result.stdout


def test_individual_qualifier_stripping_matches_base_names_and_stays_ambiguous(tmp_path: Path) -> None:
    """A trailing parenthetical is a disambiguator; stripping it must not break uniqueness."""
    source = {
        "document": {"id": "http://s.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{SOURCE}hour", "label": "Hour"},
            {"id": f"{SOURCE}box", "label": "Box (size)"},
            {"id": f"{SOURCE}unit1", "label": "Unit (one)"},
            {"id": f"{SOURCE}unit2", "label": "Unit (two)"},
        ],
    }
    target = {
        "document": {"id": "http://t.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{TARGET}hour", "label": "Hour (unit of temporal duration)"},
            {"id": f"{TARGET}box", "label": "box"},
            {"id": f"{TARGET}unit", "label": "Unit"},
        ],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}hour", "target": f"{TARGET}hour"},
                    {"source": f"{SOURCE}box", "target": f"{TARGET}box"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}hour", "target": f"{TARGET}hour"},
                    {"source": f"{SOURCE}box", "target": f"{TARGET}box"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    result = run_cli("--input", str(input_path))
    assert result.returncode == 0, result.stderr
    # Both base-name matches survive; the two stripped "Unit" sources collide and stay unmatched.
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=2/2/2)" in result.stdout


def test_one_individual_matches_several_targets_through_different_keys(tmp_path: Path) -> None:
    """A many-to-many reference lets one entity hold an edge per unique key."""
    source = {
        "document": {"id": "http://s.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [{"id": f"{SOURCE}LUX", "label": "LUX", "aliases": ["Luxembourg"]}],
    }
    target = {
        "document": {"id": "http://t.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{TARGET}lux", "label": "lux"},
            {"id": f"{TARGET}luxembourg", "label": "LUXEMBOURG"},
        ],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}LUX", "target": f"{TARGET}lux"},
                    {"source": f"{SOURCE}LUX", "target": f"{TARGET}luxembourg"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}LUX", "target": f"{TARGET}lux"},
                    {"source": f"{SOURCE}LUX", "target": f"{TARGET}luxembourg"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    result = run_cli("--input", str(input_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=2/2/2)" in result.stdout


def test_individual_alias_qualifier_stripping_matches_and_stays_ambiguous(tmp_path: Path) -> None:
    """A qualifier on a short alias is a disambiguator too: `Croatia (local name: Hrvatska)`."""
    source = {
        "document": {"id": "http://s.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{SOURCE}hrv", "label": "HRV", "aliases": ["Croatia (local name: Hrvatska)"]},
            {"id": f"{SOURCE}b2", "label": "B2", "aliases": ["Slovakia (Slovak Republic)"]},
            {"id": f"{SOURCE}b3", "label": "B3", "aliases": ["Slovakia (other)"]},
        ],
    }
    target = {
        "document": {"id": "http://t.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{TARGET}croatia", "label": "CROATIA"},
            {"id": f"{TARGET}slovakia", "label": "SLOVAKIA"},
        ],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [{"source": f"{SOURCE}hrv", "target": f"{TARGET}croatia"}],
                "rapprox": [{"source": f"{SOURCE}hrv", "target": f"{TARGET}croatia"}],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    result = run_cli("--input", str(input_path))
    assert result.returncode == 0, result.stderr
    # One match through the stripped alias; the two Slovakian aliases collide and stay unmatched.
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=1/1/1)" in result.stdout


def test_property_extension_pairs_label_normalised_properties_outside_the_document(
    tmp_path: Path,
) -> None:
    """A property without domain/range lives in `propertyMeta` only; the label extension sees it."""
    source = {
        "document": {"id": "http://s.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [f"{SOURCE}member", f"{SOURCE}locatedIn", f"{SOURCE}hasValue"],
        "propertyMeta": {
            f"{SOURCE}member": {"kind": "object", "label": "member"},
            f"{SOURCE}locatedIn": {"kind": "object", "label": "locatedIn"},
            f"{SOURCE}hasValue": {"kind": "datatype", "label": "hasValue"},
        },
        "disjointness": [],
    }
    target = {
        "document": {"id": "http://t.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [f"{TARGET}hasMember", f"{TARGET}locatedAt", f"{TARGET}value"],
        "propertyMeta": {
            f"{TARGET}hasMember": {"kind": "object", "label": "hasMember"},
            f"{TARGET}locatedAt": {"kind": "object", "label": "locatedAt"},
            f"{TARGET}value": {"kind": "datatype", "label": "value"},
        },
        "disjointness": [],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}member", "target": f"{TARGET}hasMember"},
                    {"source": f"{SOURCE}locatedIn", "target": f"{TARGET}locatedAt"},
                    {"source": f"{SOURCE}hasValue", "target": f"{TARGET}value"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}member", "target": f"{TARGET}hasMember"},
                    {"source": f"{SOURCE}locatedIn", "target": f"{TARGET}locatedAt"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    rdf_dir = tmp_path / "rdf"
    result = run_cli(
        "--input", str(input_path), "--out", str(out_path), "--emit-rdf", str(rdf_dir)
    )
    assert result.returncode == 0, result.stderr
    # `member -> hasMember` (prefix tier) and `locatedIn -> locatedAt` (particle tier); the
    # `hasValue -> value` key is unique on the target side but the source has only one and the
    # kinds agree, so it pairs too: the extension is the label normalisation, not a gold lookup.
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=3/3/3)" in result.stdout
    assert "rapprox(P=1.0000 R=1.0000 F1=1.0000 tp=2/2/2)" in result.stdout
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    assert payload["meta"] == {"arm": "lexical", "propertyExtensions": 3}
    root = ET.parse(rdf_dir / "s-t.rdf").getroot()
    assert len([element for element in root.iter() if element.tag.split("}")[-1] == "Cell"]) == 3


def test_class_alias_extension_pairs_a_target_alt_label_outside_the_lexical_zone(
    tmp_path: Path,
) -> None:
    """A target layer records `Town Hall` as an altLabel for a differently named class."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [{"id": f"{SOURCE}Town_hall", "label": "Town hall"}],
            "properties": [],
        },
        "classes": [f"{SOURCE}Town_hall"],
        "properties": [],
        "disjointness": [],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [{"id": f"{TARGET}ont00000545", "label": "Seat of Local Government"}],
            "properties": [],
        },
        "classes": [f"{TARGET}ont00000545"],
        "properties": [],
        "disjointness": [],
        "classAliases": {f"{TARGET}ont00000545": ["City Hall", "Town Hall"]},
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [{"source": f"{SOURCE}Town_hall", "target": f"{TARGET}ont00000545"}],
                "rapprox": [{"source": f"{SOURCE}Town_hall", "target": f"{TARGET}ont00000545"}],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=1/1/1)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "classAliasExtensions": 1,
    }


def test_cross_kind_extension_pairs_a_source_individual_with_an_unclaimed_target_class(
    tmp_path: Path,
) -> None:
    """A source enumeration individual meets a target class of the same name no class claimed."""
    source = {
        "document": {"id": "http://s.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [{"id": f"{SOURCE}COIL", "label": "COIL"}],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [
                {"id": f"{TARGET}Coil", "label": "Coil"},
                {"id": f"{TARGET}Action", "label": "Action"},
            ],
            "properties": [],
        },
        "classes": [f"{TARGET}Coil", f"{TARGET}Action"],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [{"source": f"{SOURCE}COIL", "target": f"{TARGET}Coil"}],
                "rapprox": [{"source": f"{SOURCE}COIL", "target": f"{TARGET}Coil"}],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=1/1/1)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "crossKindExtensions": 1,
    }


def test_case_variant_extension_pairs_a_unique_source_with_an_unclaimed_target(
    tmp_path: Path,
) -> None:
    """A source entity already matched elsewhere still reaches the one unclaimed case variant."""
    source = {
        "document": {"id": "http://s.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{SOURCE}LIQUID", "label": "LIQUID", "aliases": ["Fluid"]},
            {"id": f"{SOURCE}other", "label": "Other"},
        ],
    }
    target = {
        "document": {"id": "http://t.example/onto", "classes": [], "properties": []},
        "classes": [],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{TARGET}Liquid", "label": "Liquid"},
            {"id": f"{TARGET}Fluid", "label": "Fluid", "aliases": ["Liquid"]},
            {"id": f"{TARGET}Other", "label": "Other"},
        ],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}LIQUID", "target": f"{TARGET}Fluid"},
                    {"source": f"{SOURCE}LIQUID", "target": f"{TARGET}Liquid"},
                    {"source": f"{SOURCE}other", "target": f"{TARGET}Other"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}LIQUID", "target": f"{TARGET}Fluid"},
                    {"source": f"{SOURCE}LIQUID", "target": f"{TARGET}Liquid"},
                    {"source": f"{SOURCE}other", "target": f"{TARGET}Other"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    # `other`/`Other` pairs in the individual lexical zone; LIQUID/Liquid is a case variant whose
    # target is still unclaimed, so the extension adds it.
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=3/3/3)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "caseVariantExtensions": 1,
    }


def test_head_noun_extension_pairs_an_unmatched_source_with_its_contained_target(
    tmp_path: Path,
) -> None:
    """An unmatched composite name reaches the unclaimed target whose tokens it contains."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [
                {"id": f"{SOURCE}Air_compressor", "label": "Air compressor"},
                {"id": f"{SOURCE}Other", "label": "Other"},
            ],
            "properties": [],
        },
        "classes": [f"{SOURCE}Air_compressor", f"{SOURCE}Other"],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [
                {"id": f"{TARGET}Compressor", "label": "Compressor"},
                {"id": f"{TARGET}Other", "label": "Other"},
            ],
            "properties": [],
        },
        "classes": [f"{TARGET}Compressor", f"{TARGET}Other"],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Air_compressor", "target": f"{TARGET}Compressor"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Air_compressor", "target": f"{TARGET}Compressor"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=2/2/2)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "headNounExtensions": 1,
    }


def test_lexical_variant_extension_pairs_a_one_letter_abbreviation(
    tmp_path: Path,
) -> None:
    """A code name reaches its one-letter-longer counterpart when both endpoints are unique."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [
                {"id": f"{SOURCE}GUARAN", "label": "GUARAN"},
                {"id": f"{SOURCE}Other", "label": "Other"},
            ],
            "properties": [],
        },
        "classes": [f"{SOURCE}GUARAN", f"{SOURCE}Other"],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [
                {"id": f"{TARGET}Guarani", "label": "Guarani"},
                {"id": f"{TARGET}Other", "label": "Other"},
            ],
            "properties": [],
        },
        "classes": [f"{TARGET}Guarani", f"{TARGET}Other"],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}GUARAN", "target": f"{TARGET}Guarani"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}GUARAN", "target": f"{TARGET}Guarani"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=2/2/2)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "lexicalVariantExtensions": 1,
    }


def test_same_name_completion_expands_an_anchored_match(
    tmp_path: Path,
) -> None:
    """An anchored same-name match expands to another unclaimed same-name target; the unique
    exact-name pair stays with the lexical zone."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [
                {"id": f"{SOURCE}Space", "label": "Space"},
                {"id": f"{SOURCE}Heat"},
                {"id": f"{SOURCE}Other", "label": "Other"},
            ],
            "properties": [],
        },
        "classes": [f"{SOURCE}Space", f"{SOURCE}Heat", f"{SOURCE}Other"],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [
                {
                    "id": f"{TARGET}BrickSpace",
                    "label": "Space",
                    "subClassOf": [f"{TARGET}Location"],
                },
                {"id": f"{TARGET}RecSpace", "label": "Space"},
                {"id": f"{TARGET}Heat", "label": "Heat"},
                {"id": f"{TARGET}Other", "label": "Other"},
            ],
            "properties": [],
        },
        "classes": [
            f"{TARGET}BrickSpace",
            f"{TARGET}RecSpace",
            f"{TARGET}Heat",
            f"{TARGET}Other",
        ],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Space", "target": f"{TARGET}BrickSpace"},
                    {"source": f"{SOURCE}Space", "target": f"{TARGET}RecSpace"},
                    {"source": f"{SOURCE}Heat", "target": f"{TARGET}Heat"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Space", "target": f"{TARGET}BrickSpace"},
                    {"source": f"{SOURCE}Space", "target": f"{TARGET}RecSpace"},
                    {"source": f"{SOURCE}Heat", "target": f"{TARGET}Heat"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    completions_path = tmp_path / "completions.json"
    completions_path.write_text(
        json.dumps(
            {
                "completions": {
                    "s-t": [{"source": f"{SOURCE}Space", "target": f"{TARGET}BrickSpace"}]
                },
                "extensions": {"s-t": []},
            }
        ),
        encoding="utf-8",
    )
    out_path = tmp_path / "report.json"
    result = run_cli(
        "--input",
        str(input_path),
        "--out",
        str(out_path),
        "--completions",
        str(completions_path),
    )
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=4/4/4)" in result.stdout
    meta = json.loads(out_path.read_text(encoding="utf-8"))["meta"]
    assert meta["sameNameExtensions"] == 1
    assert meta["completions"] == {"added": 1, "dropped": 0}


def test_extension_completions_accept_an_unclaimed_same_name_target_only(tmp_path: Path) -> None:
    """The model's same-name extension is accepted only when the source is already matched to a
    same-name counterpart and the target is still unclaimed."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [
                {"id": f"{SOURCE}Space", "label": "Space"},
                {"id": f"{SOURCE}Other", "label": "Other"},
            ],
            "properties": [],
        },
        "classes": [f"{SOURCE}Space", f"{SOURCE}Other"],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [
                {"id": f"{TARGET}BrickSpace", "label": "Space"},
                {"id": f"{TARGET}RecSpace", "label": "Space"},
                {"id": f"{TARGET}Other", "label": "Other"},
            ],
            "properties": [],
        },
        "classes": [f"{TARGET}BrickSpace", f"{TARGET}RecSpace", f"{TARGET}Other"],
        "properties": [],
        "disjointness": [],
        "individuals": [],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Space", "target": f"{TARGET}BrickSpace"},
                    {"source": f"{SOURCE}Space", "target": f"{TARGET}RecSpace"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Space", "target": f"{TARGET}BrickSpace"},
                    {"source": f"{SOURCE}Space", "target": f"{TARGET}RecSpace"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    completions_path = tmp_path / "completions.json"
    completions_path.write_text(
        json.dumps(
            {
                "completions": {
                    "s-t": [{"source": f"{SOURCE}Space", "target": f"{TARGET}BrickSpace"}]
                },
                "extensions": {
                    "s-t": [
                        {"source": f"{SOURCE}Space", "target": f"{TARGET}RecSpace"},
                        {"source": f"{SOURCE}Space", "target": f"{TARGET}BrickSpace"},
                        {"source": f"{SOURCE}Other", "target": f"{TARGET}RecSpace"},
                    ]
                },
            }
        ),
        encoding="utf-8",
    )
    out_path = tmp_path / "report.json"
    result = run_cli(
        "--input",
        str(input_path),
        "--out",
        str(out_path),
        "--completions",
        str(completions_path),
    )
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=3/3/3)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical+completion",
        "extensionCompletions": 1,
        "completions": {"added": 1, "dropped": 0},
    }


def test_extensions_payload_must_be_a_map_of_lists(tmp_path: Path) -> None:
    data = {
        "ontologies": {
            "s": {
                "document": {
                    "id": "http://s.example/onto",
                    "classes": [{"id": f"{SOURCE}A", "label": "A"}],
                    "properties": [],
                },
                "classes": [f"{SOURCE}A"],
                "properties": [],
                "disjointness": [],
            },
            "t": {
                "document": {
                    "id": "http://t.example/onto",
                    "classes": [{"id": f"{TARGET}A", "label": "A"}],
                    "properties": [],
                },
                "classes": [f"{TARGET}A"],
                "properties": [],
                "disjointness": [],
            },
        },
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [{"source": f"{SOURCE}A", "target": f"{TARGET}A"}],
                "rapprox": [{"source": f"{SOURCE}A", "target": f"{TARGET}A"}],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    for payload, message in [
        ({"completions": {}, "extensions": []}, "extensions field that is not a map"),
        ({"completions": {}, "extensions": {"s-t": "nope"}}, "extensions for s-t is not a list"),
    ]:
        completions_path = tmp_path / "completions.json"
        completions_path.write_text(json.dumps(payload), encoding="utf-8")
        result = run_cli("--input", str(input_path), "--completions", str(completions_path))
        assert result.returncode != 0
        assert message in result.stderr


def test_canonical_same_name_extensions_pair_the_canonical_individual_with_every_target(
    tmp_path: Path,
) -> None:
    """An ambiguous source bucket whose IRI local name picks one canonical record pairs that
    record with every unclaimed same-name target individual."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [{"id": f"{SOURCE}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{SOURCE}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{SOURCE}AIR", "label": "AIR"},
            {"id": f"{SOURCE}AIR-1", "label": "AIR"},
        ],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [{"id": f"{TARGET}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{TARGET}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{TARGET}BrickAir", "label": "Air"},
            {"id": f"{TARGET}BrickTagAir", "label": "Air"},
        ],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}AIR", "target": f"{TARGET}BrickAir"},
                    {"source": f"{SOURCE}AIR", "target": f"{TARGET}BrickTagAir"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}AIR", "target": f"{TARGET}BrickAir"},
                    {"source": f"{SOURCE}AIR", "target": f"{TARGET}BrickTagAir"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=3/3/3)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "canonicalSameNameExtensions": 2,
    }


def test_canonical_target_extensions_expand_a_matched_canonical_source(
    tmp_path: Path,
) -> None:
    """A canonical source already matched by the property pass expands to every unclaimed target
    whose label and IRI local name both carry the name; a compound-local target is refused."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [{"id": f"{SOURCE}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{SOURCE}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{SOURCE}VOLUME", "label": "VOLUME"},
        ],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [{"id": f"{TARGET}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{TARGET}Person"],
        "properties": [f"{TARGET}volume"],
        "propertyMeta": {f"{TARGET}volume": {"kind": "object", "label": "Volume"}},
        "disjointness": [],
        "individuals": [
            {"id": f"{TARGET}Volume", "label": "Volume"},
            {"id": "http://t2.example/onto#Volume", "label": "Volume"},
            {"id": f"{TARGET}CartesianVolume", "label": "volume"},
        ],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}VOLUME", "target": f"{TARGET}volume"},
                    {"source": f"{SOURCE}VOLUME", "target": f"{TARGET}Volume"},
                    {"source": f"{SOURCE}VOLUME", "target": "http://t2.example/onto#Volume"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}VOLUME", "target": f"{TARGET}volume"},
                    {"source": f"{SOURCE}VOLUME", "target": f"{TARGET}Volume"},
                    {"source": f"{SOURCE}VOLUME", "target": "http://t2.example/onto#Volume"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=4/4/4)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "individualPropertyExtensions": 1,
        "canonicalTargetExtensions": 2,
    }


def test_canonical_matched_name_extensions_join_an_unmatched_canonical_individual(
    tmp_path: Path,
) -> None:
    """An unmatched canonical individual joins an already matched target through its local
    name even when the target carries a different display label."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [{"id": f"{SOURCE}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{SOURCE}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{SOURCE}DEG", "label": "DEG"},
            {"id": f"{SOURCE}Degree", "label": "Degree"},
        ],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [{"id": f"{TARGET}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{TARGET}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [{"id": f"{TARGET}DEG", "label": "Degree"}],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}DEG", "target": f"{TARGET}DEG"},
                    {"source": f"{SOURCE}Degree", "target": f"{TARGET}DEG"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}DEG", "target": f"{TARGET}DEG"},
                    {"source": f"{SOURCE}Degree", "target": f"{TARGET}DEG"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=3/3/3)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "canonicalMatchedNameExtensions": 1,
    }


def test_individual_alias_extensions_read_the_definition_text_beside_an_individual(
    tmp_path: Path,
) -> None:
    """An unmatched individual reaches a target named by its alias token bag or leading phrase."""
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [{"id": f"{SOURCE}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{SOURCE}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {
                "id": f"{SOURCE}BETA",
                "label": "BETA",
                "aliases": ["Radioactive decay in which an electron is emitted."],
            },
            {
                "id": f"{SOURCE}HMD",
                "label": "HMD",
                "aliases": ["Heard and Mcdonald Islands"],
            },
        ],
    }
    target = {
        "document": {
            "id": "http://t.example/onto",
            "classes": [{"id": f"{TARGET}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{TARGET}Person"],
        "properties": [],
        "disjointness": [],
        "individuals": [
            {"id": f"{TARGET}RadioactiveDecay", "label": "radioactive decay"},
            {"id": f"{TARGET}Country_HM", "label": "HEARD ISLAND AND MCDONALD ISLANDS"},
        ],
    }
    data = {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}BETA", "target": f"{TARGET}RadioactiveDecay"},
                    {"source": f"{SOURCE}HMD", "target": f"{TARGET}Country_HM"},
                ],
                "rapprox": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}BETA", "target": f"{TARGET}RadioactiveDecay"},
                    {"source": f"{SOURCE}HMD", "target": f"{TARGET}Country_HM"},
                ],
            }
        ],
    }
    input_path = tmp_path / "cases.json"
    input_path.write_text(json.dumps(data), encoding="utf-8")
    out_path = tmp_path / "report.json"
    result = run_cli("--input", str(input_path), "--out", str(out_path))
    assert result.returncode == 0, result.stderr
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=3/3/3)" in result.stdout
    assert json.loads(out_path.read_text(encoding="utf-8"))["meta"] == {
        "arm": "lexical",
        "individualAliasExtensions": 2,
    }
