"""Tests for tools/terminal-convergence-audit.py — the endgame gate.

After seven rounds closed every named axis (read-side six + combined ceiling +
write-path slot), plus time-window reorder (S18), the budget axis, and the
truncation knife (§198), one question remains: is there ANY priced mechanism that
can still touch the 11-question Synap gap? The audit says no, and pins down three
defects that each cost a paid experiment to learn:

  1. Delivery vs selection — a wrong answer whose gold is fully delivered is a
     READER SELECTION failure, not a delivery failure. Counting it as "needs more
     evidence" is the error §198 paid for: shipping all the gold turned 16 failures
     into 25, net -9 (misselected), because more candidates gave the reader more
     ways to choose wrong.
  2. Gap is in QUESTIONS, not pp — Synap 95.6% = 478/500, so on 467/500 the need
     is 11 questions. Percentage-point arithmetic invents a resolution the gate
     does not have.
  3. Ceiling is a bound, not a gain — a closed axis contributes an upper bound,
     never a promise. The verdict compares the union ceiling to the gap and never
     claims the ceiling will be realized. An axis whose own gate is unreachable
     contributes 0 realized gain but its population still counts in the ceiling.

The verdict is `open` only when a gate is explicitly overridden (reader upgrade /
tool use — the abandoned "chase the public leaderboard" axis). Every number is
recomputed from an archived report: no runner, no model, no clock.
"""

import json
import pathlib
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "terminal-convergence-audit.py"


def _q(qid, *, correct=True, carried=None, total=None, capability="IE"):
    rec = {"questionId": qid, "correct": correct, "capability": capability}
    if carried is not None:
        rec["goldOverlap"] = {"carried": carried, "total": total}
    return rec


def _report(questions, *, question_count=None):
    n = question_count if question_count is not None else len(questions)
    return {
        "questionCount": n,
        "questions": questions,
    }


def _run(tmp_path, report, *args):
    p = tmp_path / "report.json"
    p.write_text(json.dumps(report), encoding="utf-8")
    proc = subprocess.run(
        [sys.executable, str(TOOL), str(p), *args],
        capture_output=True,
        text=True,
    )
    return proc


def _run_json(tmp_path, report, *args):
    proc = _run(tmp_path, report, "--json", *args)
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


class TestClassification:
    def test_full_delivery_wrong_is_reader_selection(self, tmp_path):
        # gold fully delivered but answered wrong -> selection failure, not delivery.
        qs = [
            _q(f"full{i}", correct=False, carried=12, total=12, capability="MR")
            for i in range(4)
        ]
        qs += [_q(f"right{i}", correct=True, carried=12, total=12) for i in range(8)]
        d = _run_json(tmp_path, _report(qs))
        assert d["failure_modes"]["selection"] == 4
        assert d["failure_modes"]["delivery"] == 0

    def test_partial_delivery_wrong_is_delivery(self, tmp_path):
        qs = [
            _q(f"part{i}", correct=False, carried=5, total=12, capability="IE")
            for i in range(3)
        ]
        qs += [_q("right", correct=True, carried=12, total=12)]
        d = _run_json(tmp_path, _report(qs))
        assert d["failure_modes"]["delivery"] == 3
        assert d["failure_modes"]["selection"] == 0

    def test_partial_boundary_is_delivery_not_selection(self, tmp_path):
        # carried == total - 1 is still partial (delivery), never selection.
        qs = [_q("edge", correct=False, carried=11, total=12)]
        d = _run_json(tmp_path, _report(qs))
        assert d["failure_modes"]["delivery"] == 1
        assert d["failure_modes"]["selection"] == 0


class TestGapInQuestions:
    def test_gap_is_questions_not_pp(self, tmp_path):
        # 467/500 correct, Synap 478 -> need 11 questions.
        qs = [_q(f"r{i}", correct=True) for i in range(467)]
        qs += [_q(f"w{i}", correct=False, carried=1, total=2) for i in range(33)]
        d = _run_json(tmp_path, _report(qs, question_count=500))
        assert d["gap"]["need_questions"] == 11
        assert d["gap"]["correct"] == 467
        assert d["gap"]["synap_target"] == 478
        assert "need_pp" not in d["gap"]

    def test_gap_never_negative(self, tmp_path):
        qs = [_q(f"r{i}", correct=True) for i in range(490)]
        d = _run_json(tmp_path, _report(qs, question_count=500))
        assert d["gap"]["need_questions"] == 0


class TestTerminalVerdict:
    def test_closed_when_all_axes_exhausted(self, tmp_path):
        qs = [_q(f"r{i}", correct=True) for i in range(467)]
        qs += [_q(f"w{i}", correct=False, carried=1, total=2) for i in range(33)]
        d = _run_json(tmp_path, _report(qs, question_count=500))
        assert d["verdict"] == "closed"
        assert all(g["reachable"] is False for g in d["gates"].values())

    def test_open_only_with_explicit_reader_override(self, tmp_path):
        qs = [_q(f"r{i}", correct=True) for i in range(467)]
        qs += [_q(f"w{i}", correct=False, carried=1, total=2) for i in range(33)]
        d = _run_json(
            tmp_path,
            _report(qs, question_count=500),
            "--override-reader-upgrade",
        )
        assert d["verdict"] == "open"
        assert d["gates"]["reader_selection"]["reachable"] is True

    def test_ceiling_below_gap_is_closed(self, tmp_path):
        # With a small gap (need 3), the closed-axis ceiling (7) still cannot be
        # counted as a gain — every axis is gated off, so verdict stays closed.
        qs = [_q(f"r{i}", correct=True) for i in range(475)]
        qs += [_q(f"w{i}", correct=False, carried=1, total=2) for i in range(25)]
        d = _run_json(tmp_path, _report(qs, question_count=500))
        assert d["gap"]["need_questions"] == 3
        assert d["verdict"] == "closed"


class TestSelfTest:
    def test_self_test_passes(self):
        proc = subprocess.run(
            [sys.executable, str(TOOL), "--self-test"],
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 0, proc.stderr
        assert "SELF-TEST OK" in proc.stdout


class TestMalformed:
    def test_missing_report_exits_2(self):
        proc = subprocess.run(
            [sys.executable, str(TOOL), "/nonexistent/report.json"],
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 2
