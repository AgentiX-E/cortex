#!/usr/bin/env python3
"""The MemoryAgentBench L4 instrument CLI and its parquet export helper."""

from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "memory-agent-bench.mjs"
PREPARE = REPO / "tools" / "mab-prepare.py"


def _run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(CLI), *args], capture_output=True, text=True, cwd=str(REPO), check=False
    )


def _rows() -> list[dict]:
    return [
        {
            "source": "factconsolidation_sh_6k",
            "context": "0. Alice was born in the city of Paris.\n1. Alice was born in the city of Lyon.",
            "questions": ["Which city was Alice born in?", "What is the sky color?"],
            "answers": [["Lyon"], ["Blue"]],
        },
        {
            "source": "factconsolidation_mh_6k",
            "context": "0. Bob was born in the city of Rome.",
            "questions": ["Which city was Bob born in?"],
            "answers": [["Rome"]],
        },
    ]


def test_cli_scores_both_consolidations_and_writes_report(tmp_path: Path) -> None:
    source = tmp_path / "rows.json"
    out = tmp_path / "report.json"
    source.write_text(json.dumps(_rows()), encoding="utf-8")
    result = _run("--input", str(source), "--out", str(out))
    assert result.returncode == 0, result.stdout + result.stderr
    assert "newest sh: exact=50.00% (1/2)" in result.stdout
    assert "newest mh: exact=100.00% (1/1)" in result.stdout
    assert "oldest sh: exact=0.00% (0/2)" in result.stdout
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert payload["tool"] == "memory-agent-bench"
    assert payload["meta"] == {"rows": 2, "questions": 3, "modelCalls": 0, "costCny": 0}
    assert payload["report"]["newest"]["overall"]["exact"] == 2
    assert payload["report"]["oldest"]["mh"]["exact"] == 1
    assert payload["report"]["oldest"]["sh"]["exact"] == 0


def test_cli_accepts_scalar_answers_and_reports_to_stdout(tmp_path: Path) -> None:
    source = tmp_path / "rows.json"
    rows = _rows()
    rows[0]["answers"] = ["Lyon", "Blue"]
    source.write_text(json.dumps(rows), encoding="utf-8")
    result = _run("--input", str(source))
    assert result.returncode == 0, result.stdout + result.stderr
    assert "wrote" not in result.stdout
    assert "newest all: exact=66.67% (2/3)" in result.stdout


def test_cli_refuses_malformed_rows(tmp_path: Path) -> None:
    source = tmp_path / "bad.json"
    source.write_text(json.dumps([{"source": "x"}]), encoding="utf-8")
    result = _run("--input", str(source))
    assert result.returncode == 1
    assert "row 0 is not" in result.stderr
    empty = tmp_path / "empty.json"
    empty.write_text("[]", encoding="utf-8")
    result = _run("--input", str(empty))
    assert result.returncode == 1
    assert "non-empty" in result.stderr


def test_cli_usage_errors() -> None:
    missing = _run()
    assert missing.returncode == 2
    assert "usage:" in missing.stderr
    unknown = _run("--bogus")
    assert unknown.returncode == 2


def test_prepare_exports_the_four_columns() -> None:
    spec = importlib.util.spec_from_file_location("mab_prepare", PREPARE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    class _Record(dict):
        pass

    class _Frame:
        def iterrows(self):
            yield 0, _Record(
                {
                    "metadata": {"source": "factconsolidation_sh_6k"},
                    "context": "0. A fact.",
                    "questions": ["Q1?"],
                    "answers": [["A1"], "A2"],
                }
            )

    rows = module.rows_from_frame(_Frame())
    assert rows == [
        {
            "source": "factconsolidation_sh_6k",
            "context": "0. A fact.",
            "questions": ["Q1?"],
            "answers": [["A1"], ["A2"]],
        }
    ]
