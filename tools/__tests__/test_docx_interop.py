#!/usr/bin/env python3
"""DOCX interop: a real archive written by Python's zipfile is read by the built decoder.

The vitest suite builds its archives with Node's zlib; this test crosses the producer boundary
and checks the one property the parser is responsible for on a foreign writer's bytes: the two
paragraphs come back as two chunks with no refusals. A zip without the document part is refused
by name and exits 1, which is the CLI's contract for a refused bundle.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "cortex-ingest.mjs"

DOCUMENT = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    "<w:body>"
    "<w:p><w:r><w:t>First paragraph from zipfile</w:t></w:r></w:p>"
    "<w:p><w:r><w:t>Second &amp; last</w:t></w:r></w:p>"
    "</w:body></w:document>"
)


def ingest(path: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(TOOL), str(path)], cwd=str(REPO), capture_output=True, text=True, timeout=60
    )


def test_python_zipfile_docx_ingests_as_two_paragraphs(tmp_path: Path) -> None:
    document = tmp_path / "report.docx"
    with zipfile.ZipFile(document, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("_rels/.rels", "<Relationships/>")
        archive.writestr("word/document.xml", DOCUMENT)
    result = ingest(document)
    assert result.returncode == 0, result.stderr
    summary = json.loads(result.stdout)
    assert summary["ok"] is True
    assert summary["formatId"] == "docx" and summary["formatVersion"] == "1"
    assert summary["chunks"] == 2 and summary["anchors"] == 2
    assert summary["refusals"] == []


def test_docx_without_the_document_part_is_refused_by_name(tmp_path: Path) -> None:
    document = tmp_path / "empty.docx"
    with zipfile.ZipFile(document, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/other.xml", "<other/>")
    result = ingest(document)
    assert result.returncode == 1
    summary = json.loads(result.stdout)
    assert summary["ok"] is False
    assert summary["refusals"] == [
        {"reason": "decode-failed", "detail": "docx has no word/document.xml part"}
    ]
