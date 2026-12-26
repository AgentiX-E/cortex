#!/usr/bin/env python3
"""PDF interop: real documents written by reportlab are read by the built decoder.

The vitest suite builds its documents by hand and with zlib; this test crosses the producer
boundary and checks the parser on a foreign writer's bytes. reportlab writes its page content
through the ASCII85 + Flate filter chain, which the decoder applies in order, and a two-page
document comes back as two page chunks with no refusals. A page with no text layer (only a drawn
rectangle) is refused as `empty`, which is the CLI's contract for a bundle with nothing to anchor.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from reportlab.pdfgen.canvas import Canvas

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "cortex-ingest.mjs"


def ingest(path: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(TOOL), str(path)], cwd=str(REPO), capture_output=True, text=True, timeout=60
    )


def test_reportlab_pdf_ingests_pages(tmp_path: Path) -> None:
    document = tmp_path / "report.pdf"
    canvas = Canvas(str(document), pagesize=(200, 200))
    canvas.setFont("Helvetica", 12)
    canvas.drawString(20, 100, "Alpha report page")
    canvas.showPage()
    canvas.drawString(20, 100, "Beta report page")
    canvas.showPage()
    canvas.save()
    result = ingest(document)
    assert result.returncode == 0, result.stderr
    summary = json.loads(result.stdout)
    assert summary["ok"] is True
    assert summary["formatId"] == "pdf" and summary["formatVersion"] == "1"
    assert summary["chunks"] == 2 and summary["anchors"] == 2
    assert summary["refusals"] == []


def test_reportlab_pdf_without_text_is_refused_as_empty(tmp_path: Path) -> None:
    document = tmp_path / "drawing.pdf"
    canvas = Canvas(str(document), pagesize=(200, 200))
    canvas.rect(10, 10, 40, 40)
    canvas.showPage()
    canvas.save()
    result = ingest(document)
    assert result.returncode == 1
    summary = json.loads(result.stdout)
    assert summary["ok"] is False
    assert summary["refusals"] == [
        {"reason": "empty", "detail": "pdf has no extractable text"}
    ]
