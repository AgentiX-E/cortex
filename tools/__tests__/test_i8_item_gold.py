#!/usr/bin/env python3
"""Tests for tools/i8-item-gold.mjs — the annotator that writes the gold item-name file.

The file this tool produces replaces an anchor the previous gate got wrong (the answer string of a
count is a derived value, not an item). What the tests below pin is the contract that makes it a
label: the population is the product classifier's enumeration questions and nothing else; the prompt
carries the question, the gold answer and only the gold sessions; a parsed item keeps a grounded flag
rather than being repaired or dropped; the integer-count check is recorded only where it is defined;
a budget stop happens before the call and leaves the run incomplete; and a failed or unparseable
reply is visible in the output rather than silently skipped.

The model is a local HTTP stub, as in the other harness CLI tests.
"""

from __future__ import annotations

import contextlib
import json
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Iterator

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'i8-item-gold.mjs'


class _StubHandler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        length = int(self.headers.get('content-length', '0'))
        body = json.loads(self.rfile.read(length).decode('utf-8'))
        self.server.recorded.append(body)
        status, reply = self.server.replies[min(len(self.server.recorded) - 1, len(self.server.replies) - 1)]
        if status != 200:
            payload = json.dumps({'error': {'message': reply}}).encode()
        else:
            payload = json.dumps(
                {
                    'choices': [{'message': {'content': reply}, 'finish_reason': 'stop'}],
                    'usage': {'prompt_tokens': 120, 'completion_tokens': 30, 'total_tokens': 150},
                }
            ).encode()
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args: object) -> None:
        """Silence the per-request line; the recorded bodies are the record."""


@contextlib.contextmanager
def stub(replies: list[tuple[int, str]]) -> Iterator[tuple[str, list[dict]]]:
    server = ThreadingHTTPServer(('127.0.0.1', 0), _StubHandler)
    server.recorded = []
    server.replies = replies
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f'http://127.0.0.1:{server.server_address[1]}/v1', server.recorded
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=10)


def entry(
    question_id: str,
    question: str,
    answer: str,
    sessions: list[list[dict[str, str]]],
    *,
    question_type: str = 'multi-session',
    gold: list[int] | None = None,
) -> dict:
    gold_indexes = gold if gold is not None else [0]
    return {
        'question_id': question_id,
        'question_type': question_type,
        'question': question,
        'question_date': '2023/05/30 (Tue) 23:40',
        'answer': answer,
        'answer_session_ids': [f's-{question_id}-{index}' for index in gold_indexes],
        'haystack_session_ids': [f's-{question_id}-{index}' for index in range(len(sessions))],
        'haystack_dates': ['2023/05/20 (Sat) 02:21'] * len(sessions),
        'haystack_sessions': sessions,
    }


def write(tmp_path: Path, dataset: list[dict]) -> Path:
    path = tmp_path / 'dataset.json'
    path.write_text(json.dumps(dataset))
    return path


def export(script: str) -> dict:
    """Run a tiny ES module that imports the tool's exported functions and prints JSON."""
    result = subprocess.run(
        ['node', '--input-type=module', '-e', script],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def run(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    base = {'PATH': '/usr/local/bin:/usr/bin:/bin'}
    return subprocess.run(
        ['node', str(TOOL), *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
        env={**base, **(env or {})},
    )


def turns(*texts: str) -> list[dict[str, str]]:
    return [{'role': 'user', 'content': text} for text in texts]


def test_the_population_is_the_enumeration_questions_only(tmp_path: Path) -> None:
    dataset = [
        entry('q-enum', 'How many items of clothing did I buy?', '2', [turns('I bought two coats.')]),
        entry(
            'q-deriv',
            'What percentage of my shoes did I pack?',
            '40%',
            [turns('I packed 40%.')],
        ),
        entry(
            'q-abs',
            'How many items of clothing did I buy?',
            '3',
            [turns('I bought three coats.')],
            question_type='multi-session',
        ),
        entry('q-single', 'How many items of clothing did I buy?', '2', [turns('Two.')], question_type='single-session-user'),
    ]
    dataset[2]['question_id'] = 'q-abs_abs'
    out = tmp_path / 'out.json'
    result = run('--dataset', str(write(tmp_path, dataset)), '--out', str(out), '--dry-run')
    assert result.returncode == 0, result.stderr
    assert 'dry run: 1 prompts built' in result.stdout
    written = json.loads(out.read_text())
    assert written['meta']['population'] == 1
    assert written['meta']['calls'] == 0


def test_prompt_carries_question_answer_and_only_gold_sessions() -> None:
    script = """
    import { buildPrompt } from './tools/i8-item-gold.mjs';
    const entry = {
      question_id: 'q1',
      question: 'How many items of clothing do I need to pick up?',
      answer: '2',
      answer_session_ids: ['s-gold'],
      haystack_session_ids: ['s-gold', 's-noise'],
      haystack_dates: ['2023/02/15 (Wed) 06:30', '2023/02/16 (Thu) 07:00'],
      haystack_sessions: [
        [{ role: 'user', content: 'I still need to pick up my dry cleaning for the blazer.' }],
        [{ role: 'user', content: 'I went to the aquarium and saw a turtle.' }],
      ],
    };
    const prompt = buildPrompt(entry);
    console.log(JSON.stringify({ system: prompt.system, user: prompt.user, text: prompt.text }));
    """
    out = export(script)
    user = out['user']
    assert 'How many items of clothing do I need to pick up?' in user
    assert 'Gold answer: 2' in user
    assert 'dry cleaning for the blazer' in user
    assert 'aquarium' not in user
    assert 'copied verbatim' in user
    assert '{"relation"' in user
    assert out['system'] in out['text']


def test_parse_annotation_accepts_fenced_json_and_refuses_bad_shapes() -> None:
    script = """
    import { parseAnnotation } from './tools/i8-item-gold.mjs';
    const cases = [
      '{"relation": "count", "items": ["dry cleaning", "boots"]}',
      '```json\\n{"relation": "sum", "items": ["$20 repair"]}\\n```',
      '{"relation": "total", "items": []}',
      '{"relation": "count", "items": [1, 2]}',
      'not json at all',
    ];
    console.log(JSON.stringify(cases.map((reply) => parseAnnotation(reply))));
    """
    parsed = export(script)
    assert parsed[0] == {'parseOk': True, 'relation': 'count', 'items': ['dry cleaning', 'boots'], 'note': ''}
    assert parsed[1]['parseOk'] is True and parsed[1]['relation'] == 'sum'
    assert parsed[2]['parseOk'] is False
    assert parsed[3]['parseOk'] is False
    assert parsed[4]['parseOk'] is False


def test_annotate_record_grounds_items_and_checks_the_integer_count() -> None:
    script = """
    import { annotateRecord } from './tools/i8-item-gold.mjs';
    const entry = {
      question_id: 'q1', question: 'How many items?', answer: '3',
      answer_session_ids: ['s1'], haystack_session_ids: ['s1'], haystack_dates: ['2023/02/15'],
      haystack_sessions: [[{ role: 'user', content: 'I need to collect my dry cleaning and the boots from Zara.' }]],
    };
    const good = annotateRecord(entry, '{"relation": "count", "items": ["dry cleaning", "boots", "unseen hat"]}');
    const short = annotateRecord(entry, '{"relation": "count", "items": ["dry cleaning", "boots"]}');
    const summed = annotateRecord({ ...entry, answer: '$185' }, '{"relation": "sum", "items": ["$185 bill"]}');
    const broken = annotateRecord(entry, 'no json');
    console.log(JSON.stringify({ good, short, summed, broken }));
    """
    out = export(script)
    good = out['good']
    assert [item['grounded'] for item in good['items']] == [True, True, False]
    assert good['countConsistent'] is True
    assert out['short']['countConsistent'] is False
    assert out['summed']['countConsistent'] is None
    assert out['broken']['parseOk'] is False and out['broken']['items'] == []


def test_an_item_may_not_span_two_turns_to_ground_itself() -> None:
    script = """
    import { annotateRecord } from './tools/i8-item-gold.mjs';
    const entry = {
      question_id: 'q1', question: 'How many items?', answer: '2',
      answer_session_ids: ['s1'], haystack_session_ids: ['s1'], haystack_dates: ['2023/02/15'],
      haystack_sessions: [[
        { role: 'user', content: 'I still need my hat' },
        { role: 'assistant', content: 'boots are also waiting at the store.' },
      ]],
    };
    const record = annotateRecord(entry, '{"relation": "count", "items": ["hat boots", "hat"]}');
    console.log(JSON.stringify(record.items));
    """
    items = export(script)
    assert items[0]['text'] == 'hat boots' and items[0]['grounded'] is False
    assert items[1]['text'] == 'hat' and items[1]['grounded'] is True


def test_the_run_records_every_question_and_prices_the_ledger(tmp_path: Path) -> None:
    dataset = [
        entry(
            'q1',
            'How many items of clothing did I need to pick up?',
            '2',
            [turns('I still need to pick up my dry cleaning and the boots from Zara.')],
        ),
        entry('q2', 'How many projects have I led?', '2', [turns('I led project Alpha and project Beta.')]),
    ]
    out = tmp_path / 'out.json'
    replies = [
        (200, '{"relation": "count", "items": ["dry cleaning", "boots"]}'),
        (200, '{"relation": "count", "items": ["project Alpha", "project Beta"]}'),
    ]
    with stub(replies) as (base, recorded):
        result = run(
            '--dataset',
            str(write(tmp_path, dataset)),
            '--out',
            str(out),
            '--budget-cny',
            '100',
            env={
                'PATH': '/usr/local/bin:/usr/bin:/bin',
                'DEEPSEEK_API_KEY': 'test-key',
                'DEEPSEEK_BASE_URL': base,
            },
        )
    assert result.returncode == 0, result.stderr
    written = json.loads(out.read_text())
    meta = written['meta']
    assert meta['calls'] == 2 and meta['complete'] is True and meta['failedCalls'] == 0
    assert meta['promptTokens'] == 240 and meta['completionTokens'] == 60
    assert meta['spentCny'] > 0
    assert written['summary']['parseRate'] == 1.0
    assert written['summary']['groundedRate'] == 1.0
    assert written['summary']['countRate'] == 1.0
    assert [question['id'] for question in written['questions']] == ['q1', 'q2']
    assert len(recorded) == 2
    assert 'Gold answer: 2' in recorded[0]['messages'][0]['content']


def test_a_budget_that_cannot_afford_the_first_call_stops_before_calling(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I need to pick up?', '2', [turns('I bought boots.')]),
    ]
    out = tmp_path / 'out.json'
    with stub([(200, '{"relation": "count", "items": ["boots"]}')]) as (base, recorded):
        result = run(
            '--dataset',
            str(write(tmp_path, dataset)),
            '--out',
            str(out),
            '--budget-cny',
            '0.000001',
            env={
                'PATH': '/usr/local/bin:/usr/bin:/bin',
                'DEEPSEEK_API_KEY': 'test-key',
                'DEEPSEEK_BASE_URL': base,
            },
        )
    assert result.returncode == 0, result.stderr
    written = json.loads(out.read_text())
    assert written['meta']['budgetStopped'] == 1
    assert written['meta']['calls'] == 0
    assert written['meta']['complete'] is False
    assert written['questions'] == []
    assert recorded == []


def test_a_rejected_call_and_an_unparseable_reply_are_both_visible(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I need to pick up?', '2', [turns('I bought boots.')]),
        entry('q2', 'How many projects have I led?', '1', [turns('I led project Alpha.')]),
    ]
    out = tmp_path / 'out.json'
    with stub([(400, 'bad request'), (200, 'I am sorry, I cannot answer that.')]) as (base, recorded):
        result = run(
            '--dataset',
            str(write(tmp_path, dataset)),
            '--out',
            str(out),
            '--budget-cny',
            '100',
            env={
                'PATH': '/usr/local/bin:/usr/bin:/bin',
                'DEEPSEEK_API_KEY': 'test-key',
                'DEEPSEEK_BASE_URL': base,
            },
        )
    assert result.returncode == 0, result.stderr
    written = json.loads(out.read_text())
    assert written['meta']['failedCalls'] == 1
    assert written['meta']['parseFailures'] == 1
    assert written['meta']['complete'] is False
    assert [question['id'] for question in written['questions']] == ['q2']
    assert written['questions'][0]['parseOk'] is False
    assert len(recorded) == 2
