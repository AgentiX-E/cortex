"""Tests for `tools/efficiency-frontier.mjs` — the joint reading, off two artifacts.

## What this file protects

`packages/cortex-eval/src/efficiency-frontier.ts` is a library; the tool is its only in-repository
caller, and the caller is where the artifact gets read. The defect worth testing is not arithmetic —
that module has 100% coverage and a test that ties each verdict to a real pair of readings — it is
**what the tool accepts**. Three failures are silent and all three are reachable:

1. **A missing token ledger read as a free arm.** If `usageBySide.feature` is absent and the tool
   defaults the prompt tokens to zero, `profileOf` throws — but only because the library refuses. A
   tool that defaulted to a small number instead would report a 99.9% saving, and the whole reason
   the module exists is that a saving is the easy half of a claim.
2. **Four repetitions priced as one.** `usageBySide.feature.promptTokens` is a total over every
   repetition, so the divisor is `questionCount * runs`. `§13.308` is the record of a reading that
   divided an all-repetitions numerator by a one-repetition denominator and turned a 1.20 pp accuracy
   gap into a 0.57% cost gap, i.e. it made the worse arm look **54% cheaper than it was**. The
   fixture below has `runs: 4` for exactly this reason: with `runs: 1` the test would pass whether or
   not the divisor is right.
3. **An aggregate-only artifact ordered as if it were measured.** The `perCapability` breakdown is
   what blocks the window cut that `A` refused, so an artifact without one has to be refused rather
   than compared on its total.

The fixtures are the two real configurations from the campaign, so the verdicts asserted here are the
verdicts the matrix would print: `window` at 12,137 tokens per question is the registered arm, and
`economy` is a hypothetical twin with the same answers for 30% less — the shape a dominance claim has
to have before one is claimed.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'efficiency-frontier.mjs'

CAPABILITIES = [
    ('IE', 86, 90),
    ('MR', 87, 121),
    ('KU', 50, 72),
    ('TR', 100, 127),
    ('ABS', 29, 30),
]

# The configuration `report.ts` writes on every arm it renders. A fixture without one is not a simpler
# fixture: it is an artifact this repository's own producer cannot emit, and an earlier version of the
# tool read that shape as a **matched** pair -- which is how two arms of unknown configuration came to
# fill `summary.matched.billedTokenRatio`. Tests that need the shape ask for it (`drop_config=True`).
SHARED_CONFIG = {'ask': 'verbatim', 'maxPromptChars': 48000}


def metrics(correct: int = 460, total: int = 500, per=CAPABILITIES) -> dict:
    return {
        'accuracy': correct / total,
        'abstentionRate': 0.0,
        'abstentionCorrectRate': 0.0,
        'abstentionAwareAccuracy': correct / total,
        'total': total,
        'correct': correct,
        'perCapability': {
            name: {'correct': c, 'total': t, 'accuracy': c / t} for name, c, t in per
        },
    }


def artifact(
    *,
    name: str = 'window',
    correct: int = 460,
    prompt_tokens: int = 24_274_000,
    cache_hits: int | None = None,
    runs: int = 4,
    question_count: int = 500,
    per=CAPABILITIES,
    drop_metrics: bool = False,
    drop_usage: bool = False,
    bare_metrics: bool = False,
    questions: list | None = None,
    arm_config: dict | None = None,
    drop_config: bool = False,
    masks: list | None = None,
    aggregate: float | None = None,
    revision: dict | None = None,
) -> dict:
    """One ablation report, in the shape `report.ts` actually writes."""
    document: dict = {
        'dataset': 'longmemeval',
        'questionCount': question_count,
        'runs': runs,
        'feature': {'name': name},
    }
    if not drop_metrics:
        document['feature']['metrics'] = metrics(correct, 500, per)
    if bare_metrics:
        document['metrics'] = document['feature'].pop('metrics')
    # The cache share is held at the arm's measured 78.2% unless a test moves it, so that shrinking
    # the prompt spend shrinks the hits with it: a fixed hit count over a smaller total is a share
    # above 1, which `profileOf` refuses and which a real artifact cannot produce.
    hits = int(prompt_tokens * 0.782) if cache_hits is None else cache_hits
    if questions is not None:
        document['questions'] = questions
    if masks is not None:
        document['ablation'] = {'featureCorrectByRun': masks}
        if aggregate is not None:
            document['ablation']['featureAggregate'] = {'avg': aggregate, 'min': 0, 'max': 1}
    elif aggregate is not None:
        document['ablation'] = {'featureAggregate': {'avg': aggregate, 'min': 0, 'max': 1}}
    if not drop_config:
        document['memoryArmConfig'] = dict(SHARED_CONFIG) if arm_config is None else arm_config
    if revision is not None:
        document['revision'] = revision
    if not drop_usage:
        document['usageBySide'] = {
            'baseline': {'calls': 0, 'promptTokens': 0, 'cacheHitPromptTokens': 0},
            'feature': {
                'calls': 2071,
                'promptTokens': prompt_tokens,
                'completionTokens': 40_000,
                'cacheHitPromptTokens': hits,
            },
        }
    return document


def run(tmp_path: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ['node', str(TOOL), *args],
        capture_output=True,
        text=True,
        cwd=str(tmp_path),
        timeout=120,
    )


def write(tmp_path: Path, name: str, document: dict) -> Path:
    path = tmp_path / name
    path.write_text(json.dumps(document), encoding='utf-8')
    return path


def test_a_twin_that_answers_the_same_for_less_is_ordered(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact(prompt_tokens=24_274_000))
    # 70% of the prompt spend, identical answers: 8,500 tokens per question against 12,137.
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    assert 'economy vs window: **dominates**' in result.stdout
    # 17,000,000 / (500 * 4) over 24,274,000 / (500 * 4) = 0.700 on both axes, because the cache
    # share is held: a twin is only cheaper when the bill falls with the context.
    assert 'context 0.700x, billed 0.700x' in result.stdout


def test_the_divisor_is_questions_times_repetitions(tmp_path: Path) -> None:
    """`runs: 4` is not decoration — with `runs: 1` the same file reads four times dearer."""
    reference = write(tmp_path, 'window.json', artifact(prompt_tokens=24_274_000, runs=4))
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000, runs=4))
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    window = next(arm for arm in payload['arms'] if arm['arm'] == 'window')
    assert abs(window['promptTokensPerQuestion'] - 24_274_000 / 2000) < 1e-6
    assert abs(window['promptTokensPerQuestion'] - 12_137.0) < 1.0


def test_the_window_cut_is_reported_as_a_trade_off_not_a_win(tmp_path: Path) -> None:
    """The reading this module was written for: 53.7% of the context for 3.20 accuracy points."""
    reference = write(tmp_path, 'window.json', artifact())
    squeezed = write(
        tmp_path,
        'squeezed.json',
        artifact(
            name='squeezed',
            correct=444,
            prompt_tokens=11_246_000,
            per=[
                ('IE', 85, 90),
                ('MR', 79, 121),
                ('KU', 49, 72),
                ('TR', 94, 127),
                ('ABS', 29, 30),
            ],
        ),
    )
    result = run(tmp_path, str(reference), str(squeezed))
    assert result.returncode == 0, result.stderr
    assert 'squeezed vs window: **incomparable**' in result.stdout
    assert 'blocked on overall, MR, TR' in result.stdout


def test_the_bill_is_priced_and_the_context_is_left_alone(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact(cache_hits=18_982_000))
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    window = next(arm for arm in payload['arms'] if arm['arm'] == 'window')
    share = 18_982_000 / 24_274_000
    expected = 12_137.0 * (share * 0.02 + (1 - share))
    assert abs(window['billedPromptTokensPerQuestion'] - expected) < 1.0
    assert window['billedPromptTokensPerQuestion'] < window['promptTokensPerQuestion']


def test_two_artifacts_with_one_name_are_refused(tmp_path: Path) -> None:
    first = write(tmp_path, 'a.json', artifact(name='same'))
    second = write(tmp_path, 'b.json', artifact(name='same'))
    result = run(tmp_path, str(first), str(second))
    assert result.returncode == 2
    # Either refusal is correct and both name the cause: the verdict loop reaches
    # `compareEfficiency` first, so its message is the one that surfaces.
    assert 'both named' in result.stderr or 'needs two arms' in result.stderr


def test_a_missing_token_ledger_is_an_error_and_never_a_zero(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    blind = write(tmp_path, 'blind.json', artifact(name='blind', drop_usage=True))
    result = run(tmp_path, str(reference), str(blind))
    assert result.returncode == 2
    assert 'no token ledger' in result.stderr


def test_a_missing_metric_block_is_an_error(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    blind = write(tmp_path, 'blind.json', artifact(name='blind', drop_metrics=True))
    result = run(tmp_path, str(reference), str(blind))
    assert result.returncode == 2
    assert 'no metrics' in result.stderr


def test_an_artifact_without_a_breakdown_is_refused(tmp_path: Path) -> None:
    """The aggregate is the reading that hid `MR -6.61` behind `-3.20`, so it is not accepted alone."""
    reference = write(tmp_path, 'window.json', artifact())
    bare = write(tmp_path, 'bare.json', artifact(name='bare', per=[]))
    result = run(tmp_path, str(reference), str(bare))
    assert result.returncode == 2
    assert 'no capability breakdown' in result.stderr


def test_a_bare_arm_report_is_read_through_the_root_metrics_field(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    bare = write(tmp_path, 'bare.json', artifact(name='economy', prompt_tokens=17_000_000, bare_metrics=True))
    result = run(tmp_path, str(reference), str(bare))
    assert result.returncode == 0, result.stderr
    assert 'economy vs window: **dominates**' in result.stdout


def test_a_label_falls_back_to_the_position_when_the_artifact_names_nothing(tmp_path: Path) -> None:
    first = artifact()
    del first['feature']['name']
    reference = write(tmp_path, 'window.json', first)
    second = artifact(prompt_tokens=17_000_000)
    del second['feature']['name']
    economy = write(tmp_path, 'economy.json', second)
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    assert [arm['arm'] for arm in json.loads(result.stdout)['arms']] == ['arm0', 'arm1']


def test_a_policy_is_named_on_the_command_line_and_narrows_the_judgement(tmp_path: Path) -> None:
    """A margin finer than the sample resolves must read `underpowered`, not `dominates`."""
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, '--margin', '0.01', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    assert 'economy vs window: **underpowered**' in result.stdout
    assert 'policy: margin 0.01 accuracy' in result.stdout


def test_the_four_inputs_that_cannot_produce_a_reading_are_refused(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))

    only_one = run(tmp_path, str(reference))
    assert only_one.returncode == 2
    assert 'at least two artifact paths' in only_one.stderr

    bad_margin = run(tmp_path, '--margin', 'wide', str(reference), str(economy))
    assert bad_margin.returncode == 2
    assert '--margin needs a non-negative number' in bad_margin.stderr

    bad_tolerance = run(tmp_path, '--tolerance', '-1', str(reference), str(economy))
    assert bad_tolerance.returncode == 2
    assert '--tolerance needs a non-negative number' in bad_tolerance.stderr

    missing = run(tmp_path, str(reference), str(tmp_path / 'absent.json'))
    assert missing.returncode == 2
    assert 'is not readable JSON' in missing.stderr


def test_a_report_with_no_population_is_refused(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    empty = write(tmp_path, 'empty.json', artifact(name='empty', question_count=0))
    result = run(tmp_path, str(reference), str(empty))
    assert result.returncode == 2
    assert 'no questionCount' in result.stderr


def test_a_token_ledger_with_no_prompt_tokens_is_refused(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    zero = artifact(name='zero', prompt_tokens=0)
    zero['usageBySide']['feature']['promptTokens'] = 0
    path = write(tmp_path, 'zero.json', zero)
    result = run(tmp_path, str(reference), str(path))
    assert result.returncode == 2
    assert 'no prompt token count' in result.stderr


def test_counts_that_are_not_counts_are_refused(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    fractional = artifact(name='fractional')
    fractional['feature']['metrics']['correct'] = 460.5
    path = write(tmp_path, 'fractional.json', fractional)
    result = run(tmp_path, str(reference), str(path))
    assert result.returncode == 2
    assert 'without integer correct/total counts' in result.stderr

    broken = artifact(name='broken')
    broken['feature']['metrics']['perCapability']['MR']['correct'] = 87.5
    path = write(tmp_path, 'broken.json', broken)
    result = run(tmp_path, str(reference), str(path))
    assert result.returncode == 2
    assert 'MR without integer correct/total counts' in result.stderr


def test_the_frontier_names_who_beat_whom(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    assert 'frontier: economy' in result.stdout
    assert 'window is dominated by economy' in result.stdout


def test_an_underpowered_frontier_says_a_rerun_will_not_help(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, '--margin', '0.01', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    assert 'underpowered: the margin is finer than the sample resolves' in result.stdout
    # An underpowered pair is not an ordering, so neither arm leaves the front.
    assert 'frontier: window, economy' in result.stdout


def test_the_tool_is_not_a_model_call(tmp_path: Path) -> None:
    """No key, no network: the reading is arithmetic over two files and must run anywhere.

    The keys are removed rather than the whole environment: a stripped `env` picks up whatever `node`
    happens to be first on a bare `PATH`, which on this image is not the one the workspace runs on, and
    a test that fails for that reason teaches nothing about the tool.
    """
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    stripped = {
        key: value
        for key, value in os.environ.items()
        if key not in {'DEEPSEEK_API_KEY', 'ZHIPU_LLM_API_KEY', 'DEEPSEEK_BASE_URL'}
    }
    result = subprocess.run(
        ['node', str(TOOL), str(reference), str(economy)],
        capture_output=True,
        text=True,
        cwd=str(tmp_path),
        env=stripped,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr


def questions(wrong: set[int] = frozenset(), capability: str = 'MR', n: int = 500) -> list:
    """Per-question records, in the shape `report.ts` writes them.

    `capability` is uniform because the paired buckets are only formed when the two artifacts agree on
    a question's capability; a fixture that varied it would be testing the join twice.
    """
    return [
        {
            'questionId': f'q{index:03d}',
            'capability': capability,
            'correct': index not in wrong,
        }
        for index in range(n)
    ]


def test_unequal_repetition_counts_exclude_the_bill_and_keep_the_other_two_axes(tmp_path: Path) -> None:
    """Refusing the whole comparison threw away two valid readings to protect one.

    The bill is the only axis `runs` confounds, and `compareEfficiency` already encodes that with
    `billComparable`. The tool's job is to say so, not to exit 2: a 4-vs-2 pair still has an accuracy
    reading and a context reading, and they are the two that decide whether the cut was worth it.
    """
    reference = write(tmp_path, 'window.json', artifact(runs=4))
    squeezed = write(
        tmp_path, 'squeezed.json', artifact(name='squeezed', runs=2, prompt_tokens=6_077_000)
    )
    result = run(tmp_path, str(reference), str(squeezed))
    assert result.returncode == 0, result.stderr
    assert 'the artifacts ran 4 and 2 repetitions' in result.stderr
    assert 'bill NOT comparable' in result.stdout
    # The context ratio survives, which is the axis the refusal used to destroy.
    assert 'context 0.501x' in result.stdout


def test_a_paired_pair_is_read_through_the_question_records(tmp_path: Path) -> None:
    """The instrument the campaign needed and did not have: 27 lost to 11 won is p = 0.0139.

    The fixture is **self-consistent**, and that is the part that has to be got right: a paired test
    whose discordant counts disagree with the marginals is two numbers rather than one measurement.
    The control is wrong on questions 0-39 (40, so 460 correct) and the arm is wrong on 11-39 (the 29
    shared) plus 100-126 (27 it alone lost, against 11 it alone won) — 56 wrong, 444 correct.
    """
    reference = write(tmp_path, 'window.json', artifact(questions=questions(wrong=set(range(40)))))
    squeezed = write(
        tmp_path,
        'squeezed.json',
        artifact(
            name='squeezed',
            correct=444,
            prompt_tokens=6_077_000,
            runs=4,
            questions=questions(wrong=set(range(11, 40)) | set(range(100, 127))),
        ),
    )
    result = run(tmp_path, str(reference), str(squeezed))
    assert result.returncode == 0, result.stderr
    assert '11 won / 27 lost over 38 disagreeing question(s) [mcnemar]' in result.stdout
    assert 'exact p = 0.0139' in result.stdout
    assert '-- resolved' in result.stdout
    assert 'blocked on overall' in result.stdout
    # And the reverse direction is the same pair, so it must be reported with the counts swapped.
    reversed_result = run(tmp_path, str(squeezed), str(reference))
    assert reversed_result.returncode == 0, reversed_result.stderr
    assert '27 won / 11 lost over 38 disagreeing question(s) [mcnemar]' in reversed_result.stdout


def test_an_artifact_without_question_records_still_produces_a_reading(tmp_path: Path) -> None:
    """Degrading to unpaired is honest; degrading to a guessed pairing is not."""
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    assert 'unpaired: no per-question records on both sides' in result.stdout
    assert 'economy vs window: **dominates**' in result.stdout


def test_a_question_record_without_an_id_is_refused(tmp_path: Path) -> None:
    """Without the id the pairing would be positional, which is a claim about question order."""
    anonymous = questions()
    del anonymous[3]['questionId']
    reference = write(tmp_path, 'window.json', artifact(questions=questions()))
    broken = write(tmp_path, 'broken.json', artifact(name='broken', questions=anonymous))
    result = run(tmp_path, str(reference), str(broken))
    assert result.returncode == 2
    assert 'without a questionId' in result.stderr


def test_the_pairing_is_a_join_on_the_id_and_not_on_the_position(tmp_path: Path) -> None:
    """Two runs that ordered their questions differently are still one paired reading."""
    reference = write(tmp_path, 'window.json', artifact(questions=questions()))
    shuffled = questions(wrong={0, 1, 2})
    shuffled.reverse()
    arm = write(
        tmp_path, 'arm.json', artifact(name='arm', correct=457, prompt_tokens=24_274_000, questions=shuffled)
    )
    result = run(tmp_path, str(reference), str(arm))
    assert result.returncode == 0, result.stderr
    # Three questions lost, none won, whatever order the file holds them in.
    assert '0 won / 3 lost over 3 disagreeing question(s) [mcnemar]' in result.stdout


def test_the_cache_alone_cannot_make_one_arm_dominate(tmp_path: Path) -> None:
    """Two dispatches of one system, 78.21% and 98.34% hits: a 0.156x bill on a 1.003x context."""
    reference = write(
        tmp_path, 'plain.json', artifact(name='plain', prompt_tokens=24_209_976, cache_hits=18_933_570)
    )
    cached = write(
        tmp_path,
        'cached.json',
        artifact(
            name='cached',
            correct=462,
            prompt_tokens=24_273_758,
            cache_hits=23_870_370,
            questions=questions(),
        ),
    )
    result = run(tmp_path, str(reference), str(cached))
    assert result.returncode == 0, result.stderr
    assert 'billed 0.156x' in result.stdout
    assert 'cached vs plain: **incomparable**' in result.stdout


ARM_CONFIG = {
    'threshold': 0,
    'ask': 'verbatim',
    'promptContract': 'evidence-blocks-unsourced',
    'renderingRoutes': ['flat'],
    'maxPromptChars': 48000,
    'reader': {'providerId': 'deepseek', 'model': 'deepseek-chat', 'temperature': 0},
}


def test_a_single_variable_pair_is_named_as_one(tmp_path: Path) -> None:
    """The 24,000-character cut against the arm that differs in exactly one field."""
    reference = write(tmp_path, 'window.json', artifact(arm_config=ARM_CONFIG))
    squeezed = write(
        tmp_path,
        'squeezed.json',
        artifact(
            name='squeezed',
            correct=441,
            prompt_tokens=6_077_000,
            arm_config={**ARM_CONFIG, 'maxPromptChars': 24000},
        ),
    )
    result = run(tmp_path, str(reference), str(squeezed))
    assert result.returncode == 0, result.stderr
    assert 'config: single variable -- maxPromptChars' in result.stdout


def test_a_two_variable_pair_is_reported_and_cannot_certify_anything(tmp_path: Path) -> None:
    """`42355323615` against the cut: `ask` moved with the window, and the difference is the pair.

    This is the error the check exists to make impossible. `MR -6.61` was published as the window's
    cost; it belongs to a pair of two variables, and against the one-variable control `MR` is `-0.83`.
    """
    reference = write(tmp_path, 'window.json', artifact(arm_config=ARM_CONFIG))
    arm = write(
        tmp_path,
        'arm.json',
        artifact(
            name='arm',
            correct=444,
            prompt_tokens=6_077_000,
            arm_config={**ARM_CONFIG, 'maxPromptChars': 24000, 'ask': 'verbatim-acts'},
        ),
    )
    result = run(tmp_path, str(reference), str(arm))
    assert result.returncode == 0, result.stderr
    assert 'NOT a single-variable pair, differs on ask, maxPromptChars' in result.stdout
    # The arithmetic still runs and still prints; what it cannot do is promote the arm.
    # `confounded`, not `incomparable`. The two were one word for a round and they call for different work:
    # "the instrument cannot tell these apart" is answered by more repetitions, and "this pair is better but
    # two things moved" is answered by a step that moves one -- which is what the ladder block prints.
    assert 'arm vs window: **confounded**' in result.stdout


def test_a_derived_field_is_not_a_variable(tmp_path: Path) -> None:
    """`renderingRoutes` is computed from `promptContract`; counting it would report one as three."""
    reference = write(tmp_path, 'window.json', artifact(arm_config=ARM_CONFIG))
    same = write(
        tmp_path,
        'same.json',
        artifact(
            name='same',
            correct=470,
            prompt_tokens=17_000_000,
            arm_config={**ARM_CONFIG, 'renderingRoutes': ['flat', 'abstention']},
        ),
    )
    result = run(tmp_path, str(reference), str(same))
    assert result.returncode == 0, result.stderr
    assert 'config: identical, so this pair measures a run and not a variable' in result.stdout
    # And with the configs identical the promotion stands, because nothing else moved.
    assert 'same vs window: **dominates**' in result.stdout


def test_an_artifact_with_no_arm_config_cannot_be_admitted(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact(drop_config=True))
    arm = write(
        tmp_path, 'arm.json', artifact(name='arm', prompt_tokens=17_000_000, drop_config=True)
    )
    result = run(tmp_path, str(reference), str(arm))
    assert result.returncode == 0, result.stderr
    assert 'neither artifact records a memoryArmConfig' in result.stdout


def test_accuracy_is_read_from_the_repetition_mean_when_the_artifact_records_one(tmp_path: Path) -> None:
    """The rule `report.ts` already states, applied to the tool that was not applying it.

    `feature.metrics` is the first repetition; `ablation.featureAggregate.avg` is the mean over all of
    them, and it is the right population because every cost ratio's numerator is a sum over every
    repetition. `42310779222` reads 90.20% on its first repetition and **90.85%** averaged over four.
    """
    document = artifact()
    document['ablation'] = {'featureAggregate': {'avg': 0.9085, 'min': 0.902, 'max': 0.92}}
    reference = write(tmp_path, 'window.json', document)
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    window = next(arm for arm in payload['arms'] if arm['arm'] == 'window')
    # 0.9085 x 500 = 454.25, and the reading keeps the quarter: 454 is 90.80% and 454.25 is the 90.85% the
    # artifact's own `featureAggregate` states. Rounding here was a systematic half-question against every
    # even repetition count, so the exact value is asserted rather than a rounded one.
    assert abs(window['overall']['value'] - 0.9085) < 1e-9
    assert window['accuracySource'] == 'repetition-mean'


def test_an_artifact_without_a_repetition_mean_says_which_population_it_used(tmp_path: Path) -> None:
    """`first-repetition` has to be named, because it is the number that looks like the other one."""
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    assert all(arm['accuracySource'] == 'first-repetition' for arm in payload['arms'])


def test_repetition_masks_are_read_as_one_pairing_per_question(tmp_path: Path) -> None:
    """The masks were in every four-repetition artifact and the reader ran on repetition 0.

    `ablation.featureCorrectByRun` has been written since §13.88, so a paired test of the repetition mean
    never needed a new dispatch — it needed a reader that used the field. This fixture is small enough to
    check by hand: three questions, `a` right in 4/4/0 and `b` right in 0/4/4. The differences are +4, 0 and
    −4, so the sign-flip statistic is 0 and the two-sided p is 1 — an exact tie established by looking at
    every repetition, which is a different statement from "no data".
    """
    questions = [
        {'questionId': f'q{index}', 'correct': True, 'capability': 'MR'} for index in range(3)
    ]
    # One mask per repetition, each indexed by question: `'110'` is "questions 0 and 1 right, 2 wrong in
    # this pass". Four of them, because four is what the repetition-mean reading is defined on.
    masks_a = ['110', '110', '110', '110']
    masks_b = ['011', '011', '011', '011']
    a = write(
        tmp_path,
        'a.json',
        artifact(name='a', questions=questions, masks=masks_a, aggregate=2 / 3),
    )
    b = write(
        tmp_path,
        'b.json',
        artifact(name='b', questions=questions, masks=masks_b, aggregate=2 / 3),
    )
    result = run(tmp_path, str(a), str(b))
    assert result.returncode == 0, result.stderr
    assert 'overall: 1 won / 1 lost over 2 disagreeing question(s) [sign-flip]' in result.stdout
    assert 'exact p = 1' in result.stdout
    # Two of the three questions tie exactly (4-4 and 0-0), and they are not counted as evidence.
    assert 'over 3 disagreeing' not in result.stdout
    # `a` is 4/4/0 and `b` is 0/4/4 correct across the four repetitions, so the middle question is a 4-4 tie and the
    # other two cancel: a tie established by looking at every repetition, not an absence of data.
    assert 'p = 1' in result.stdout


def test_the_ladder_names_a_step_that_does_not_run_through_the_reference(tmp_path: Path) -> None:
    """Attribution when the pair in question is not the pair against the reference.

    Three arms, one field apart each: `verbatim` -> `verbatim-acts` -> `verbatim-acts` at a route room. The
    reference is the first, so the third differs from it in two fields and is `confounded`; the second step is
    still a single-variable reading and the ladder is the only place it appears. Without the block, the set
    would have no attribution at all beyond the first step.
    """
    base = {'ask': 'verbatim', 'maxPromptChars': 48000}
    middle = {'ask': 'verbatim-acts', 'maxPromptChars': 48000}
    top = {'ask': 'verbatim-acts', 'maxPromptCharsByRoute': {'multi-session': 48000}}
    reference = write(tmp_path, 'a.json', artifact(name='a', arm_config=base, aggregate=0.9))
    step = write(tmp_path, 'b.json', artifact(name='b', arm_config=middle, aggregate=0.907))
    top_arm = write(tmp_path, 'c.json', artifact(name='c', arm_config=top, aggregate=0.913))
    result = run(tmp_path, '--json', str(reference), str(step), str(top_arm))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    variables = sorted(entry['variable'] for entry in payload['ladder'])
    assert variables == ['ask', 'maxPromptChars'], variables
    assert payload['summary']['confounded'] == 1
    # The two one-field steps are reported; the two-field pair is not a step.
    assert len(payload['ladder']) == 2


def test_the_shipping_block_carries_the_attestation_the_matrix_reads(tmp_path: Path) -> None:
    """`S1` reads `shipping.accuracy` and checks three fields; this is where they are written."""
    config = {'ask': 'verbatim-acts', 'maxPromptCharsByRoute': {'multi-session': 48460}}
    reference = write(
        tmp_path,
        'a.json',
        artifact(name='a', arm_config=config, masks=['111', '111', '111', '111'], aggregate=1.0)
    )
    shipped = write(
        tmp_path,
        'b.json',
        artifact(
            name='shipped', arm_config=config, masks=['111', '111', '111', '111'], aggregate=1.0
        ),
    )
    result = run(tmp_path, '--json', '--label', 'a', '--label', 'shipped', '--ship', 'shipped', str(reference), str(shipped))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    assert payload['shipping']['arm'] == 'shipped'
    assert payload['shipping']['accuracySource'] == 'repetition-mean'
    assert payload['shipping']['runs'] == 4
    # The fourth clause, added in round 57. The three above attest *how* the number was computed; this one
    # attests *which configuration* it describes, because §13.336 adopted a room map and the `route-room`
    # label went on resolving to the map it replaced. A name can outlive its meaning; a hash cannot.
    assert payload['shipping']['configurationFingerprint'].startswith('sha256:')
    assert len(payload['shipping']['configurationFingerprint']) == len('sha256:') + 64


def test_a_ship_label_that_is_not_an_arm_is_refused(tmp_path: Path) -> None:
    reference = write(tmp_path, 'a.json', artifact(name='a'))
    other = write(tmp_path, 'b.json', artifact(name='b'))
    result = run(tmp_path, '--json', '--ship', 'shipped', str(reference), str(other))
    assert result.returncode == 2
    assert 'which is not one of --label' in result.stderr


def test_two_denominators_are_not_a_difference(tmp_path: Path) -> None:
    """Both arms answer all but one question right in every repetition, and the tool read p = 1.55e-23.

    `featureCorrectByRun` holds one mask per repetition, so a question's count is "right in k of
    `runs`" -- and the mask length is the denominator of the integer the sign-flip test subtracts.
    Four passes against two turns 4/4 against 2/2 into a difference of **+2 on every question**, so
    two arms with 100% and 99.8% accuracy are reported as 100 lost questions and an exact
    p = 1.55e-23 in favour of whichever arm ran more repetitions. That is a change of units read as a
    change of behaviour, and the null it rejects was never in the data.

    The denominators are a property of the **pair**. When they differ, the repetition-aware test has
    no common scale to speak on; the single stored answer does, and the tool already has that path.
    """
    reference = write(tmp_path, 'four.json', artifact(questions=questions(), masks=['1' * 500] * 4))
    two_passes = write(
        tmp_path,
        'two.json',
        artifact(
            name='two',
            correct=499,
            questions=questions(wrong={0}),
            masks=['0' + '1' * 499] * 2,
            aggregate=0.998,
        ),
    )
    result = run(tmp_path, str(reference), str(two_passes))
    assert result.returncode == 0, result.stderr
    # 4/4 against 2/2 is the same answer twice, so the pairing may not subtract them.
    assert '[sign-flip]' not in result.stdout, result.stdout
    assert '[mcnemar]' in result.stdout, result.stdout
    assert '0 won / 1 lost over 1 disagreeing question(s)' in result.stdout
    assert '-- resolved' not in result.stdout


def test_a_pair_with_no_recorded_configuration_is_not_a_matched_pair(tmp_path: Path) -> None:
    """The sentence said "not admissible" and the field `C3` reads said `matched`.

    `summary.matched.billedTokenRatio` is the whole of `C3`, and two artifacts carrying no
    `memoryArmConfig` at all produced it: `matched: true`, `outcome: "dominates"`,
    `billedTokenRatio: 0.8`. The same run printed "neither artifact records a memoryArmConfig, so the
    pair is not admissible" three lines above the table. A machine-readable licence that contradicts
    the sentence beside it is the defect class this repository keeps finding -- whatever reads the
    field believes the licence, and `C4` reads the same block.
    """
    reference = write(tmp_path, 'window.json', artifact(drop_config=True))
    economy = write(
        tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000, drop_config=True)
    )
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    verdict = payload['verdicts'][0]
    assert verdict['configDelta'] is None
    assert verdict['matched'] is False
    assert payload['summary']['matchedPairs'] == 0
    assert payload['summary']['matched'] is None
    # An arm whose configuration is unknown cannot dominate the shipping one, so the count `C4` gates on
    # stays at zero -- and the verdict is `incomparable`, which says the instrument cannot tell, rather
    # than `confounded`, which would say two variables moved and none is known to have.
    assert verdict['outcome'] == 'incomparable'
    assert payload['summary']['dominated'] == 0
    assert payload['summary']['incomparable'] == 1
    text = run(tmp_path, str(reference), str(economy))
    assert 'neither artifact records a memoryArmConfig' in text.stdout


def test_the_repetition_count_comes_from_the_masks_when_the_report_omits_runs(tmp_path: Path) -> None:
    """`report.ts` prefers `featureCorrectByRun.length`; this tool divided by the weaker field.

    The producer writes one correctness string per repetition whenever it ran more than one, and
    writes the top-level `runs` only when a caller configured one -- `report.ts` states that rule and
    reads the masks first for exactly this reason. So an artifact can carry four masks and no `runs`,
    and the fallback of 1 reported **48,548** tokens per question for the arm whose own reading is
    **12,137**: a 4x cost inflation in the column `C1` reads, and `billComparable: false` between two
    arms that ran the same four passes.
    """
    reference = write(tmp_path, 'window.json', artifact(masks=['1' * 500] * 4))
    economy = write(
        tmp_path,
        'economy.json',
        artifact(name='economy', masks=['1' * 500] * 4, prompt_tokens=17_000_000),
    )
    for path in (reference, economy):
        document = json.loads(path.read_text(encoding='utf-8'))
        document.pop('runs')
        path.write_text(json.dumps(document), encoding='utf-8')
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    window = next(arm for arm in payload['arms'] if arm['arm'] == 'window')
    assert round(window['promptTokensPerQuestion']) == 12_137
    # Four masks on both sides is four repetitions on both sides, so the bill is admissible.
    assert payload['verdicts'][0]['billComparable'] is True


def test_a_census_is_a_measurement_and_not_a_variable(tmp_path: Path) -> None:
    """Two arms of one configuration disagree on `selfIndex` by construction, and that made every pair confounded.

    `tools/arm-config-record.py` classifies four blocks (`voteCounts`, `selfIndex`, `admission`,
    `queryExpansionCounts`) as **census** -- "counted after the questions were answered, so two runs of
    one configuration disagree here; a difference is a measurement, not a departure" -- and `censusKeys`
    as **derived** from those blocks. `configurationFingerprint` in this file already drops them for that
    reason. `configDelta` did not: the committed `frontier.json` read **five pairs for five** as
    `confounded` on eight fields, and a pair of two 500-question arms read
    `selfIndex.embedCalls`, `selfIndex.embedTexts`, `selfIndex.memoHits`, `selfIndex.queries` and
    `censusKeys` as variables beside `sessionClock`.

    The consequence is not cosmetic. `summary.matched` is what `C3` reads, and a run counter in the
    delta means no honest pair can ever be a matched pair: the row stays `unrun` for a reason that is a
    property of the reader. This fixture is the shape the next dispatch has -- one room differs, the
    census moved because the room did.
    """
    reference_config = {
        **SHARED_CONFIG,
        'maxPromptCharsByRoute': {'multi-session': 48460, 'flat': 24000},
        'selfIndex': {'indexes': 484, 'embedCalls': 1615, 'queries': 484, 'memoHits': 41192},
        'censusKeys': ['selfIndex'],
    }
    reduced_config = {
        **SHARED_CONFIG,
        'maxPromptChars': 24000,
        'selfIndex': {'indexes': 400, 'embedCalls': 0, 'queries': 400, 'memoHits': 0},
        'censusKeys': ['selfIndex', 'admission'],
    }
    reference = write(
        tmp_path, 'window.json', artifact(runs=4, arm_config=reference_config)
    )
    reduced = write(
        tmp_path,
        'reduced.json',
        artifact(name='reduced', runs=4, prompt_tokens=17_000_000, arm_config=reduced_config),
    )
    result = run(tmp_path, '--json', str(reference), str(reduced))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    verdict = payload['verdicts'][0]
    assert verdict['configDelta'] == ['maxPromptChars'], verdict['configDelta']
    assert verdict['matched'] is True
    # And the field `C3` reads is now a number rather than a null with a witness.
    assert payload['summary']['matched']['arm'] == 'reduced'
    # The cache share is held on both sides, so the bill falls with the context: 17.0M against 24.274M.
    assert abs(payload['summary']['matched']['billedTokenRatio'] - 17_000_000 / 24_274_000) < 1e-9


def test_a_warm_cache_pair_cannot_fill_the_bill_row(tmp_path: Path) -> None:
    """`C3`'s 1.474 was a cache-warmth artifact: four repetitions hit at most three times.

    `48934124252` (registered, four repetitions) read **97.08%** cache hits half an hour after
    `48922111488` sent the same 500 questions at the same configuration, and the cold dispatch of that
    arm (`48098500569`) read **77.26%**. The 24k arm the row compared against read 92.66% because it sat
    between two warm runs of the 48k arm. `billComparable` checked `runs` only, while the comment
    above it already said equal runs is necessary and not sufficient, so the pair filled the row with
    1.474 -- a ratio of two cache states rather than of two rooms. The accuracy and read-token axes are
    untouched; the bill row is `null` with `billComparable: false` beside it.
    """
    # Both arms at four repetitions, both above the 0.75 + 0.04 cold ceiling.
    reference = write(
        tmp_path,
        'registered.json',
        artifact(runs=4, cache_hits=int(24_274_000 * 0.9708)),
    )
    reduced = write(
        tmp_path,
        'room-24k.json',
        artifact(
            name='room-24k',
            runs=4,
            prompt_tokens=17_000_000,
            cache_hits=int(17_000_000 * 0.9266),
        ),
    )
    result = run(tmp_path, '--json', str(reference), str(reduced))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    verdict = payload['verdicts'][0]
    assert verdict['billComparable'] is False
    assert verdict['billedTokenRatio'] is not None
    assert payload['summary']['matched']['arm'] == 'room-24k'
    assert payload['summary']['matched']['billComparable'] is False
    assert payload['summary']['matched']['billedTokenRatio'] is None
    # The read axis still reads what it read: a fifth less context.
    assert abs(verdict['tokenRatio'] - 17_000_000 / 24_274_000) < 1e-9


def test_a_pair_on_one_commit_attests_the_build_it_read(tmp_path: Path) -> None:
    """The tool compared configurations and never the code, and it has the field.

    `report.ts` writes `revision` on every arm when the caller passes one and `bench/run-ablation.ts`
    does pass one, so both artifacts of a pair record the commit they ran. Nothing read it. A pair of
    two dispatches therefore reported "single variable -- maxPromptChars" whether the two arms ran one
    build or two builds a week apart, and the number `C3` is built on cannot tell those apart.
    """
    reference = write(
        tmp_path, 'window.json', artifact(revision={'sha': 'a046aa8b' + '0' * 32, 'runId': '1'})
    )
    economy = write(
        tmp_path,
        'economy.json',
        artifact(
            name='economy',
            prompt_tokens=17_000_000,
            revision={'sha': 'a046aa8b' + '0' * 32, 'runId': '2'},
        ),
    )
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    verdict = payload['verdicts'][0]
    assert verdict['commits']['reference'] == 'a046aa8b' + '0' * 32
    assert verdict['commits']['arm'] == 'a046aa8b' + '0' * 32
    assert verdict['codeDelta'] is False
    assert verdict['matched'] is True
    assert 'commit: a046aa8b0 on both arms' in run(tmp_path, str(reference), str(economy)).stdout


def test_two_commits_are_not_one_variable(tmp_path: Path) -> None:
    """Six commits of `tools/` between the two arms is a code delta, and the pair may not certify a knob.

    `C3` is a ratio of two bills, and a bill is a property of a build. Two arms at different commits
    differ in every line that changed between them as well as in the field the comparison is named
    after, so the difference is not attributable without someone saying what the diff was. The tool
    cannot read git, so it must not guess: it reports the pair as `confounded` and leaves
    `summary.matched` null until the caller declares the code the same.
    """
    reference = write(
        tmp_path, 'window.json', artifact(revision={'sha': 'a046aa8b' + '0' * 32, 'runId': '1'})
    )
    later = write(
        tmp_path,
        'later.json',
        artifact(
            name='later',
            prompt_tokens=17_000_000,
            arm_config={'ask': 'verbatim', 'maxPromptChars': 24000},
            revision={'sha': 'f4404e03' + '0' * 32, 'runId': '2'},
        ),
    )
    result = run(tmp_path, '--json', str(reference), str(later))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    verdict = payload['verdicts'][0]
    assert verdict['codeDelta'] is True
    assert verdict['matched'] is False
    assert verdict['outcome'] == 'confounded'
    # The configuration delta is still one field and still printed: what changed is that it is no
    # longer enough on its own.
    assert verdict['configDelta'] == ['maxPromptChars']
    assert payload['summary']['matched'] is None
    text = run(tmp_path, str(reference), str(later)).stdout
    assert 'commit: DIFFERENT' in text
    assert 'a046aa8b0' in text and 'f4404e03' in text


def test_the_caller_may_declare_the_code_the_same_and_the_reason_is_recorded(tmp_path: Path) -> None:
    """The refusal names a way out, and the way out is a sentence in the evidence file.

    A re-dispatch at a later commit is the normal shape of a pair: the control arm cannot be re-run for
    free, and a round of `tools/` commits does not change the arm. So the declaration exists -- and it
    has to be *stored*, because the reading's licence is what a reader of `frontier.json` audits three
    months later. `--allow-stale-tree` prints its flag for the same reason.
    """
    reference = write(
        tmp_path, 'window.json', artifact(revision={'sha': 'a046aa8b' + '0' * 32, 'runId': '1'})
    )
    later = write(
        tmp_path,
        'later.json',
        artifact(
            name='later',
            prompt_tokens=17_000_000,
            arm_config={'ask': 'verbatim', 'maxPromptChars': 24000},
            revision={'sha': 'f4404e03' + '0' * 32, 'runId': '2'},
        ),
    )
    reason = 'no file under packages/ changed between the two commits'
    result = run(tmp_path, '--json', '--same-code', reason, str(reference), str(later))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    verdict = payload['verdicts'][0]
    assert verdict['codeDelta'] is True
    assert verdict['matched'] is True
    assert verdict['codeDeclaration'] == {
        'reason': reason,
        'reference': 'a046aa8b' + '0' * 32,
        'arm': 'f4404e03' + '0' * 32,
    }
    assert payload['summary']['matched'] is not None
    text = run(tmp_path, '--same-code', reason, str(reference), str(later)).stdout
    assert f'code: declared the same by the caller -- {reason}' in text


def test_an_artifact_that_records_no_revision_is_not_accused_of_a_code_delta(tmp_path: Path) -> None:
    """Archived artifacts predate the field, and "unknown" is not "different".

    Every artifact this campaign produced before `run-ablation.ts` threaded `revision` through carries
    none, and the readings they support are in the matrix. Demanding a commit would void them all; the
    honest report is that the pair cannot show it ran one build, which is a property of the artifact.
    """
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    verdict = payload['verdicts'][0]
    assert verdict['commits'] == {'reference': None, 'arm': None}
    assert verdict['codeDelta'] is None
    assert verdict['matched'] is True
    text = run(tmp_path, str(reference), str(economy)).stdout
    assert 'commit: neither artifact records the revision it ran' in text


def test_a_declaration_for_one_build_is_refused(tmp_path: Path) -> None:
    """`--same-code` on a pair that ran one commit writes a justification into evidence for nothing.

    The flag exists because a control arm cannot be re-dispatched for free. Where both artifacts name the
    same commit there is no delta to license, and a stored reason would then describe a difference that
    never existed -- the "declared departure that resolves to no field" defect `readout-arm-run.py`
    already refuses on the dispatch side, in the place where the licence is written.
    """
    reference = write(
        tmp_path, 'window.json', artifact(revision={'sha': 'a046aa8b' + '0' * 32, 'runId': '1'})
    )
    economy = write(
        tmp_path,
        'economy.json',
        artifact(
            name='economy',
            prompt_tokens=17_000_000,
            revision={'sha': 'a046aa8b' + '0' * 32, 'runId': '2'},
        ),
    )
    result = run(tmp_path, '--same-code', 'it was the same', str(reference), str(economy))
    assert result.returncode == 2, result.stdout
    assert 'no pair ran two commits' in result.stderr


def bill_file(tmp_path: Path, name: str, arm: str, prompt: int, cached: int, run: str = '1') -> Path:
    document = {
        'arm': arm,
        'side': 'feature',
        'run': run,
        'calls': 2032,
        'promptTokens': prompt,
        'completionTokens': 2_088_410,
        'cacheHitPromptTokens': cached,
        'source': {'kind': 'workflow-log', 'attributionCloses': True},
    }
    path = tmp_path / name
    path.write_text(json.dumps(document), encoding='utf-8')
    return path


def test_a_bill_sidecar_prices_an_arm_whose_artifact_carries_none(tmp_path: Path) -> None:
    """The control arm's 60 MB artifact moved at 9 KB/s on 2026-12-12, and its bill was already printed.

    `C3` is a ratio of two bills and both must come from one place per arm. The control's artifact could not
    be downloaded in the time the pair took to run, and its workflow step summary carries the same six
    integers -- written by `report.ts` from `llmUsage`, so a sidecar is a transport and not a second
    computation. Without this path the row stays `unrun` for a reason that is about a file transfer.
    """
    reference = write(tmp_path, 'window.json', artifact(drop_usage=True))
    economy = write(
        tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000, drop_usage=True)
    )
    bills = [
        '--bill',
        str(bill_file(tmp_path, 'ref-bill.json', 'window', 24_274_000, 18_982_000, run='48934124252')),
        '--bill',
        str(bill_file(tmp_path, 'arm-bill.json', 'economy', 17_000_000, 13_294_000, run='48941029998')),
    ]
    result = run(tmp_path, '--json', *bills, str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    window = next(arm for arm in payload['arms'] if arm['arm'] == 'window')
    assert abs(window['promptTokensPerQuestion'] - 12_137.0) < 1.0
    # The two arms carry the same cache share, so the bill ratio is the context ratio to within the
    # rounding of the printed integers: 17,000,000 / 24,274,000 = 0.70033.
    assert payload['verdicts'][0]['billComparable'] is True
    # The two bills' cache shares round slightly differently (78.196% against 78.200%), so the ratio lands
    # 3e-5 away from the context ratio -- which is the point of pricing rather than dividing context.
    assert abs(payload['summary']['matched']['billedTokenRatio'] - 17_000_000 / 24_274_000) < 1e-3
    assert payload['verdicts'][0]['billSource']['reference']['run'] == '48934124252'
    assert payload['verdicts'][0]['billSource']['arm']['run'] == '48941029998'


def test_a_sidecar_for_an_arm_that_carries_its_own_bill_is_refused(tmp_path: Path) -> None:
    """Two sources for one number is how a repository gets two answers; the artifact wins by refusing."""
    reference = write(tmp_path, 'window.json', artifact())
    economy = write(tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000))
    bill = bill_file(tmp_path, 'bill.json', 'window', 24_274_000, 18_982_000)
    result = run(tmp_path, '--bill', str(bill), str(reference), str(economy))
    assert result.returncode == 2, result.stdout
    assert 'carries its own bill' in result.stderr


def test_a_sidecar_naming_no_arm_is_refused(tmp_path: Path) -> None:
    reference = write(tmp_path, 'window.json', artifact(drop_usage=True))
    economy = write(
        tmp_path, 'economy.json', artifact(name='economy', prompt_tokens=17_000_000, drop_usage=True)
    )
    bill = bill_file(tmp_path, 'bill.json', 'somebody-else', 24_274_000, 18_982_000)
    result = run(tmp_path, '--bill', str(bill), str(reference), str(economy))
    assert result.returncode == 2, result.stdout
    assert 'names no arm in this set' in result.stderr


def readout(
    name: str,
    prompt: int,
    runs: int = 4,
    config: dict | None = None,
    run: str = '48934124252',
    masks: list | None = None,
) -> dict:
    """The projection `readout-arm-run.py` writes: `feature` *is* the metrics, and `config`, not `memoryArmConfig`."""
    return {
        'schema': 'cortex-readout-summary/1',
        'revision': {'sha': 'a046aa8b' + '0' * 32, 'runId': run},
        'config': dict(SHARED_CONFIG) if config is None else config,
        'dataset': 'longmemeval',
        'questionCount': 500,
        'feature': metrics(460, 500),
        'ablation': {'featureCorrectByRun': masks if masks is not None else ['1' * 500] * runs},
        'usageBySide': {
            'feature': {
                'calls': 2032,
                'promptTokens': prompt,
                'completionTokens': 2_088_410,
                'cacheHitPromptTokens': int(prompt * 0.782),
            }
        },
        'roster': [{'questionId': f'q{i}', 'capability': 'MR', 'correct': True} for i in range(500)],
    }


def test_a_projection_is_an_artifact(tmp_path: Path) -> None:
    """25 KB is what a reader has; 60 MB is what the run produced. The tool read only the second shape.

    `readout-arm-run.py` exists because "a measurement whose reading costs fifty minutes is a measurement
    that will not be read", and it writes a projection with three differences from a report: `feature` holds
    the metrics directly, the configuration is `config` rather than `memoryArmConfig`, and the roster is
    `roster`. The frontier tool refused all three by name -- so the pair `C3` needs could be read in 25 KB
    and was not, and the row stayed `unrun` for a shape rather than for a measurement.
    """
    reference = write(tmp_path, 'window.json', readout('window', 24_274_000))
    economy = write(
        tmp_path,
        'economy.json',
        readout(
            'economy',
            17_000_000,
            config={'ask': 'verbatim', 'maxPromptChars': 24000},
            run='48941029998',
            # One question wrong in every repetition, so the pairing has a discordant pair to count and
            # the test reports which test it ran.
            masks=['0' + '1' * 499] * 4,
        ),
    )
    # A projection carries no arm name (`feature` is the metrics block), so the labels come from the
    # command line -- which is what `--label` exists for.
    result = run(
        tmp_path, '--json', '--label', 'window', '--label', 'economy', str(reference), str(economy)
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    assert payload['verdicts'][0]['configDelta'] == ['maxPromptChars']
    assert payload['verdicts'][0]['matched'] is True
    assert payload['summary']['matched']['billedTokenRatio'] is not None
    window = next(arm for arm in payload['arms'] if arm['arm'] == 'window')
    assert abs(window['promptTokensPerQuestion'] - 12_137.0) < 1.0
    # And the noise floor survives the shape: it is read off the per-repetition masks and the roster.
    assert payload['policy']['noiseFloor'] is not None
    # So does the per-question pairing, which is what turns two accuracies into a difference.
    assert payload['verdicts'][0]['pairedUsed'] is True
    overall = next(entry for entry in payload['verdicts'][0]['paired'] if entry['label'] == 'overall')
    assert overall['test'] == 'sign-flip', overall
    assert overall['pairs'] == 1, overall


def test_a_projection_without_a_configuration_is_still_not_a_matched_pair(tmp_path: Path) -> None:
    """The shape change must not become a licence: a projection records `config`, and an empty one is empty."""
    reference = write(tmp_path, 'window.json', readout('window', 24_274_000, config={}))
    economy = write(tmp_path, 'economy.json', readout('economy', 17_000_000, config={}, run='2'))
    result = run(tmp_path, '--json', str(reference), str(economy))
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    assert payload['verdicts'][0]['configDelta'] == []
    assert payload['verdicts'][0]['matched'] is True

    # No `config` key at all is the unknown case, and it stays `incomparable`.
    bare = {key: value for key, value in readout('bare', 24_274_000, run='3').items() if key != 'config'}
    other = {key: value for key, value in readout('other', 17_000_000, run='4').items() if key != 'config'}
    first = write(tmp_path, 'bare.json', bare)
    second = write(tmp_path, 'other.json', other)
    verdict = json.loads(run(tmp_path, '--json', str(first), str(second)).stdout)['verdicts'][0]
    assert verdict['configDelta'] is None
    assert verdict['matched'] is False
    assert verdict['outcome'] == 'incomparable'


def test_one_run_cannot_be_a_pair(tmp_path: Path) -> None:
    """Two paths into one dispatch is one arm, and its "pair" reads p = 1.0 as if that were a result.

    `room-pair-reading.py` refuses this and the frontier tool did not, which is the asymmetry that lets the
    weaker tool certify a pair the stronger one rejects. The identical-masks case is not caught by the
    configuration rule either: an arm compared with itself has an empty delta, and the printed sentence
    ("this pair measures a run and not a variable") then describes a comparison that has no measurement in
    it at all.
    """
    reference = write(tmp_path, 'window.json', readout('window', 24_274_000))
    same = write(tmp_path, 'same.json', readout('window', 24_274_000))
    result = run(tmp_path, '--label', 'a', '--label', 'b', str(reference), str(same))
    assert result.returncode == 2, result.stdout
    assert 'one dispatch is one arm' in result.stderr
