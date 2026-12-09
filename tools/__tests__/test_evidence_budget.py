"""Tests for `tools/evidence-budget.py`, the instrument behind the `C2` acceptance row.

`C2` says the median evidence per question, in tokens, is at most 70% of the registered
configuration's. It sat `unrun` with a reason, and the reason was precise: the only per-question
readings are in **characters**, and `tools/cost-ledger.py` sums tokens per question, which is a total
and not a median over evidence. This tool closes that gap, and the tests below pin the three ways the
closure can go wrong -- all three of which this campaign has hit at least once:

  - **a total is not a median.** `usageBySide.feature.promptTokens / questions` is the mean of a
    heavily skewed distribution; on `42355323615` the evidence offer runs from 53,509 to 531,038
    characters a question, and the mean would report a prompt nobody had.
  - **one repetition is not four.** The first draft of this tool divided the sum of
    `deliveredPromptChars` over 500 records by 24.3M tokens over 2,071 calls and printed **0.98
    characters per token** -- a plausible-looking number that was 4.14x wrong, because the character
    side covered one repetition and the token side covered four. The band refuses it now, and the
    refusal names the cause instead of printing a converted median that is 4x off.
  - **unspent room is not spare room.** `room - deliveredPromptChars` is the room the prompt left; the
    evidence the prompt could still have carried is bounded by it, and `chooseEvidence` takes a
    **prefix** of the relevance order, so a turn larger than the remainder ends the selection. The
    number is reported per capability because it is not uniform, and it is the reason `maxTurnChars`
    reaching two routes out of six is measurable at all.
"""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from importlib import import_module

budget_tool = import_module('evidence-budget')

REPO = pathlib.Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'evidence-budget.py'


def record(
    *,
    evidence: int = 1_000,
    delivered: int = 1_100,
    turns: int = 10,
    capability: str = 'IE',
    route: str | None = None,
) -> dict:
    payload = {
        'questionId': f'q{evidence}',
        'capability': capability,
        'promptChars': evidence,
        'deliveredPromptChars': delivered,
        'evidenceTurns': turns,
    }
    # Only when named: the record shapes before §14.x carried no route, and a fixture that invents one
    # would stop being a fixture of those artifacts.
    if route is not None:
        payload['route'] = route
    return payload


def report(
    *,
    questions: list[dict] | None = None,
    prompt_tokens: int = 11_000,
    calls: int = 40,
    question_count: int | None = None,
    runs: int = 4,
    rooms: dict | None = None,
) -> dict:
    """A report whose arithmetic is checkable by hand.

    Ten questions of 1,000 evidence characters in a 1,100-character prompt, 11,000 prompt tokens over
    40 calls (four repetitions, no retries) -- so 1,100 characters against 275 tokens a call, exactly
    4.0 characters per token, and every reading below is one division from those numbers.
    """
    records = questions if questions is not None else [record() for _ in range(10)]
    payload = {
        'questionCount': len(records) if question_count is None else question_count,
        'runs': runs,
        'questions': records,
        'usageBySide': {'feature': {'promptTokens': prompt_tokens, 'calls': calls}},
    }
    if rooms is not None:
        payload['memoryArmConfig'] = {'effectivePromptChars': rooms}
    return payload


def test_a_plausible_density_carries_every_conversion() -> None:
    # 2,200 characters a call over 550 tokens a call = 4.0, squarely inside the band.
    result = budget_tool.budget(report())
    assert result['density']['charsPerToken'] == pytest.approx(4.0, abs=0.01)
    assert result['density']['status'] == 'measured'
    assert result['readings']['medianEvidenceChars'] == pytest.approx(1_000)
    # 1,000 / 4.0 -- the conversion, applied once, from a measured factor.
    assert result['readings']['medianEvidenceTokensPerQuestion'] == pytest.approx(250)
    assert result['readings']['medianPromptTokensPerQuestion'] == pytest.approx(275)


def test_a_retry_enters_both_means_identically_and_is_only_reported() -> None:
    """A retry re-sends the same prompt, so it is one more call in both means and not a bias.

    The test pins the shape rather than a claim: one extra call with no extra tokens moves the
    per-call token reading down by 1/21, the density up by the same factor, and the converted median
    so a retry that re-sends a 1,100-character prompt with its 275 tokens leaves the ratio where it
    was. The share is printed beside the conversion rather than divided out because it moves nothing,
    and that is the fact worth pinning: 3.4% of `42355323615`'s calls were retries and the density is
    not biased by them.
    """
    one = budget_tool.budget(report())
    two = budget_tool.budget(report(prompt_tokens=11_275, calls=41))
    assert one['density']['retryShare'] == 0
    assert two['density']['retryShare'] == pytest.approx(1 / 41, abs=1e-3)
    assert two['density']['charsPerToken'] == pytest.approx(one['density']['charsPerToken'], rel=1e-3)


def test_a_denominator_that_lost_its_repetitions_is_refused_not_corrected() -> None:
    """The same fixture with four times the tokens per call reads 1.0 characters per token.

    Which is what the first draft printed on a real artifact. Nothing in the number announces
    itself -- 1.0 is a plausible density for a short-token dataset -- so the band is a refusal and
    not a warning.
    """
    with pytest.raises(SystemExit) as refusal:
        budget_tool.budget(report(prompt_tokens=44_000))
    assert 'outside the 2.5-6.0 band' in str(refusal.value)


def test_one_repetition_of_characters_over_four_of_tokens_is_refused() -> None:
    """The mistake the first draft made, reproduced as a refusal.

    500 records of 47,830 characters against 24.3M prompt tokens over 2,071 calls reads 0.98
    characters per token. Nothing about that number is obviously wrong -- it is plausible for a
    dataset of short tokens -- which is why it has to be refused rather than caveated.
    """
    with pytest.raises(SystemExit) as refusal:
        budget_tool.budget(report(prompt_tokens=2_000_000, calls=40))
    message = str(refusal.value)
    assert 'outside the' in message
    assert 'one-repetition' in message
    assert 'Refusing rather than dividing' in message


def test_no_per_question_records_is_refused_by_name() -> None:
    payload = report()
    payload.pop('questions')
    with pytest.raises(SystemExit) as refusal:
        budget_tool.budget(payload)
    assert 'no `questions[]`' in str(refusal.value)
    assert 'median' in str(refusal.value)


def test_a_truncated_record_set_is_refused_rather_than_caveated() -> None:
    # Nine records with a declared count of ten under-reads the median in whichever direction the
    # missing question leans, so there is no honest partial reading.
    with pytest.raises(SystemExit) as refusal:
        budget_tool.budget(report(question_count=10, questions=[record() for _ in range(9)]))
    assert 'holds 9 records' in str(refusal.value)


def test_a_record_without_the_evidence_split_is_refused() -> None:
    broken = record()
    del broken['promptChars']
    with pytest.raises(SystemExit) as refusal:
        budget_tool.budget(report(questions=[record(), broken]))
    assert '1 records carry no `promptChars`' in str(refusal.value)


def test_no_usage_side_is_refused_by_name() -> None:
    payload = report()
    payload.pop('usageBySide')
    with pytest.raises(SystemExit) as refusal:
        budget_tool.budget(payload)
    assert 'usageBySide.feature' in str(refusal.value)


def test_unspent_room_is_the_prompt_leftover_and_is_reported_per_capability() -> None:
    records = [
        record(evidence=1_000, delivered=1_100, capability='MR'),
        record(evidence=1_000, delivered=1_100, capability='MR'),
        record(evidence=900, delivered=1_000, capability='IE'),
    ]
    result = budget_tool.budget(report(questions=records, rooms={'*': 2_000}))
    # 2,000 - 1,100 = 900 on the MR questions, 2,000 - 1,000 = 1,000 on the IE one, medians of one
    # and two respectively -- the grouping is what makes the cap's uneven reach visible.
    assert result['cap']['unspentByCapability']['MR'] == {
        'n': 2,
        'bounded': 0,
        'medianUnspentChars': 900,
        'maxUnspentChars': 900,
    }
    assert result['cap']['unspentByCapability']['IE']['medianUnspentChars'] == 1_000


def test_an_unresolved_room_is_marked_unresolved() -> None:
    # A route map is a ceiling, not a measurement, and the tool says so rather than treating the one
    # named route as the room every route used.
    payload = report()
    payload['memoryArmConfig'] = {'maxPromptCharsByRoute': {'multi-session': 2_000}}
    cap = budget_tool.budget(payload)['cap']
    assert cap['resolved'] is False
    assert cap['roomSource'] == 'maxPromptCharsByRoute'


def test_the_ratio_is_one_and_unpaired_when_the_artifact_is_its_own_reference() -> None:
    arm = budget_tool.budget(report())
    ratio = budget_tool.ratio_to_reference(arm, arm)
    assert ratio['ratio'] == pytest.approx(1.0)
    assert ratio['paired'] is False


def test_the_ratio_divides_by_a_reference_it_was_given() -> None:
    arm = budget_tool.budget(report())
    # Same density, twice the evidence: 2,200 characters against 550 tokens a call is still 4.0, so
    # the ratio is the ratio of the evidence and not of the conversion.
    wider = budget_tool.budget(
        report(questions=[record(evidence=2_000, delivered=2_200) for _ in range(10)], prompt_tokens=22_000)
    )
    # The reference carries 2,000 characters of evidence against 1,000, and the density cancels
    # because both sides are converted with their own measured factor.
    ratio = budget_tool.ratio_to_reference(arm, wider)
    assert ratio['ratio'] == pytest.approx(0.5)
    assert ratio['paired'] is True


def test_instruction_share_is_reported_both_ways() -> None:
    # Median of ratios and ratio of medians are different statistics; a fixture where they differ
    # pins that the printed number is the median and the other is beside it, not substituted.
    records = [
        record(evidence=500, delivered=1_000),  # 50%
        record(evidence=900, delivered=1_000),  # 10%
        record(evidence=1_000, delivered=1_100),  # 9.1%
    ]
    readings = budget_tool.budget(report(questions=records))['readings']
    assert readings['medianInstructionShare'] == pytest.approx(0.10, abs=1e-3)
    assert readings['instructionShareOfMedian'] == pytest.approx(1 - 900 / 1_000, abs=1e-3)


def test_write_refuses_an_artifact_of_another_configuration(tmp_path: pathlib.Path) -> None:
    # The same gate as `cost-ledger.py --write`, and for the same reason: this file's readings are prose
    # support for `C1` and `C2`, and a support file naming a superseded room map is how a 24% error gets
    # quoted in a paragraph that no check reads.
    artifact = tmp_path / 'report.json'
    body = report()
    body['memoryArmConfig'] = {'ask': 'verbatim-acts'}
    artifact.write_text(json.dumps(body))
    baseline = tmp_path / 'baseline.json'
    baseline.write_text(
        json.dumps(
            {
                'run': '42355323615',
                'adoptedBy': '13.336',
                'memoryArmConfigFingerprint': 'sha256:' + '0' * 64,
                'dispatch': {},
            }
        )
    )
    completed = subprocess.run(
        [
            sys.executable, str(TOOL), str(artifact), '--write', str(tmp_path / 'out.json'),
            '--run', '42355323615', '--baseline', str(baseline),
        ],
        capture_output=True,
        text=True,
    )
    assert completed.returncode != 0
    assert 'not a measurement of the registered configuration' in completed.stderr
    assert not (tmp_path / 'out.json').exists()


def test_write_requires_the_run_it_came_from(tmp_path: pathlib.Path) -> None:
    artifact = tmp_path / 'report.json'
    artifact.write_text(json.dumps(report()))
    completed = subprocess.run(
        [sys.executable, str(TOOL), str(artifact), '--write', str(tmp_path / 'out.json')],
        capture_output=True,
        text=True,
    )
    assert completed.returncode != 0
    assert 'must name the run' in completed.stderr
    assert not (tmp_path / 'out.json').exists()


def test_a_capability_is_priced_at_its_own_route_room() -> None:
    """The defect: `unspentByCapability` subtracted every prompt from the **narrowest** room.

    On `48098500569` that produced `MR: -24,344` -- a figure a reader can only read as "the
    multi-session room was over-spent by 24 KB", which `fitToBudget` makes impossible. The route is in
    every record and the room map is keyed by it, so the join is a lookup and not a mapping: the
    question was assembled under its own route's room and that is the room it is measured against.
    """
    records = [
        record(evidence=4_600, delivered=4_800, capability='MR', route='multi-session'),
        record(evidence=2_200, delivered=2_300, capability='TR', route='temporal'),
    ]
    cap = budget_tool.budget(
        report(questions=records, rooms={'multi-session': 5_000, 'temporal': 2_400},
               prompt_tokens=7_100, calls=8)
    )['cap']
    assert cap['unspentByCapability']['MR']['medianUnspentChars'] == 200
    assert cap['unspentByCapability']['TR']['medianUnspentChars'] == 100
    # And no capability reports a negative leftover, because no question spends past its own room.
    assert min(bucket['medianUnspentChars'] for bucket in cap['unspentByCapability'].values()) >= 0


def test_a_scalar_room_prices_every_route() -> None:
    # `prompt_rooms()` returns a scalar as `{'*': n}`, which is the room *every* route used. Reading `*`
    # as an unknown route name would price every question at the narrowest room, i.e. reintroduce the
    # defect for the artifacts whose room is one number.
    records = [record(evidence=1_000, delivered=1_100, capability='MR', route='multi-session')]
    cap = budget_tool.budget(
        report(questions=records, rooms={'*': 2_000}, prompt_tokens=1_100, calls=4)
    )['cap']
    assert cap['unspentByCapability']['MR']['medianUnspentChars'] == 900
    assert cap['questionsPricedAtNarrowest'] == 0


def test_a_route_the_map_cannot_price_is_counted_rather_than_hidden() -> None:
    """A route map names only the routes it moved; the rest took a default the artifact does not record.

    `42355323615` is that artifact: `{multi-session: 48,460}` and no scalar, so five routes have no room
    in the map. The narrowest room is the only denominator the file supports for them -- and using it
    silently is how the per-capability defect hid, so the count of questions priced that way is
    published beside the reading.
    """
    records = [
        record(evidence=4_600, delivered=4_800, capability='MR', route='multi-session'),
        record(evidence=2_200, delivered=2_300, capability='KU', route='knowledge-update'),
    ]
    cap = budget_tool.budget(
        report(questions=records, rooms={'multi-session': 5_000}, prompt_tokens=7_100, calls=8)
    )['cap']
    assert cap['unspentByCapability']['MR']['medianUnspentChars'] == 200
    # 5,000 - 2,300: the only room the map names, and the count says it was a bound rather than a reading.
    assert cap['unspentByCapability']['KU']['medianUnspentChars'] == 2_700
    assert cap['questionsPricedAtNarrowest'] == 1


def test_the_median_utilisation_is_the_median_question() -> None:
    """`delivered_median / narrowest` is not the median utilisation once the rooms differ.

    Two questions: one at 5,000 of 10,000 (50%), one at 1,900 of 2,000 (95%). The median question is
    72.5% full. The old formula took the median delivered (3,450) over the narrowest room (2,000) and
    printed **172.5%** -- a fill over 100% that no `fitToBudget` run can produce.
    """
    records = [
        record(evidence=4_000, delivered=5_000, capability='MR', route='multi-session'),
        record(evidence=1_600, delivered=1_900, capability='TR', route='temporal'),
    ]
    cap = budget_tool.budget(
        report(questions=records, rooms={'multi-session': 10_000, 'temporal': 2_000},
               prompt_tokens=6_900, calls=8)
    )['cap']
    assert cap['medianUtilisation'] == 0.725
    # The same data as the old formula would have read it, kept out by the assertion above and named
    # here so the difference is a reading rather than a coincidence.
    assert cap['medianUtilisation'] != round(3_450 / 2_000, 4)


def test_a_question_without_a_capability_is_still_priced() -> None:
    # The split by capability is the finest grouping the records support, not the population: a record
    # that names no capability was still assembled under a room, and dropping it from the medians would
    # make the fill depend on which records happened to carry the label.
    named = record(evidence=1_000, delivered=1_100, capability='IE', route='flat')
    unnamed = {key: value for key, value in named.items() if key != 'capability'}
    cap = budget_tool.budget(
        report(questions=[named, unnamed], rooms={'flat': 2_000}, prompt_tokens=2_200, calls=8)
    )['cap']
    assert list(cap['unspentByCapability']) == ['IE']
    assert cap['unspentByCapability']['IE']['n'] == 1
    assert cap['medianUnspentChars'] == 900, 'both questions are 1,100 of 2,000, so the median is one of them'


def test_a_row_priced_at_the_narrowest_room_says_it_is_a_bound() -> None:
    """`43264749133`'s shape: records with no route, and a map that names two rooms.

    Nothing in that file says which room a question took, so every question is priced at the narrowest
    named one and `MR` reported **-24,354** against a `multi-session` room the map itself names at
    48,460. The number stays, because it is the only one the file supports; the row now carries how
    many of its questions were priced that way, which is the difference between a bound and a reading.
    """
    records = [
        record(evidence=4_000, delivered=4_800, capability='MR'),
        record(evidence=1_600, delivered=1_900, capability='TR'),
    ]
    cap = budget_tool.budget(
        report(questions=records,
               rooms={'multi-session': 5_000, 'temporal': 2_400},
               prompt_tokens=6_700, calls=8)
    )['cap']
    assert cap['questionsPricedAtNarrowest'] == 2
    assert cap['unspentByCapability']['MR']['bounded'] == 1
    assert cap['unspentByCapability']['MR']['medianUnspentChars'] == -2_400
    # And the file-level fill is a bound too: both questions divided by 2,400 rather than by 5,000.
    assert cap['medianUtilisation'] == round((4_800 / 2_400 + 1_900 / 2_400) / 2, 4)


class TestRenderedBounds:
    """The rendered table is the surface a reader uses, and it is where a bound can pass for a reading.

    The JSON carries `bounded` per row, but nobody diffs JSON to decide whether a number is trustworthy:
    they read the table `evidence-budget.py <artifact>` prints. On `43264749133` that table used to print
    `unspent on MR  -24,354 median` with no qualification, and -24,354 is not a leftover -- it is the
    distance below a room the question never had. The word the repair added belongs where the number is
    read, so these tests assert on the text rather than on the dict the text is derived from.
    """

    @staticmethod
    def rendered(payload: dict) -> str:
        """What the CLI prints for one artifact: `budget()` plus the ratio `main()` attaches.

        `render()` reads `result['ratio']`, and `main()` is what puts it there -- an unpaired artifact is
        its own reference. Spelled out here rather than reached through `main()`, because the assertion
        is about the table and not about `argv`.
        """
        result = budget_tool.budget(payload)
        result['ratio'] = budget_tool.ratio_to_reference(result, result)
        return budget_tool.render(result)

    def test_a_row_read_at_a_bound_says_so_beside_its_number(self) -> None:
        records = [
            record(delivered=4_800, capability='MR'),
            record(delivered=1_900, capability='TR'),
        ]
        text = self.rendered(
            report(questions=records, rooms={'multi-session': 5_000, 'temporal': 2_400},
                   prompt_tokens=6_700, calls=8)
        )
        assert 'unspent on MR' in text
        assert '[1 of 1 bounded]' in text
        # And the file-level sentence, because a reader who stops at the first table still has to know
        # that every figure in it was read off a room the record does not name.
        assert '2 question(s) named no route this map prices' in text

    def test_a_row_read_at_its_own_room_carries_no_qualifier(self) -> None:
        records = [record(delivered=4_800, capability='MR', route='multi-session')]
        text = self.rendered(
            report(questions=records, rooms={'multi-session': 5_000},
                   prompt_tokens=4_800, calls=4)
        )
        assert 'unspent on MR' in text
        assert 'bounded' not in text
        assert 'named no route' not in text

    def test_a_mixed_artifact_qualifies_the_rows_that_need_it_and_only_those(self) -> None:
        records = [
            record(delivered=4_800, capability='MR', route='multi-session'),
            record(delivered=1_900, capability='MR'),
        ]
        text = self.rendered(
            report(questions=records, rooms={'multi-session': 5_000},
                   prompt_tokens=6_700, calls=8)
        )
        # One capability, two questions, one of them read off the narrowest room by default.
        assert '[1 of 2 bounded]' in text
        assert '1 question(s) named no route this map prices' in text


class TestTheArithmeticPreconditions:
    """Three refusals the tool already made, and no test that it made them.

    They are the shape this campaign keeps finding: a `SystemExit` with the right sentence, reached by
    no test, so a later edit could delete it and every reading would still print. Each one guards a
    division or a population, so each one is the difference between a median and a median of whatever
    was left.
    """

    def test_usage_without_a_positive_denominator_is_refused_by_name(self) -> None:
        payload = report()
        payload['usageBySide']['feature']['promptTokens'] = 0
        with pytest.raises(SystemExit) as refusal:
            budget_tool.budget(payload)
        assert 'no positive `promptTokens`/`calls`' in str(refusal.value)

    def test_a_missing_question_count_or_run_count_is_refused_by_name(self) -> None:
        # `runs` is the other half of `questionCount x runs`, and the retry share is computed from the
        # difference: without it, every call past `questionCount` would be counted as a retry.
        payload = report()
        payload.pop('runs')
        with pytest.raises(SystemExit) as refusal:
            budget_tool.budget(payload)
        assert 'no positive `questionCount`/`runs`' in str(refusal.value)

    def test_no_resolved_room_renders_as_a_missing_reading_not_as_a_zero(self) -> None:
        # `cap is None` is the artifact that records no room at all. The table has to say so: a fill of
        # 0% and a fill that was never computed look identical in a percentage column.
        result = budget_tool.budget(report())
        result['ratio'] = budget_tool.ratio_to_reference(result, result)
        text = budget_tool.render(result)
        assert 'no room recorded on any field of the artifact' in text
        assert 'median utilisation' not in text


class TestTheCliSurface:
    """The two paths that produce a file, which no test reached.

    `--write` refusals were pinned and `--write` **success** was not, nor `--reference`: coverage of a
    guard is not coverage of the thing it guards. The write path is what puts a number in
    `cortex-docs/evidence/`, so a regression there is a published reading that silently stops being
    regenerated, and the `--reference` branch is the whole of `C2`'s pair.
    """

    @staticmethod
    def registered(tmp_path: pathlib.Path, body: dict) -> pathlib.Path:
        """A baseline this artifact matches, written the way the real one is shaped."""
        attest = import_module('registration-attest')
        config = body['memoryArmConfig']
        baseline = tmp_path / 'baseline.json'
        baseline.write_text(json.dumps({
            'run': '48098500569',
            'adoptedBy': '236.152',
            'memoryArmConfig': config,
            'memoryArmConfigFingerprint': attest.fingerprint(config),
            'dispatch': {},
        }))
        return baseline

    def test_a_matching_artifact_is_written_and_names_its_run(self, tmp_path: pathlib.Path) -> None:
        body = report()
        body['memoryArmConfig'] = {'ask': 'verbatim-acts'}
        artifact = tmp_path / 'report.json'
        artifact.write_text(json.dumps(body))
        output = tmp_path / 'evidence-budget.json'
        completed = subprocess.run(
            [
                sys.executable, str(TOOL), str(artifact), '--write', str(output),
                '--run', '48098500569', '--baseline', str(self.registered(tmp_path, body)),
            ],
            capture_output=True, text=True,
        )
        assert completed.returncode == 0, completed.stderr
        written = json.loads(output.read_text())
        assert written['run'] == '48098500569'
        # Its own reference: `paired: false` is the file saying "this is a denominator, not a gain".
        assert written['reference'] is None
        assert written['ratio']['paired'] is False
        assert written['ratio']['ratio'] == 1.0

    def test_a_reference_makes_the_ratio_a_pair_and_names_the_file(
        self, tmp_path: pathlib.Path
    ) -> None:
        body = report()
        body['memoryArmConfig'] = {'ask': 'verbatim-acts'}
        artifact = tmp_path / 'report.json'
        artifact.write_text(json.dumps(body))
        # A reference that carries more tokens per question, so the ratio is a real fraction and not
        # 1.0: 1,000 characters of evidence over 275 tokens a call is 3.64 characters per token.
        reference = report(questions=[record(delivered=1_000) for _ in range(10)],
                           prompt_tokens=11_000, calls=40)
        reference_path = tmp_path / 'reference.json'
        reference_path.write_text(json.dumps(reference))
        completed = subprocess.run(
            [
                sys.executable, str(TOOL), str(artifact), '--reference', str(reference_path), '--json',
            ],
            capture_output=True, text=True,
        )
        assert completed.returncode == 0, completed.stderr
        result = json.loads(completed.stdout)
        assert result['ratio']['paired'] is True
        assert result['reference'] == str(reference_path)
        assert 0 < result['ratio']['ratio'] < 1, 'the reference carries the larger median'

    def test_a_run_that_could_not_have_made_its_calls_is_refused(self) -> None:
        # `calls < questionCount x runs` means one of the two is wrong, and both readings divide by it:
        # the per-call density divides by `calls`, the retry share subtracts `questionCount x runs`.
        payload = report()
        payload['usageBySide']['feature']['calls'] = 3
        with pytest.raises(SystemExit) as refusal:
            budget_tool.budget(payload)
        assert 'cannot make fewer calls than it has question-runs' in str(refusal.value)
