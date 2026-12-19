#!/usr/bin/env python3
"""Whether a rendering-only change can reach `C1`, tested against the arithmetic that decides it.

`C1` asks for 6,000 prompt tokens per question against the registered arm's 7,326. The only cost lever
`resolution.ts` leaves open is *"printing the same events in fewer characters"*, and that claim is
worth an afternoon of arithmetic rather than 17.16 CNY of dispatch precisely because arithmetic over
an artifact cannot be wrong in the direction that flatters us -- as long as the four properties below
hold, which is what this file is for.

| property | the failure it prevents |
| --- | --- |
| the feature side is the side read | `llmUsage.promptTokens` is the arm plus the reference pipeline: 17,642,247 against the feature side's 14,652,345 on `48098500569`, a `C1` of 8,821 against the published 7,326 |
| the density is a quotient of two per-question means | the totals are over different multiplicities -- one pass of characters, `runs` passes of tokens -- and dividing them gives 1.04, which would price the target at 5,770 characters |
| the prompt is the whole assembled prompt, not the evidence | `promptChars` is the evidence after the cut; `deliveredPromptChars` is the prompt. Using the first understates the fixed block by 1,008 characters per question |
| a share is printed with the population it was measured on | the artifact stores the offered window and the prompt carries a prefix of it, so the share is labelled as one of the offered turns |

The last block of tests is the one that matters most: the arithmetic is pinned to `48098500569`'s own
published means, so a future change that makes a rendering look cheaper than it is fails here rather
than in a document.
"""

from __future__ import annotations

import importlib.util
import json
import math
import runpy
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools/render-ceiling.py'


def load():
    spec = importlib.util.spec_from_file_location('render_ceiling', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # `@dataclass` resolves annotations through `sys.modules[cls.__module__]`, so a module loaded from
    # a path has to be registered before it executes or the decorator reads `None`.
    sys.modules['render_ceiling'] = module
    spec.loader.exec_module(module)
    return module


ceiling = load()


TURN = '[2023/05/20 (Sat) 03:51] user: Can you give me numbered topics on radiation therapy ?'


def question(turns, prompt_chars=450, delivered=None):
    """One per-question record, with the two character fields the tool reads."""
    return {
        'questionId': 'q',
        'route': 'flat',
        'turns': [{'index': index, 'text': text} for index, text in enumerate(turns)],
        'promptChars': prompt_chars,
        'deliveredPromptChars': prompt_chars + 50 if delivered is None else delivered,
    }


def report(questions, *, runs=2, tokens=800, side=True, run_id='48098500569'):
    payload = {
        'dataset': 'longmemeval',
        'questionCount': len(questions),
        'runs': runs,
        'questions': questions,
        'revision': {'runId': run_id, 'sha': 'x'},
        'llmUsage': {'promptTokens': tokens * 4, 'calls': 9},
    }
    if side:
        payload['usageBySide'] = {
            'baseline': {'promptTokens': 12},
            'feature': {'promptTokens': tokens},
        }
    return payload


# --- one turn, split three ways -------------------------------------------------------------------


def test_the_header_is_everything_before_the_body():
    parts = ceiling.split_turn(TURN)
    assert parts.header == 31
    assert parts.body == len(TURN) - 31
    assert parts.total == len(TURN)


def test_the_date_part_is_what_a_session_grouped_pack_prints_once():
    parts = ceiling.split_turn(TURN)
    assert parts.date == 18  # `[2023/05/20 (Sat) `


def test_the_role_part_is_what_a_filtered_route_need_not_repeat():
    parts = ceiling.split_turn(TURN)
    assert parts.role == 6  # `user: `


def test_the_two_parts_never_sum_past_the_header():
    # The time and the closing bracket belong to the header and to neither component. A sum that
    # reached the header would mean a rendering could remove more than the header carries.
    parts = ceiling.split_turn(TURN)
    assert parts.date + parts.role < parts.header


def test_a_turn_with_no_dateline_is_all_body():
    text = 'a sentence with no header at all'
    parts = ceiling.split_turn(text)
    assert parts == ceiling.Parts(header=0, date=0, role=0, body=len(text))


def test_a_dateline_with_a_single_digit_month_is_not_a_dateline():
    # `prompt.ts` emits zero-padded parts, and a permissive pattern here would charge eight characters
    # of a body sentence to a header that was never printed.
    parts = ceiling.split_turn('[2023/5/20 (Sat) 03:51] user: body')
    assert parts.header == 0


def test_a_header_with_an_unnamed_role_still_parses():
    parts = ceiling.split_turn('[2023/05/20 (Sat) 03:51] system: body')
    assert parts.role == 8
    assert parts.body == 4


# --- the side, which is defect one ----------------------------------------------------------------


def test_the_feature_side_is_the_side_read_and_not_the_whole_run():
    payload = report([question([TURN])], tokens=400)
    assert ceiling.feature_tokens(payload) == 400
    assert payload['llmUsage']['promptTokens'] == 1600


def test_a_report_that_does_not_separate_its_sides_is_unreadable():
    payload = report([question([TURN])], side=False)
    with pytest.raises(ceiling.Unreadable, match='usageBySide'):
        ceiling.feature_tokens(payload)


def test_a_report_with_no_feature_side_is_unreadable():
    payload = report([question([TURN])])
    payload['usageBySide'] = {'baseline': {'promptTokens': 12}}
    with pytest.raises(ceiling.Unreadable, match='feature'):
        ceiling.feature_tokens(payload)


@pytest.mark.parametrize('feature', [{'promptTokens': 0}, {'promptTokens': -1}, {'promptTokens': True},
                                    {'promptTokens': '14652'}, {}])
def test_a_feature_side_without_a_positive_token_count_is_unreadable(feature):
    payload = report([question([TURN])])
    payload['usageBySide']['feature'] = feature
    with pytest.raises(ceiling.Unreadable, match='promptTokens'):
        ceiling.feature_tokens(payload)


# --- the roster -----------------------------------------------------------------------------------


@pytest.mark.parametrize('questions', [None, [], 'x', {'a': 1}])
def test_a_report_with_no_roster_is_unreadable(questions):
    payload = report([question([TURN])])
    payload['questions'] = questions
    with pytest.raises(ceiling.Unreadable, match='questions'):
        ceiling.questions_of(payload)


def test_a_roster_member_that_is_not_a_record_is_unreadable():
    payload = report([question([TURN])])
    payload['questions'] = [question([TURN]), 7]
    with pytest.raises(ceiling.Unreadable, match=r'questions\[1\]'):
        ceiling.questions_of(payload)


# --- the density, which is defect two and three ---------------------------------------------------


def test_tokens_per_question_divides_by_questions_times_runs():
    payload = report([question([TURN]), question([TURN])], runs=4, tokens=3200)
    assert ceiling.means(payload)['tokensPerQuestion'] == 400.0


@pytest.mark.parametrize('runs', [0, -1, True, '4', None])
def test_a_report_without_a_usable_run_count_is_unreadable(runs):
    payload = report([question([TURN])])
    payload['runs'] = runs
    with pytest.raises(ceiling.Unreadable, match='runs'):
        ceiling.means(payload)


@pytest.mark.parametrize('key', ['deliveredPromptChars', 'promptChars'])
@pytest.mark.parametrize('value', [-1, True, '500', None])
def test_a_character_field_that_is_not_a_count_is_unreadable(key, value):
    record = question([TURN])
    record[key] = value
    with pytest.raises(ceiling.Unreadable, match=key):
        ceiling.means(report([record]))


def test_the_density_is_a_quotient_of_two_per_question_means_not_of_two_totals():
    # 2 questions, 4 runs, 3200 feature tokens: 400 tokens per question and 500 characters per
    # question. The quotient of the totals would be 3200/1000 = 3.2 and the quotient of the means is
    # 0.8; only the second is a density, and the first is off by the run count.
    payload = report([question([TURN], prompt_chars=450), question([TURN], prompt_chars=450)], runs=4,
                     tokens=3200)
    measured = ceiling.means(payload)
    assert measured['promptChars'] == 500.0
    assert measured['tokensPerQuestion'] == 400.0
    assert measured['tokensPerChar'] == pytest.approx(0.8)


def test_the_prompt_is_the_whole_prompt_and_the_evidence_is_a_part_of_it():
    payload = report([question([TURN], prompt_chars=450)])
    measured = ceiling.means(payload)
    assert measured['evidenceChars'] == 450.0
    assert measured['promptChars'] == 500.0
    assert measured['fixedChars'] == 50.0


def test_evidence_that_exceeds_its_own_prompt_is_unreadable():
    record = question([TURN], prompt_chars=450)
    record['deliveredPromptChars'] = 400
    with pytest.raises(ceiling.Unreadable, match='exceeds the prompt'):
        ceiling.means(report([record]))


def failed_question(question_id='q9'):
    """The record a provider content filter leaves: no prompt, no turns, no character counts."""
    return {
        'questionId': question_id,
        'route': 'multi-session',
        'turns': [],
        'answer': '',
        'rawOutput': None,
    }


def test_a_question_with_no_prompt_is_excluded_from_the_means_and_named():
    # `50402292463`'s question 13 had all four rounds refused by the provider's content filter, so
    # its record carries no prompt and no character counts. It is not a prompt of zero characters:
    # counting it as one drags both character means down and charges the fixed block to nothing.
    payload = report(
        [question([TURN], prompt_chars=450), question([TURN], prompt_chars=450), failed_question()],
        runs=4,
        tokens=3200,
    )
    measured = ceiling.means(payload)
    assert measured['promptChars'] == 500.0
    assert measured['evidenceChars'] == 450.0
    assert measured['tokensPerQuestion'] == 400.0
    assert measured['unprompted'] == 1.0
    assert measured['unpromptedIds'] == ['q9']


def test_a_roster_where_no_question_delivered_a_prompt_is_unreadable():
    with pytest.raises(ceiling.Unreadable, match='no question'):
        ceiling.means(report([failed_question()]))


def test_a_record_with_only_one_character_count_missing_is_still_unreadable():
    record = question([TURN])
    record['promptChars'] = None
    with pytest.raises(ceiling.Unreadable, match='promptChars'):
        ceiling.means(report([record]))


def test_the_table_names_the_unprompted_questions():
    text = ceiling.render(ceiling.anatomy(report([question([TURN]), failed_question()])))
    assert 'unprompted' in text
    assert 'q9' in text


def test_the_density_is_measured_over_the_turn_characters_they_cost():
    # One turn whose header is 31 of 79 characters, so the share is 31/79 and not 31/79-of-prompt.
    payload = report([question([TURN])])
    parts = ceiling.density(payload['questions'])
    assert parts['turns'] == float(len(TURN))
    assert parts['headerShare'] == pytest.approx(31 / len(TURN))
    assert parts['dateShare'] == pytest.approx(18 / len(TURN))
    assert parts['roleShare'] == pytest.approx(6 / len(TURN))


def test_a_window_with_no_turn_text_is_unreadable():
    record = question([TURN])
    record['turns'] = []
    with pytest.raises(ceiling.Unreadable, match='no turn text'):
        ceiling.density([record])


def test_a_turn_without_text_is_unreadable_rather_than_weightless():
    record = question([TURN])
    record['turns'] = [{'index': 0}]
    with pytest.raises(ceiling.Unreadable, match='no `text`'):
        ceiling.density([record])


# --- the ceiling and the verdict ------------------------------------------------------------------


def test_the_ceiling_keeps_the_fixed_block_and_shrinks_the_evidence():
    # prompt 500 = 50 fixed + 450 evidence; header share 31/79. Ceiling = 50 + 450 * (1 - 31/79).
    result = ceiling.anatomy(report([question([TURN])]))
    share = 31 / len(TURN)
    assert result['ceilingChars'] == pytest.approx(50 + 450 * (1 - share))


def test_removing_every_header_character_moves_the_bill_by_exactly_that_much():
    result = ceiling.anatomy(report([question([TURN])]))
    removed = result['evidenceChars'] * result['headerShare'] * result['tokensPerChar']
    assert result['tokensPerQuestion'] - result['ceilingTokens'] == pytest.approx(removed)


def test_the_verdict_is_reachable_only_at_or_below_the_target():
    payload = report([question([TURN])])
    reached = math.ceil(ceiling.anatomy(payload)['ceilingTokens'])
    assert ceiling.anatomy(payload, target=reached)['reachable'] is True
    assert ceiling.anatomy(payload, target=reached - 1)['reachable'] is False


def test_the_shortfall_is_reported_in_tokens_and_in_evidence_characters():
    result = ceiling.anatomy(report([question([TURN])]), target=200)
    assert result['shortfallTokens'] == pytest.approx(result['ceilingTokens'] - 200)
    assert result['evidenceCharsToDrop'] == pytest.approx(
        result['shortfallTokens'] / result['tokensPerChar']
    )


def test_a_reachable_reading_asks_for_no_evidence_characters_to_be_dropped():
    result = ceiling.anatomy(report([question([TURN])]), target=300)
    assert result['evidenceCharsToDrop'] == 0.0


def test_the_reading_names_the_dispatch_it_stands_on():
    assert ceiling.anatomy(report([question([TURN])], run_id='48098500569'))['run'] == '48098500569'


def test_a_numeric_run_id_is_read_as_its_digits():
    payload = report([question([TURN])])
    payload['revision'] = {'runId': 48098500569}
    assert ceiling.anatomy(payload)['run'] == '48098500569'


@pytest.mark.parametrize('revision', [None, {}, {'runId': ''}, {'runId': True}, {'runId': 4.5}])
def test_a_reading_with_no_dispatch_is_unreadable(revision):
    payload = report([question([TURN])])
    payload['revision'] = revision
    with pytest.raises(ceiling.Unreadable, match='runId'):
        ceiling.anatomy(payload)


# --- the table ------------------------------------------------------------------------------------


def test_the_table_prints_the_target_the_bill_and_the_ceiling():
    text = ceiling.render(ceiling.anatomy(report([question([TURN])])))
    assert '48098500569' in text
    assert '6,000' in text
    assert 'tokens per character' in text


def test_the_table_says_a_shortfall_cannot_be_closed_by_rendering():
    text = ceiling.render(ceiling.anatomy(report([question([TURN])]), target=200))
    assert 'cannot reach the target without removing evidence' in text
    assert 'verdict: a rendering-only change can reach the target' not in text


def test_the_table_says_a_reachable_target_is_reachable():
    text = ceiling.render(ceiling.anatomy(report([question([TURN])]), target=300))
    assert 'verdict: a rendering-only change can reach the target' in text
    assert 'cannot reach' not in text


# --- the published reading, which is the reason the tool exists ------------------------------------


def published_report(questions=20):
    """The registered arm's own means, at a roster small enough to build in a test.

    Per question: 82 turns of 401 characters (31 of them header), 28,180 characters of evidence, a
    29,188-character prompt and 7,326.2 prompt tokens after four runs -- the values `48098500569`
    reports at `usageBySide.feature` and in `C1`.
    """
    turn = '[2023/05/20 (Sat) 03:51] user: ' + 'x' * (401 - 31)
    assert len(turn) == 401
    records = [
        {
            'questionId': f'q{index}',
            'route': 'flat',
            'turns': [{'index': i, 'text': turn} for i in range(82)],
            'promptChars': 28180,
            'deliveredPromptChars': 29188,
        }
        for index in range(questions)
    ]
    tokens = round(7326.1725 * questions * 4)
    return {
        'questionCount': questions,
        'runs': 4,
        'questions': records,
        'revision': {'runId': '48098500569'},
        'llmUsage': {'promptTokens': tokens + 2795192},
        'usageBySide': {'feature': {'promptTokens': tokens}, 'baseline': {'promptTokens': 2795192}},
    }


def test_the_published_bill_is_reproduced_at_seven_thousand_three_hundred():
    result = ceiling.anatomy(published_report())
    assert result['tokensPerQuestion'] == pytest.approx(7326.2, abs=0.2)


def test_removing_every_header_character_leaves_the_bill_above_the_target():
    # The finding: 82 turns of 401 characters carry 31 characters of header each, i.e. 7.73% of the
    # turn text. Str ictly below 18.1% of the prompt, so the ceiling is ~6,780 against a 6,000 target.
    result = ceiling.anatomy(published_report())
    assert result['headerShare'] == pytest.approx(82 * 31 / (82 * 401))
    assert result['ceilingTokens'] == pytest.approx(6_780, abs=30)
    assert result['reachable'] is False
    assert result['shortfallTokens'] == pytest.approx(780, abs=30)


# --- the command line -----------------------------------------------------------------------------


def write(tmp_path, payload):
    path = tmp_path / 'report.json'
    path.write_text(json.dumps(payload), encoding='utf-8')
    return path


def test_the_cli_exits_zero_when_the_rendering_can_reach_the_target(tmp_path, capsys):
    path = write(tmp_path, report([question([TURN])]))
    assert ceiling.main([str(path), '--target', '300']) == 0
    assert '48098500569' in capsys.readouterr().out


def test_the_cli_exits_five_when_it_cannot(tmp_path, capsys):
    path = write(tmp_path, report([question([TURN])]))
    assert ceiling.main([str(path), '--target', '200']) == 5
    assert 'cannot reach' in capsys.readouterr().out


def test_the_report_flag_publishes_a_shortfall_without_gating(tmp_path, capsys):
    path = write(tmp_path, report([question([TURN])]))
    assert ceiling.main([str(path), '--target', '200', '--publish']) == 0
    assert 'cannot reach' in capsys.readouterr().out


def test_the_report_flag_still_fails_an_unreadable_report(tmp_path, capsys):
    path = write(tmp_path, report([question([TURN])], side=False))
    assert ceiling.main([str(path), '--publish']) == 2
    assert 'unreadable' in capsys.readouterr().err


def test_the_json_flag_prints_the_reading_as_data(tmp_path, capsys):
    path = write(tmp_path, report([question([TURN])]))
    assert ceiling.main([str(path), '--json', '--target', '300']) == 0
    assert json.loads(capsys.readouterr().out)['reachable'] is True


def test_the_cli_refuses_a_missing_report(tmp_path, capsys):
    assert ceiling.main([str(tmp_path / 'absent.json')]) == 2
    assert 'no such artifact' in capsys.readouterr().err


def test_the_cli_refuses_a_report_that_is_not_json(tmp_path, capsys):
    path = tmp_path / 'report.json'
    path.write_text('{not json', encoding='utf-8')
    assert ceiling.main([str(path)]) == 2
    assert 'not readable JSON' in capsys.readouterr().err


def test_the_cli_refuses_bytes_that_are_not_utf8(tmp_path, capsys):
    path = tmp_path / 'report.json'
    path.write_bytes(b'\xff\xfe{}')
    assert ceiling.main([str(path)]) == 2
    assert 'not readable JSON' in capsys.readouterr().err


def test_the_cli_refuses_a_json_document_that_is_not_a_report(tmp_path, capsys):
    path = tmp_path / 'report.json'
    path.write_text('[1, 2, 3]', encoding='utf-8')
    assert ceiling.main([str(path)]) == 2
    assert 'not a report object' in capsys.readouterr().err


@pytest.mark.parametrize('target', ['0', '-1'])
def test_the_cli_refuses_a_target_that_is_not_positive(tmp_path, capsys, target):
    path = write(tmp_path, report([question([TURN])]))
    assert ceiling.main([str(path), '--target', target]) == 2
    assert 'must be positive' in capsys.readouterr().err


def test_the_module_runs_as_a_script(tmp_path, monkeypatch, capsys):
    path = write(tmp_path, report([question([TURN])]))
    monkeypatch.setattr(sys, 'argv', ['render-ceiling.py', str(path), '--target', '300'])
    with pytest.raises(SystemExit) as raised:
        runpy.run_path(str(SCRIPT), run_name='__main__')
    assert raised.value.code == 0
    assert '48098500569' in capsys.readouterr().out


def test_help_exits_zero(capsys):
    with pytest.raises(SystemExit) as raised:
        ceiling.main(['--help'])
    assert raised.value.code == 0
    assert 'token target' in capsys.readouterr().out


# --- the wiring, because a tool nobody calls is a tool that does not exist ------------------------


def workflow_steps():
    """The `name:`/`run:` pairs of the benchmark workflow, in file order."""
    text = (ROOT / '.github/workflows/benchmark-cortex-memory.yml').read_text(encoding='utf-8')
    steps = []
    for block in text.split('\n      - name: ')[1:]:
        name, _, body = block.partition('\n')
        steps.append((name.strip(), body))
    return steps


def test_the_benchmark_workflow_runs_the_instrument_on_the_artifact():
    matches = [body for name, body in workflow_steps() if 'render-ceiling.py' in body]
    assert len(matches) == 1
    # It reads the report the arm writes, by the path the other readouts use.
    assert 'packages/cortex-memory/benchmark-cortex-memory-ablation-report.json' in matches[0]


def test_the_instrument_runs_after_the_arm_has_written_the_report():
    names = [name for name, _ in workflow_steps()]
    instrument = next(
        index for index, (_, body) in enumerate(workflow_steps()) if 'render-ceiling.py' in body
    )
    runner = names.index('Run cortex-memory A/B')
    assert instrument > runner


def test_the_instrument_publishes_rather_than_gating_and_does_not_swallow_its_own_failure():
    body = next(body for _, body in workflow_steps() if 'render-ceiling.py' in body)
    # A shortfall is a finding, so the flag that turns it into exit 0 travels with the call.
    assert '--publish' in body
    # ... and the step has no advisory escape, because there is no advisory failure left.
    assert 'continue-on-error' not in body
    # `pipefail` is what carries the exit code through `tee`.
    assert 'set -euo pipefail' in body

