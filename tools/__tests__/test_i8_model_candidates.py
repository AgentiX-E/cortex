#!/usr/bin/env python3
"""Tests for tools/i8-model-candidates.mjs — the model-side candidate extractor.

The deterministic item extractor covered 41.5% of the gold item names (and 88.3% with the compression
gone), so the pre-registered second generator is a reader. What the tests below pin is the contract
that makes its output a candidate list rather than an answer: the prompt carries the question and only
the gold sessions and never the gold answer; a reply over the cap is truncated visibly (`overCap`)
instead of rejected or repaired silently; a parse failure stays a record with no candidates; a budget
stop happens before the call; and the run carries its id into the artifact so the coverage reading can
name the dispatch that produced it.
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
TOOL = REPO / 'tools' / 'i8-model-candidates.mjs'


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


def turns(*texts: str) -> list[dict[str, str]]:
    return [{'role': 'user', 'content': text} for text in texts]


def write(tmp_path: Path, dataset: list[dict]) -> Path:
    path = tmp_path / 'dataset.json'
    path.write_text(json.dumps(dataset))
    return path


def export(script: str) -> dict:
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


def test_the_population_is_the_enumeration_questions_only(tmp_path: Path) -> None:
    dataset = [
        entry('q-enum', 'How many items of clothing did I buy?', '2', [turns('I bought two coats.')]),
        entry('q-deriv', 'What percentage of my shoes did I pack?', '40%', [turns('I packed 40%.')]),
        entry('q-abs', 'How many items of clothing did I buy?', '3', [turns('I bought three coats.')]),
        entry('q-single', 'How many items of clothing did I buy?', '2', [turns('Two.')], question_type='single-session-user'),
    ]
    dataset[2]['question_id'] = 'q-abs_abs'
    out = tmp_path / 'out.json'
    result = run('--dataset', str(write(tmp_path, dataset)), '--out', str(out), '--dry-run', '--run-id', '12345678901')
    assert result.returncode == 0, result.stderr
    assert 'dry run: 1 prompts built' in result.stdout
    written = json.loads(out.read_text())
    assert written['meta']['population'] == 1
    assert written['meta']['candidateCap'] == 32
    assert written['meta']['calls'] == 0
    assert written['runId'] == '12345678901'


def test_prompt_carries_question_gold_sessions_and_never_the_answer() -> None:
    script = """
    import { buildPrompt, CANDIDATE_CAP, CANDIDATE_RULES } from './tools/i8-model-candidates.mjs';
    const entry = {
      question_id: 'q1',
      question: 'How many items of clothing do I need to pick up?',
      answer: '2',
      answer_session_ids: ['s-gold'],
      haystack_session_ids: ['s-gold', 's-noise'],
      haystack_dates: ['2023/02/15 (Wed) 06:30', '2023/02/16 (Thu) 07:00'],
      haystack_sessions: [
        [{ role: 'user', content: 'I still need to pick up my dry cleaning and the boots from Zara.' }],
        [{ role: 'user', content: 'I went to the aquarium and saw a turtle.' }],
      ],
    };
    const prompt = buildPrompt(entry);
    console.log(JSON.stringify({ system: prompt.system, user: prompt.user, text: prompt.text, cap: CANDIDATE_CAP, rules: CANDIDATE_RULES }));
    """
    out = export(script)
    user = out['user']
    assert 'How many items of clothing do I need to pick up?' in user
    assert 'dry cleaning and the boots from Zara' in user
    assert 'aquarium' not in user
    assert 'Gold answer' not in user
    assert '{"items"' in user
    assert 'at most 32' in user
    assert out['cap'] == 32
    assert out['system'] in out['text']


def test_parse_candidates_accepts_fenced_json_enforces_the_cap_and_refuses_bad_shapes() -> None:
    script = """
    import { parseCandidates } from './tools/i8-model-candidates.mjs';
    const over = JSON.stringify({ items: Array.from({ length: 35 }, (_, index) => `item ${index}`) });
    const cases = [
      '{"items": ["dry cleaning", "boots"]}',
      '```json\\n{"items": ["$20 repair"]}\\n```',
      over,
      '{"items": [1, 2]}',
      '["bare", "array"]',
      'not json at all',
      '{"items": []}',
    ];
    console.log(JSON.stringify(cases.map((reply) => parseCandidates(reply))));
    """
    parsed = export(script)
    assert parsed[0] == {'parseOk': True, 'overCap': False, 'items': ['dry cleaning', 'boots'], 'note': ''}
    assert parsed[1]['parseOk'] is True and parsed[1]['items'] == ['$20 repair']
    assert parsed[2]['parseOk'] is True and parsed[2]['overCap'] is True
    assert len(parsed[2]['items']) == 32
    assert parsed[2]['items'][0] == 'item 0' and parsed[2]['items'][-1] == 'item 31'
    assert parsed[3]['parseOk'] is False and parsed[3]['items'] == []
    assert parsed[4]['parseOk'] is False
    assert parsed[5]['parseOk'] is False
    assert parsed[6] == {'parseOk': True, 'overCap': False, 'items': [], 'note': ''}


def test_candidate_records_and_summary_count_every_visible_shape() -> None:
    script = """
    import { candidateRecord, summarize } from './tools/i8-model-candidates.mjs';
    const entry = { question_id: 'q1', question: 'How many?' };
    const records = [
      candidateRecord(entry, '{"items": ["boots", "coat", "hat"]}'),
      { ...candidateRecord(entry, '{"items": ["one"]}'), overCap: true },
      candidateRecord(entry, 'not json'),
    ];
    console.log(JSON.stringify({ records, summary: summarize(records) }));
    """
    out = export(script)
    records = out['records']
    assert records[0]['candidateChars'] == len('boots, coat, hat')
    assert records[0]['parseOk'] is True and records[0]['items'] == ['boots', 'coat', 'hat']
    assert records[2]['parseOk'] is False and records[2]['items'] == [] and records[2]['candidateChars'] == 0
    summary = out['summary']
    assert summary['questions'] == 3
    assert summary['parsed'] == 2 and abs(summary['parseRate'] - 2 / 3) < 1e-9
    assert summary['overCap'] == 1 and abs(summary['overCapRate'] - 1 / 3) < 1e-9
    assert summary['candidates'] == 4
    assert summary['medianCandidates'] == 1
    assert summary['medianCandidateChars'] == sorted([len('boots, coat, hat'), len('one'), 0])[1]


def test_the_run_records_every_question_and_prices_the_ledger(tmp_path: Path) -> None:
    dataset = [
        entry('q1', 'How many items of clothing did I need to pick up?', '2', [turns('I still need dry cleaning and boots from Zara.')]),
        entry('q2', 'How many projects have I led?', '2', [turns('I led project Alpha and project Beta.')]),
    ]
    out = tmp_path / 'out.json'
    replies = [
        (200, '{"items": ["dry cleaning", "boots"]}'),
        (200, '{"items": ["project Alpha", "project Beta"]}'),
    ]
    with stub(replies) as (base, recorded):
        result = run(
            '--dataset',
            str(write(tmp_path, dataset)),
            '--out',
            str(out),
            '--budget-cny',
            '100',
            '--run-id',
            '99999999999',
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
    assert meta['overCap'] == 0
    assert written['runId'] == '99999999999'
    assert written['summary']['parseRate'] == 1.0
    assert [question['id'] for question in written['questions']] == ['q1', 'q2']
    assert len(recorded) == 2
    prompt = recorded[0]['messages'][0]['content']
    assert 'How many items of clothing did I need to pick up?' in prompt
    assert 'Gold answer' not in prompt


def test_a_budget_that_cannot_afford_the_first_call_stops_before_calling(tmp_path: Path) -> None:
    dataset = [entry('q1', 'How many items did I need to pick up?', '1', [turns('I bought boots.')])]
    out = tmp_path / 'out.json'
    with stub([(200, '{"items": ["boots"]}')]) as (base, recorded):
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
        entry('q1', 'How many items did I need to pick up?', '1', [turns('I bought boots.')]),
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


def test_both_i8_workflows_check_the_expected_sha_where_the_file_was_written() -> None:
    """Run 51200872958: the download wrote to `data/`, `sha256sum --check` read the repo root.

    The dispatch input `expected_sha` was empty on run `51094769414`, so the check never ran and the
    relative path was never exercised. A check that fails open when its input is absent is fine; a check
    whose path is wrong when the input is present is a dispatch refused for the wrong reason. Both I8
    workflows carry the same block, so both are pinned here.
    """
    for name in ('i8-item-gold.yml', 'i8-model-candidates.yml'):
        text = (REPO / '.github' / 'workflows' / name).read_text()
        assert '(cd "${{ github.workspace }}/data" && printf' in text, name
        assert "longmemeval_s_cleaned.json\\n' \"$EXPECTED_SHA\" | sha256sum --check --strict -)" in text, name


def test_the_candidate_rules_ask_for_item_grain_and_the_whole_mentioning_phrase() -> None:
    """Pre-registration v2: the 79.8% reading's two named causes get one rule each.

    Run `51201337385` missed 44 gold items; 37 had no lexical relation, and the two causes the
    diagnosis named were grain (a candidate saying "8 edX courses" where the gold lists each course)
    and phrase shape (a candidate giving the bare noun where the gold carries the words around it).
    Both rules are pinned here so a later edit cannot drop them silently.
    """
    rules = export(
        "import { CANDIDATE_RULES, CANDIDATE_CAP } from './tools/i8-model-candidates.mjs';"
        "console.log(JSON.stringify({ rules: CANDIDATE_RULES, cap: CANDIDATE_CAP }));"
    )
    text = rules['rules']
    assert 'One item per entry, at the grain of the question' in text
    assert 'never as a' in text and 'group such as "8 courses"' in text
    assert 'Quote the whole phrase that mentions the item' in text
    assert '1 to 15 words' in text
    assert 'at most 32' in text
    assert rules['cap'] == 32


def test_selection_prompt_carries_the_question_the_candidate_list_and_the_selection_rules() -> None:
    """`--mode select`: the reader chooses from the list, so the list has to be the prompt's body.

    The union covers 90.4% at 1,082 candidates a question; a selection interface is what the union
    reading named as the missing piece. What the test pins is that the prompt carries the question and
    the candidates and does not silently fall back to the extraction prompt (which shows the sessions
    and asks for phrases the model has to invent).
    """
    script = """
    import { buildSelectionPrompt, SELECTION_RULES } from './tools/i8-model-candidates.mjs';
    const prompt = buildSelectionPrompt(
      { question_id: 'q1', question: 'How many musical instruments do I own?' },
      ['Fender Stratocaster electric guitar', 'boots', 'kitchen table'],
    );
    console.log(JSON.stringify({ user: prompt.user, rules: SELECTION_RULES, system: prompt.system, text: prompt.text }));
    """
    out = export(script)
    user = out['user']
    assert 'How many musical instruments do I own?' in user
    assert 'Fender Stratocaster electric guitar, boots, kitchen table' in user
    assert '3 spans' in user
    assert 'Reference sessions' not in user
    assert 'at most 32' in user
    assert 'copied verbatim from the candidate list' in user
    assert '{"items"' in user
    assert out['system'] in out['text']


def test_union_candidate_map_is_the_deduplicated_concatenation_in_order() -> None:
    script = """
    import { unionCandidateMap } from './tools/i8-model-candidates.mjs';
    const dataset = [{
      question_id: 'q1',
      question_type: 'multi-session',
      question: 'How many items of clothing do I need to pick up?',
      question_date: '2023/05/30 (Tue) 23:40',
      answer: '2',
      answer_session_ids: ['s-gold'],
      haystack_session_ids: ['s-gold'],
      haystack_dates: ['2023/05/20 (Sat) 02:21'],
      haystack_sessions: [[{ role: 'user', content: 'I need to pick up my navy blue blazer from the cleaner and my boots.' }]],
    }];
    const model = { questions: [{ id: 'q1', items: ['navy blue blazer', 'wool coat'] }] };
    const map = unionCandidateMap(dataset, model);
    const list = map.get('q1');
    console.log(JSON.stringify({ list, unique: new Set(list).size }));
    """
    out = export(script)
    values = out['list']
    assert 'navy blue blazer' in values
    assert 'boots' in values
    assert 'wool coat' in values
    assert out['unique'] == len(values), 'the union list is de-duplicated by value'
    assert values.index('wool coat') > max(i for i, value in enumerate(values) if value == 'boots')
