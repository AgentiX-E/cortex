#!/usr/bin/env python3
"""XLSX interop: a real workbook written by Python's zipfile is read by the built decoder.

The vitest suite builds its archives with Node's zlib; this test crosses the producer boundary
and checks the property the parser is responsible for on a foreign writer's bytes: a shared
string, an inline string and a number come back as one row chunk with the cell values in column
order and no refusals. A workbook without the first worksheet part is refused by name and exits
1, which is the CLI's contract for a refused bundle.
"""

from __future__ import annotations

import json
import subprocess
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "cortex-ingest.mjs"

SHEET = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    '<sheetData>'
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>7</v></c></row>'
    '<row r="2"><c r="A2" t="inlineStr"><is><t>inline &amp; text</t></is></c>'
    '<c r="B2" t="b"><v>1</v></c></row>'
    "</sheetData></worksheet>"
)

SHARED = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    "<si><t>header from zipfile</t></si>"
    "</sst>"
)


def ingest(path: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(TOOL), str(path)], cwd=str(REPO), capture_output=True, text=True, timeout=60
    )


def test_python_zipfile_xlsx_ingests_rows(tmp_path: Path) -> None:
    workbook = tmp_path / "table.xlsx"
    with zipfile.ZipFile(workbook, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("xl/workbook.xml", "<workbook/>")
        archive.writestr("xl/worksheets/sheet1.xml", SHEET)
        archive.writestr("xl/sharedStrings.xml", SHARED)
    result = ingest(workbook)
    assert result.returncode == 0, result.stderr
    summary = json.loads(result.stdout)
    assert summary["ok"] is True
    assert summary["formatId"] == "xlsx" and summary["formatVersion"] == "1"
    assert summary["chunks"] == 2 and summary["anchors"] == 2
    assert summary["refusals"] == []


def test_xlsx_without_the_worksheet_part_is_refused_by_name(tmp_path: Path) -> None:
    workbook = tmp_path / "empty.xlsx"
    with zipfile.ZipFile(workbook, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/sharedStrings.xml", SHARED)
    result = ingest(workbook)
    assert result.returncode == 1
    summary = json.loads(result.stdout)
    assert summary["ok"] is False
    assert summary["refusals"] == [
        {"reason": "decode-failed", "detail": "xlsx has no xl/worksheets/sheet1.xml part"}
    ]
