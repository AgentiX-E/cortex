#!/usr/bin/env python3
"""Tests for tools/i8-union-coverage.mjs — the third I8 stage-one gate (deterministic ∪ model).

What the tests pin: that the union is the concatenation of the two candidate lists and nothing
else, that either list can carry a question the other misses, and that the gate is coverage **and**
block budget together — a union that covers 90% while carrying a thousand candidates is the state
the reading must print as a fail rather than as a pass with a footnote.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'i8-union-coverage.mjs'


def entry(question_id: str, question: str, sessions: list[list[dict[str, str]]]) -> dict:
    return {
        'question_id': question_id,
        'question_type': 'multi-session',
        'question': question,
        'question_date': '2023/05/30 (Tue) 23:40',
        'answer': '3',
        'answer_session_ids': [f's-{question_id}'],
        'haystack_dates': ['2023/05/20 (Sat) 02:21'] * len(sessions),
        'haystack_session_ids': [f's-{question_id}'] + [f'x-{question_id}-{i}' for i in range(len(sessions) - 1)],
        'haystack_sessions': sessions,
    }


def user(text: str) -> list[dict[str, str]]:
    return [{'role': 'user', 'content': text}]


def run(tmp_path: Path, dataset: list[dict], annotation: dict, model: list[dict]) -> dict:
    data_path = tmp_path / 'dataset.json'
    gold_path = tmp_path / 'gold.json'
    model_path = tmp_path / 'model.json'
    data_path.write_text(json.dumps(dataset))
    gold_path.write_text(json.dumps(annotation))
    model_path.write_text(json.dumps({'questions': model}))
    result = subprocess.run(
        [
            'node',
            str(TOOL),
            '--dataset',
            str(data_path),
            '--gold',
            str(gold_path),
            '--model',
            str(model_path),
            '--json',
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def row(reading: dict, name: str) -> dict:
    return next(r for r in reading['rows'] if r['name'] == name)


QUESTION = 'How many items of clothing did I need to pick up?'


def test_the_model_half_covers_a_phrase_the_deterministic_extractor_splits(tmp_path: Path) -> None:
    dataset = [entry('q1', QUESTION, [user('I still need to pick up the pair of boots from Zara.')])]
    annotation = {'questions': [{'id': 'q1', 'relation': 'count', 'items': [{'text': 'pair of boots', 'grounded': True}]}]}
    model = [{'id': 'q1', 'items': ['pair of boots']}]
    reading = run(tmp_path, dataset, annotation, model)
    assert row(reading, 'deterministic')['covered'] == 0
    assert row(reading, 'model')['covered'] == 1
    assert row(reading, 'union')['covered'] == 1
    assert row(reading, 'union')['coverageGate'] is True


def test_the_deterministic_half_covers_an_item_the_model_omitted(tmp_path: Path) -> None:
    dataset = [entry('q1', QUESTION, [user('I need to pick up my boots.')])]
    annotation = {'questions': [{'id': 'q1', 'relation': 'count', 'items': [{'text': 'boots', 'grounded': True}]}]}
    model = [{'id': 'q1', 'items': ['hat']}]
    reading = run(tmp_path, dataset, annotation, model)
    assert row(reading, 'model')['covered'] == 0
    assert row(reading, 'deterministic')['covered'] == 1
    assert row(reading, 'union')['covered'] == 1


def test_the_union_is_the_concatenation_and_not_deduplicated(tmp_path: Path) -> None:
    # One candidate in both lists: the union carries it twice, which is what makes the block size a
    # property of the lists rather than of this tool.
    dataset = [entry('q1', QUESTION, [user('I need to pick up my boots.')])]
    annotation = {'questions': [{'id': 'q1', 'relation': 'count', 'items': [{'text': 'boots', 'grounded': True}]}]}
    model = [{'id': 'q1', 'items': ['boots', 'boots']}]
    reading = run(tmp_path, dataset, annotation, model)
    deterministic = row(reading, 'deterministic')['medianCandidates']
    union = row(reading, 'union')['medianCandidates']
    assert row(reading, 'model')['medianCandidates'] == 2
    assert union == deterministic + 2


def test_coverage_alone_does_not_pass_the_gate_when_the_block_is_too_large(tmp_path: Path) -> None:
    # Forty one-candidate sentences give the deterministic extractor forty-plus candidates while the
    # gold item is still covered: coverage passes and the block budget must be what closes the gate.
    filler = ' '.join(f'I bought thing{index}.' for index in range(40))
    dataset = [entry('q1', QUESTION, [user(f'I need to pick up my boots. {filler}')])]
    annotation = {'questions': [{'id': 'q1', 'relation': 'count', 'items': [{'text': 'boots', 'grounded': True}]}]}
    model = [{'id': 'q1', 'items': ['boots']}]
    reading = run(tmp_path, dataset, annotation, model)
    union = row(reading, 'union')
    assert union['coverageGate'] is True
    assert union['medianCandidates'] > 32
    assert union['budgetGate'] is False
    assert union['gate'] is False


def test_the_block_characters_are_the_comma_joined_list(tmp_path: Path) -> None:
    dataset = [entry('q1', QUESTION, [user('I need to pick up my boots.')])]
    annotation = {'questions': [{'id': 'q1', 'relation': 'count', 'items': [{'text': 'boots', 'grounded': True}]}]}
    # A model list whose block is longer than the deterministic one: medianCandidateChars must read
    # the joined form ("a, b") and not the sum of the items.
    model = [{'id': 'q1', 'items': ['x' * 500, 'y' * 500]}]
    reading = run(tmp_path, dataset, annotation, model)
    assert row(reading, 'model')['medianCandidateChars'] == 1002
    assert row(reading, 'model')['budgetGate'] is False
