#!/usr/bin/env python3
"""Tests for tools/model-candidate-coverage.mjs — the I8 stage-one second gate.

The tool scores the model-side candidate file against the annotated gold item names with the same
overlap rule the deterministic gate used. What the tests pin is the arithmetic and the ways the gate
could flatter itself: a candidate that only shares words with a gold item (not a contiguous span), an
ungrounded gold item counted as required, a question with no grounded item called covered, a partial
candidate file passing M1 on the questions it answered, an over-cap or oversized candidate block
ignored by M4, and a gate that passes with a criterion missing.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'model-candidate-coverage.mjs'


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
    return {'what': 'fixture', 'questions': questions}


def item(text: str, grounded: bool = True) -> dict:
    return {'text': text, 'grounded': grounded}


def candidate(question_id: str, items: list[str], *, parse_ok: bool = True, over_cap: bool = False) -> dict:
    return {
        'id': question_id,
        'question': 'q',
        'parseOk': parse_ok,
        'overCap': over_cap,
        'note': '',
        'items': items,
        'candidateChars': len(', '.join(items)),
    }


def candidates(questions: list[dict], meta: dict | None = None) -> dict:
    full_meta = {
        'model': 'deepseek-chat',
        'candidateCap': 32,
        'complete': True,
        'failedCalls': 0,
        'budgetStopped': 0,
        'spentCny': 1.0,
        'budgetCny': 5,
    }
    full_meta.update(meta or {})
    return {'what': 'fixture', 'runId': '99', 'meta': full_meta, 'questions': questions}


def run(tmp_path: Path, dataset: list[dict], annotation: dict, candidate_doc: dict) -> dict:
    data_path = tmp_path / 'dataset.json'
    gold_path = tmp_path / 'gold.json'
    cand_path = tmp_path / 'candidates.json'
    data_path.write_text(json.dumps(dataset))
    gold_path.write_text(json.dumps(annotation))
    cand_path.write_text(json.dumps(candidate_doc))
    result = subprocess.run(
        ['node', str(TOOL), '--dataset', str(data_path), '--gold', str(gold_path), '--candidates', str(cand_path), '--json'],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def user(text: str) -> list[dict[str, str]]:
    return [{'role': 'user', 'content': text}]


def test_a_contiguous_candidate_covers_grounded_items_and_a_gap_does_not(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I need to pick up?', [user('I need dry cleaning and the boots from Zara.')]),
        entry('q2', 'How many projects have I led?', [user('I led project Alpha and project Beta.')]),
    ]
    annotation = gold(
        [
            {'id': 'q1', 'relation': 'count', 'items': [item('dry cleaning'), item('boots'), item('unseen hat', grounded=False)]},
            {'id': 'q2', 'relation': 'count', 'items': [item('project Alpha'), item('project Beta')]},
        ]
    )
    candidate_doc = candidates(
        [
            candidate('q1', ['dry cleaning', 'the boots from Zara']),
            candidate('q2', ['project Beta', 'Alpha project']),
        ]
    )
    reading = run(tmp_path, dataset, annotation, candidate_doc)
    assert reading['questions'] == 2
    assert reading['items'] == 4  # the ungrounded item is not required
    assert reading['itemCovered'] == 3
    assert abs(reading['itemCoverage'] - 0.75) < 1e-9
    assert reading['covered'] == 1 and abs(reading['coverage'] - 0.5) < 1e-9
    assert reading['misses'][0]['id'] == 'q2'
    assert reading['misses'][0]['missingItems'] == ['project Alpha']
    assert reading['medianCandidates'] == 2 and reading['medianTurns'] == 1
    assert reading['compression'] == 2


def test_a_question_with_no_grounded_item_is_not_covered(tmp_path: Path) -> None:
    dataset = [entry('q1', 'How many items did I buy?', [user('I bought boots.')])]
    annotation = gold([{'id': 'q1', 'relation': 'count', 'items': [item('boots', grounded=False)]}])
    reading = run(tmp_path, dataset, annotation, candidates([candidate('q1', ['boots'])]))
    assert reading['items'] == 0
    assert reading['covered'] == 0 and reading['coverage'] == 0


def test_all_five_criteria_pass_and_the_gate_opens(tmp_path: Path) -> None:
    dataset = [entry('q1', 'How many items of clothing did I pick up?', [user('I picked up my boots.')])]
    annotation = gold([{'id': 'q1', 'relation': 'count', 'items': [item('boots')]}])
    reading = run(tmp_path, dataset, annotation, candidates([candidate('q1', ['boots'])]))
    assert reading['criteria'] == {'M1': True, 'M2': True, 'M3': True, 'M4': True, 'M5': True}
    assert reading['gate'] is True
    assert reading['parseRate'] == 1.0 and reading['overCapRate'] == 0.0
    assert reading['candidatesRun'] == '99'


def test_a_parse_failure_breaks_m1_and_leaves_the_question_uncovered(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I pick up?', [user('I picked up boots.')]),
        entry('q2', 'How many projects have I led?', [user('I led project Alpha.')]),
    ]
    annotation = gold(
        [
            {'id': 'q1', 'relation': 'count', 'items': [item('boots')]},
            {'id': 'q2', 'relation': 'count', 'items': [item('project Alpha')]},
        ]
    )
    candidate_doc = candidates(
        [candidate('q1', ['boots']), candidate('q2', ['project Alpha'], parse_ok=False)]
    )
    reading = run(tmp_path, dataset, annotation, candidate_doc)
    assert reading['parseRate'] == 0.5
    assert reading['criteria']['M1'] is False
    assert reading['covered'] == 1 and reading['gate'] is False


def test_a_partial_candidate_file_cannot_pass_m1(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I pick up?', [user('I picked up boots.')]),
        entry('q2', 'How many projects have I led?', [user('I led project Alpha.')]),
    ]
    annotation = gold(
        [
            {'id': 'q1', 'relation': 'count', 'items': [item('boots')]},
            {'id': 'q2', 'relation': 'count', 'items': [item('project Alpha')]},
        ]
    )
    reading = run(tmp_path, dataset, annotation, candidates([candidate('q1', ['boots'])]))
    assert reading['parseRate'] == 1.0
    assert reading['covered'] == 1
    assert reading['criteria']['M1'] is False
    assert reading['gate'] is False


def test_an_over_cap_reply_and_an_oversized_block_each_break_m2_and_m4(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I pick up?', [user('I picked up boots.')]),
        entry('q2', 'How many projects have I led?', [user('I led project Alpha.')]),
    ]
    annotation = gold(
        [
            {'id': 'q1', 'relation': 'count', 'items': [item('boots')]},
            {'id': 'q2', 'relation': 'count', 'items': [item('project Alpha')]},
        ]
    )
    long_item = 'x' * 1001
    candidate_doc = candidates(
        [
            candidate('q1', ['boots', long_item], over_cap=True),
            candidate('q2', [long_item, 'project Alpha']),
        ]
    )
    out = run(tmp_path, dataset, annotation, candidate_doc)
    assert out['overCapRate'] == 0.5
    assert out['criteria']['M2'] is False
    assert out['medianCandidateChars'] > 1000
    assert out['criteria']['M4'] is False
    assert out['gate'] is False


def test_a_run_that_did_not_complete_or_overran_its_budget_breaks_m5(tmp_path: Path) -> None:
    dataset = [entry('q1', 'How many items of clothing did I pick up?', [user('I picked up boots.')])]
    annotation = gold([{'id': 'q1', 'relation': 'count', 'items': [item('boots')]}])
    for meta, expected in (
        ({'complete': False}, False),
        ({'failedCalls': 1}, False),
        ({'budgetStopped': 1}, False),
        ({'spentCny': 5.5}, False),
        ({'spentCny': 5.0}, True),
    ):
        reading = run(tmp_path, dataset, annotation, candidates([candidate('q1', ['boots'])], meta))
        assert reading['criteria']['M5'] is expected, meta
        assert reading['gate'] is expected, meta


def test_more_than_thirty_two_candidates_breaks_m4(tmp_path: Path) -> None:
    dataset = [entry('q1', 'How many items of clothing did I pick up?', [user('I picked up boots.')])]
    annotation = gold([{'id': 'q1', 'relation': 'count', 'items': [item('boots')]}])
    many = ['boots'] + [f'extra {index}' for index in range(35)]
    reading = run(tmp_path, dataset, annotation, candidates([candidate('q1', many)]))
    assert reading['medianCandidates'] == 36
    assert reading['criteria']['M4'] is False
    assert reading['gate'] is False
