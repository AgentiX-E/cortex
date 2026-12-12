"""Tests for `tools/room-pair-reading.py` — the instrument that replaces a hand-written evidence file.

## What this file protects

`cortex-docs/evidence/longmemeval/room-24k.json` is what `S15` reads (`overall.accuracy`) and what its
attestation pins (`paired.control.run`). It was written by hand from two dispatches, so it is the one
evidence file in the campaign whose numbers nobody could reproduce, and the acceptance matrix's own rule is
that a reading comes off an instrument. Three classes of defect are reachable in that position and all
three are silent:

1. **A pair that is not a pair.** Two paths naming one dispatch, two populations, or two repetition counts
   all produce a number with the shape of a paired reading and the content of a command line.
2. **A delta that is not the variable.** The room cut moves `maxPromptCharsByRoute`; if anything else moved
   with it the reading is of the pair, and quoting it as the room's cost is the defect `S15` was written to
   avoid (`efficiency-frontier.mjs` calls the same state `confounded`).
3. **An absence read as a zero.** A missing `usageBySide` block is a bill nobody can read from this file,
   not a run that spent nothing.

The fixtures are two four-repetition projections in the shape `readout-arm-run.py` writes, because that is
what the tool is pointed at: 25 KB instead of 60 MB, which is the difference between a reading that gets
taken and one that waits on a transfer.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'room-pair-reading.py'

CAPABILITIES = ['MR', 'KU']
SHARED_CONFIG = {
    'ask': 'verbatim-acts',
    'promptContract': 'evidence-blocks-unsourced',
    'resolution': 'layered',
    'maxPromptCharsByRoute': {
        'multi-session': 48460,
        'temporal': 24000,
        'flat': 24000,
        'knowledge-update': 24000,
        'abstention': 24000,
        'assistant': 24000,
    },
    'effectivePromptChars': {'multi-session': 48460, 'temporal': 24000},
    'maxTurnChars': 400,
    'relevanceSignal': 'self-index',
    'relevanceTopK': 256,
    'selfIndex': {'indexes': 484, 'embedCalls': 1615},
    'censusKeys': ['selfIndex'],
}


def projection(
    *,
    run: str = '48941029998',
    commit: str = 'f4404e03',
    runs: int = 4,
    questions: int = 6,
    right: list[str] | None = None,
    config: dict | None = None,
    usage: bool = True,
    prompt_tokens: int | None = None,
    masks: bool = True,
    order: list[int] | None = None,
) -> dict:
    """One arm's readout projection, in the shape the workflow uploads."""
    roster = [
        {'questionId': f'q{index}', 'capability': CAPABILITIES[index % 2], 'correct': True, 'answer': 'x'}
        for index in range(questions)
    ]
    if order is not None:
        roster = [roster[index] for index in order]
    masks = [right[index] for index in range(runs)] if masks and right is not None else None
    # `feature.metrics` is what `efficiency-frontier.mjs` insists on, and the cross-language test points it at
    # these same files: a projection without a capability breakdown is refused by that tool by name, which is
    # correct and is why the fixture carries the block the real projection writes.
    first = masks[0] if masks else '1' * questions
    per_capability = {
        capability: {
            'total': sum(1 for row in roster if row['capability'] == capability),
            'correct': sum(
                1
                for index, row in enumerate(roster)
                if row['capability'] == capability and first[index] == '1'
            ),
        }
        for capability in CAPABILITIES
    }
    document: dict = {
        'schema': 'cortex-readout-summary/1',
        'revision': {'sha': commit + '0' * 32, 'runId': run},
        'config': dict(SHARED_CONFIG) if config is None else config,
        'dataset': 'longmemeval',
        'questionCount': questions,
        'feature': {
            'name': 'cortex-memory',
            'metrics': {
                'accuracy': first.count('1') / questions,
                'total': questions,
                'correct': first.count('1'),
                'perCapability': {
                    name: {**counts, 'accuracy': counts['correct'] / counts['total'] if counts['total'] else 0}
                    for name, counts in per_capability.items()
                    if counts['total']
                },
            },
        },
        'roster': roster,
        'ablation': {},
    }
    if masks is not None:
        document['ablation'] = {'featureCorrectByRun': masks}
    if usage:
        document['usageBySide'] = {
            'baseline': {'calls': 0, 'promptTokens': 0, 'cacheHitPromptTokens': 0},
            'feature': {
                'calls': 10,
                'promptTokens': 1000 if prompt_tokens is None else prompt_tokens,
                'completionTokens': 100,
                'cacheHitPromptTokens': 900,
            },
        }
    return document


def write(tmp_path: Path, name: str, document: dict) -> Path:
    path = tmp_path / name
    path.write_text(json.dumps(document), encoding='utf-8')
    return path


def run(tmp_path: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(TOOL), *args],
        capture_output=True,
        text=True,
        cwd=str(tmp_path),
        timeout=120,
    )


CONTROL_RIGHT = ['111111', '111111', '111111', '111111']
# Three questions the treatment loses outright, one it loses in a single repetition (so the majority
# verdicts disagree on four questions in one direction and none in the other).
TREATMENT_RIGHT = ['101101', '111101', '101101', '101101']


def test_a_pair_reads_into_the_evidence_file_the_row_wants(tmp_path: Path) -> None:
    control = write(tmp_path, 'control.json', projection(run='48934124252', right=CONTROL_RIGHT))
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            right=TREATMENT_RIGHT,
            config={
                **SHARED_CONFIG,
                'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000},
                'effectivePromptChars': {'multi-session': 24000, 'temporal': 24000},
            },
        ),
    )
    out = tmp_path / 'room.json'
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
        '-o',
        str(out),
    )
    assert result.returncode == 0, result.stderr
    body = json.loads(out.read_text(encoding='utf-8'))
    # `overall.accuracy` is the repetition mean over the masks -- the same statistic `report.ts` calls
    # `featureAggregate.avg` (17 of 24) -- and not the majority verdicts, which are the pairing's unit.
    assert body['overall']['accuracy'] == round(17 / 24, 6)
    assert body['overall']['accuracyPerRun'] == [
        round(4 / 6, 6),
        round(5 / 6, 6),
        round(4 / 6, 6),
        round(4 / 6, 6),
    ]
    assert body['overall']['accuracySource'].startswith('recomputed from ablation.featureCorrectByRun')
    assert body['control']['run'] == '48934124252'
    assert body['run'] == '48941029998'
    assert body['paired']['control']['run'] == '48934124252'
    # Both ends, and the same sha twice here because the two projections were written by one build.
    assert body['paired']['treatment']['run'] == '48941029998'
    assert body['paired']['treatment']['commit'] == body['paired']['control']['commit']
    assert body['paired']['overall']['won'] == 0
    # q1 loses every repetition and q4 loses three of four: two questions on the majority verdict.
    assert body['paired']['overall']['lost'] == 2
    assert body['paired']['overall']['deltaPoints'] == round(100 * (17 / 24 - 1), 4)
    # The departure is reported at the granularity the dispatch names, and `maxPromptChars` and
    # `effectivePromptChars` are dropped as derived rather than counted as two more variables.
    assert body['declaredDepartures'] == ['maxPromptCharsByRoute']
    assert body['declaration']['inputs'] == ['cortex_memory_max_prompt_chars']
    assert body['tier'] == 'declared-departure'
    assert body['configurationFingerprint'] != body['control']['configurationFingerprint']
    assert body['configurationFingerprint'].startswith('sha256:')
    assert 'S15' in result.stdout and '70.83%' in result.stdout


def test_the_pair_names_both_builds_when_its_arms_ran_at_two(tmp_path: Path) -> None:
    """A bill and an accuracy are properties of a build, so a pair across two builds has to say which.

    `S15`'s first reading is that shape: the control could not be re-run at the treatment's commit, so the
    pair spans `a046aa8b` and `f4404e03`. The file recorded the control's sha and nothing about the
    treatment's, which left the one property a reader needs first -- whether the two numbers came off one
    build -- to a document rather than to the instrument.
    """
    cut = {
        **SHARED_CONFIG,
        'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000},
        'effectivePromptChars': {'multi-session': 24000, 'temporal': 24000},
    }
    control = write(
        tmp_path, 'control.json', projection(run='48934124252', commit='a046aa8b', right=CONTROL_RIGHT)
    )
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(commit='f4404e03', right=TREATMENT_RIGHT, config=cut),
    )
    out = tmp_path / 'room.json'
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
        '-o',
        str(out),
    )
    assert result.returncode == 0, result.stderr
    body = json.loads(out.read_text(encoding='utf-8'))
    assert body['paired']['control']['run'] == '48934124252'
    # Two builds, named separately: the control's sha says which arm read what, and the treatment's says
    # the other one, so the pair cannot be mistaken for a re-run of one build.
    assert body['paired']['control']['commit'].startswith('a046aa8b'), body['paired']['control']
    assert body['paired']['treatment']['commit'].startswith('f4404e03'), body['paired']['treatment']
    assert body['paired']['treatment']['run'] == '48941029998'
    # Two builds and one variable: the row is still a declared departure, and the pair rule does not
    # become a licence to move the code as well.
    assert body['declaredDepartures'] == ['maxPromptCharsByRoute']
    assert body['tier'] == 'declared-departure'


def test_the_same_dispatch_on_both_sides_is_refused(tmp_path: Path) -> None:
    one = write(tmp_path, 'one.json', projection(right=CONTROL_RIGHT))
    two = write(tmp_path, 'two.json', projection(right=TREATMENT_RIGHT))
    result = run(
        tmp_path, '--control', str(one), '--treatment', str(two), '--row', 'S15', '--departs', 'x'
    )
    assert result.returncode == 2
    assert 'one dispatch is one arm' in result.stderr


def test_two_populations_are_refused(tmp_path: Path) -> None:
    control = write(tmp_path, 'control.json', projection(run='1', right=CONTROL_RIGHT))
    treatment = write(
        tmp_path, 'treatment.json', projection(run='2', questions=5, right=[mask[:5] for mask in TREATMENT_RIGHT])
    )
    result = run(
        tmp_path, '--control', str(control), '--treatment', str(treatment), '--row', 'S15', '--departs', 'x'
    )
    assert result.returncode == 2
    assert 'question counts differ' in result.stderr


def test_unequal_repetitions_are_refused(tmp_path: Path) -> None:
    control = write(tmp_path, 'control.json', projection(run='1', right=CONTROL_RIGHT))
    treatment = write(tmp_path, 'treatment.json', projection(run='2', runs=2, right=TREATMENT_RIGHT[:2]))
    result = run(
        tmp_path, '--control', str(control), '--treatment', str(treatment), '--row', 'S15', '--departs', 'x'
    )
    assert result.returncode == 2
    assert 'two denominators are not a difference' in result.stderr


def test_a_single_stored_answer_is_refused_rather_than_read_as_one_repetition(tmp_path: Path) -> None:
    control = write(tmp_path, 'control.json', projection(run='1', masks=False, right=[]))
    treatment = write(tmp_path, 'treatment.json', projection(run='2', right=TREATMENT_RIGHT))
    result = run(
        tmp_path, '--control', str(control), '--treatment', str(treatment), '--row', 'S15', '--departs', 'x'
    )
    assert result.returncode == 2
    assert 'one draw rather than a mean' in result.stderr


def test_a_field_nobody_declared_is_refused(tmp_path: Path) -> None:
    control = write(tmp_path, 'control.json', projection(run='1', right=CONTROL_RIGHT))
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            run='2',
            right=TREATMENT_RIGHT,
            config={
                **SHARED_CONFIG,
                'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000},
                'resolution': 'raw',
            },
        ),
    )
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
    )
    assert result.returncode == 2
    assert "['maxPromptCharsByRoute', 'resolution']" in result.stderr
    assert 'the reading would be of the pair and not of the variable' in result.stderr


def test_a_census_block_is_not_a_variable(tmp_path: Path) -> None:
    """`selfIndex` and `censusKeys` move with every run, so a pair that differs only there says so."""
    control = write(tmp_path, 'control.json', projection(run='1', right=CONTROL_RIGHT))
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            run='2',
            right=CONTROL_RIGHT,
            config={
                **SHARED_CONFIG,
                'selfIndex': {'indexes': 400, 'embedCalls': 0},
                'censusKeys': ['selfIndex', 'admission'],
            },
        ),
    )
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
    )
    assert result.returncode == 2
    assert 'the arms differ on nothing' in result.stderr


def test_a_tie_is_reported_and_not_awarded(tmp_path: Path) -> None:
    """With two repetitions a question can be right once each, and that is not a verdict."""
    control = write(tmp_path, 'control.json', projection(run='1', runs=2, questions=2, right=['11', '10']))
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            run='2',
            runs=2,
            questions=2,
            right=['10', '11'],
            config={**SHARED_CONFIG, 'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000}},
        ),
    )
    out = tmp_path / 'room.json'
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
        '-o',
        str(out),
    )
    assert result.returncode == 0, result.stderr
    body = json.loads(out.read_text(encoding='utf-8'))
    # q0 is right in both repetitions on both sides; q1 is right once on each side, so it is one question
    # with no verdict rather than a win for either arm.
    assert body['paired']['overall'] == {
        'won': 0,
        'lost': 0,
        'ties': 1,
        'deltaPoints': 0.0,
        'mcnemarPValue': 1.0,
        'mcnemarSignificant': False,
        'test': 'exact McNemar over majority verdicts, two-sided',
    }


def test_a_reordered_roster_is_refused(tmp_path: Path) -> None:
    """A positional join on two orders pairs two different questions and looks correct."""
    control = write(tmp_path, 'control.json', projection(run='1', right=CONTROL_RIGHT))
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            run='2',
            right=TREATMENT_RIGHT,
            order=[1, 0, 2, 3, 4, 5],
            config={**SHARED_CONFIG, 'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000}},
        ),
    )
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
    )
    assert result.returncode == 2
    assert 'different questions in different orders' in result.stderr


def test_a_departure_that_resolves_to_no_field_is_refused(tmp_path: Path) -> None:
    control = write(tmp_path, 'control.json', projection(run='1', right=CONTROL_RIGHT))
    treatment = write(tmp_path, 'treatment.json', projection(run='2', right=TREATMENT_RIGHT))
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_no_such_knob',
    )
    assert result.returncode == 2
    assert 'resolves to no artifact field' in result.stderr
    # The refusal names every spelling it tried, so a reader can see the rule rather than guess it.
    assert 'noSuchKnob' in result.stderr and 'noSuchKnobByRoute' in result.stderr


def test_the_departure_may_be_named_by_field(tmp_path: Path) -> None:
    """The dispatch names inputs and the artifact names fields; both spellings have to work."""
    control = write(tmp_path, 'control.json', projection(run='1', right=CONTROL_RIGHT))
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            run='2',
            right=TREATMENT_RIGHT,
            config={
                **SHARED_CONFIG,
                'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000},
                'effectivePromptChars': {'multi-session': 24000, 'temporal': 24000},
            },
        ),
    )
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'maxPromptCharsByRoute',
    )
    assert result.returncode == 0, result.stderr


def test_a_missing_bill_is_an_absence_with_a_reason(tmp_path: Path) -> None:
    control = write(tmp_path, 'control.json', projection(run='1', right=CONTROL_RIGHT, usage=False))
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            run='2',
            right=TREATMENT_RIGHT,
            usage=False,
            config={**SHARED_CONFIG, 'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000}},
        ),
    )
    out = tmp_path / 'room.json'
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
        '-o',
        str(out),
    )
    assert result.returncode == 0, result.stderr
    body = json.loads(out.read_text(encoding='utf-8'))
    assert 'controlPromptTokens' in body['absent']
    assert 'treatmentPromptTokens' in body['absent']
    assert 'spent money' in body['absent']['controlPromptTokens']


def test_the_mcnemar_tail_is_the_exact_binomial(tmp_path: Path) -> None:
    """Two discordant pairs in one direction is 2 / 2^2 = 0.5 exactly, not a chi-square approximation."""
    right = ['1' * 6] * 4
    control = write(tmp_path, 'control.json', projection(run='1', right=right))
    # Two questions lost on the majority verdict (q1 and q4); the other four are kept, and q1's single
    # surviving repetition is below half and therefore not a tie.
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            run='2',
            right=['101101', '111101', '101101', '101101'],
            config={**SHARED_CONFIG, 'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000}},
        ),
    )
    out = tmp_path / 'room.json'
    run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
        '-o',
        str(out),
    )
    body = json.loads(out.read_text(encoding='utf-8'))
    assert body['paired']['overall']['lost'] == 2
    assert body['paired']['overall']['mcnemarPValue'] == 2 * (1 / 2**2)


def test_the_two_languages_agree_on_how_many_fields_moved(tmp_path: Path) -> None:
    """The same pair reads one variable here and one variable in `efficiency-frontier.mjs`.

    Two tools now compute a configuration delta -- this one for `S15`'s evidence file, and the JavaScript
    tool for the verdict `C3` reads -- and a second computation is how a repository gets two answers to one
    question (the fingerprint had the same problem and is pinned by `test_registration_attest.py`). The
    vocabularies differ on purpose: the JavaScript tool collapses the room to its scalar name because a pair
    may state the room as a scalar or a map, and this one reports the table's own name because that is what
    the dispatch sent. What may not differ is **how many** fields moved and whether the census was dropped.
    """
    def as_report(document: dict) -> dict:
        """The same arm in the shape `efficiency-frontier.mjs` reads: no projection schema, `memoryArmConfig`."""
        report = {key: value for key, value in document.items() if key != 'schema'}
        report['memoryArmConfig'] = report.pop('config')
        report['questions'] = report.pop('roster')
        report['runs'] = len(document['ablation']['featureCorrectByRun'])
        return report

    control = write(tmp_path, 'control.json', as_report(projection(run='1', right=CONTROL_RIGHT)))
    treatment = write(
        tmp_path,
        'treatment.json',
        as_report(
            projection(
                run='2',
                right=TREATMENT_RIGHT,
                config={
                    **SHARED_CONFIG,
                    'maxPromptCharsByRoute': {
                        **SHARED_CONFIG['maxPromptCharsByRoute'],
                        'multi-session': 24000,
                    },
                    'effectivePromptChars': {'multi-session': 24000, 'temporal': 24000},
                    'selfIndex': {'indexes': 999, 'embedCalls': 0},
                    'censusKeys': ['selfIndex', 'admission'],
                },
            )
        ),
    )
    frontier = subprocess.run(
        [
            'node',
            str(REPO / 'tools' / 'efficiency-frontier.mjs'),
            '--json',
            '--label',
            'control',
            '--label',
            'treatment',
            str(control),
            str(treatment),
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert frontier.returncode == 0, frontier.stderr
    javascript = json.loads(frontier.stdout)['verdicts'][0]['configDelta']
    out = tmp_path / 'room.json'
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
        '-o',
        str(out),
    )
    assert result.returncode == 0, result.stderr
    python = json.loads(out.read_text(encoding='utf-8'))['declaredDepartures']
    assert javascript == ['maxPromptChars'], javascript
    assert python == ['maxPromptCharsByRoute'], python
    assert len(javascript) == len(python) == 1


def test_both_bills_land_in_the_file_when_both_artifacts_carry_one(tmp_path: Path) -> None:
    """`S15` asks what the room cut costs in accuracy; the price of that accuracy belongs beside it.

    A reader who has to open a second file for the bill will not open it, and the pair that prices a room
    without saying what the room cost is the shape this campaign has been repairing all year. The block is
    `None` rather than zero-filled when a side is missing -- see `absent`.
    """
    control = write(
        tmp_path,
        'control.json',
        projection(run='48934124252', right=CONTROL_RIGHT, prompt_tokens=14_667_201),
    )
    treatment = write(
        tmp_path,
        'treatment.json',
        projection(
            run='48941029998',
            right=TREATMENT_RIGHT,
            prompt_tokens=11_000_000,
            config={**SHARED_CONFIG, 'maxPromptCharsByRoute': {**SHARED_CONFIG['maxPromptCharsByRoute'], 'multi-session': 24000}},
        ),
    )
    out = tmp_path / 'room.json'
    result = run(
        tmp_path,
        '--control',
        str(control),
        '--treatment',
        str(treatment),
        '--row',
        'S15',
        '--departs',
        'cortex_memory_max_prompt_chars',
        '-o',
        str(out),
    )
    assert result.returncode == 0, result.stderr
    bill = json.loads(out.read_text(encoding='utf-8'))['bill']
    assert bill['control']['promptTokens'] == 14_667_201
    assert bill['treatment']['promptTokens'] == 11_000_000
    # Four repetitions over six questions, so the per-question figure divides by 24 -- the same divisor
    # `efficiency-frontier.mjs` uses, because a total over repetitions is not one repetition's spend.
    assert bill['control']['promptTokensPerQuestion'] == round(14_667_201 / 24, 2)
