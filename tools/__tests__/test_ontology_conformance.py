"""Tests for tools/ontology-conformance.mjs — the consumer-run kernel conformance kit.

The kit is the executable half of the generic consumer contract: one JSON input, the full chain
(checkDl -> compileOntology -> snapshot -> compose/trial/register/freeze -> compileKernel ->
verifyKernelDigest -> executeKernel), one deterministic JSON report. These tests pin the report on
the committed neutral fixture, its determinism, and the refusal paths a broken input has to hit.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
KIT = REPO / "tools" / "ontology-conformance.mjs"
FIXTURE = REPO / "tools" / "ontology-conformance.fixture.json"
HEX64 = re.compile(r"^[0-9a-f]{64}$")


def run(*args: str, cwd: Path = REPO) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(KIT), *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_the_neutral_fixture_completes_the_chain() -> None:
    result = run()
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads(result.stdout)
    assert report["kit"] == "cortex-ontology-conformance/1"
    assert report["ok"] is True
    assert HEX64.match(report["fingerprint"])
    assert HEX64.match(report["kernelId"])
    assert report["digestVerified"] is True
    assert report["generation"] == 0
    assert report["dl"] == {"ok": True}
    assert report["snapshot"]["records"] == 4
    assert report["snapshot"]["quarantined"] == 0
    assert report["catalog"]["entries"] == 1
    assert len(report["functions"]) == 1
    assert report["functions"][0]["name"] == "orders_placed_by"
    assert report["functions"][0]["stable"] is True
    execution = report["execution"]
    assert execution["ok"] is True
    assert execution["code"] is None
    assert execution["rows"] == [{"id": "Order/o-1", "orderNumber": "A-1"}]
    span = execution["span"]
    assert span["kernelId"] == report["kernelId"]
    assert span["refused"] is False
    assert span["rows"] == 1
    assert span["operators"] == [
        "filter_relation_connected",
        "lookup_entities",
        "project_properties",
    ]
    assert span["repairs"] == []
    assert span["tick"] == 1
    assert span["ticks"] == 3


def test_the_report_is_deterministic() -> None:
    first = run()
    second = run()
    assert first.returncode == 0 and second.returncode == 0
    assert first.stdout == second.stdout


def test_a_datatype_range_outside_the_shared_set_is_refused(tmp_path: Path) -> None:
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    fixture["document"]["properties"][1]["range"] = "urn:example:NotADatatype"
    with_path = tmp_path / "tampered.json"
    with_path.write_text(json.dumps(fixture), encoding="utf-8")
    result = run("--input", str(with_path))
    assert result.returncode == 1, result.stdout + result.stderr
    report = json.loads(result.stdout)
    assert report["kit"] == "cortex-ontology-conformance/1"
    assert report["ok"] is False
    assert report["stage"] == "checkDl"
    assert report["code"] == "unknown-datatype"


def test_an_input_with_no_document_fails_at_the_envelope(tmp_path: Path) -> None:
    path = tmp_path / "empty.json"
    path.write_text("{}", encoding="utf-8")
    result = run("--input", str(path))
    assert result.returncode == 2, result.stdout + result.stderr
    report = json.loads(result.stdout)
    assert report["ok"] is False
    assert report["stage"] == "input"
    assert report["code"] == "missing-document"


def test_a_missing_input_file_is_a_usage_error(tmp_path: Path) -> None:
    result = run("--input", str(tmp_path / "absent.json"))
    assert result.returncode == 2
    assert "not found" in result.stderr
