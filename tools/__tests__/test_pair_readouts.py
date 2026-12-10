#!/usr/bin/env python3
"""Two arms over the same questions are one measurement, not two percentages.

The screening pair this file exists for is `indexEmbedding: none` with `lexicalWeighting: idf` against the
same arm with `flat`. Both were dispatched at one commit, over the same sampler, with the same repetition
count and the same reader, so every question was answered twice by the same instrument. Reporting the two
accuracies side by side would treat them as independent samples and lose the only variance that matters.

## What the pairing buys, and what it costs

`86.0%` against `85.5%` on 200 questions is nine questions of a difference; `86.0%` against `41.0%` is
ninety. Only the paired table says which of those is a signal, because the discordant cells are where the
two arms disagreed and the concordant ones are questions that cannot inform the choice at all. McNemar's
exact test is the right form here rather than the chi-square approximation: at 200 questions over two
repetitions the discordant count is routinely under 25, which is where the approximation stops being safe.

## The refusal, and why it is a refusal rather than a warning

A paired test over two different rosters is an unpaired test with a table drawn around it. `--screening`
samples by round-robin, so two dispatches can legitimately disagree on the population -- one run at `MR`
alone, one at `all` -- and the difference between them would then be read as a treatment. The tool exits
rather than naming a number, because a number that exists is a number somebody quotes.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools/pair-readouts.py'


def load_module():
    """Import the script by path, so the tests exercise the file an operator runs."""
    spec = importlib.util.spec_from_file_location('pair_readouts', SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


PAIR = load_module()


def roster(rows, *, index_embedding='none', weighting='idf', generated_at='2026-12-10T00:00:00Z'):
    """A readout artifact in the shape the workflow publishes, with only the fields read."""
    return {
        'generatedAt': generated_at,
        'config': {
            'indexEmbedding': index_embedding,
            'lexicalWeighting': weighting,
            'maxTurnChars': 400,
            'relevanceTopK': 256,
        },
        'roster': [
            {'questionId': question_id, 'capability': capability, 'correct': correct, 'answer': None}
            for question_id, capability, correct in rows
        ],
    }


def write(tmp_path: Path, payload: dict, name: str = 'readout.json') -> Path:
    path = tmp_path / name
    path.write_text(json.dumps(payload), encoding='utf-8')
    return path


def test_the_two_percentages_and_the_delta_come_from_one_table(tmp_path) -> None:
    control = write(
        tmp_path,
        roster([('q1', 'IE', True), ('q2', 'IE', True), ('q3', 'IE', False), ('q4', 'IE', False)]),
    )
    treatment = write(
        tmp_path,
        roster(
            [('q1', 'IE', True), ('q2', 'IE', False), ('q3', 'IE', True), ('q4', 'IE', False)],
            weighting='flat',
        ),
        'treatment.json',
    )
    result = PAIR.paired(control, treatment)

    assert result['questions'] == 4
    # q1 correct in both, q4 wrong in both: those two questions cannot inform the choice.
    assert result['both_correct'] == 1
    assert result['only_control'] == 1
    assert result['only_treatment'] == 1
    assert result['delta_questions'] == 0
    # Both arms answered 2 of 4, through different questions. The percentages agreeing while the table
    # disagrees is exactly the case an unpaired report would call "no change" and be right by accident.
    assert result['control_accuracy'] == pytest.approx(0.5)
    assert result['treatment_accuracy'] == pytest.approx(0.5)


def test_mcnemar_is_exact_and_matches_the_binomial_it_reduces_to(tmp_path) -> None:
    # Nine questions gained, one lost: the tail is `2 * (C(10,0) + C(10,1)) / 2**10`, which is 0.021484375.
    # Asserted as an exact value rather than a range because an approximation substituted here would be a
    # different test with the same name, and the approximation is the one thing this cannot use.
    # One question both arms get right, nine the treatment gains, one it loses: n = 10 discordant, and
    # the exact two-sided tail is `2 * (C(10,0) + C(10,1)) / 2**10`.
    control = write(
        tmp_path,
        roster(
            [('q1', 'IE', True)]
            + [(f'g{at}', 'IE', False) for at in range(9)]
            + [('lost', 'IE', True)]
        ),
    )
    treatment = write(
        tmp_path,
        roster(
            [('q1', 'IE', True)]
            + [(f'g{at}', 'IE', True) for at in range(9)]
            + [('lost', 'IE', False)],
            weighting='flat',
        ),
        'treatment.json',
    )
    result = PAIR.paired(control, treatment)

    assert result['only_treatment'] == 9
    assert result['only_control'] == 1
    assert result['delta_questions'] == 8
    assert result['mcnemar_exact_p'] == pytest.approx(22 / 1024)


def test_no_discordant_pair_reads_as_p_one_rather_than_zero(tmp_path) -> None:
    # `p = 0` would be a claim that two arms which agreed on every question differ. It is the shape a
    # division by an empty discordant set produces, and it would read as the strongest possible signal.
    payload = roster([('q1', 'IE', True), ('q2', 'IE', False)])
    control = write(tmp_path, payload)
    treatment = write(tmp_path, payload, 'treatment.json')
    result = PAIR.paired(control, treatment)

    assert result['only_control'] == 0
    assert result['only_treatment'] == 0
    assert result['mcnemar_exact_p'] == 1.0


def test_a_different_population_is_refused_rather_than_paired(tmp_path) -> None:
    # `--screening` round-robins the sampler, so two dispatches can disagree on the population -- one at
    # `all`, one at `MR`. Pairing them would subtract one population from another and report the difference
    # as the treatment's effect.
    control = write(tmp_path, roster([('q1', 'IE', True), ('q2', 'IE', True)]))
    treatment = write(tmp_path, roster([('q1', 'IE', True), ('q3', 'IE', True)]), 'treatment.json')

    with pytest.raises(SystemExit) as raised:
        PAIR.paired(control, treatment)
    message = str(raised.value)
    assert 'not the same population' in message
    assert '1 only in control' in message
    assert '1 only in treatment' in message


def test_the_capability_table_counts_gains_and_losses_separately(tmp_path) -> None:
    # A net delta is the wrong summary for a change that helps one capability and hurts another: the mean
    # of `+8 IE, -8 KU` is `0`, and shipping that is a decision nobody made. The buckets are the reading.
    control = write(
        tmp_path,
        roster(
            [
                ('i1', 'IE', False),
                ('i2', 'IE', False),
                ('k1', 'KU', True),
                ('k2', 'KU', True),
                ('m1', 'MR', True),
            ]
        ),
    )
    treatment = write(
        tmp_path,
        roster(
            [
                ('i1', 'IE', True),
                ('i2', 'IE', True),
                ('k1', 'KU', False),
                ('k2', 'KU', False),
                ('m1', 'MR', True),
            ],
            weighting='flat',
        ),
        'treatment.json',
    )
    result = PAIR.paired(control, treatment)

    assert result['delta_questions'] == 0
    assert result['by_capability']['IE'] == {'n': 2, 'control': 0, 'treatment': 2, 'gained': 2, 'lost': 0}
    assert result['by_capability']['KU'] == {'n': 2, 'control': 2, 'treatment': 0, 'gained': 0, 'lost': 2}
    assert result['by_capability']['MR'] == {'n': 1, 'control': 1, 'treatment': 1, 'gained': 0, 'lost': 0}


def test_the_two_configurations_are_carried_beside_the_reading(tmp_path) -> None:
    # A delta whose arms are not named is a number from an unknown experiment. The four fields are the ones
    # that decide what a question was asked of, and they are the four an operator would otherwise have to
    # recover from the dispatch log.
    control = write(tmp_path, roster([('q1', 'IE', True)], weighting='flat'))
    treatment = write(
        tmp_path,
        roster([('q1', 'IE', False)], weighting='idf'),
        'treatment.json',
    )
    result = PAIR.paired(control, treatment)

    assert result['control_config']['lexicalWeighting'] == 'flat'
    assert result['treatment_config']['lexicalWeighting'] == 'idf'
    assert result['control_config']['indexEmbedding'] == 'none'
    assert result['control_generated'] == '2026-12-10T00:00:00Z'


def test_the_cli_refuses_without_two_artifacts(monkeypatch, capsys) -> None:
    import runpy

    monkeypatch.setattr('sys.argv', ['pair-readouts.py', 'only-one.json'])
    with pytest.raises(SystemExit) as raised:
        runpy.run_path(str(SCRIPT), run_name='__main__')
    assert 'usage: pair-readouts.py control.json treatment.json [--json]' in str(raised.value)


def test_the_cli_prints_the_table_before_the_json(monkeypatch, capsys, tmp_path) -> None:
    import runpy

    control = write(tmp_path, roster([('q1', 'IE', True), ('q2', 'IE', False)]))
    treatment = write(
        tmp_path,
        roster([('q1', 'IE', False), ('q2', 'IE', True)], weighting='flat'),
        'treatment.json',
    )
    monkeypatch.setattr('sys.argv', ['pair-readouts.py', str(control), str(treatment), '--json'])
    # No `pytest.raises`: the flag used to be counted as a third path and refused, which is the defect this
    # asserts the absence of. A script that finishes normally is what makes `--json` usable at all.
    runpy.run_path(str(SCRIPT), run_name='__main__')

    out = capsys.readouterr().out
    assert 'McNemar exact p' in out
    assert '"mcnemar_exact_p"' in out
    # The table comes first: an operator reading a log gets the reading, and the JSON is for the tool after.
    assert out.index('McNemar exact p') < out.index('"mcnemar_exact_p"')
