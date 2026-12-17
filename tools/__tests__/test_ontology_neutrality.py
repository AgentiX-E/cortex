"""Tests for tools/ontology-neutrality.mjs — the consumer-neutrality gate.

The gate scans packages/**, docs/**, README.md, ARCHITECTURE.md and tools/** for the consumer
lexicon. It has to pass on the repository and it has to fail on a hit; the gate is assembled from
fragments so its own source does not match. These tests call the CLI with --root on a temporary
checkout to prove both directions without writing a lexicon literal into this file either.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
GATE = REPO / "tools" / "ontology-neutrality.mjs"


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(GATE), *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )


def lexicon_samples() -> list[list[str]]:
    return [
        ["o", "per", "on"],
        ["O", "a", "K"],
        ["O", "A", "K", "_"],
        ["O", "C", "K"],
        ["E_AGENT", "_OPTIMIZATION", "_FORBIDDEN"],
    ]


def test_the_repository_is_neutral() -> None:
    result = run("--json")
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads(result.stdout)
    assert report["hits"] == []
    assert report["files"] > 0
    assert "docs" in report["roots"] and "tools" in report["roots"]
    assert "packages" in report["roots"]


def test_the_self_test_passes() -> None:
    result = run("--self-test")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "PASS" in result.stdout


def test_every_lexicon_entry_fires_on_a_copy(tmp_path: Path) -> None:
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "clean.md").write_text("Order and Customer are neutral examples.\n", encoding="utf-8")
    for index, parts in enumerate(lexicon_samples()):
        (docs / f"hit-{index}.md").write_text(
            f"line one\nuses {''.join(parts)} here\n", encoding="utf-8"
        )
    result = run("--root", str(tmp_path), "--json")
    assert result.returncode == 1, result.stdout + result.stderr
    report = json.loads(result.stdout)
    assert len(report["hits"]) == len(lexicon_samples())
    assert {hit["term"] for hit in report["hits"]} == {f"lexicon-{n}" for n in range(1, 6)}
    assert all(hit["path"].startswith("docs/hit-") for hit in report["hits"])


def test_a_clean_copy_passes(tmp_path: Path) -> None:
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "clean.md").write_text(
        "stock block cook clock oaken are ordinary words\n", encoding="utf-8"
    )
    result = run("--root", str(tmp_path), "--json")
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads(result.stdout)
    assert report["hits"] == []
