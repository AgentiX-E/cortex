#!/usr/bin/env python3
"""Tests for tools/item-coverage.mjs — the I8 stage-one gate measured against gold item names.

The first gate measured whether the gold *answer string* was contained in the evidence; on this
population the answer is a derived count or sum, so that number described the wrong object. This
tool reads the annotated item labels and the pre-registered item extractor. What the tests pin is
the arithmetic and the ways the reading could flatter itself: an item counted as covered when its
phrase is only partly in a candidate, an ungrounded item treated as a requirement, a question with
no grounded items called covered, and a gate that passes below 90%.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'item-coverage.mjs'


def entry(question_id: str, question: str, sessions: list[list[dict[str, str]]], answer: str = '3') -> dict:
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


def gold(questions: list[dict]) -> dict:
    return {
        'what': 'fixture',
        'questions': questions,
    }


def item(text: str, grounded: bool = True) -> dict:
    return {'text': text, 'grounded': grounded}


def run(tmp_path: Path, dataset: list[dict], annotation: dict) -> dict:
    data_path = tmp_path / 'dataset.json'
    gold_path = tmp_path / 'gold.json'
    data_path.write_text(json.dumps(dataset))
    gold_path.write_text(json.dumps(annotation))
    result = subprocess.run(
        ['node', str(TOOL), '--dataset', str(data_path), '--gold', str(gold_path), '--json'],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def user(text: str) -> list[dict[str, str]]:
    return [{'role': 'user', 'content': text}]


def test_a_grounded_item_contained_in_a_candidate_covers_the_question(tmp_path: Path) -> None:
    dataset = [
        entry(
            'q1',
            'How many items of clothing did I need to pick up?',
            [user('I still need to pick up my dry cleaning and the boots from Zara.')],
        )
    ]
    annotation = gold(
        [{'id': 'q1', 'relation': 'count', 'items': [item('dry cleaning'), item('boots'), item('Zara')]}]
    )
    reading = run(tmp_path, dataset, annotation)
    assert reading['questions'] == 1
    assert reading['covered'] == 1
    assert reading['coverage'] == 1.0
    assert reading['items'] == 3
    assert reading['itemCoverage'] == 1.0
    assert reading['gate'] is True
    assert reading['misses'] == []


def test_a_phrase_split_by_a_closed_word_is_not_covered(tmp_path: Path) -> None:
    # The extractor splits spans at prepositions, so "pair of boots" is not one candidate; the
    # reading must say so rather than counting the tokens as contained somewhere.
    dataset = [
        entry(
            'q1',
            'How many items of clothing did I need to pick up?',
            [user('I still need to pick up the pair of boots from Zara.')],
        )
    ]
    annotation = gold([{'id': 'q1', 'relation': 'count', 'items': [item('pair of boots')]}])
    reading = run(tmp_path, dataset, annotation)
    assert reading['covered'] == 0
    assert reading['itemCoverage'] == 0.0
    assert reading['misses'][0]['missingItems'] == ['pair of boots']


def test_ungrounded_items_are_not_counted_as_coverage_requirements(tmp_path: Path) -> None:
    # An item the annotator wrote that does not occur in the sessions fails F3 of the
    # pre-registration; it must not also be an automatic miss for the extractor.
    dataset = [
        entry('q1', 'How many items of clothing did I need to pick up?', [user('I need to pick up my boots.')])
    ]
    annotation = gold(
        [
            {
                'id': 'q1',
                'relation': 'count',
                'items': [item('boots', True), item('never mentioned hat', False)],
            }
        ]
    )
    reading = run(tmp_path, dataset, annotation)
    assert reading['items'] == 1
    assert reading['covered'] == 1
    assert reading['itemCoverage'] == 1.0


def test_a_question_with_no_grounded_items_is_not_covered(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I need to pick up?', [user('I need to pick up my boots.')])
    ]
    annotation = gold([{'id': 'q1', 'relation': 'count', 'items': [item('hat', False)]}])
    reading = run(tmp_path, dataset, annotation)
    assert reading['questions'] == 1
    assert reading['items'] == 0
    assert reading['covered'] == 0
    assert reading['gate'] is False


def test_the_gate_requires_ninety_percent_of_questions(tmp_path: Path) -> None:
    dataset = []
    questions = []
    for index in range(10):
        question_id = f'q{index}'
        dataset.append(
            entry(
                question_id,
                'How many items of clothing did I need to pick up?',
                [user('I need to pick up my boots.')],
            )
        )
        # nine of ten contain the item, the tenth does not
        item_text = 'boots' if index < 9 else 'missing umbrella'
        questions.append({'id': question_id, 'relation': 'count', 'items': [item(item_text)]})
    reading = run(tmp_path, dataset, gold(questions))
    assert reading['covered'] == 9
    assert reading['coverage'] == 0.9
    assert reading['gate'] is True
    nine_tenths_missing = [q for q in questions]
    nine_tenths_missing[8]['items'] = [item('missing umbrella')]
    reading = run(tmp_path, dataset, gold(nine_tenths_missing))
    assert reading['covered'] == 8
    assert reading['gate'] is False


def test_the_extractor_keeps_a_clock_time_and_counts_candidates_over_turns(tmp_path: Path) -> None:
    script = """
    import { itemCandidates } from './tools/item-coverage.mjs';
    const spans = itemCandidates('I went to bed at 2 AM and had a coffee.', 't').map((entry) => entry.value);
    console.log(JSON.stringify(spans));
    """
    result = subprocess.run(
        ['node', '--input-type=module', '-e', script],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    spans = json.loads(result.stdout)
    assert '2 AM' in spans
    assert 'coffee' in spans


def test_median_candidates_and_turns_are_reported_together(tmp_path: Path) -> None:
    dataset = [
        entry(
            'q1',
            'How many items of clothing did I need to pick up?',
            [
                user('I need to pick up my boots.') + user('I also need to pick up my dry cleaning.'),
            ],
        )
    ]
    annotation = gold([{'id': 'q1', 'relation': 'count', 'items': [item('boots')]}])
    reading = run(tmp_path, dataset, annotation)
    assert reading['medianTurns'] == 2
    assert reading['medianCandidates'] >= 2
    assert reading['compression'] == reading['medianCandidates'] / reading['medianTurns']
