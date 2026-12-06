"""Tests for `tools/numeric-census.mjs`, the numeric-question census.

`04-execution-tracking-report.md` §236.123 proposed a third numeric axis from a by-eye count: five
refused questions, four of them `direct-value`/`relational`, three recoverable. The census exists
because that count was wrong in two independent ways, and both are properties a test can hold:

  - **the classifier is the shipped one.** The arm routes on `classifyAggregationKind`, which has two
    shapes, not four. A census that scored its own vocabulary would describe the analyst.
  - **`coverage` comes from `carried/total`, never from `goldTurns` text.** `MEASURE-TWO-WITNESSES`
    recorded that defect: `goldTurns` holds every annotated turn, delivered or not, so `carried: 0`
    with a populated array must read `absent`.

The literal search has its own trap, and `a1cc6108` is why: its gold is `11`, and a window of
timestamped turns is full of `11:16`. The tool strips the turn prefix before searching, and the test
below pins that so a future edit cannot quietly restore the false positive.
"""

from __future__ import annotations

import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "numeric-census.mjs"


def question(**overrides):
    base = {
        "questionId": "q1",
        "capability": "MR",
        "question": "How many items of clothing do I need to pick up?",
        "groundTruth": "3",
        "answer": "3",
        "rawOutput": "Answer: 3",
        "correct": True,
        "turns": [{"index": 0, "text": "[2023/05/20 (Sat) 02:48] user: three items"}],
        "goldOverlap": {"carried": 1, "total": 1, "goldTurns": ["x"]},
    }
    base.update(overrides)
    return base


def run(tmp_path, questions, *args):
    report = tmp_path / "report.json"
    report.write_text(json.dumps({"questions": questions}))
    return subprocess.run(
        ["node", str(TOOL), "--report", str(report), *args],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )


def census(tmp_path, questions):
    result = run(tmp_path, questions, "--json")
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_self_test_passes():
    result = subprocess.run(
        ["node", str(TOOL), "--self-test"], capture_output=True, text=True, check=False, cwd=ROOT
    )
    assert result.returncode == 0, result.stderr
    assert "ok" in result.stdout


def test_refused_is_detected_from_the_answer_and_the_raw_output(tmp_path):
    """A refusal is a verdict about the reader, not a missing value to be counted as wrong arithmetic."""
    rows = census(
        tmp_path,
        [
            question(questionId="null-answer", answer=None, rawOutput="x INSUFFICIENT_EVIDENCE"),
            question(questionId="token-answer", answer="INSUFFICIENT_EVIDENCE", rawOutput="x"),
            question(questionId="answered", answer="3"),
        ],
    )["rows"]
    by_id = {row["questionId"]: row for row in rows}
    assert by_id["null-answer"]["verdict"] == "refused"
    assert by_id["token-answer"]["verdict"] == "refused"
    assert by_id["answered"]["verdict"] == "answered"


def test_coverage_never_reads_gold_turns_text(tmp_path):
    """`carried: 0` with eighteen annotated turns is `absent`; the annotation is not a delivery."""
    rows = census(
        tmp_path,
        [
            question(goldOverlap={"carried": 0, "total": 18, "goldTurns": ["a", "b"]}),
            question(questionId="q2", goldOverlap={"carried": 3, "total": 3}),
            question(questionId="q3", goldOverlap={"carried": 2, "total": 3}),
            question(questionId="q4", goldOverlap=None),
        ],
    )["rows"]
    coverage = {row["questionId"]: row["coverage"] for row in rows}
    assert coverage["q1"] == "absent"
    assert coverage["q2"] == "full"
    assert coverage["q3"] == "partial"
    assert coverage["q4"] == "unknown"


def test_gold_inside_a_timestamp_prefix_is_not_delivered_evidence(tmp_path):
    """`a1cc6108`: gold `11`, window full of `11:16`. The strip is the difference between 2 and 4."""
    rows = census(
        tmp_path,
        [
            question(
                questionId="a1cc6108",
                groundTruth="11",
                answer=None,
                rawOutput="INSUFFICIENT_EVIDENCE",
                correct=False,
                question="How old was I when Alex was born?",
                turns=[{"index": 0, "text": "[2023/05/27 (Sat) 11:16] user: unrelated chatter"}],
                goldOverlap={"carried": 7, "total": 10},
            )
        ],
    )["rows"]
    assert rows[0]["literalDelivered"] is False


def test_currency_and_alternatives_are_matched_as_values(tmp_path):
    """`$3,750` is one value; `5 days. 6 days (…) is also acceptable.` is two, and either will do."""
    rows = census(
        tmp_path,
        [
            question(
                questionId="money",
                groundTruth="$3,750",
                turns=[{"index": 0, "text": "user: I raised $3750 for charity"}],
            ),
            question(
                questionId="alternatives",
                groundTruth="5 days. 6 days (including the last day) is also acceptable.",
                turns=[{"index": 0, "text": "user: it took 6 days to arrive"}],
            ),
        ],
    )["rows"]
    delivered = {row["questionId"]: row["literalDelivered"] for row in rows}
    assert delivered["money"] is True
    assert delivered["alternatives"] is True


def test_populations_count_only_what_one_repair_can_reach(tmp_path):
    """`N3` requires full delivery: a cut gold turn is a retrieval finding, not a counting one."""
    report = census(
        tmp_path,
        [
            # Derivation, refused, gold delivered: reachable by a shape-aware contract.
            question(
                questionId="derivation",
                question="How many years older am I than when I graduated from college?",
                groundTruth="7",
                answer=None,
                rawOutput="INSUFFICIENT_EVIDENCE",
                correct=False,
                turns=[{"index": 0, "text": "user: I am 32"}],
                goldOverlap={"carried": 3, "total": 3},
            ),
            # Enumeration, wrong, full delivery: the reader-side residue.
            question(
                questionId="counting",
                groundTruth="2",
                answer="7",
                correct=False,
                turns=[{"index": 0, "text": "user: one project, two projects"}],
                goldOverlap={"carried": 4, "total": 4},
            ),
            # Enumeration, wrong, but the gold turn was cut: not reachable by any contract.
            question(
                questionId="cut",
                groundTruth="4",
                answer="5",
                correct=False,
                turns=[{"index": 0, "text": "user: something else"}],
                goldOverlap={"carried": 1, "total": 4},
            ),
            # Not a numeric gold: outside the census entirely.
            question(questionId="prose", groundTruth="Yes."),
        ],
    )
    populations = report["populations"]
    assert populations["numeric"] == 3
    assert populations["wrong"] == 3
    assert populations["refused"] == 1
    assert populations["N1"] == 1
    assert populations["N3"] == 1


def test_N2_reads_the_gold_turns_not_the_window(tmp_path):
    """`d905b33f` is why: its gold `20%` sits in the window as a jeans discount code.

    A literal somewhere in the window says the window is long, not that the evidence arrived. Run
    `46416614554` carries both halves of the trap in one question: turn 21 offers a `20%` discount on
    jeans, turn 146 prices the book at `$30`, and turn 82 says the book was bought for `$24`. Counting
    the jeans code as delivery made `N2` read 2 and made "quote instead of compute" look like a
    reachable repair. Counting only the turns the annotation named reads 0, which is the truth: none
    of the six refusals is a quotation question.
    """
    report = census(
        tmp_path,
        [
            question(
                questionId="elsewhere",
                question="What percentage discount did I get on the book from my favorite author?",
                groundTruth="20%",
                answer=None,
                rawOutput="INSUFFICIENT_EVIDENCE",
                correct=False,
                turns=[{"index": 0, "text": "[2023/05/21 (Sun) 02:51] user: jeans with a 20% discount code"}],
                goldOverlap={
                    "carried": 2,
                    "total": 2,
                    "goldTurns": ["the book was $30", "I got it for $24 after a discount"],
                },
            ),
            question(
                questionId="quotable",
                question="How many items did I buy?",
                groundTruth="3",
                answer=None,
                rawOutput="INSUFFICIENT_EVIDENCE",
                correct=False,
                turns=[{"index": 0, "text": "[2023/05/21 (Sun) 02:51] user: three items"}],
                goldOverlap={"carried": 1, "total": 1, "goldTurns": ["I bought 3 items"]},
            ),
            # A gold with two acceptable values is satisfied by either one. `60bf93ed` carries exactly
            # this shape on its own gold (`5 days. 6 days (including the last day) is also acceptable.`),
            # so a reader that states the second alternative has quoted the answer.
            question(
                questionId="alternative",
                question="How many days did the delivery take?",
                groundTruth="5 days. 6 days (including the last day) is also acceptable.",
                answer=None,
                rawOutput="INSUFFICIENT_EVIDENCE",
                correct=False,
                turns=[{"index": 0, "text": "[2023/05/21 (Sun) 02:51] user: it arrived on 1/20"}],
                goldOverlap={
                    "carried": 2,
                    "total": 2,
                    "goldTurns": ["it took 6 days from the order"],
                },
            ),
        ],
    )
    populations = report["populations"]
    assert populations["N2"] == 2, "only a literal the gold turns carry is a quotation question"
    rows = {row["questionId"]: row for row in report["rows"]}
    assert rows["elsewhere"]["literalDelivered"] is True
    assert rows["elsewhere"]["literalInGoldTurns"] is False
    assert rows["quotable"]["literalInGoldTurns"] is True
    assert rows["alternative"]["literalInGoldTurns"] is True, "either acceptable value is a quotation"


def test_usage_without_a_report_exits_two():
    """A tool with no input is not a passing tool: exit 0 would make a broken invocation look green."""
    result = subprocess.run(["node", str(TOOL)], capture_output=True, text=True, check=False, cwd=ROOT)
    assert result.returncode == 2
    assert "usage" in result.stderr
