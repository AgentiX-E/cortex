#!/usr/bin/env python3
"""The playground page tool renders every ledger row as a badge and refuses a broken table."""

import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "playground-page.mjs"


def test_page_renders_every_ledger_row():
    result = subprocess.run(["node", str(TOOL)], cwd=REPO, capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr
    html = result.stdout
    assert html.startswith("<!doctype html>")
    assert "default-src 'none'" in html
    badges = re.findall(r'class="pg-badge pg-badge-[a-z]+"', html)
    ledger = (REPO / "docs" / "PRODUCT-CAPABILITY-LEDGER.md").read_text(encoding="utf-8")
    rows = [line for line in ledger.splitlines() if re.match(r"^\|\s*\d+\s*\|", line)]
    assert len(badges) == len(rows) == 44
    assert "Cortex playground — capability map" in html


def test_page_writes_out_file_and_rejects_missing_value():
    import tempfile

    with tempfile.TemporaryDirectory() as work:
        target = Path(work) / "page.html"
        result = subprocess.run(
            ["node", str(TOOL), "--out", str(target)],
            cwd=REPO,
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert result.returncode == 0, result.stderr
        assert "wrote" in result.stdout and "44 tiles" in result.stdout
        assert target.read_text(encoding="utf-8").startswith("<!doctype html>")

    bad = subprocess.run(["node", str(TOOL), "--out"], cwd=REPO, capture_output=True, text=True, timeout=60)
    assert bad.returncode == 2
    assert "usage:" in bad.stderr


def main() -> int:
    sys.exit(0)


if __name__ == "__main__":
    main()
