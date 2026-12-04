"""Tests for `tools/per-question-route.mjs`, the text-only route reach instrument.

This tool answers the feasibility question that gates a ContextStream-style per-question
router: how far can a capability route be inferred from question text without the gold
label the harness reads and the product does not have? These tests cover the CLI contract:

  - **the lower bound is reported honestly.** A two-question report with one temporal
    marker must print 1/2 coverage, not a fabricated full reading.
  - **ABS never infers.** The instrument must decline on an abstention-looking question;
    ABS is "the gold has no answer", not a property of the question string.
  - **JSON mode is the machine-readable twin** of the human table, same numbers.
  - **a missing report is a refusal, not a default.** An empty argv must not read a
    made-up path and print a plausible-looking zero.
"""

from __future__ import annotations

import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "per-question-route.mjs"


def run(tmp_path, questions, *args):
    path = tmp_path / "report.json"
    path.write_text(json.dumps({"questions": questions}))
    return subprocess.run(
        ["node", str(TOOL), "--report", str(path), *args],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )


def test_coverage_is_a_lower_bound_not_a_fabricated_full_reading(tmp_path):
    done = run(
        tmp_path,
        [
            {"question": "How many days passed between my visit and the concert?", "capability": "TR"},
            {"question": "What degree did I graduate with?", "capability": "IE"},
        ],
    )
    assert done.returncode == 0, done.stderr
    assert "text-only route signal: 1/2 (50.0%)" in done.stdout
    assert "no text-only signal (incl. all ABS): 1/2 (50.0%)" in done.stdout
    assert "precision on covered: 1/1 (100.0%)" in done.stdout


def test_abs_question_declines_and_abs_inferred_stays_zero(tmp_path):
    done = run(
        tmp_path,
        [
            {"question": "What is the name of my hamster?", "capability": "ABS"},
            {"question": "How long ago did I visit Korea?", "capability": "TR"},
        ],
    )
    assert done.returncode == 0, done.stderr
    assert "ABS inferred: 0 (must be 0)" in done.stdout
    assert "text-only route signal: 1/2 (50.0%)" in done.stdout


def test_json_mode_matches_the_table(tmp_path):
    questions = [
        {"question": "How long ago did I meet my aunt?", "capability": "TR"},
        {"question": "What is my degree?", "capability": "IE"},
    ]
    done = run(tmp_path, questions, "--json")
    assert done.returncode == 0, done.stderr
    payload = json.loads(done.stdout)
    assert payload["total"] == 2
    assert payload["covered"] == 1
    assert payload["uncovered"] == 1
    assert payload["correct"] == 1
    assert payload["precision"] == 1.0
    assert payload["absInferred"] == 0


def test_confusion_records_a_misroute(tmp_path):
    done = run(
        tmp_path,
        [{"question": "Which three events happened in the order from first to last?", "capability": "MR"}],
    )
    assert done.returncode == 0, done.stderr
    assert "TR->MR:1" in done.stdout
    assert "precision on covered: 0/1 (0.0%)" in done.stdout


def test_missing_report_refuses_instead_of_defaulting(tmp_path):
    done = subprocess.run(
        ["node", str(TOOL)],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert done.returncode == 2
    assert "usage:" in done.stderr


def test_empty_questions_do_not_divide_by_zero(tmp_path):
    done = run(tmp_path, [])
    assert done.returncode == 0, done.stderr
    assert "text-only route signal: 0/0 (0.0%)" in done.stdout
