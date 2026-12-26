#!/usr/bin/env python3
"""The playground app tool builds one static page whose script is hash-pinned by its CSP.

Two things are checked: the page names its own bundle by digest and embeds every ledger row, and
the bundle actually works when run against a fake DOM: an uploaded markdown file produces the
extraction panel, and the approval card records an approve and a deny exactly once (`replay: true`).
"""

import base64
import hashlib
import json
import re
import subprocess
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "playground-app.mjs"

HARNESS = r"""
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(process.argv[2], 'utf8');
const start = html.indexOf('<script>');
const end = html.indexOf('</script>', start);
const script = html.slice(start + '<script>'.length, end);

const elements = new Map();
function el(id) {
  if (!elements.has(id)) {
    elements.set(id, {
      id,
      innerHTML: '',
      handlers: {},
      files: [],
      addEventListener(type, fn) {
        (this.handlers[type] ??= []).push(fn);
      },
    });
  }
  return elements.get(id);
}
const document = { getElementById: (id) => el(id) };
const sandbox = { document, console, TextEncoder, TextDecoder, structuredClone };
vm.runInNewContext(script, sandbox);

const input = el('upload-input');
input.files = [
  {
    name: 'notes.md',
    async arrayBuffer() {
      return new TextEncoder().encode('# Heading\n\nHello world.\n').buffer;
    },
  },
];
input.handlers.change[0]();
await new Promise((resolve) => setTimeout(resolve, 30));
const upload = el('upload-result').innerHTML;

el('approve').handlers.click[0]();
const approve = el('hitl-result').innerHTML;
el('deny').handlers.click[0]();
const deny = el('hitl-result').innerHTML;

process.stdout.write(JSON.stringify({ upload, approve, deny }));
"""


def build_page(tmp_path: Path) -> Path:
    target = tmp_path / "portal.html"
    result = subprocess.run(
        ["node", str(TOOL), "--out", str(target)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert result.returncode == 0, result.stderr
    assert "44 tiles" in result.stdout and "wrote" in result.stdout
    return target


def test_page_pins_its_script_hash_and_prints_every_ledger_row(tmp_path):
    page = build_page(tmp_path)
    html = page.read_text(encoding="utf-8")
    assert html.startswith("<!doctype html>")

    policy = re.search(r'http-equiv="Content-Security-Policy" content="([^"]+)"', html)
    assert policy is not None
    csp = policy.group(1)
    assert "default-src 'none'" in csp
    assert "base-uri 'none'" in csp
    assert "form-action 'none'" in csp
    assert "unsafe-eval" not in csp

    start = html.index("<script>") + len("<script>")
    end = html.index("</script>", start)
    script = html[start:end]
    digest = base64.b64encode(hashlib.sha256(script.encode("utf-8")).digest()).decode("ascii")
    assert f"script-src 'sha256-{digest}'" in csp

    badges = re.findall(r'class="pg-badge pg-badge-[a-z]+"', html)
    assert len(badges) == 44
    assert 'id="upload-input" type="file"' in html
    assert 'id="approve"' in html and 'id="deny"' in html
    assert "src=" not in html and "href=" not in html
    assert "node:" not in script


def test_bundle_uploads_and_records_approval_decisions_in_a_fake_dom(tmp_path):
    page = build_page(tmp_path)
    harness = tmp_path / "harness.mjs"
    harness.write_text(HARNESS, encoding="utf-8")
    result = subprocess.run(
        ["node", str(harness), str(page)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    out = json.loads(result.stdout)
    assert "Extraction" in out["upload"]
    assert "markdown" in out["upload"]
    assert "chunks" in out["upload"]
    assert "notes.md" in out["upload"]
    assert "decision: approve" in out["approve"]
    assert "replay: true" in out["approve"]
    assert "decision: deny" in out["deny"]
    assert "replay: true" in out["deny"]


def test_missing_out_value_exits_2_with_usage():
    bad = subprocess.run(
        ["node", str(TOOL), "--out"], cwd=REPO, capture_output=True, text=True, timeout=60
    )
    assert bad.returncode == 2
    assert "usage:" in bad.stderr


def main() -> int:
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
