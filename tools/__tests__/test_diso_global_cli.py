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


def fixture() -> dict:
    source = {
        "document": {
            "id": "http://s.example/onto",
            "classes": [{"id": f"{SOURCE}Person", "label": "Person"}],
            "properties": [],
        },
        "classes": [f"{SOURCE}Person"],
        "properties": [],
        "disjointness": [],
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
    }
    return {
        "ontologies": {"s": source, "t": target},
        "cases": [
            {
                "id": "s-t",
                "source": "s",
                "target": "t",
                "rplus": [{"source": f"{SOURCE}Person", "target": f"{TARGET}Person"}],
                "rapprox": [
                    {"source": f"{SOURCE}Person", "target": f"{TARGET}Person"},
                    {"source": f"{SOURCE}Other", "target": f"{TARGET}Other"},
                ],
            }
        ],
    }


def write_fixture(tmp_path: Path) -> Path:
    path = tmp_path / "cases.json"
    path.write_text(json.dumps(fixture()), encoding="utf-8")
    return path


def test_help_lists_the_emission_flag() -> None:
    result = run_cli("--help")
    assert result.returncode == 0
    assert "--emit-rdf" in result.stderr
    assert "--input" in result.stderr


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
    # One lexical pair: perfect against R+ (1 of 1), recall 1 of 2 against R with P=1.
    assert "s-t: rplus(P=1.0000 R=1.0000 F1=1.0000 tp=1/1/1)" in result.stdout
    assert "rapprox(P=1.0000 R=0.5000 F1=0.6667 tp=1/1/2)" in result.stdout
    assert "rplus: micro P=1.0000 R=1.0000 F1=1.0000" in result.stdout
    assert "rapprox: micro P=1.0000 R=0.5000 F1=0.6667" in result.stdout
    assert "macro P=1.0000 R=0.5000 F1=0.6667" in result.stdout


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
    assert payload["meta"] == {"arm": "lexical"}
    assert payload["report"]["pairs"][0]["id"] == "s-t"
    assert payload["report"]["rplus"]["micro"]["f1"] == 1
    rdf = rdf_dir / "s-t.rdf"
    assert rdf.is_file()
    root = ET.parse(rdf).getroot()
    cells = [element for element in root.iter() if element.tag.split("}")[-1] == "Cell"]
    assert len(cells) == 1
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
