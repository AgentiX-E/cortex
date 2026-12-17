#!/usr/bin/env python3
"""Argument handling of the OAEI competitor readout CLI, exercised without network or data."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "oaei-competitors.mjs"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(CLI), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=False,
    )


def test_help_lists_the_input_and_variant_flags() -> None:
    result = run_cli("--help")
    assert result.returncode == 0
    assert "--input" in result.stderr
    assert "--variants" in result.stderr


def test_input_is_required_and_arguments_are_validated() -> None:
    missing = run_cli("--label", "ra1")
    assert missing.returncode == 1
    assert "--input is required" in missing.stderr

    unknown = run_cli("--input", "unused.json", "--mystery", "1")
    assert unknown.returncode == 1
    assert "unknown argument --mystery" in unknown.stderr

    novalue = run_cli("--input")
    assert novalue.returncode == 1
    assert "--input needs a value" in novalue.stderr


def test_variants_must_be_distinct_known_values() -> None:
    for value in ("M1,M9", "M1,M1", ""):
        result = run_cli("--input", "unused.json", "--variants", value)
        assert result.returncode == 1, value
        assert "--variants must list distinct M1, M2 or M3 entries" in result.stderr, value


def test_fixture_without_submissions_is_refused(tmp_path: Path) -> None:
    fixture = tmp_path / "cases.json"
    fixture.write_text(json.dumps({"ontologies": {}, "cases": []}), encoding="utf-8")
    result = run_cli("--input", str(fixture))
    assert result.returncode == 1
    assert "input fixture has no submissions" in result.stderr
