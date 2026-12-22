"""Tests for tools/candidate-coverage.mjs — the offline gate before the I8 verdict prompt.

The instrument reads a LongMemEval-shaped dataset, selects the multi-session enumeration
questions with the product's own classifier, runs a deterministic candidate extractor over each
question's gold sessions, and reports whether the gold anchors are contained, together with the
candidate count. What the tests below pin is that arithmetic and the two ways the reading could
lie: a gate that passes on a missing anchor, and a per-question coverage that divides by the wrong
population.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'candidate-coverage.mjs'


def entry(question_id: str, question: str, answer: str, sessions: list[list[dict[str, str]]]) -> dict:
    return {
        'question_id': question_id,
        'question_type': 'multi-session',
        'question': question,
        'question_date': '2023/05/30 (Tue) 23:40',
        'answer': answer,
        'answer_session_ids': [f's-{question_id}'],
        'haystack_dates': ['2023/05/20 (Sat) 02:21'] * len(sessions),
        'haystack_session_ids': [f's-{question_id}'] + [f'x-{question_id}-{i}' for i in range(len(sessions) - 1)],
        'haystack_sessions': sessions,
    }


def run(tmp_path: Path, dataset: list[dict]) -> dict:
    path = tmp_path / 'dataset.json'
    path.write_text(json.dumps(dataset))
    result = subprocess.run(
        ['node', str(TOOL), '--dataset', str(path), '--json'],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def gold_turns(*texts: str) -> list[dict[str, str]]:
    return [{'role': 'user', 'content': text} for text in texts]


def test_covered_anchor_passes_and_counts_the_population(tmp_path: Path) -> None:
    dataset = [
        entry(
            'q1',
            'How many items of clothing did I buy?',
            '2',
            [gold_turns('I bought 2 jackets and a coat.')],
        ),
        entry(
            'q2',
            'How many projects did I lead?',
            '3',
            [gold_turns('I led 3 projects this year.')],
        ),
        # Abstention-tagged and derivation-shaped rows are outside the population and must not be
        # counted or divided by.
        entry('q3_abs', 'How many items of clothing did I buy?', 'not stated', [gold_turns('nothing')]),
        entry('q4', 'How much older is Alex than me?', '4 years older', [gold_turns('Alex is 4 years old')]),
    ]
    reading = run(tmp_path, dataset)

    assert reading['questions'] == 2
    assert reading['covered'] == 2
    assert reading['coverage'] == 1.0
    assert reading['gate'] is True
    assert reading['misses'] == []


def test_missing_anchor_fails_the_gate_and_is_reported(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I buy?', '2', [gold_turns('I bought 2 jackets.')]),
        entry(
            'q2',
            'How many model kits did I work on?',
            '5',
            [gold_turns('I worked on several model kits, including a Spitfire and a Tiger.')],
        ),
        entry(
            'q3',
            'How many books did I read?',
            '7',
            [gold_turns('I read 7 books.')],
        ),
    ]
    reading = run(tmp_path, dataset)

    assert reading['questions'] == 3
    assert reading['covered'] == 2
    assert abs(reading['coverage'] - 2 / 3) < 1e-12
    assert reading['gate'] is False
    assert reading['misses'] == [{'id': 'q2', 'anchors': 1, 'missing': 1}]


def test_candidate_compression_is_reported_with_its_denominator(tmp_path: Path) -> None:
    dataset = [
        entry(
            'q1',
            'How many items of clothing did I buy?',
            '2',
            [gold_turns('I bought 2 jackets.', 'I also bought two hats for $15.')],
        )
    ]
    reading = run(tmp_path, dataset)

    # One gold session with two turns; the numerals and the quoted/name spans are candidates, and
    # the value-preserving grouping keeps distinct values rather than collapsing everything to one.
    assert reading['medianTurns'] == 2
    assert reading['medianCandidates'] > 0
    assert reading['compression'] == reading['medianCandidates'] / reading['medianTurns']
