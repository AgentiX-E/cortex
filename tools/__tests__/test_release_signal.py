"""The `publishable` verdict is computed from the matrix, not typed beside it.

## The defect this file pins

`01-product-whitepaper.md` §6.18.3 defines "publishable" in three clauses: every gate passes, no
product-face criterion is `unrun`, and every missed aim names an action. Rounds then wrote the verdict
by hand, and the hand-written copy drifted: the §236.338 tracking entry reported `C2`/`M1`/`P1` as
unrun while the matrix printed `C2` 48.7% pass and `M1` 4.3pp pass with `P1` the only unrun row. The
sentence had no reader, so nothing failed.

`tools/release-signal.mjs` gives it one. These tests feed synthetic matrices to pin each clause's
failure mode, and assert that the live acceptance JSON carries the two fields (`kind`, `onMiss`) the
signal derives them from -- a field lost from the JSON would otherwise read as an aim that is not a
miss rather than as a broken rule.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SIGNAL = REPO / "tools" / "release-signal.mjs"
MATRIX = REPO / "tools" / "acceptance-check.mjs"
DIST = REPO / "packages" / "cortex-eval" / "dist" / "acceptance.js"

PRODUCT_FACE = ["S1", "S3", "S4", "C1", "C2", "B1", "B2", "M1", "P2"]


def _node() -> str:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    return node


def row(cid: str, kind: str, status: str, *, on_miss: str = "dispatch a follow-up run", **extra) -> dict:
    return {
        "id": cid,
        "kind": kind,
        "status": status,
        "current": None if status in ("unrun", "stale", "void") else 1.0,
        "onMiss": on_miss,
        "label": status,
        **extra,
    }


def complete_matrix() -> list[dict]:
    rows = [row(cid, "aim", "pass") for cid in PRODUCT_FACE]
    rows.append(row("G1", "gate", "pass"))
    rows.append(row("S7", "aim", "fail"))
    return rows


def run_matrix(tmp_path: Path, rows: list[dict]) -> subprocess.CompletedProcess[str]:
    fixture = tmp_path / "matrix.json"
    fixture.write_text(json.dumps(rows), encoding="utf-8")
    return subprocess.run(
        [_node(), str(SIGNAL), "--from", str(fixture), "--json"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_a_matrix_with_every_clause_met_is_publishable(tmp_path: Path) -> None:
    done = run_matrix(tmp_path, complete_matrix())
    assert done.returncode == 0, done.stderr
    signal = json.loads(done.stdout)
    assert signal["publishable"] is True
    assert signal["blockers"] == []
    assert signal["clauses"]["gatesPass"]["ok"] is True
    assert signal["clauses"]["productRead"]["ok"] is True
    assert signal["clauses"]["aimAction"]["ok"] is True


def test_an_unrun_product_face_row_blocks_and_is_named(tmp_path: Path) -> None:
    rows = [r for r in complete_matrix() if r["id"] != "P2"]
    rows.append(row("P2", "gate", "unrun"))
    done = run_matrix(tmp_path, rows)
    assert done.returncode == 1
    signal = json.loads(done.stdout)
    assert signal["publishable"] is False
    assert signal["clauses"]["productRead"]["ok"] is False
    assert signal["clauses"]["productRead"]["missing"] == ["P2 (unrun)"]
    assert "P2 (unrun)" in signal["blockers"]


def test_a_stale_research_row_does_not_block_the_release(tmp_path: Path) -> None:
    # P1 is a reading, not a product-face row: its stale state is reported in the matrix but the
    # release signal only requires values from the nine rows the whitepaper names.
    rows = complete_matrix()
    rows.append(row("P1", "aim", "stale"))
    done = run_matrix(tmp_path, rows)
    assert done.returncode == 0, done.stdout
    assert json.loads(done.stdout)["publishable"] is True


def test_a_product_face_row_missing_from_the_matrix_is_not_a_pass(tmp_path: Path) -> None:
    # Deleting a row is not a way to satisfy a clause that names it.
    rows = [r for r in complete_matrix() if r["id"] != "B1"]
    done = run_matrix(tmp_path, rows)
    assert done.returncode == 1
    signal = json.loads(done.stdout)
    assert any("B1 (absent from the matrix)" in blocker for blocker in signal["blockers"])


def test_a_failing_gate_blocks_under_the_first_clause(tmp_path: Path) -> None:
    rows = complete_matrix()
    rows.append(row("G1", "gate", "fail"))
    done = run_matrix(tmp_path, rows)
    assert done.returncode == 1
    signal = json.loads(done.stdout)
    assert signal["clauses"]["gatesPass"]["ok"] is False
    assert signal["clauses"]["gatesPass"]["failing"] == ["G1"]
    assert "G1 (gate fail)" in signal["blockers"]


@pytest.mark.parametrize("sentence", ["", "  ", "TBD", "todo.", "none", "-"])
def test_an_aim_miss_without_an_action_blocks(tmp_path: Path, sentence: str) -> None:
    rows = complete_matrix()
    rows = [r for r in rows if r["id"] != "S7"]
    rows.append(row("S7", "aim", "fail", on_miss=sentence))
    done = run_matrix(tmp_path, rows)
    assert done.returncode == 1
    signal = json.loads(done.stdout)
    assert signal["clauses"]["aimAction"]["ok"] is False
    assert signal["clauses"]["aimAction"]["missingAction"] == ["S7"]
    assert "S7 (aim miss without an action)" in signal["blockers"]


def test_a_stale_or_void_product_row_is_missing_not_a_reading(tmp_path: Path) -> None:
    rows = complete_matrix()
    rows = [r for r in rows if r["id"] != "M1"]
    rows.append(row("M1", "aim", "stale"))
    done = run_matrix(tmp_path, rows)
    assert done.returncode == 1
    assert json.loads(done.stdout)["clauses"]["productRead"]["missing"] == ["M1 (stale)"]


def test_the_live_matrix_carries_the_fields_the_signal_reads() -> None:
    if not DIST.exists():
        pytest.skip("packages/cortex-eval/dist is not built")
    done = subprocess.run(
        [_node(), str(MATRIX), "--json"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert done.returncode in (0, 1), done.stderr
    rows = json.loads(done.stdout)
    by_id = {r["id"]: r for r in rows}
    assert set(PRODUCT_FACE) <= set(by_id), "a product-face id vanished from the acceptance matrix"
    assert all(isinstance(r.get("kind"), str) and r["kind"] in ("gate", "aim") for r in rows)
    assert all(isinstance(r.get("onMiss"), str) and r["onMiss"].strip() for r in rows)
    # The signal's live output must parse and name the one clause structure regardless of tonight's state.
    live = subprocess.run([_node(), str(SIGNAL), "--json"], cwd=REPO, capture_output=True, text=True, timeout=120)
    assert live.returncode in (0, 1), live.stderr
    signal = json.loads(live.stdout)
    assert set(signal) >= {"publishable", "clauses", "blockers"}
    assert set(signal["clauses"]) == {"gatesPass", "productRead", "aimAction"}


def test_an_unreadable_fixture_is_an_error_not_a_verdict(tmp_path: Path) -> None:
    done = subprocess.run(
        [_node(), str(SIGNAL), "--from", str(tmp_path / "nope.json")],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert done.returncode == 2
    assert "release-signal:" in done.stderr
