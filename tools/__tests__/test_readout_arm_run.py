"""The readout of an ablation run, and the two numbers that must not be confused.

§13.41.5 ran into this twice in one iteration. A report carries:

- `feature.metrics.accuracy` and `baseline.metrics.accuracy`, which are **one
  repetition's** accuracy -- the worst one, which is why `feature.metrics.accuracy`
  equals `featureAggregate.min`;
- `ablation.delta`, which is the difference between the **means over four
  repetitions**.

On run `38985220145` the first pair reads `0.6540 - 0.4440 = +21.00pp` while the
registered statistic reads `+23.25pp`, and an analysis that used one of them while
naming the other would have been wrong by 2.25 points with no way to see it. The
readout therefore prints both, labelled, and says which one the register uses.

The same rule as `--failures` in `classify-raw-outputs.py`: a number is printed
beside the definition it was computed under, or it is not printed at all.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'readout-arm-run.py'
FIXTURES = REPO / 'tools' / '__tests__' / 'fixtures'


def _synthetic_report() -> dict:
    """A minimal report with the shape the readout reads.

    Built here rather than committed, because the numbers it has to make visible are
    the *relationships* between fields -- a single repetition's accuracy, the mean of
    four, and the delta between the means -- and those are easier to state than to
    find in a real artifact.
    """
    def question(capability: str, correct: bool, groundtruth: str, answer: object) -> dict:
        return {
            'questionId': f'{capability}-{groundtruth}-{correct}',
            'capability': capability,
            'groundTruth': groundtruth,
            'answer': answer,
            'rawOutput': answer if isinstance(answer, str) else None,
            'correct': correct,
        }

    return {
        'memoryArmConfig': {
            'ask': 'enumerated',
            'relevanceUnits': 'turn',
            'relevanceSignal': 'retrieval',
            'relevanceTopK': 64,
            'promptContract': 'abstention-evidence-blocks',
        },
        'baseline': {'name': 'reference-pipeline', 'metrics': {'accuracy': 0.4}},
        'feature': {'name': 'cortex-memory', 'metrics': {'accuracy': 0.6}},
        'ablation': {
            'delta': 0.24,
            'mcnemarPValue': 1e-9,
            'mcnemarSignificant': True,
            'discordant': {
                'baselineCorrectFeatureIncorrect': 20,
                'baselineIncorrectFeatureCorrect': 120,
            },
            'baselineAggregate': {'min': 0.39, 'max': 0.41, 'avg': 0.4, 'median': 0.4},
            'featureAggregate': {'min': 0.6, 'max': 0.68, 'avg': 0.64, 'median': 0.63},
        },
        'questions': [
            question('MR', True, '3', '3'),
            question('MR', False, '5', '4'),
            question('MR', False, '7', None),
            question('IE', True, 'Paris', 'paris'),
            question('IE', False, 'Rome', 'Milan'),
            question('TR', True, 'for work', 'a new job'),
            question('ABS', True, None, None),
        ],
    }


class TestTheTwoAccuracies:
    """A single repetition's accuracy and the mean of four are different numbers."""

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), str(path)], capture_output=True, text=True, check=False,
        )

    def test_both_are_printed_and_labelled(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, _synthetic_report())
        assert r.returncode == 0, r.stderr
        # The derivation from the two accuracy fields, and the registered statistic.
        assert 'this repetition' in r.stdout
        assert 'mean of the' in r.stdout
        # 0.6 - 0.4 = 20.00pp, and the register's delta is 0.24 = 24.00pp. Both appear.
        assert '+20.00pp' in r.stdout
        assert '+24.00pp' in r.stdout

    def test_it_names_which_one_the_register_uses(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, _synthetic_report())
        assert 'registered statistic' in r.stdout

    def test_it_prints_the_repetition_span(self, tmp_path: Path) -> None:
        # The reason the two differ is that one is a single repetition of four, so the
        # span is the evidence for the distinction rather than decoration.
        r = self._run(tmp_path, _synthetic_report())
        assert 'min 0.600' in r.stdout
        assert 'max 0.680' in r.stdout


class TestThePerCapabilityTable:
    def test_every_capability_is_counted_from_the_questions(self, tmp_path: Path) -> None:
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(_synthetic_report()), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), str(path)], capture_output=True, text=True, check=False,
        )
        assert r.returncode == 0, r.stderr
        for line in ('MR: 1/3', 'IE: 1/2', 'TR: 1/1', 'ABS: 1/1'):
            assert line in r.stdout, r.stdout

    def test_the_baseline_column_is_optional_and_labelled(self, tmp_path: Path) -> None:
        """§13.26's per-capability counts are the register's reference, not the artifact's.

        They are constants this tool carries, so a run against a different dataset must
        be able to see that the comparison does not apply rather than reading a delta
        against numbers from another dataset.
        """
        path = tmp_path / 'report.json'
        report = _synthetic_report()
        report['memoryArmConfig']['dataset'] = 'some-other-dataset'
        path.write_text(json.dumps(report), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), str(path)], capture_output=True, text=True, check=False,
        )
        assert r.returncode == 0, r.stderr
        assert 'no §13.26 reference' in r.stdout


class TestTheFailureTaxonomyIsDelegated:
    """The readout must not re-implement the taxonomy it prints."""

    def test_the_census_comes_from_the_classifier(self, tmp_path: Path) -> None:
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(_synthetic_report()), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), str(path)], capture_output=True, text=True, check=False,
        )
        assert r.returncode == 0, r.stderr
        assert 'field: answer' in r.stdout
        # One decline, one numeric mismatch and one non-numeric wrong answer.
        assert 'abstention' in r.stdout
        assert 'numeric_mismatch' in r.stdout

    def test_a_report_without_a_roster_is_an_error(self, tmp_path: Path) -> None:
        path = tmp_path / 'report.json'
        path.write_text(json.dumps({'memoryArmConfig': {}}), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), str(path)], capture_output=True, text=True, check=False,
        )
        assert r.returncode == 2
        assert 'no per-question roster' in r.stderr


class TestAgainstAnArchivedRoster:
    """The one real artifact this repository commits, and its published census."""

    def test_run_38985220145_reports_the_published_taxonomy(self) -> None:
        # The fixture is the MR half of a real report, so the readout's roster path and
        # the classifier's census are exercised against data rather than a stub.
        roster = json.loads((FIXTURES / 'mr-roster-38985220145.json').read_text(encoding='utf-8'))
        report = {
            'memoryArmConfig': {'ask': 'enumerated', 'relevanceUnits': 'turn'},
            'baseline': {'name': 'reference-pipeline', 'metrics': {'accuracy': 0.444}},
            'feature': {'name': 'cortex-memory', 'metrics': {'accuracy': 0.654}},
            'ablation': {
                'delta': 0.2325,
                'mcnemarPValue': 1.8e-9, 'mcnemarSignificant': True,
                'discordant': {
                    'baselineCorrectFeatureIncorrect': 100,
                    'baselineIncorrectFeatureCorrect': 205,
                },
                'baselineAggregate': {'min': 0.438, 'max': 0.444, 'avg': 0.442, 'median': 0.443},
                'featureAggregate': {'min': 0.654, 'max': 0.706, 'avg': 0.6745, 'median': 0.669},
            },
            'questions': roster['questions'],
        }
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'report.json'
            path.write_text(json.dumps(report), encoding='utf-8')
            r = subprocess.run(
                [sys.executable, str(TOOL), str(path)], capture_output=True, text=True, check=False,
            )
        assert r.returncode == 0, r.stderr
        assert 'MR: 29/121' in r.stdout
        assert 'abstention: 35' in r.stdout
        assert 'numeric_mismatch: 52' in r.stdout


class TestTheCoverageTable:
    """§13.51 chose the next variable from this table, and built it inline.

    The measurement is `goldOverlap: {carried, total}` — the share of a question's gold
    turns that reached the window — and the table is what separated TR's declines (a
    coverage problem, 39.7% against 58.3%) from MR's (not one, 52.8% against 54.2%). It
    took twenty minutes to write and it would have saved a dispatch, which is exactly the
    argument for it living here rather than in a shell history.
    """

    @staticmethod
    def _report(rows: list[tuple[str, bool, int, int]]) -> dict:
        """(capability, correct, carried, total) -> a report with a roster."""
        questions = []
        for index, (capability, correct, carried, total) in enumerate(rows):
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': 'x' if correct else None,
                'rawOutput': 'x',
                'correct': correct,
                'goldOverlap': {'carried': carried, 'total': total},
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    @staticmethod
    def _run(tmp_path: Path, report: dict, *args: str) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), *args, str(path)], capture_output=True, text=True, check=False,
        )

    def test_it_bands_by_coverage_and_reports_both_rates(self, tmp_path: Path) -> None:
        report = self._report([
            ('MR', True, 10, 10),    # 100%, correct
            ('MR', True, 10, 10),    # 100%, correct
            ('MR', False, 0, 10),    # 0%, declined
            ('MR', False, 5, 10),    # 50%, declined
        ])
        r = self._run(tmp_path, report, '--coverage')
        assert r.returncode == 0, r.stderr
        assert '100%' in r.stdout
        assert '0%' in r.stdout
        # Two correct of two at full coverage; one declined of one at zero.
        assert '100.0%' in r.stdout

    def test_it_reports_the_median_coverage_per_capability_and_outcome(self, tmp_path: Path) -> None:
        # §13.51.2's finding, in the shape that made it visible: the comparison is between
        # outcomes WITHIN a capability, because the two capabilities' declines have
        # different causes.
        report = self._report([
            ('TR', True, 6, 10),     # correct at 60%
            ('TR', True, 6, 10),
            ('TR', False, 4, 10),    # declined at 40%
            ('TR', False, 4, 10),
        ])
        r = self._run(tmp_path, report, '--coverage')
        assert r.returncode == 0, r.stderr
        assert 'correct' in r.stdout and 'declined' in r.stdout
        assert '60.0%' in r.stdout
        assert '40.0%' in r.stdout

    def test_a_report_without_gold_overlap_says_so(self, tmp_path: Path) -> None:
        report = self._report([('MR', True, 10, 10)])
        del report['questions'][0]['goldOverlap']
        r = self._run(tmp_path, report, '--coverage')
        assert r.returncode == 2
        assert 'no goldOverlap' in r.stderr

    def test_zero_total_does_not_divide_by_zero(self, tmp_path: Path) -> None:
        # A question whose dataset names no gold turns has `total: 0`, and it must be
        # excluded rather than counted as 0% coverage.
        report = self._report([('MR', True, 0, 0), ('MR', True, 5, 10)])
        r = self._run(tmp_path, report, '--coverage')
        assert r.returncode == 0, r.stderr
        assert 'excluded' in r.stdout or 'n=  1' in r.stdout or 'n=1' in r.stdout


class TestTheDeclinesAndTheListTheyCarry:
    """§13.56's variable was chosen from this table, so the table is a tool.

    §13.55 added a sentence forbidding a decline after a non-empty Step 1 list, and run
    `39035438120` showed the model declining anyway: of the 21 MR declines it inherited,
    **12 carried a non-empty list**, and `7024f17c` computed the exact gold in Step 2 and
    appended the sentinel. The measurement that turned "declines" into "declines of two
    different kinds" is what selected the next variable, and it took an inline script --
    the fourth time this campaign has paid for one.

    ## The distinction the table has to get right

    A list containing only *assertions of absence* -- "No items in the evidence mention a
    camping trip." -- is an **empty** list. The model wrote a bullet, and the bullet says
    there is nothing. Counting bullets would classify an honest empty list as non-empty and
    send the campaign after a defect that is not there, which is the same failure mode in
    the other direction as missing the real one.
    """

    STEP_ONE = 'Step 1 \u2014 list every item in the evidence that matches the question.'
    STEP_TWO = 'Step 2 \u2014 compute the answer from that list.'

    def _report(self, rows: list[tuple[str, bool, str]]) -> dict:
        """(capability, correct, rawOutput) -> a report with a roster."""
        questions = []
        for index, (capability, correct, raw) in enumerate(rows):
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': None if not correct else 'x',
                'rawOutput': raw,
                'correct': correct,
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--declines', str(path)],
            capture_output=True, text=True, check=False,
        )

    def _declined_with_list(self) -> str:
        return '\n'.join([
            self.STEP_ONE, '',
            '- the user went to Kyoto in May',
            '- the user went to Osaka in June', '',
            self.STEP_TWO, '',
            'The list has 2 items, so the total is 2.',
            'INSUFFICIENT_EVIDENCE',
        ])

    def _declined_with_empty_list(self) -> str:
        return '\n'.join([
            self.STEP_ONE, '',
            '- No items in the evidence mention a camping trip.',
            '- None of the turns state a duration.', '',
            self.STEP_TWO, '',
            'The list is empty, so the answer is INSUFFICIENT_EVIDENCE.',
        ])

    def test_it_separates_a_list_with_items_from_a_list_that_asserts_absence(
        self, tmp_path: Path,
    ) -> None:
        report = self._report([
            ('MR', False, self._declined_with_list()),
            ('MR', False, self._declined_with_empty_list()),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'non-empty list' in r.stdout
        assert 'empty list' in r.stdout
        # One of each, so the counts must both be 1 -- and a table that lumped them would
        # print 2 against one of the two labels.
        assert '1' in r.stdout

    def test_an_absence_assertion_in_a_bullet_is_not_an_item(self, tmp_path: Path) -> None:
        # The whole reason the negation list exists. Two bullets, no items.
        report = self._report([('MR', False, self._declined_with_empty_list())])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'non-empty list' not in r.stdout or 'non-empty list            0' in r.stdout.replace('  ', ' ')

    def test_a_decline_with_no_step_one_section_is_its_own_state(self, tmp_path: Path) -> None:
        # Run `39035438120` had one: the bare sentinel, which the contract's older sentence
        # already forbids. It is not an empty list -- there is no list at all.
        report = self._report([('MR', False, 'INSUFFICIENT_EVIDENCE')])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'no Step 1' in r.stdout

    def test_it_says_whether_step_two_stated_a_number(self, tmp_path: Path) -> None:
        # §13.56's direct target: a list, a computed number, and a decline anyway.
        report = self._report([
            ('MR', False, self._declined_with_list()),
            ('MR', False, '\n'.join([
                self.STEP_ONE, '', '- a', '',
                self.STEP_TWO, '', 'The evidence does not state the amount.',
                'INSUFFICIENT_EVIDENCE',
            ])),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'number in Step 2' in r.stdout

    def test_a_capability_the_contract_does_not_reach_is_still_listed(self, tmp_path: Path) -> None:
        # TR and IE never receive the contract, so every one of their declines has no Step 1.
        # Printing them makes the reach visible from the table instead of from a document.
        report = self._report([
            ('MR', False, self._declined_with_list()),
            ('TR', False, 'INSUFFICIENT_EVIDENCE'),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'MR' in r.stdout and 'TR' in r.stdout

    def test_correct_answers_are_not_counted_as_declines(self, tmp_path: Path) -> None:
        report = self._report([
            ('MR', True, self._declined_with_list()),
            ('MR', False, 'INSUFFICIENT_EVIDENCE'),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'declines 1' in r.stdout.replace('  ', ' ') or 'declines: 1' in r.stdout

    @pytest.mark.parametrize(
        'heading',
        ['Step 1 \u2014 list', 'Step 1: list', 'Step 1 - list', 'step 1 \u2014 compute', ' Step 1 : list'],
    )
    def test_it_recognises_the_headings_the_model_writes(self, heading: str, tmp_path: Path) -> None:
        # The two shapes in the artifacts are the em dash (the contract's own) and the colon
        # (the model's paraphrase). Both have to split, or a list-containing decline reads as
        # a list-less one.
        raw = f'{heading}\n\n- an item\n\nStep 2 \u2014 compute\n\n3\nINSUFFICIENT_EVIDENCE'
        report = self._report([('MR', False, raw)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'non-empty list' in r.stdout

    @pytest.mark.parametrize('not_a_heading', ['Steps 1 of 2', 'Step 1.5', 'Stepping'])
    def test_it_does_not_split_on_a_near_miss(self, not_a_heading: str, tmp_path: Path) -> None:
        raw = f'{not_a_heading}\n\n- an item\n\nINSUFFICIENT_EVIDENCE'
        report = self._report([('MR', False, raw)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'no Step 1' in r.stdout


class TestTheUnionOfTheTwoSides:
    """The roadmap's target line is a derived number, so it is a tool.

    §110's reading of run `39035438120` produced the number that now sets the project's
    goal: **431/500 = 86.20%** of questions are answered correctly by *one of the two
    systems*, and 75 of the 77 the feature misses are in MR and TR. A target line computed
    by an inline script is a target no reader can check, which is §13.38 exactly.

    ## Why the derivation needs a self-check rather than a comment

    The roster carries the **feature** side's correctness only. The baseline side has to be
    reconstructed from the two discordant lists -- `baselineCorrectFeatureIncorrect` and
    `baselineIncorrectFeatureCorrect` -- and a reconstruction with the wrong sign on either
    list produces a plausible table with a wrong number in it (this happened: the first
    attempt read the baseline as 431/500 instead of 222/500). So the tool recomputes the
    baseline's total and **refuses to print** if it disagrees with `baselineMetrics.correct`.
    """

    @staticmethod
    def _report(feature_true: int, baseline_true: int, both_true: int) -> dict:
        """Three questions: only-feature, only-baseline, both -- all others neither.

        `feature_true` is how many questions the feature got right, `baseline_true` the same
        for the baseline, and `both_true` the overlap. The discordant lists are built from
        those, so the reconstruction has something to reconstruct.
        """
        total = 6
        feature_ids = [f'q{i}' for i in range(feature_true)]
        baseline_ids = [f'q{i}' for i in range(both_true)] + [
            f'q{i}' for i in range(feature_true, feature_true + baseline_true - both_true)
        ]
        feature_set = set(feature_ids)
        baseline_set = set(baseline_ids)
        questions = [
            {
                'questionId': f'q{i}',
                'capability': 'MR',
                'groundTruth': 'x',
                'answer': 'x' if f'q{i}' in feature_set else None,
                'rawOutput': 'x',
                'correct': f'q{i}' in feature_set,
            }
            for i in range(total)
        ]
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': baseline_true / total, 'correct': baseline_true}},
            'feature': {'metrics': {'accuracy': feature_true / total}},
            'ablation': {
                'delta': 0.1,
                'questions': None,
                'baselineMetrics': {'correct': baseline_true},
                'discordantQuestions': {
                    'baselineCorrectFeatureIncorrect': sorted(baseline_set - feature_set),
                    'baselineIncorrectFeatureCorrect': sorted(feature_set - baseline_set),
                },
            },
            'questions': questions,
        }

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--union', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_prints_the_union_and_the_gap(self, tmp_path: Path) -> None:
        # feature 4, baseline 3, overlap 2 -> union 5 of 6.
        r = self._run(tmp_path, self._report(feature_true=4, baseline_true=3, both_true=2))
        assert r.returncode == 0, r.stderr
        assert 'union' in r.stdout
        assert '5/6' in r.stdout.replace(' ', '')

    def test_it_reports_the_gap_from_the_feature_to_the_union(self, tmp_path: Path) -> None:
        # The number the roadmap ranks on: feature 4, union 5 -> a gap of 1, not 2.
        r = self._run(tmp_path, self._report(feature_true=4, baseline_true=3, both_true=2))
        assert r.returncode == 0, r.stderr
        assert 'gap' in r.stdout.lower()

    def test_a_reconstruction_that_disagrees_with_the_report_refuses_to_print(
        self, tmp_path: Path,
    ) -> None:
        # The defect this guard exists for. Flip one id between the two discordant lists and
        # the reconstruction still produces a table -- with the wrong number in it.
        report = self._report(feature_true=4, baseline_true=3, both_true=2)
        report['ablation']['baselineMetrics']['correct'] = 5
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'baseline' in r.stderr


class TestWhetherTheModelCountedWhatItListed:
    """The measurement that decides between "cannot count" and "was shown too little".

    Run `39035438120`'s MR has 27 `numeric_mismatch`, and 10 of them are off by exactly one.
    In 9 of the 27 the answer **is the length of the model's own Step 1 list** -- it counted
    its list faithfully and the list was short. That is a different defect from arithmetic,
    and the two need opposite repairs: one is a prompt, the other is retrieval.

    So the predicate is a tool. It reads `rawOutput` for the list and `answer` for the number,
    which is the one place the two fields are both needed: `failure_shape` grades the answer,
    `decline_state` reads the reasoning, and this asks whether the second produced the first.
    """

    STEP_ONE = 'Step 1 \u2014 list every item in the evidence that matches the question.'
    STEP_TWO = 'Step 2 \u2014 compute the answer from that list.'

    def _report(self, rows: list[tuple[str, bool, str, object, str]]) -> dict:
        """(capability, correct, rawOutput, answer, groundTruth) -> a report."""
        questions = []
        for index, (capability, correct, raw, answer, gold) in enumerate(rows):
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': gold,
                'answer': answer,
                'rawOutput': raw,
                'correct': correct,
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    def _raw(self, items: int, answer_line: str) -> str:
        lines = [self.STEP_ONE, '']
        lines += [f'- item {index}' for index in range(items)]
        lines += ['', self.STEP_TWO, '', answer_line]
        return '\n'.join(lines)

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--counted', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_marks_the_records_that_counted_their_own_list(self, tmp_path: Path) -> None:
        # Two items, answer 2, gold 3: it counted exactly what it listed, and the list is short.
        report = self._report([('MR', False, self._raw(2, '2'), '2', '3')])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'counted its list' in r.stdout
        # The summary has to say how many of how many, because the ratio is the finding.
        assert '1 of 1' in r.stdout

    def test_it_does_not_mark_an_answer_that_differs_from_the_list(self, tmp_path: Path) -> None:
        # Five items, answer 3: this one mis-counted, which is the other defect.
        report = self._report([('MR', False, self._raw(5, '3'), '3', '3')])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '0 of 1' in r.stdout

    def test_it_says_by_how_much_the_answer_missed(self, tmp_path: Path) -> None:
        # The distribution matters: ten records off by exactly one is a coverage signature,
        # while a spread of differences is an arithmetic one.
        report = self._report([
            ('MR', False, self._raw(2, '2'), '2', '3'),
            ('MR', False, self._raw(4, '70 hours'), '70 hours', '140 hours'),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        # `gold - answered`, so a short count reads positive: 3-2 = +1, 140-70 = +70. The
        # sign is worth pinning because the reading rule is "the list was short", and a
        # column that read -1 would say the model over-counted.
        assert '+1' in r.stdout
        assert '+70' in r.stdout
        assert 'off by exactly one' in r.stdout

    def test_only_the_capability_asked_for_is_read(self, tmp_path: Path) -> None:
        report = self._report([
            ('MR', False, self._raw(2, '2'), '2', '3'),
            ('TR', False, self._raw(2, '2'), '2', '3'),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '1 of 1' in r.stdout


class TestThePairedTransitionBetweenTwoRuns:
    """Two rosters, one question at a time, because a count cannot show a mechanism.

    §13.56.3 needed this and wrote it inline; §13.59.5 then needed it again. That is the
    fourth time this campaign has paid for the same script, and §13.38's rule is the reason
    it belongs here: a comparison that decides a reading has to be re-derivable.

    ## The instrument it measures

    The same comparison on questions whose **prompt did not move** is the cross-draw noise
    floor -- 6.1% of them change state between two runs (§13.56.4). Without that number the
    movement on the capability under treatment has nothing to be compared against, and a
    registered tolerance of "two questions" is unverifiable in both directions.
    """

    @staticmethod
    def _report(rows: list[tuple[str, bool, object]]) -> dict:
        questions = [
            {
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': '3',
                'answer': answer,
                'rawOutput': answer if isinstance(answer, str) else None,
                'correct': correct,
            }
            for index, (capability, correct, answer) in enumerate(rows)
        ]
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, before: dict, after: dict) -> 'subprocess.CompletedProcess[str]':
        first = tmp_path / 'before.json'
        second = tmp_path / 'after.json'
        first.write_text(json.dumps(before), encoding='utf-8')
        second.write_text(json.dumps(after), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--paired', str(second), str(first)],
            capture_output=True, text=True, check=False,
        )

    def test_it_reports_a_decline_that_became_correct(self, tmp_path: Path) -> None:
        before = self._report([('MR', False, None)])
        after = self._report([('MR', True, '3')])
        r = self._run(tmp_path, before, after)
        assert r.returncode == 0, r.stderr
        assert 'abstention' in r.stdout
        assert 'correct' in r.stdout
        assert '1' in r.stdout

    def test_it_separates_a_decline_that_became_a_wrong_answer(self, tmp_path: Path) -> None:
        # §13.56.3's finding, in one row: the contract moved two declines into wrong answers
        # and three into correct ones, and only the transition table can say that.
        before = self._report([('MR', False, None), ('MR', False, None)])
        after = self._report([('MR', False, '2'), ('MR', True, '3')])
        r = self._run(tmp_path, before, after)
        assert r.returncode == 0, r.stderr
        assert 'numeric_mismatch' in r.stdout

    def test_it_counts_the_state_changes_so_the_noise_floor_is_computable(
        self, tmp_path: Path,
    ) -> None:
        # The number §13.56.4 uses as the instrument: how many questions changed state at all,
        # per capability, over the questions that had a state to change.
        before = self._report([('TR', True, '3'), ('TR', True, '3')])
        after = self._report([('TR', True, '3'), ('TR', False, None)])
        r = self._run(tmp_path, before, after)
        assert r.returncode == 0, r.stderr
        assert 'changed state' in r.stdout
        assert '1 of 2' in r.stdout

    def test_a_question_that_is_missing_from_one_side_is_not_a_transition(
        self, tmp_path: Path,
    ) -> None:
        # Two rosters of the same dataset must name the same questions. A missing id is a
        # defect in one of the reports, and counting it as a change would inflate the noise
        # floor in the direction that hides a real effect.
        before = self._report([('MR', True, '3'), ('MR', True, '3')])
        after = self._report([('MR', True, '3')])
        r = self._run(tmp_path, before, after)
        assert r.returncode == 2
        assert 'missing' in r.stderr.lower()


class TestTheArmDeltaBehindAPairedReading:
    """A paired ledger across two arms is not a measurement of any one mechanism.

    The campaign has now paid for this four times. `45636994046` compared a dispatch at
    `resolution: raw` against an archived arm at `layered` and charged the difference to a
    prompt. `47740312256` was read as "cortex trails the reference pipeline on `MR`" while the
    product ships `layered`, which reads five to six `MR` questions higher on the same 121. And
    `verbatim-clock` was first read as -4.96 points, then as +0.83 once the two sides were the
    same render -- -5.79 of the original figure was the rendering both sides did not share.

    `--config` already refuses a *dispatch* whose declared fields do not name every difference
    from the control. Nothing refused a *reading*: `--paired` checked the roster and then
    attributed every flip to whatever the caller had in mind.

    So the ledger carries its own arm, both halves, and a difference is either declared or fatal.
    """

    @staticmethod
    def _report(rows: list[tuple[str, bool, str]], config: dict) -> dict:
        questions = [
            {
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': answer,
                'answer': answer if correct else 'x',
                'rawOutput': answer if correct else 'x',
                'correct': correct,
            }
            for index, (capability, correct, answer) in enumerate(rows)
        ]
        return {
            'memoryArmConfig': config,
            'baseline': {'metrics': {'accuracy': 0.5}},
            'feature': {'metrics': {'accuracy': 0.5}},
            'ablation': {'delta': 0.0},
            'questions': questions,
        }

    def _run(
        self, tmp_path: Path, before: dict, after: dict, *extra: str,
    ) -> 'subprocess.CompletedProcess[str]':
        first = tmp_path / 'before.json'
        second = tmp_path / 'after.json'
        first.write_text(json.dumps(before), encoding='utf-8')
        second.write_text(json.dumps(after), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--paired', str(first), str(second), *extra],
            capture_output=True, text=True, check=False,
        )

    def test_one_arm_on_both_sides_pairs_without_a_delta(self, tmp_path: Path) -> None:
        # The ordinary case: one arm, two draws. Nothing about a configuration is printed,
        # because there is no difference to print and a header saying "identical" would be
        # noise standing where a reader looks for a finding.
        config = {'ask': 'verbatim-acts', 'resolution': 'layered'}
        before = self._report([('MR', True, '3')], config)
        after = self._report([('MR', True, '3')], config)
        r = self._run(tmp_path, before, after)
        assert r.returncode == 0, r.stderr
        assert 'different arms' not in r.stdout
        assert 'arm delta' not in r.stdout

    def test_two_arms_refuse_the_pair_and_name_the_field(self, tmp_path: Path) -> None:
        # `raw` against `layered` is the exact pair that produced the -4.96 that was later
        # re-read as +0.83. The refusal has to name the field and both values, because
        # "the arms differ" without the field is a sentence a caller cannot act on.
        before = self._report([('MR', True, '3')], {'ask': 'verbatim-acts', 'resolution': 'raw'})
        after = self._report([('MR', True, '3')], {'ask': 'verbatim-acts', 'resolution': 'layered'})
        r = self._run(tmp_path, before, after)
        assert r.returncode == 2
        assert 'different arms' in r.stderr
        assert 'resolution' in r.stderr
        assert 'raw' in r.stderr and 'layered' in r.stderr

    def test_a_declared_delta_is_printed_under_its_own_heading(self, tmp_path: Path) -> None:
        # A cross-arm pairing is sometimes the thing being measured. Declaring it keeps the
        # arithmetic available and puts the two values in the output, so the number cannot be
        # quoted later without the configuration that produced it.
        before = self._report([('MR', True, '3')], {'ask': 'verbatim-acts', 'resolution': 'raw'})
        after = self._report([('MR', False, '3')], {'ask': 'verbatim-acts', 'resolution': 'layered'})
        r = self._run(tmp_path, before, after, '--allow-config-delta')
        assert r.returncode == 0, r.stderr
        assert 'arm delta' in r.stdout
        assert 'resolution' in r.stdout
        # The ledger still prints, so the declared pair is still readable.
        assert 'changed state' in r.stdout

    def test_a_side_with_no_config_block_is_not_an_agreement(self, tmp_path: Path) -> None:
        # Two artifacts that carry no configuration agree about every field they have. The
        # refusal is the same one `--config` makes, for the same reason.
        before = {'questions': [{'questionId': 'q0', 'capability': 'MR', 'correct': True}]}
        after = self._report([('MR', True, '3')], {'ask': 'verbatim-acts'})
        r = self._run(tmp_path, before, after)
        assert r.returncode != 0
        assert 'memoryArmConfig' in r.stderr


class TestThePoolPartition:
    """Where the gold went, in three numbers, per capability.

    §13.62 registered that the loss is in the order rather than the ranking's reach. That
    claim is readable only as the difference between two sums, and it decides the next
    variable -- so it is a mode of this tool rather than an inline subtraction, for the
    reason §13.38 gives and which this campaign has now paid for five times.
    """

    @staticmethod
    def _report(rows: list[tuple[str, int, int, int | None]]) -> dict:
        """(capability, total, carried, pool) -> a report whose records carry coverage."""
        questions = []
        for index, (capability, total, carried, pool) in enumerate(rows):
            overlap: dict[str, int] = {'carried': carried, 'total': total}
            if pool is not None:
                overlap['pool'] = pool
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': None,
                'rawOutput': None,
                'correct': False,
                'goldOverlap': overlap,
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--pool', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_splits_the_gold_set_into_three_sums(self, tmp_path: Path) -> None:
        # total 10, pool 7, carried 4 -> never surfaced 3, cut by the budget 3, delivered 4.
        report = self._report([('MR', 10, 4, 7)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'never surfaced' in r.stdout
        assert 'cut by the budget' in r.stdout
        assert 'delivered' in r.stdout

    def test_it_reports_the_two_lost_sums_separately_per_capability(self, tmp_path: Path) -> None:
        # The comparison prediction 3 makes, stated as the tool states it: two sums, one row.
        report = self._report([
            ('MR', 24, 13, 22),   # never surfaced 2, cut 9
            ('TR', 10, 4, 6),     # never surfaced 4, cut 2
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'MR' in r.stdout and 'TR' in r.stdout

    def test_a_record_without_a_pool_is_counted_as_unmeasured(self, tmp_path: Path) -> None:
        # An artifact produced before the pool existed, or by a run with no ranking, has no
        # `pool` and must not be summed as zero -- that would report a ranking that surfaced
        # nothing where no ranking ran.
        report = self._report([('MR', 10, 4, None), ('MR', 10, 5, 6)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'without a pool' in r.stdout

    def test_an_artifact_with_no_pool_at_all_refuses(self, tmp_path: Path) -> None:
        report = self._report([('MR', 10, 4, None)])
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'pool' in r.stderr

    def test_an_impossible_partition_is_reported_not_hidden(self, tmp_path: Path) -> None:
        # `pool > total` cannot happen -- the ranking cannot surface more gold than the dataset
        # names -- so a record showing it is a caller defect, and the table says so rather than
        # clamping. This fixture used to be `carried > pool`, which §13.72 showed is a legitimate
        # state once the window is wider than the pool; that case now has its own class and its
        # own column, and keeping it here would have preserved a belief the run falsified.
        report = self._report([('MR', 10, 8, 12)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'pool > total' in r.stdout


class TestTheTurnLengthDistribution:
    """What the character budget is spent on, which §13.67 found was a long tail.

    The roster holds a median of 26 turns in a 24,000-character room while the delivered
    turns have a **median of 272 characters**. Twenty-six median turns are 7,072 characters,
    so the room is not being spent on turns of typical size -- it is being spent on a tail,
    and capping a turn's contribution would fit two to four times as many.

    A claim about a distribution is worth a table, and this one decides the next variable.
    """

    @staticmethod
    def _report(lengths: list[int]) -> dict:
        questions = [{
            'questionId': 'q1',
            'capability': 'MR',
            'groundTruth': 'x',
            'answer': None,
            'rawOutput': None,
            'correct': False,
            'turns': [{'index': i, 'text': 'x' * length} for i, length in enumerate(lengths)],
        }]
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--turns', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_reports_the_median_and_the_tail(self, tmp_path: Path) -> None:
        report = self._report([100, 100, 100, 10000])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'median' in r.stdout
        assert '4' in r.stdout  # turn count

    def test_it_says_how_many_more_turns_a_cap_would_fit(self, tmp_path: Path) -> None:
        # The number the decision needs: one row per candidate cap.
        report = self._report([100, 400, 4000])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'cap' in r.stdout
        assert '400' in r.stdout

    def test_a_roster_without_turns_refuses(self, tmp_path: Path) -> None:
        report = self._report([])
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'turn' in r.stderr


class TestHowMuchTheWindowActuallyHeld:
    """The instrument §13.68's variable is read with, beside coverage.

    A cap can raise coverage for a reason the coverage number cannot name: the room holds more
    turns, so the gold turn that used to be cut now arrives. Or it can raise nothing, because
    the roster already fitted and the cap only shortened turns that were not the constraint.

    Those two are distinguished by one table -- turns carried, prompt characters, and the share
    of the budget spent -- and this run is the first where the arm's own artifact can produce
    it. `promptChars` was recorded from §13.11 onward for a different question (how much of the
    budget a prompt used); the count beside it is what turns it into a window measurement.
    """

    @staticmethod
    def _report(rows: list[tuple[str, int, int]]) -> dict:
        """(capability, carriedTurns, promptChars) -> a report with one question per row."""
        questions = [
            {
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': None,
                'rawOutput': None,
                'correct': False,
                'turns': [{'index': i, 'text': 'x' * 100} for i in range(carried)],
                'promptChars': chars,
            }
            for index, (capability, carried, chars) in enumerate(rows)
        ]
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--window', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_reports_turns_carried_beside_the_characters_they_spent(self, tmp_path: Path) -> None:
        report = self._report([('MR', 26, 21_000), ('MR', 30, 23_000)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'turns' in r.stdout
        # The median of 26 and 30, and the median of the two character counts -- a table that
        # reported means would be answering a different question about a skewed distribution.
        assert '28' in r.stdout

    def test_it_reports_the_share_of_the_budget_the_prompt_used(self, tmp_path: Path) -> None:
        # The number that says whether the room was the constraint: 21,000 of 24,000 is 87.5%.
        #
        # The budget is NAMED here rather than left to the default. This case is about the
        # division, and a fixture that borrowed the product's default was silently rewriting its
        # own expectation every time that default moved -- §13.213 trebled it and this assertion
        # would have started reading 43.75% while still passing its name.
        report = self._report([('MR', 26, 21_000)])
        report['memoryArmConfig']['maxPromptChars'] = 24_000
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '87.5%' in r.stdout

    def test_a_record_without_prompt_chars_is_counted_as_unmeasured(self, tmp_path: Path) -> None:
        # An artifact produced before the field existed, or by a route that does not assemble a
        # prompt, must not be summed as zero: a 0% fill would read as an empty prompt.
        report = self._report([('MR', 26, 21_000)])
        del report['questions'][0]['promptChars']
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'promptChars' in r.stderr

    def test_the_budget_is_read_from_the_artifact_not_from_a_constant(
        self, tmp_path: Path
    ) -> None:
        """§13.81 raised the budget to 48,000 and this table kept dividing by 24,000.

        The fill share is the mechanism reading of the whole experiment -- `--coverage` says
        whether more gold arrived, this says whether the room grew -- and a hardcoded divisor
        would have printed **200% of budget** on the first run that spent it, which reads as an
        allocator overflowing rather than as a reader that did not read the configuration. The
        table must take the divisor from the run it is describing.
        """
        report = self._report([('MR', 120, 48_000)])
        report['memoryArmConfig']['maxPromptChars'] = 48_000
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '100.0%' in r.stdout
        assert '200.0%' not in r.stdout
        assert '48,000' in r.stdout

    def test_an_artifact_that_never_named_the_budget_reads_the_default(
        self, tmp_path: Path
    ) -> None:
        """Absent means the product's default, which is 48,000 since §13.213 and 24,000 before it.

        Absent is not "unknown": `DEFAULT_MAX_PROMPT_CHARS` is a value, the arm omits the field
        only when it was not set, so a run that names no budget assembled at whatever the constant
        said on the day it ran. The table says which divisor it used -- here the word `default` --
        because the same artifact read under a different constant is a different percentage, which
        is exactly what §13.213 changed for a library caller.
        """
        report = self._report([('MR', 30, 48_000)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '100.0%' in r.stdout
        assert '48,000' in r.stdout
        assert 'default' in r.stdout

    def test_a_prompt_that_spent_more_than_the_budget_names_the_disagreement(
        self, tmp_path: Path
    ) -> None:
        """The detector for this tool's own defect class, stated as a measurement.

        `promptChars` is the evidence the prompt **carried**, after the budget cut, so it
        cannot exceed the budget the run assembled under. A fill above 100% therefore means the
        divisor is not the run's budget -- the reader's assumption disagreed with the artifact
        -- or the producer reported the offer instead of the delivery. Both are defects, and
        the second is the §13.11 collapse; the table names the state rather than printing a
        percentage over 100 as if it were a measurement.
        """
        # Named, not defaulted: the case needs a prompt ABOVE its divisor, and with the product
        # default at 48,000 a 36,000-character fixture would sit comfortably inside it. Naming the
        # budget is what keeps this a test of the detector rather than a test of the default.
        report = self._report([('MR', 30, 36_000)])
        report['memoryArmConfig']['maxPromptChars'] = 24_000
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '150.0%' in r.stdout
        assert 'over budget' in r.stdout.lower()

    def test_a_zero_budget_is_refused_rather_than_dividing_by_zero(
        self, tmp_path: Path
    ) -> None:
        """The arm rejects 0 at dispatch (§13.80 lost a run to a stale value), so a 0 here is a
        corrupt artifact. Reporting an infinite fill would describe a prompt that carried
        evidence in a zero-character room, which is not a state any run can reach."""
        report = self._report([('MR', 30, 24_000)])
        report['memoryArmConfig']['maxPromptChars'] = 0
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'maxPromptChars' in r.stderr


class TestTheRoleComposition:
    """Which role the evidence room is made of, measured in characters.

    §13.82 is why this table exists: on the 48,000-character run the multi-session route spent
    **51.9% of its rendered characters on assistant turns**, and the reference pipeline reaches
    85.95% on that capability at half the budget by restricting retrieval to user turns. §13.83
    registers that filter, and its first prediction is a mechanism claim -- the user share rises
    above 95% -- which nothing in the artifact states directly. This reads it.

    Two properties are the reason it is a tool rather than a one-off script:

    - **the cap comes from the artifact.** `promptChars` is post-cap and the turn texts are not,
      so a share computed from raw text would describe a prompt nobody sent. The divisor and the
      cap are both read from `memoryArmConfig` for §13.81.5's reason.
    - **an unreadable role is its own column.** Folding it into either role would let a
      classifier bug read as a composition measurement -- the same defect as a filter that drops
      the turn it cannot classify.
    """

    @staticmethod
    def _report(rows: list[tuple[str, str, int]], **config: object) -> dict:
        """(capability, role, characters) -> a report whose turns carry role prefixes."""
        questions = []
        for index, (capability, role, chars) in enumerate(rows):
            # Padded to an exact total, prefix included: the assertion is about a share of
            # characters, and a prefix that silently adds 31 to one side would make every
            # expected percentage wrong by a few points while still looking plausible.
            prefix = f'[2023/02/15 (Wed) 03:14] {role}: '
            text = prefix + 'x' * max(0, chars - len(prefix))
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': 'x',
                'correct': False,
                'turns': [{'index': 0, 'text': text}],
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated', **config},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--roles', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_splits_the_room_by_role(self, tmp_path: Path) -> None:
        report = self._report([('MR', 'user', 300), ('MR', 'assistant', 100)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '75.0%' in r.stdout
        assert '25.0%' in r.stdout

    def test_it_applies_the_cap_the_run_was_configured_with(self, tmp_path: Path) -> None:
        # A 1,000-character assistant turn under a 400-character cap contributes 400, not 1,000:
        # the share is a property of the prompt, and the prompt was capped.
        report = self._report(
            [('MR', 'user', 400), ('MR', 'assistant', 1_000)],
            maxTurnChars=400,
            maxTurnCharsRoutes=['multi-session', 'temporal'],
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '50.0%' in r.stdout

    def test_a_cap_that_does_not_reach_the_route_is_not_applied(self, tmp_path: Path) -> None:
        # The reach is part of the configuration, so a reader that applied the cap everywhere
        # would recompute a prompt for a route the run never capped.
        report = self._report(
            [('MR', 'user', 400), ('MR', 'assistant', 1_000)],
            maxTurnChars=400,
            maxTurnCharsRoutes=['temporal'],
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '28.6%' in r.stdout

    def test_an_unreadable_role_is_its_own_column(self, tmp_path: Path) -> None:
        # `tool:` is not a role this reader knows. Summing it into assistant would report a
        # composition the artifact does not support.
        report = self._report([('MR', 'user', 100), ('MR', 'tool', 100)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'unreadable' in r.stdout.lower()
        assert '50.0%' in r.stdout

    def test_a_report_with_no_turns_refuses(self, tmp_path: Path) -> None:
        report = self._report([])
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'turns' in r.stderr


class TestTheCoverageTableUnderARoleFilter:
    """The band table reads `total`, so it inherits whatever denominator the record carries.

    §13.84's run had gold in an excluded role counted in `total`, and its MR bands read 63.9% at
    0-50% "coverage" while every question sat below 75%. A reader needs to know which denominator
    the bands were computed against before comparing them to another run's.
    """

    @staticmethod
    def _report(total_all: int | None) -> dict:
        overlap = {'carried': 1, 'total': 2}
        if total_all is not None:
            overlap['totalAll'] = total_all
        return {
            'memoryArmConfig': {'ask': 'enumerated', 'evidenceRoles': ['user']},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2},
            'questions': [
                {
                    'questionId': 'q1',
                    'capability': 'MR',
                    'groundTruth': 'x',
                    'answer': 'x',
                    'correct': True,
                    'goldOverlap': overlap,
                }
            ],
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--coverage', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_names_a_policy_denominator(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, self._report(4))
        assert r.returncode == 0, r.stderr
        assert 'denominator' in r.stdout
        assert 'totalAll' in r.stdout

    def test_it_says_nothing_when_the_denominator_is_the_dataset(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, self._report(None))
        assert r.returncode == 0, r.stderr
        assert 'denominator' not in r.stdout


class TestThePerCapabilitySpread:
    """The one table that can say whether a capability moved, and by how much of its own noise.

    §13.87's replication changed nothing and moved MR from 90 to 83. The artifact had the spread all
    along -- `featureAggregate` over four repetitions -- but every per-capability count was one
    pass's. `--caps` reads the field §13.88 added, and refuses on an artifact that cannot answer
    rather than printing a single pass and calling it a capability's number.
    """

    @staticmethod
    def _report(spreads: dict | None, totals: dict | None) -> dict:
        ablation = {'delta': 0.2, 'mcnemarPValue': 1e-9}
        if spreads is not None:
            ablation['featureByCapability'] = spreads
        if totals is not None:
            ablation['questionsByCapability'] = totals
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': ablation,
            'questions': [
                {
                    'questionId': 'q1',
                    'capability': 'MR',
                    'groundTruth': 'x',
                    'answer': 'x',
                    'correct': True,
                }
            ],
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--caps', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_prints_min_mechanics_mean_and_max_beside_the_denominator(self, tmp_path: Path) -> None:
        report = self._report(
            {'MR': {'min': 83, 'avg': 90.5, 'max': 95}, 'TR': {'min': 95, 'avg': 97, 'max': 98}},
            {'MR': 121, 'TR': 127},
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '90.5' in r.stdout
        assert '74.8%' in r.stdout  # 90.5 / 121
        assert 'TOTAL' in r.stdout
        assert 'MEAN' in r.stdout

    def test_it_refuses_when_the_artifact_cannot_answer(self, tmp_path: Path) -> None:
        # A single-repetition run omits the field by design; printing the roster's count as if it
        # were the capability's number is the defect that produced two false findings.
        r = self._run(tmp_path, self._report(None, None))
        assert r.returncode == 2
        assert 'one repetition' in r.stderr

    def test_a_half_written_field_refuses_rather_than_guessing(self, tmp_path: Path) -> None:
        # Spreads without denominators cannot be turned into a rate, and a zero denominator would
        # divide by zero. Both are artifacts that cannot answer.
        r = self._run(tmp_path, self._report({'MR': {'min': 1, 'avg': 1, 'max': 1}}, None))
        assert r.returncode == 2


class TestWhatTheCorrectAnswersEndWith:
    """The check that separates a ledger from a transcript, on golds that are numbers.

    §13.92's sweep produced 44-line transcripts as answers and the judge accepted 42 of MR's 60
    correct ones. Auditing only quantity questions -- where `2` against `3` cannot be a paraphrase --
    the same run ends **4 of its 22** correct answers on a different number than the gold, against
    **1 of 31** in the adopted configuration. The check exists because the accuracy column cannot
    show the difference between an answer and a transcript that contains one.
    """

    @staticmethod
    def _report(rows: list[tuple[str, str, str, bool, str]]) -> dict:
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2},
            'questions': [
                {
                    'questionId': qid,
                    'capability': cap,
                    'groundTruth': gold,
                    'answer': 'x',
                    'correct': correct,
                    'rawOutput': raw,
                }
                for qid, cap, gold, correct, raw in rows
            ],
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--final', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_counts_and_names_the_disagreements(self, tmp_path: Path) -> None:
        report = self._report(
            [
                ('good', 'MR', '3', True, 'Step 1\n- a\n- b\n- c\nStep 2 — 3'),
                ('bad', 'MR', '3', True, 'Session 1: none\nSession 2: boots\n\n2'),
            ]
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert re.search(r'MR\s+2\s+1\s+1', r.stdout)
        assert 'bad' in r.stdout

    def test_a_prose_closing_line_that_states_the_number_agrees(self, tmp_path: Path) -> None:
        # `The total is 5 days.` states 5. A rule that demanded a *leading* number reported all eight
        # of TR's answers as disagreements on the first draft of this table.
        report = self._report([('prose', 'TR', '5', True, 'Step 1\n- a\nThe total is 5 days.')])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert re.search(r'TR\s+1\s+1\s+0', r.stdout)

    def test_a_prose_gold_is_not_audited(self, tmp_path: Path) -> None:
        # `a yellow dress` against `Yellow dress and a pair of earrings` is a paraphrase, and string
        # comparison cannot decide it. Including those rows produced 124 "disagreements" on the first
        # draft, most of them paraphrases and 29 of them abstentions.
        report = self._report([('prose-gold', 'IE', 'a yellow dress', True, 'Step 1\n- x\nYellow dress')])
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'no correct record' in r.stderr


class TestWhereTheGoldNumbersAre:
    """Retrieval or reader: the one split that decides which axis can fix a wrong answer.

    For each wrong MR answer whose gold states a number, the table asks whether those digits appear
    anywhere in the turns the prompt carried. Absent is exact -- a digit string that appears nowhere
    was not read -- and present is an upper bound, because a substring test cannot tell a payment from
    a date. The first reading of run `39367801501` put 24 of 31 present and 7 absent.
    """

    @staticmethod
    def _report(turns: str, gold: str, stated: str, correct: bool = False) -> dict:
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2},
            'questions': [
                {
                    'questionId': 'q1',
                    'capability': 'MR',
                    'groundTruth': gold,
                    'answer': stated,
                    'correct': correct,
                    'rawOutput': 'Step 1\n- x\nStep 2 — 1',
                    'turns': [{'index': 0, 'text': turns}],
                }
            ],
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--numbers', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_finds_a_number_that_reached_the_window(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, self._report('I paid $720 for the course.', '$720', '700'))
        assert r.returncode == 0, r.stderr
        assert 'in the window 1   absent 0' in r.stdout

    def test_it_reports_a_number_that_did_not(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, self._report('I paid $720 for the course.', '$495', '375'))
        assert r.returncode == 0, r.stderr
        assert 'in the window 0   absent 1' in r.stdout
        assert '495' in r.stdout

    def test_a_decimal_keeps_its_leading_zero(self, tmp_path: Path) -> None:
        # Normalising the whole string with `lstrip('0')` turns `0.5` into `.5`, which then fails to
        # match the `0.5` the evidence states and reports a delivered number as absent. That is the
        # defect the first reading of run 39367801501 hit on two records.
        r = self._run(tmp_path, self._report('I jogged 0.5 hours.', '0.5 hours', '30 minutes'))
        assert r.returncode == 0, r.stderr
        assert 'in the window 1   absent 0' in r.stdout

    def test_a_thousands_separator_is_not_a_different_number(self, tmp_path: Path) -> None:
        # The dataset writes `1,998` in the gold and `1998` in the turn, or the reverse. Treating the
        # comma as part of the number would report a delivery that happened as a retrieval failure.
        r = self._run(tmp_path, self._report('The bill was 1998 dollars.', '1,998', '2000'))
        assert r.returncode == 0, r.stderr
        assert 'in the window 1   absent 0' in r.stdout

    def test_a_correct_answer_is_not_in_the_table(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, self._report('I paid $720.', '$720', '$720', correct=True))
        assert r.returncode == 2
        assert 'no wrong MR record' in r.stderr


class TestTheCountingQuestions:
    """The subset where a list's length can be compared with the gold *number*.

    §13.92's premise had to be corrected once for not making this distinction: of sixteen wrong
    numeric MR answers twelve had a shorter list, but six of those twelve were questions whose gold is
    23, 50, 100 or 856 — amounts and durations, where a two-item list is not an under-enumeration.
    Restricted to counts from 2 to 10 the same artifact gives six of ten. A table that does not
    restrict itself keeps producing the first number, and the first number is wrong.
    """

    @staticmethod
    def _report(ask: str, rows: list[tuple[str, str, str, bool, str]]) -> dict:
        questions = [
            {
                'questionId': qid,
                'capability': 'MR',
                'groundTruth': gold,
                'answer': stated,
                'correct': correct,
                'rawOutput': raw,
            }
            for qid, gold, stated, correct, raw in rows
        ]
        return {
            'memoryArmConfig': {'ask': ask},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--counting', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_keeps_counts_and_drops_amounts(self, tmp_path: Path) -> None:
        report = self._report(
            'enumerated',
            [
                ('count-under', '3', '1', False, 'Step 1\n- one item\n- same item again\nStep 2 — 1'),
                ('count-right', '2', '2', True, 'Step 1\n- a\n- b\nStep 2 — 2'),
                # A gold of 856 is a balance. Two bullets is not an under-enumeration, and counting
                # it as one is what made the earlier premise wrong.
                ('amount', '856', '900', False, 'Step 1\n- a\n- b\nStep 2 — 900'),
            ],
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'correct     1' in r.stdout
        assert 'wrong       1' in r.stdout
        assert 'list shorter   1' in r.stdout
        assert 'under-lists' in r.stdout
        # The amount question is dropped rather than counted as an under-enumeration, and the table
        # names the ids a registration can refer to.
        assert 'amount' not in r.stdout
        assert 'count-under' in r.stdout

    def test_it_reads_the_session_shape_of_a_sweep_response(self, tmp_path: Path) -> None:
        # One reader for both asks, because §13.92's second prediction compares them on this axis.
        raw = 'Step 1\nSession 1: a kit\nSession 2: none\nSession 3: another kit\nStep 2 — 2'
        report = self._report('sweep', [('sweep-1', '3', '2', False, raw)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert "shape read: session lines (ask='sweep')" in r.stdout
        # Two item-bearing lines against a gold of 3 -- under-listed, and the `none` line is not an
        # item.
        assert 'list shorter   1' in r.stdout

    def test_it_flags_arithmetic_when_the_list_is_the_right_length(self, tmp_path: Path) -> None:
        report = self._report(
            'enumerated',
            [('arith', '3', '2', False, 'Step 1\n- a\n- b\n- c\nStep 2 — 2')],
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'counts right' in r.stdout

    def test_it_refuses_when_no_question_carries_a_count(self, tmp_path: Path) -> None:
        report = self._report('enumerated', [('amount', '856', '900', False, '- a\n- b')])
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'count' in r.stderr


class TestTheSweepCensus:
    """What a `sweep` response's session lines hold, which is the mechanism §13.92 registers.

    The reading that put this ask on the table: `--lists` on run `39367801501` gives a median Step 1
    list of **2.0 items** for right and wrong answers alike, over windows carrying ~174 turns in
    about thirty sessions. A sweep response writes a line per session instead of a list of whatever
    it noticed, so the mechanism is visible as a count -- and before the treatment that count is
    zero, which is why this mode refuses to read an artifact that did not run it.
    """

    @staticmethod
    def _report(
        ask: str,
        responses: list[str],
        golds: list[str] | None = None,
        answers: list[str] | None = None,
    ) -> dict:
        golds = golds or ['3'] * len(responses)
        answers = answers or ['3'] * len(responses)
        questions = [
            {
                'questionId': f'q{index}',
                'capability': 'MR',
                'groundTruth': gold,
                'answer': answer,
                'correct': False,
                'rawOutput': raw,
            }
            for index, (raw, gold, answer) in enumerate(zip(responses, golds, answers))
        ]
        return {
            'memoryArmConfig': {'ask': ask},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--sweep', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_counts_the_session_lines_and_the_items_they_name(self, tmp_path: Path) -> None:
        raw = (
            'Step 1 — one line per session.\n'
            'Session 1: a Spitfire kit, stated 2023/02/15\n'
            'Session 2: none\n'
            'Session 3: a Mustang kit, stated 2023/02/16\n'
            'Step 2 — 2'
        )
        r = self._run(tmp_path, self._report('sweep', [raw]))
        assert r.returncode == 0, r.stderr
        # Three session lines, two of which name something: the `none` line is a session the reader
        # looked at, so it counts as a line and not as an item.
        assert 'median session lines 3.0' in r.stdout
        assert 'median item lines 2.0' in r.stdout
        assert 'records with none: 0' in r.stdout

    def test_a_response_that_ignored_the_shape_is_counted_not_smoothed(self, tmp_path: Path) -> None:
        # The ask can reach the prompt and the response can ignore it. Folding those records into
        # the median would report a scan that did not happen.
        report = self._report('sweep', ['Step 1 — I found two kits.\nStep 2 — 2'])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'records with none: 1' in r.stdout
        assert 'ignored its shape' in r.stdout

    def test_it_flags_a_count_that_matches_its_own_lines(self, tmp_path: Path) -> None:
        raw = 'Session 1: a kit\nSession 2: another kit\nStep 2 — 2'
        r = self._run(tmp_path, self._report('sweep', [raw], answers=['2']))
        assert r.returncode == 0, r.stderr
        assert 'counts its item lines' in r.stdout

    def test_it_refuses_an_artifact_that_did_not_run_the_ask(self, tmp_path: Path) -> None:
        # Reading `enumerated` responses with this table would report a median of zero session lines
        # and look like the treatment failed to reach the prompt, which is a different defect.
        r = self._run(tmp_path, self._report('enumerated', ['Step 1 — two kits\nStep 2 — 2']))
        assert r.returncode == 2
        assert "'enumerated'" in r.stderr
        assert '--lists' in r.stderr


class TestThePoolTableUnderARoleFilter:
    """`--pool` is exhaustive only when every turn could reach the prompt.

    §13.82's run is the first with a role filter, and its pool table read as a budget disaster:
    MR's "cut by the budget" rose from 301 to 1,710 gold turns while the budget spent the same
    48,000 characters. None of that increase was the budget -- it was gold in the excluded role,
    which `pool - carried` cannot tell apart from gold the room refused.
    """

    @staticmethod
    def _report(roles: list[str] | None) -> dict:
        question = {
            'questionId': 'q1',
            'capability': 'MR',
            'groundTruth': 'x',
            'answer': None,
            'rawOutput': None,
            'correct': False,
            'goldOverlap': {'carried': 3, 'total': 10, 'pool': 8, 'goldRanks': [0, 1, 2, -1, -1]},
        }
        return {
            'memoryArmConfig': {'ask': 'enumerated', **({} if roles is None else {'evidenceRoles': roles})},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2},
            'questions': [question],
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--pool', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_says_the_column_mixes_policy_with_budget(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, self._report(['user']))
        assert r.returncode == 0, r.stderr
        assert 'NOTE' in r.stdout
        assert 'user' in r.stdout
        assert 'NOT a budget reading' in r.stdout

    def test_a_policy_denominator_replaces_the_mixing_warning(self, tmp_path: Path) -> None:
        # §13.85 made the denominator follow the policy, so on an artifact made after it the
        # partition IS exhaustive over the gold the policy admits and the old warning would be a
        # false alarm. The two states are distinguished by `totalAll`, which only exists when the
        # policy actually narrowed a question's gold.
        report = self._report(['user'])
        report['questions'][0]['goldOverlap']['totalAll'] = 10
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'totalAll' in r.stdout
        assert 'NOT a budget reading' not in r.stdout

    def test_an_unfiltered_run_says_nothing_about_policy(self, tmp_path: Path) -> None:
        # The note must be a fact about the artifact, not boilerplate: a run that admitted every
        # turn has an exhaustive partition and the reader should be able to trust the column.
        r = self._run(tmp_path, self._report(None))
        assert r.returncode == 0, r.stderr
        assert 'NOTE' not in r.stdout


class TestWhenTheRoomIsWiderThanThePool:
    """The regime §13.68 created and §13.72's run was the first to enter.

    `--pool` was written when the window held ~26 turns against a 64-wide pool, so every delivered
    turn was a candidate and `carried > pool` could only be a caller defect. A 400-character cap
    fits ~68 turns, which is **more than the pool is wide**, so the selection continues past the
    pool into turns the ranking never scored. The artifact then honestly records
    `carried > pool`, and the tool called it a violation.

    It is not a violation, it is a different regime, and the two need different words: below the
    pool width, `pool - carried` is gold the budget refused; above it, `carried - pool` is gold the
    room reached that the ranking never offered. Reporting the second as a negative first would
    describe a budget cut that ran backwards.
    """

    @staticmethod
    def _report(rows: list[tuple[str, int, int, int]]) -> dict:
        questions = []
        for index, (capability, total, carried, pool) in enumerate(rows):
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': None,
                'rawOutput': None,
                'correct': False,
                'goldOverlap': {'carried': carried, 'total': total, 'pool': pool,
                                'goldRanks': [-1] * total},
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--pool', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_a_delivery_wider_than_the_pool_is_reported_as_beyond_it(self, tmp_path: Path) -> None:
        # 10 gold, 7 surfaced, 9 delivered: two gold turns arrived that the ranking never offered.
        report = self._report([('MR', 10, 9, 7)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'arrived from outside the pool' in r.stdout
        # And the cut column must not be negative, because a negative cut is not a quantity.
        assert '-2' not in r.stdout

    def test_below_the_pool_width_the_note_is_absent(self, tmp_path: Path) -> None:
        # The regime every run before §13.72 was in. The column exists in the header either way --
        # it is one table -- so what has to be absent is the *note*, which is what a reader uses to
        # know the window overflowed the pool.
        report = self._report([('MR', 10, 4, 7)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'cut by the budget' in r.stdout
        assert 'arrived from outside the pool' not in r.stdout

    def test_only_a_pool_wider_than_the_gold_is_a_defect(self, tmp_path: Path) -> None:
        # `pool > total` cannot happen: the ranking cannot surface more gold than the dataset
        # names. That is a caller defect and stays one; `carried > pool` is not.
        report = self._report([('MR', 5, 4, 9)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'pool > total' in r.stdout


class TestWhatTheRankFooterPromises:
    """`--ranks` ended by saying that below the surfaced line "only the ranking can" reach gold.

    That was true of every artifact before the 400-character cap, where the window was narrower
    than the pool and delivery stopped at the scored set. It is false of every artifact since:
    `--pool` reports gold delivered from **beyond** the pool, so the room reaches gold the ranking
    never offered, and a footer that says otherwise sends a reader to the ranking for a repair only
    the selection can make.

    Corrected here rather than left to the prose, because the footer is the sentence a decision
    quotes -- §13.213.7 quoted it when it registered a re-rank as the cheap way to recover four
    questions, and the one question whose decisive turn can be located had that turn outside the
    pool entirely.
    """

    @staticmethod
    def _report(rows: list[tuple[str, int, int, int]]) -> dict:
        questions = []
        for index, (capability, total, carried, pool) in enumerate(rows):
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': None,
                'rawOutput': None,
                'correct': False,
                'goldOverlap': {
                    'carried': carried,
                    'total': total,
                    'pool': pool,
                    'goldRanks': list(range(pool)) + [-1] * (total - pool),
                },
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--ranks', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_the_footer_no_longer_says_only_the_ranking_can_reach_the_tail(
        self, tmp_path: Path
    ) -> None:
        r = self._run(tmp_path, self._report([('MR', 10, 9, 7)]))
        assert r.returncode == 0, r.stderr
        assert 'only the ranking can' not in r.stdout
        # And it names the mechanism that does reach them, so the reader is sent somewhere real.
        assert 'beyond the pool' in r.stdout

    def test_the_two_buyable_gaps_keep_their_own_words(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, self._report([('MR', 10, 9, 7)]))
        assert r.returncode == 0, r.stderr
        assert 'better ORDER' in r.stdout
        assert 'larger ROOM' in r.stdout



class TestWhereTheRoomWent:
    """`windowComposition` answers a question `goldOverlap` structurally cannot.

    The gold account is conditioned on the turns the dataset annotated. On a question whose
    annotation names one turn it says nothing about the other two hundred the reader also
    read -- so it cannot say whether the room was spent on evidence the ranking could order,
    or on the tail the ranking never scored and only leftover room admitted.

    These tests pin three things the table has to get right, and the third is the one this
    campaign keeps relearning: **the total is the sum of the rows**, not a statistic over
    aggregated parts (`§13.214`: a clamp applied after summing printed 53 gold turns as 0).
    """

    @staticmethod
    def _report(rows: list[tuple[str, dict] | tuple[str, None]]) -> dict:
        questions = []
        for index, (capability, composition) in enumerate(rows):
            record = {
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': None,
                'rawOutput': None,
                'correct': False,
            }
            if composition is not None:
                record['windowComposition'] = composition
            questions.append(record)
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--composition', str(path)],
            capture_output=True, text=True, check=False,
        )

    @staticmethod
    def _cells(stdout: str) -> dict[str, list[int]]:
        out: dict[str, list[int]] = {}
        for line in stdout.splitlines():
            parts = line.split()
            if len(parts) != 7:
                continue
            try:
                out[parts[0]] = [int(value) for value in parts[1:]]
            except ValueError:
                continue
        return out

    def test_the_total_is_the_sum_of_the_rows(self, tmp_path: Path) -> None:
        report = self._report([
            ('MR', {'turns': 4, 'offered': 3, 'offeredChars': 300, 'unscoredChars': 100}),
            ('KU', {'turns': 2, 'offered': 0, 'offeredChars': 0, 'unscoredChars': 50}),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        cells = self._cells(r.stdout)
        assert 'MR' in cells and 'KU' in cells and 'TOTAL' in cells, r.stdout
        for column in range(6):
            assert cells['TOTAL'][column] == cells['MR'][column] + cells['KU'][column], (
                f'column {column}: TOTAL is not the sum of the rows\n{r.stdout}'
            )
        # 300 + 150 = 450 characters of delivered evidence in total, and it is the sum of
        # the two character columns rather than a third measurement of them.
        assert cells['TOTAL'] == [2, 6, 3, 300, 150, 450], r.stdout

    def test_a_run_whose_window_is_wholly_offered_says_so(self, tmp_path: Path) -> None:
        # The state that sends a reader to the pool rather than to the order: every character
        # was scored, so a better ranking is the only lever left in the window.
        report = self._report([
            ('IE', {'turns': 2, 'offered': 2, 'offeredChars': 80, 'unscoredChars': 0}),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '100.0%' in r.stdout, r.stdout
        # And the sentence that says where the remaining lever is, so the reading is not left
        # to the reader's inference from a percentage.
        assert 'ranking' in r.stdout.lower()

    def test_an_artifact_without_the_field_is_refused_rather_than_read_as_zero(
        self, tmp_path: Path
    ) -> None:
        # The failure this refuses: a table of zeroes reads as "the ranking offered nothing",
        # which is a measurement of a signal that failed. The truth is that the artifact
        # predates the field, and the two must not render the same.
        r = self._run(tmp_path, self._report([('MR', None), ('KU', None)]))
        assert r.returncode == 2, r.stdout
        assert 'windowComposition' in r.stderr
        assert 'predates' in r.stderr
        assert 'TOTAL' not in r.stdout

    def test_a_partial_artifact_counts_only_the_records_that_carry_it(
        self, tmp_path: Path
    ) -> None:
        # A record with no composition is not a record with an empty one, and the denominator
        # of the `n` column is what says how much of the roster the reading covers.
        report = self._report([
            ('MR', {'turns': 3, 'offered': 1, 'offeredChars': 10, 'unscoredChars': 20}),
            ('MR', None),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        cells = self._cells(r.stdout)
        assert cells['TOTAL'][0] == 1, r.stdout
        assert cells['TOTAL'][1] == 3, r.stdout


class TestTheTotalIsTheColumnSum:
    """`max(0, sum)` is not `sum(max(0, .))`, and the pool table printed the first as the TOTAL.

    Every capability row clamps two differences that point in opposite directions: below the pool
    width the room refuses gold the ranking offered (`pool - carried`), above it the room reaches
    gold the ranking never offered (`carried - pool`). The rows are right. The TOTAL was computed
    from the summed `pool` and `carried`, so a capability with a surplus **cancelled** a capability
    with a shortfall before either clamp ran.

    Run `41284575092` is the first artifact where that bites, because MR and TR deliver past the
    pool (32 and 21 gold turns) while ABS, IE and KU are cut short of it (178, 210, 319):

        capability   per-record cut    per-record beyond
        ABS/IE/KU            707                 0
        MR/TR                  0                53
        printed TOTAL        654                 0     <- clamp of the sums

    So the table reported 8% less cut than its own rows, and reported **zero** gold arriving from
    outside the pool when fifty-three did -- a false zero, which is the class of reading this
    campaign refuses everywhere else. On the 96,000 artifact the same defect understates the cut by
    62% (111 printed against 296 in the rows).

    ## Why this is a test of an identity rather than of a fixture

    The three numbers the table calls destinations are not a partition even when the totals are
    right: `never surfaced` counts every gold turn the ranking did not offer, including the ones
    the room delivered from beyond the pool, so those appear in two columns. What must hold is the
    weaker, checkable identity the rows already satisfy -- **the TOTAL cell equals the sum of the
    cells above it** -- and the disclosure that the columns are not a partition.
    """

    @staticmethod
    def _report(rows: list[tuple[str, int, int, int]]) -> dict:
        """(capability, total, carried, pool) -> a report whose records carry a pool."""
        questions = []
        for index, (capability, total, carried, pool) in enumerate(rows):
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': None,
                'rawOutput': None,
                'correct': False,
                'goldOverlap': {
                    'carried': carried,
                    'total': total,
                    'pool': pool,
                    'goldRanks': [-1] * total,
                },
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--pool', str(path)],
            capture_output=True, text=True, check=False,
        )

    @staticmethod
    def _cells(stdout: str) -> dict[str, list[int]]:
        """The numeric cells of each row, keyed by its first field."""
        out: dict[str, list[int]] = {}
        for line in stdout.splitlines():
            parts = line.split()
            if len(parts) != 7:
                continue
            try:
                out[parts[0]] = [int(value) for value in parts[1:]]
            except ValueError:
                continue
        return out

    def test_the_total_is_the_sum_of_the_rows_not_a_clamp_of_the_sums(self, tmp_path: Path) -> None:
        # One capability short of the pool and one past it, which is the shape of every artifact
        # since the 400-character cap: MR 10 gold / 9 delivered / 7 surfaced, KU 10 / 4 / 7.
        # Rows: never 3 + 3, cut 0 + 3, beyond 2 + 0, delivered 9 + 4.
        report = self._report([('MR', 10, 9, 7), ('KU', 10, 4, 7)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        cells = self._cells(r.stdout)
        assert 'MR' in cells and 'KU' in cells and 'TOTAL' in cells, r.stdout
        never, cut, beyond, delivered = 6, 3, 2, 13
        assert cells['TOTAL'] == [2, 20, never, cut, beyond, delivered], r.stdout
        # The identity, stated directly, so a future column added to the table fails here rather
        # than silently breaking the sum.
        for column in range(6):
            assert cells['TOTAL'][column] == cells['MR'][column] + cells['KU'][column], (
                f'column {column}: TOTAL is not the sum of the rows\n{r.stdout}'
            )

    def test_a_clamp_of_the_sums_would_hide_the_overflowing_gold(self, tmp_path: Path) -> None:
        # The exact wrong numbers the previous version printed for this fixture: 1 and 0. Named
        # individually so the regression is legible rather than merely "not equal".
        report = self._report([('MR', 10, 9, 7), ('KU', 10, 4, 7)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        cells = self._cells(r.stdout)
        assert cells['TOTAL'][3] != 1, r.stdout  # cut, was max(0, 14 - 13) = 1
        assert cells['TOTAL'][4] != 0, r.stdout  # beyond, was max(0, 13 - 14) = 0
        # And the note that keys off that column now fires, because two gold turns really did
        # arrive from outside the pool.
        assert 'arrived from outside the pool' in r.stdout

    def test_the_table_says_its_columns_are_not_a_partition(self, tmp_path: Path) -> None:
        # `never surfaced` is `total - pool` and therefore includes the gold the room carried from
        # beyond the pool, which `delivered` counts again. A reader who added the columns would
        # otherwise conclude they partition the gold.
        report = self._report([('MR', 10, 9, 7), ('KU', 10, 4, 7)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'NOT a partition' in r.stdout
        # The overlap is named as the number of gold turns carried from beyond the pool.
        assert 'two columns' in r.stdout

    def test_a_run_with_no_overflow_keeps_a_partition_reading(self, tmp_path: Path) -> None:
        # When no gold arrived from outside the pool the columns DO partition the gold, and the
        # table must not carry a warning about an overlap that is zero.
        report = self._report([('KU', 10, 4, 7)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'NOT a partition' not in r.stdout
        cells = self._cells(r.stdout)
        assert cells['TOTAL'] == [1, 10, 3, 3, 0, 4], r.stdout


class TestWhatTheStepOneListHeld:
    """The measurement that moved MR's next variable from "arithmetic" to "the list".

    §13.76.6 named MR's arithmetic as the next variable, reading the taxonomy —
    `numeric_mismatch 33` of 45 wrong answers. This table says that is the wrong name. The lists
    are 1–6 items deep while the window holds 60–79 turns, and the model's stated number is
    usually **not** its list length: it sums or aggregates a **short** list correctly.

    ## Why the truncation column exists

    The 400-character cap cuts four turns in ten, so "the missing item was cut away" is the first
    competing explanation and it has to be priced before anything else. It comes out *flat*
    (correct 40.8%, mismatch 38.8% of turns truncated), which is what removes it.

    A table that reported only list lengths would leave that explanation standing.
    """

    STEP_ONE = 'Step 1 \\u2014 list every item'
    STEP_TWO = 'Step 2 \\u2014 compute'

    @staticmethod
    def _report(rows: list[tuple[str, bool, str, str, str, list[int]]]) -> dict:
        """(capability, correct, rawOutput, answer, groundTruth, turnLengths) -> a report."""
        questions = []
        for index, (capability, correct, raw, answer, gold, lengths) in enumerate(rows):
            questions.append({
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': gold,
                'answer': answer,
                'rawOutput': raw,
                'correct': correct,
                'turns': [{'index': i, 'text': 'x' * length} for i, length in enumerate(lengths)],
                'goldOverlap': {'carried': 1, 'total': 2},
            })
        return {
            'memoryArmConfig': {'ask': 'enumerated', 'maxTurnChars': 400},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--lists', str(path)],
            capture_output=True, text=True, check=False,
        )

    def _raw(self, items: int, statement: str) -> str:
        lines = [self.STEP_ONE, '']
        lines += [f'- item {index}' for index in range(items)]
        lines += ['', self.STEP_TWO, '', statement]
        return '\\n'.join(lines)

    def test_it_reports_the_list_length_beside_the_gold(self, tmp_path: Path) -> None:
        report = self._report([('MR', False, self._raw(2, '2'), '2', '3', [100, 100])])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'list' in r.stdout and 'gold' in r.stdout
        # The row has to carry both numbers, because the finding is their difference.
        assert '2' in r.stdout and '3' in r.stdout

    def test_it_separates_a_list_that_matches_the_statement_from_one_that_does_not(
        self, tmp_path: Path,
    ) -> None:
        # The distinction §13.59 turned on: a stated number equal to the list length is a faithful
        # count of a short list; anything else is an aggregation, which needs a different repair.
        report = self._report([
            ('MR', False, self._raw(2, '2'), '2', '3', [100]),
            ('MR', False, self._raw(4, '70 hours'), '70 hours', '140 hours', [100]),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'counts its list' in r.stdout

    def test_it_prices_the_cap_by_outcome_so_the_competing_explanation_is_visible(
        self, tmp_path: Path,
    ) -> None:
        # One correct question whose turns are all short, one failing question whose turns are all
        # long. The table must report a different truncation share for the two groups, or the
        # reader cannot rule the cap out (or in).
        report = self._report([
            ('MR', True, self._raw(2, '2'), '2', '2', [100, 100]),
            ('MR', False, self._raw(2, '2'), '2', '3', [900, 900]),
        ])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'truncated' in r.stdout
        assert '0.0%' in r.stdout and '100.0%' in r.stdout


class TestWhereTheUnreachableGoldSits:
    """§13.78's measurement: `-1` is not a distance, and this is the table that makes it one.

    At `k = 64` every gold turn the ranker never surfaced is recorded as `-1`, whether it was rank
    65 — a near miss a wider pool would fix — or rank 900, where the ranker cannot reach its own
    answer and the pool width is irrelevant. `--reach` reads an artifact produced at a wider `k` and
    bands the ranks, so the question "how far away is the gold we cannot reach" has one number
    instead of an argument.
    """

    @staticmethod
    def _report(rows: list[tuple[str, list[int]]]) -> dict:
        """(capability, goldRanks) -> a report with one question per row."""
        questions = [
            {
                'questionId': f'q{index}',
                'capability': capability,
                'groundTruth': 'x',
                'answer': None,
                'rawOutput': None,
                'correct': False,
                'goldOverlap': {
                    'carried': sum(1 for r in ranks if r >= 0),
                    'total': len(ranks),
                    'pool': sum(1 for r in ranks if r >= 0),
                    'goldRanks': ranks,
                },
            }
            for index, (capability, ranks) in enumerate(rows)
        ]
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'baseline': {'metrics': {'accuracy': 0.4}},
            'feature': {'metrics': {'accuracy': 0.6}},
            'ablation': {'delta': 0.2, 'questions': None},
            'questions': questions,
        }

    def _run(self, tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--reach', str(path)],
            capture_output=True, text=True, check=False,
        )

    def test_it_bands_the_ranks_the_way_the_decision_needs(self, tmp_path: Path) -> None:
        # 3 gold inside 64, 1 in 64-127, 1 in 128-255, 1 never surfaced at 256. Four bands, because
        # the repair differs between "just outside the old pool" and "at the edge of the new one".
        report = self._report([('MR', [5, 30, 63, 70, 200, -1])])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '64' in r.stdout and '128' in r.stdout and '256' in r.stdout

    def test_it_reports_the_median_rank_of_the_gold_beyond_the_old_pool(
        self, tmp_path: Path,
    ) -> None:
        # The number §13.78 registered: median of ranks >= 64. Here 70, 200 -> 135.
        report = self._report([('MR', [5, 30, 63, 70, 200, -1])])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '135' in r.stdout

    def test_an_artifact_from_the_old_width_reports_the_band_as_unmeasured(
        self, tmp_path: Path,
    ) -> None:
        # At k = 64 every unseen gold is -1, so the bands above 64 are all zero and the median is
        # absent. Saying so is the point: a table that printed `0` would read as "no gold sits
        # there" when the truth is that nothing was scored there.
        report = self._report([('MR', [5, 30, 63, -1, -1])])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'not measured' in r.stdout or 'unmeasured' in r.stdout


class TestTheStabilityFloor:
    """§13.99: one configuration read twice, and how much of the answer layer moves.

    ## Why this is a subcommand and not an inline script

    §13.98.2's noise floor was measured by a script written for that section and not
    committed, which is the defect §13.38 forbade three times over: a registered
    prediction whose input cannot be re-derived by its reader is not a measurement.

    ## The distinction the output has to keep

    A re-worded answer that keeps its score is **stable** for the purpose this number
    exists -- deciding whether an effect of five questions is detectable -- so text
    changes and state changes are counted separately and named separately. Collapsing
    them would make a run that paraphrases look as unstable as one that changes its mind.
    """

    @staticmethod
    def _report(rows: list[tuple[str, str, bool, object]]) -> dict:
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'questions': [
                {
                    'questionId': identifier,
                    'capability': capability,
                    'correct': correct,
                    'answer': answer,
                    'rawOutput': answer if isinstance(answer, str) else None,
                    'groundTruth': 'gold',
                }
                for identifier, capability, correct, answer in rows
            ],
        }

    def _run(self, tmp_path: Path, before: dict, after: dict) -> 'subprocess.CompletedProcess[str]':
        first = tmp_path / 'before.json'
        second = tmp_path / 'after.json'
        first.write_text(json.dumps(before), encoding='utf-8')
        second.write_text(json.dumps(after), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--stability', str(first), str(second)],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_an_identical_pair_reads_as_no_movement(self, tmp_path: Path) -> None:
        rows = [('m1', 'MR', True, '3'), ('m2', 'MR', False, '4'), ('t1', 'TR', True, 'May')]
        r = self._run(tmp_path, self._report(rows), self._report(rows))
        assert r.returncode == 0, r.stderr
        assert 'answer stability' in r.stdout
        assert '0.0%' in r.stdout
        # Nothing changed state, so the transition block has no arrow in it.
        assert '->' not in r.stdout

    def test_a_rewording_is_a_text_change_and_not_a_state_change(self, tmp_path: Path) -> None:
        before = self._report([('m1', 'MR', True, '3'), ('m2', 'MR', True, 'five')])
        after = self._report([('m1', 'MR', True, 'three'), ('m2', 'MR', True, 'five')])
        r = self._run(tmp_path, before, after)
        assert r.returncode == 0, r.stderr
        # One of two answers re-worded: 50% text, 0% state. The line has to say both.
        assert '50.0%' in r.stdout
        assert '->' not in r.stdout
        assert 're-worded answers' in r.stdout

    def test_a_scored_change_appears_in_the_transition_block(self, tmp_path: Path) -> None:
        before = self._report([('m1', 'MR', True, '3')])
        after = self._report([('m1', 'MR', False, '4')])
        r = self._run(tmp_path, before, after)
        assert r.returncode == 0, r.stderr
        # The state name comes from the shared classifier rather than from this tool, so the
        # assertion is on the transition existing with count 1, not on which word it chose.
        assert 'MR: correct -> ' in r.stdout
        assert re.search(r'MR: correct -> \S+ 1', r.stdout)

    def test_two_rosters_that_name_different_questions_are_refused(self, tmp_path: Path) -> None:
        # The same rule `--paired` enforces: an id on one side only would be counted as
        # movement, and a noise floor inflated by a missing record hides real effects.
        before = self._report([('m1', 'MR', True, '3')])
        after = self._report([('m1', 'MR', True, '3'), ('m9', 'MR', False, '4')])
        r = self._run(tmp_path, before, after)
        assert r.returncode == 2
        assert 'same questions' in r.stderr


class TestTheArithmeticDirection:
    """§13.102.3: where a wrong MR answer is wrong, not merely that it is.

    ## Why a subcommand and not a paragraph of arithmetic

    The direction split (fifteen under-counts, twelve of them off by exactly one) was computed by
    an inline script during §13.102, which is the defect §13.38 recorded three times. It is also the
    quantity §13.103's fourth prediction is stated against, so it has to be re-derivable.

    ## Why the buckets are five and not two

    `under` and `over` are the mechanism; `abstention`, `non-numeric gold` and `no number stated` are
    states in which direction is not defined, and folding them into one of the two would make a run
    that declined more look like a run that counted less.
    """

    @staticmethod
    def _report(rows: list[tuple[str, str, object, object]]) -> dict:
        return {
            'memoryArmConfig': {'ask': 'enumerated'},
            'questions': [
                {
                    'questionId': identifier,
                    'capability': 'MR',
                    'question': 'How many things?',
                    'groundTruth': gold,
                    'answer': answer,
                    'correct': correct == 'right',
                    'rawOutput': answer if isinstance(answer, str) else None,
                }
                for identifier, correct, gold, answer in rows
            ],
        }

    def _run(self, tmp_path: Path, rows: list[tuple[str, str, object, object]]) -> str:
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(self._report(rows)), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), '--arithmetic', str(path)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert r.returncode == 0, r.stderr
        return r.stdout

    def test_it_separates_the_directions_and_counts_the_off_by_one(self, tmp_path: Path) -> None:
        out = self._run(
            tmp_path,
            [
                ('u1', 'right', '3', '3'),
                ('u2', 'wrong', '3', '2'),  # under by one
                ('u3', 'wrong', '5', '4'),  # under by one
                ('u4', 'wrong', '4', '2'),  # under by two
                ('o1', 'wrong', '2', '3'),  # over by one
                ('a1', 'wrong', '7', None),  # abstention
                ('n1', 'wrong', 'February 1st', 'March'),  # non-numeric gold
                ('n2', 'wrong', '$720', 'I could not tell'),  # no number stated
            ],
        )
        assert 'under' in out
        # Three under-counts, two of them off by exactly one.
        assert 'off by one' in out
        assert '2' in out
        assert 'abstention' in out
        assert 'non-numeric gold' in out
        assert 'no number' in out

    def test_it_ignores_correct_answers_and_other_capabilities(self, tmp_path: Path) -> None:
        report = self._report([('m1', 'right', '3', '3'), ('m2', 'wrong', '3', '2')])
        report['questions'].append(
            {
                'questionId': 'ie1',
                'capability': 'IE',
                'question': 'Where?',
                'groundTruth': 'Lisbon',
                'answer': 'Porto',
                'correct': False,
                'rawOutput': 'Porto',
            }
        )
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), '--arithmetic', str(path)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert r.returncode == 0, r.stderr
        # One wrong MR question: under. The correct one and the IE one are not in the table.
        assert 'total' in r.stdout
        assert '1' in r.stdout

    def test_a_time_gold_is_not_read_as_a_number(self, tmp_path: Path) -> None:
        # `9:00 AM` contains digits; stripping the colon would compare 9 against 9 and call a wrong
        # answer equal. A clock time is a value whose arithmetic is not the subtraction of its parts.
        out = self._run(tmp_path, [('c1', 'wrong', '9:00 AM', '10:00 AM')])
        assert 'clock' in out

    def test_a_stated_number_equal_to_the_gold_is_its_own_bucket(self, tmp_path: Path) -> None:
        # The answer was scored wrong with the gold's number in it: that is a grading or formatting
        # question, not a counting one, and calling it under or over would hide it.
        out = self._run(tmp_path, [('e1', 'wrong', '3', '3 items')])
        assert 'equal' in out


class TestTheArtefactAudit:
    """§13.106/§13.107: the configuration line is a claim, and a claim can be checked.

    ## Why this exists

    Two defects in two rounds were found by reading an artifact rather than by a test: a
    `vote=0/0/0` census on a run that never voted, and a reach table that disagreed with the
    fallthrough that implemented it. A third was found this round by comparing one artifact's
    census against the 2,000 its roster implies. None of the three was visible to any suite,
    because every one of them is a disagreement **between fields of one artifact**.

    ## What is deliberately not checked

    Anything that is true of a legitimate run as well as of a broken one. `evidenceTurns`
    exceeding `relevanceTopK` looks wrong and is not: the pool is counted in records and a
    record expands to its turns. Turns longer than `maxTurnChars` look wrong and are not: the
    cap is applied when the prompt is rendered, while the roster keeps what was selected. A
    check that fires on a good run is worse than no check, because it teaches a reader to
    ignore the output.
    """

    @staticmethod
    def _artifact(**overrides: object) -> dict:
        questions = [
            {
                'questionId': f'm{index}',
                'capability': 'MR',
                'question': f'How many things {index}?',
                'groundTruth': '3',
                'answer': '3',
                'correct': True,
                'promptChars': 40_000,
                'evidenceTurns': 300,
                'turns': [{'index': 0, 'text': '[2023/02/15 (Wed) 03:14] user: hello'}],
            }
            for index in range(4)
        ]
        questions.append(
            {
                'questionId': 't1',
                'capability': 'TR',
                'question': 'When did I move?',
                'groundTruth': 'May',
                'answer': 'May',
                'correct': True,
                'promptChars': 30_000,
                'evidenceTurns': 10,
                # A user turn, because `temporal` is in `evidenceRolesRoutes` here: real artifacts
                # carry zero assistant turns on the multi-session and temporal routes, and a
                # fixture that carried one would make the consistent-artifact test fail for a reason
                # that has nothing to do with the code under test.
                'turns': [{'index': 0, 'text': '[2023/02/15 (Wed) 03:15] user: I moved in May'}],
            }
        )
        artifact = {
            'questionCount': 5,
            'runs': 1,
            'abstentionReasons': {'empty': 0, 'threshold': 0, 'llm': 0, 'answered': 5},
            'memoryArmConfig': {
                'ask': 'enumerated',
                'askRoutes': ['multi-session', 'flat', 'temporal'],
                'renderingRoutes': ['multi-session', 'flat', 'temporal', 'abstention'],
                'selfConsistency': 'none',
                'queryExpansion': 'none',
                'maxPromptChars': 48_000,
                'maxTurnChars': 400,
                'evidenceRoles': ['user'],
                'evidenceRolesRoutes': ['multi-session', 'temporal'],
            },
            'questions': questions,
        }
        artifact.update(overrides)
        return artifact

    def _audit(self, tmp_path: Path, artifact: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(artifact), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--audit', str(path)],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_a_consistent_artifact_passes_with_exit_zero(self, tmp_path: Path) -> None:
        r = self._audit(tmp_path, self._artifact())
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'PASS' in r.stdout
        assert 'FAIL' not in r.stdout

    def test_a_census_that_counts_consultations_fails(self, tmp_path: Path) -> None:
        # §13.107's defect, in the shape it appeared: five questions, a census summing to more.
        artifact = self._artifact(
            abstentionReasons={'empty': 0, 'threshold': 0, 'llm': 6, 'answered': 9}
        )
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'census-unit' in r.stdout

    def test_a_run_whose_instrument_decided_everything_passes_and_says_so(
        self, tmp_path: Path
    ) -> None:
        artifact = self._artifact(ablation={'unjudged': {'feature': [], 'baseline': []}})
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'PASS  unjudged' in r.stdout

    def test_an_unjudged_question_fails_and_states_the_pessimism_it_causes(
        self, tmp_path: Path
    ) -> None:
        # `41585013786`: one judge call ran out of attempts, and the run it belonged to was
        # lost entirely. With the census in the artifact the reading survives and the gate says
        # what it cost -- at most n/total points, which on this fixture is 20.
        artifact = self._artifact(
            ablation={
                'unjudged': {
                    'feature': [{'questionId': 'm1', 'cause': 'retry: exhausted after 4 attempts'}],
                    'baseline': [],
                }
            }
        )
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'FAIL  unjudged' in r.stdout
        assert 'm1' in r.stdout
        assert 'exhausted' in r.stdout
        assert '20.00 points' in r.stdout

    def test_an_artifact_that_predates_the_census_skips_and_says_what_is_lost(
        self, tmp_path: Path
    ) -> None:
        r = self._audit(tmp_path, self._artifact())
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'SKIP  unjudged' in r.stdout
        assert 'expires with the job' in r.stdout

    def test_a_vote_census_on_a_run_that_did_not_vote_fails(self, tmp_path: Path) -> None:
        # §13.104's `vote=0/0/0`: a mechanism claimed by a field nobody's mechanism produced.
        artifact = self._artifact()
        artifact['memoryArmConfig']['voteCounts'] = {'unanimous': 0, 'majority': 0, 'split': 0}
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'vote' in r.stdout

    def test_a_voting_run_without_a_census_fails(self, tmp_path: Path) -> None:
        # The other direction: the treatment was dispatched and the artifact cannot say how the
        # votes resolved, so a null result could not be read as a mechanism failure.
        artifact = self._artifact()
        artifact['memoryArmConfig']['selfConsistency'] = '3'
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'vote' in r.stdout

    def test_a_vote_census_whose_sum_is_not_the_multi_session_count_fails(
        self, tmp_path: Path
    ) -> None:
        artifact = self._artifact()
        artifact['memoryArmConfig']['selfConsistency'] = '3'
        # Four MR questions, one repetition: a sum of five is one too many.
        artifact['memoryArmConfig']['voteCounts'] = {'unanimous': 2, 'majority': 2, 'split': 1}
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'vote' in r.stdout

    def _window_artifact(self) -> dict:
        """A window dispatch, with every record saying so.

        `window` reuses the expansion knob but expands nothing: it parses a date range and
        stable-partitions the delivered turns. So the trace it must leave is not a count of
        expanded questions -- that counter is `None` by construction on this path -- but the
        per-record flag the arm writes (`§13.161.2`).
        """
        artifact = self._artifact()
        artifact['memoryArmConfig']['queryExpansion'] = 'window'
        for question in artifact['questions']:
            question['featureConfig'] = {'cortexMemory': True, 'windowReorder': True}
        return artifact

    def _audit_with_replay(
        self, tmp_path: Path, artifact: dict, replay: dict | None
    ) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(artifact), encoding='utf-8')
        argv = [sys.executable, str(TOOL), '--audit', str(path)]
        if replay is not None:
            wired = tmp_path / 'wired.json'
            wired.write_text(json.dumps(replay), encoding='utf-8')
            argv += ['--wired', str(wired)]
        return subprocess.run(argv, capture_output=True, text=True, check=False)

    @staticmethod
    def _replay(fired: int, moved: int, promoted_mean: float = 0.0) -> dict:
        return {
            'control': 'report.json',
            'questions': 5,
            'referenceSubstituted': 0,
            'total': {
                'questions': 5,
                'fired': fired,
                'moved': moved,
                'converted': 0,
                'sold': 0,
                'broken': 0,
            },
            'promotedTurns': {'mean': promoted_mean, 'min': 0, 'max': 0},
            'byCapability': {},
            'broken': [],
            'moved': [],
        }

    def test_a_window_run_whose_records_do_not_say_so_fails(self, tmp_path: Path) -> None:
        # The register's premise, unchecked: `queryExpansion=window` is set but the arm wrote
        # no per-record trace, so nothing in the artifact distinguishes this run from one
        # dispatched to reorder and never reached it. This is the defect `§13.161.7` records --
        # the old check read `queryExpansionCounts`, a field the window path cannot produce.
        artifact = self._window_artifact()
        for question in artifact['questions']:
            del question['featureConfig']
        r = self._audit_with_replay(tmp_path, artifact, self._replay(19, 0))
        assert r.returncode == 1, r.stdout + r.stderr
        assert 'windowReorder' in r.stdout

    def test_a_window_run_with_a_record_that_disagrees_fails(self, tmp_path: Path) -> None:
        # One record without the flag is enough: a partially administered run is a run whose
        # effect cannot be attributed, and the audit is the only place that can notice.
        artifact = self._window_artifact()
        artifact['questions'][2]['featureConfig'] = {'cortexMemory': True}
        r = self._audit_with_replay(tmp_path, artifact, self._replay(19, 0))
        assert r.returncode == 1, r.stdout + r.stderr
        assert 'windowReorder' in r.stdout
        assert 'm2' in r.stdout

    def test_a_window_run_with_no_replay_fingerprint_fails(self, tmp_path: Path) -> None:
        # A flag is a claim; the replay is the evidence. Without it the audit would be
        # accepting the run's own word for having run, which is the shape that let
        # `queryExpansion=window` pass on an artifact that had never been reordered.
        r = self._audit_with_replay(tmp_path, self._window_artifact(), None)
        assert r.returncode == 1, r.stdout + r.stderr
        assert 'windowReorder' in r.stdout or 'replay' in r.stdout

    def test_a_window_delivery_that_still_moves_under_replay_fails(self, tmp_path: Path) -> None:
        # The idempotence fingerprint. Replaying the promotion on a delivery that already
        # carries it finds nothing to move; a delivery that still moves was never
        # administered, whatever its records say. `moved = 9` is what the control prints.
        r = self._audit_with_replay(tmp_path, self._window_artifact(), self._replay(19, 9, 22.9))
        assert r.returncode == 1, r.stdout + r.stderr
        assert 'windowReorder' in r.stdout or 'replay' in r.stdout

    def test_a_window_run_that_fired_on_nothing_fails(self, tmp_path: Path) -> None:
        # Zero fired and zero moved is also idempotent, and it is the shape a run that never
        # reached the ladder prints. The fingerprint has to be a conjunction, not a zero.
        r = self._audit_with_replay(tmp_path, self._window_artifact(), self._replay(0, 0))
        assert r.returncode == 1, r.stdout + r.stderr

    def test_a_window_run_with_the_fingerprint_passes(self, tmp_path: Path) -> None:
        r = self._audit_with_replay(tmp_path, self._window_artifact(), self._replay(19, 0))
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'FAIL' not in r.stdout

    def test_a_window_run_publishing_expansion_counts_fails(self, tmp_path: Path) -> None:
        # The window path expands nothing, so a count is either zero -- which reads as "the
        # mechanism did nothing" -- or invented. Both are worse than the field's absence, and
        # the absence is already asserted by the `none` branch of the same check.
        artifact = self._window_artifact()
        artifact['memoryArmConfig']['queryExpansionCounts'] = {'questions': 4}
        r = self._audit_with_replay(tmp_path, artifact, self._replay(19, 0))
        assert r.returncode == 1, r.stdout + r.stderr
        assert 'windowReorder' in r.stdout

    def test_a_prompt_over_the_declared_budget_fails(self, tmp_path: Path) -> None:
        artifact = self._artifact()
        artifact['questions'][0]['promptChars'] = 48_500
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'budget' in r.stdout

    def test_a_delivery_over_its_route_room_fails_without_a_scalar(self, tmp_path: Path) -> None:
        # The defect this check was rebuilt for. A `<route>:<chars>` map leaves `maxPromptChars`
        # absent, and the old ceiling was `config.get('maxPromptChars') or 10**9` -- so every run
        # that used a map could not fail this check, whatever it delivered. `36,000` is the room
        # the dispatch asked for; `40,000` characters is what this run actually handed the reader.
        artifact = self._artifact()
        artifact['memoryArmConfig'].pop('maxPromptChars')
        artifact['memoryArmConfig']['maxPromptCharsByRoute'] = {'multi-session': 36_000}
        for question in artifact['questions']:
            question['route'] = 'multi-session'
            question['promptChars'] = 39_600
            question['deliveredPromptChars'] = 40_000
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1, r.stdout + r.stderr
        assert 'budget' in r.stdout
        assert '36,000' in r.stdout or '36000' in r.stdout

    def test_a_delivery_inside_its_route_room_passes_and_prints_the_fill(self, tmp_path: Path) -> None:
        # The witness, not the criterion: a route that delivers 35,998 of 36,000 is telling a
        # reader that the room *is* the bill, and that sentence is only available if the audit
        # resolves the room per route rather than once for the run.
        artifact = self._artifact()
        artifact['memoryArmConfig'].pop('maxPromptChars')
        artifact['memoryArmConfig']['maxPromptCharsByRoute'] = {'multi-session': 36_000}
        for question in artifact['questions']:
            question['route'] = 'multi-session'
            question['promptChars'] = 35_600
            question['deliveredPromptChars'] = 35_998
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'multi-session 35998/36000 = 100.0%' in r.stdout

    def test_the_room_of_a_route_the_map_does_not_name_falls_back_to_the_product_default(
        self, tmp_path: Path,
    ) -> None:
        # Three deep, because a route outside the map is not an error: §13.213 shipped 48,000 as
        # the default, and a check that refused would refuse the arm's own shipped configuration.
        artifact = self._artifact()
        artifact['memoryArmConfig'].pop('maxPromptChars')
        artifact['memoryArmConfig']['maxPromptCharsByRoute'] = {'multi-session': 36_000}
        for question in artifact['questions']:
            question['route'] = 'flat'
            question['promptChars'] = 47_600
            question['deliveredPromptChars'] = 47_999
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'flat 47999/48000' in r.stdout

    def test_a_reach_that_names_a_route_the_run_did_not_render_fails(self, tmp_path: Path) -> None:
        artifact = self._artifact()
        artifact['memoryArmConfig']['askRoutes'] = ['multi-session', 'flat']
        artifact['memoryArmConfig']['renderingRoutes'] = ['multi-session']
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'reach' in r.stdout

    def test_an_assistant_turn_in_a_user_only_route_fails(self, tmp_path: Path) -> None:
        # §13.83's role filter, checked where it claims to apply: the multi-session route must not
        # carry an assistant turn, while the temporal route is not in the roles list here and its
        # assistant turn is legitimate.
        artifact = self._artifact()
        artifact['questions'][0]['turns'] = [
            {'index': 0, 'text': '[2023/02/15 (Wed) 03:15] assistant: noted'}
        ]
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'roles' in r.stdout

    def test_an_assistant_turn_on_a_route_outside_the_filter_is_legal(self, tmp_path: Path) -> None:
        # §13.83's filter names its routes. Three capabilities keep the assistant's turns on
        # purpose -- ABS's gold is the assistant's own disclosure -- so a check that fired on them
        # would flag every run ever dispatched.
        artifact = self._artifact()
        artifact['questions'].append(
            {
                'questionId': 'ie1',
                'capability': 'IE',
                'question': 'What did you buy?',
                'groundTruth': 'a kit',
                'answer': 'a kit',
                'correct': True,
                'promptChars': 30_000,
                'evidenceTurns': 8,
                'turns': [{'index': 0, 'text': '[2023/02/15 (Wed) 03:16] assistant: a kit'}],
            }
        )
        artifact['questionCount'] = 6
        artifact['abstentionReasons'] = {'empty': 0, 'threshold': 0, 'llm': 0, 'answered': 6}

        r = self._audit(tmp_path, artifact)

        assert r.returncode == 0, r.stdout

    def test_a_roster_that_does_not_match_the_declared_count_fails(self, tmp_path: Path) -> None:
        artifact = self._artifact()
        artifact['questionCount'] = 6
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'roster' in r.stdout

    # §13.228: the pass shape. Four claims, and the fourth is the one that keeps the check from
    # being a formality -- a producer that clamps rather than refuses is a producer whose artifact
    # says a run did something `readWorkers` would not have allowed it to do.

    def test_a_pass_shape_naming_a_pace_and_a_width_passes(self, tmp_path: Path) -> None:
        artifact = self._artifact()
        artifact['passShape'] = {'workers': 4, 'minIntervalMs': 6000, 'retryBudgetMs': None}
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'pass-shape' in r.stdout
        assert '4 worker(s), interval 6000, budget default' in r.stdout

    def test_an_absent_pass_shape_is_a_reading_and_not_a_zero(self, tmp_path: Path) -> None:
        # Every artifact before §13.228 and every reference-pipeline report has no block. Refusing
        # them would make the audit unusable on its own archive, and defaulting them to a width of
        # one would claim a measurement nobody wrote down.
        r = self._audit(tmp_path, self._artifact())
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'SKIP  pass-shape' in r.stdout
        assert 'cannot be recovered' in r.stdout

    def test_a_width_outside_the_range_the_reader_refuses_fails(self, tmp_path: Path) -> None:
        # 65 is the value `readWorkers` refuses; an artifact carrying it did not come from a run
        # that read the variable, which is a wiring finding rather than a configuration one.
        artifact = self._artifact()
        artifact['passShape'] = {'workers': 65, 'minIntervalMs': 6000, 'retryBudgetMs': None}
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'pass-shape' in r.stdout
        assert '1..64' in r.stdout

    def test_a_width_of_zero_fails_because_no_pass_has_no_readers(self, tmp_path: Path) -> None:
        artifact = self._artifact()
        artifact['passShape'] = {'workers': 0, 'minIntervalMs': None, 'retryBudgetMs': None}
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'pass-shape' in r.stdout

    def test_a_negative_interval_fails_rather_than_reading_as_unthrottled(
        self, tmp_path: Path
    ) -> None:
        artifact = self._artifact()
        artifact['passShape'] = {'workers': 2, 'minIntervalMs': -6000, 'retryBudgetMs': None}
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'pass-shape' in r.stdout

    def test_a_formatted_interval_is_a_producer_defect(self, tmp_path: Path) -> None:
        # The Markdown renderer writes "6000 ms"; a producer that wrote that string into the block
        # instead of the number would still parse as present and would make every reader of the
        # field do arithmetic on a string.
        artifact = self._artifact()
        artifact['passShape'] = {'workers': 2, 'minIntervalMs': '6000 ms', 'retryBudgetMs': None}
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'pass-shape' in r.stdout

    def test_a_set_budget_is_told_apart_from_the_default(self, tmp_path: Path) -> None:
        # `null` means "the code's default", which is a property of the commit the artifact names;
        # a number means a deployment chose it. Printing both as "unset" would erase the only
        # difference a reader comparing two runs needs.
        artifact = self._artifact()
        artifact['passShape'] = {'workers': 1, 'minIntervalMs': None, 'retryBudgetMs': 900000}
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'budget 900000' in r.stdout


    # §13.231: the prompt's three terms. The invariant is containment, and the measurement that
    # falls out of it -- decoration per contract -- is what §13.230.2 could only bound.

    def test_a_prompt_that_holds_its_evidence_and_its_question_reports_its_decoration(
        self, tmp_path: Path
    ) -> None:
        artifact = self._artifact()
        for question in artifact['questions']:
            question['deliveredPromptChars'] = (
                question['promptChars'] + len(question['question']) + 363
            )
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'prompt-overhead' in r.stdout
        assert '1 distinct decoration size(s) [363]' in r.stdout

    def test_an_absent_delivered_prompt_is_a_reading_and_not_a_zero(self, tmp_path: Path) -> None:
        # Every artifact before §13.231, and the reference pipeline's reports. Refusing them would
        # make the audit unusable on its own archive; defaulting them to `promptChars` would claim
        # the overhead was zero, which is a measurement nobody took.
        r = self._audit(tmp_path, self._artifact())
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'SKIP  prompt-overhead' in r.stdout
        assert 'only bounded by maxPromptChars minus promptChars' in r.stdout

    def test_evidence_larger_than_the_prompt_it_sits_in_fails(self, tmp_path: Path) -> None:
        # The substring cannot be longer than the string. A record that says otherwise has two
        # numbers read from two different prompts -- the shape §13.230.2 read as a contradiction
        # about what a field means rather than as two fields about different objects.
        artifact = self._artifact()
        for question in artifact['questions']:
            question['deliveredPromptChars'] = question['promptChars'] + len(question['question']) + 363
        artifact['questions'][0]['deliveredPromptChars'] = artifact['questions'][0]['promptChars'] - 1
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'more evidence than prompt' in r.stdout

    def test_a_prompt_that_cannot_hold_its_own_question_fails(self, tmp_path: Path) -> None:
        # Weaker than the evidence check by one term, and it is the term a producer is most likely to
        # measure somewhere else: a length taken from a different string than the one sent.
        artifact = self._artifact()
        for question in artifact['questions']:
            question['deliveredPromptChars'] = question['promptChars'] + len(question['question']) + 363
        artifact['questions'][0]['deliveredPromptChars'] = artifact['questions'][0]['promptChars'] + 1
        r = self._audit(tmp_path, artifact)
        assert r.returncode == 1
        assert 'cannot hold their own question' in r.stdout


def _spend_report(
    *,
    calls: int = 4_084,
    unpriced: int = 0,
    prompt: int = 46_900_000,
    completion: int = 210_000,
    cached: int = 32_000_000,
    runs: object = 4,
) -> dict:
    """A report carrying only what the spend readout reads.

    The block is the shape `attachLlmUsage` writes -- `UsageSnapshot` with no field renamed and none
    defaulted -- because the point of these tests is the arithmetic and the band, not the parse.
    """
    report = _synthetic_report()
    report['llmUsage'] = {
        'calls': calls,
        'unpricedCalls': unpriced,
        'promptTokens': prompt,
        'completionTokens': completion,
        'cacheHitPromptTokens': cached,
    }
    if runs is not None:
        report['runs'] = runs
    return report


class TestTheProviderSpend:
    """§13.140 registers the instrument; §13.147.3 registers what its cache share licenses."""

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), str(path), '--spend'],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_it_prints_the_numbers_the_artifact_states(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, _spend_report())
        assert r.returncode == 0, r.stderr
        assert '4,084' in r.stdout
        assert '46,900,000' in r.stdout
        assert '210,000' in r.stdout
        # The share is the one derived quantity: 32 of 46.9 million.
        assert '68.2%' in r.stdout, r.stdout

    def test_it_derives_the_per_pass_call_count_from_the_repetitions(self, tmp_path: Path) -> None:
        # 500 questions over two sides over four repetitions, beside the 4,084 calls recorded --
        # the excess is the retry and judge traffic, and stating both is what makes the excess
        # visible instead of implied.
        r = self._run(tmp_path, _spend_report())
        assert '4,000 answer calls of the 4,084' in r.stdout, r.stdout

    def test_a_report_without_runs_cannot_attribute_the_share(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, _spend_report(runs=None))
        assert r.returncode == 0, r.stderr
        assert 'cannot be attributed' in r.stdout

    @pytest.mark.parametrize(
        ('cached', 'expected'),
        [
            (0, 'under 5%'),
            (4_690_000, '5-20%'),  # 0.10 of the prompt
            (18_760_000, '20-60%'),  # 0.40
            (32_830_000, '60-80%'),  # 0.70
        ],
    )
    def test_the_share_is_read_against_the_registered_bands(
        self, tmp_path: Path, cached: int, expected: str
    ) -> None:
        r = self._run(tmp_path, _spend_report(cached=cached))
        assert r.returncode == 0, r.stderr
        assert expected in r.stdout, r.stdout

    def test_a_missing_block_is_an_absence_and_not_a_free_run(self, tmp_path: Path) -> None:
        report = _synthetic_report()
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'predates' in r.stderr

    @pytest.mark.parametrize(
        'block',
        [
            # A cache hit is a SUBSET of the prompt by construction, so a sum above it did not come
            # from this adapter.
            {'calls': 1, 'unpricedCalls': 0, 'promptTokens': 10, 'completionTokens': 1,
             'cacheHitPromptTokens': 11},
            # More unpriced calls than calls cannot arise from a counter incremented once per call.
            {'calls': 1, 'unpricedCalls': 2, 'promptTokens': 10, 'completionTokens': 1,
             'cacheHitPromptTokens': 0},
            {'calls': 1, 'unpricedCalls': 0, 'promptTokens': -1, 'completionTokens': 1,
             'cacheHitPromptTokens': 0},
            # Python's bool is an int: a producer that serialised a flag here must not read as a count.
            {'calls': True, 'unpricedCalls': 0, 'promptTokens': 10, 'completionTokens': 1,
             'cacheHitPromptTokens': 0},
        ],
    )
    def test_a_corrupt_block_is_refused_rather_than_printed(self, tmp_path: Path, block: dict) -> None:
        report = _synthetic_report()
        report['llmUsage'] = block
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'non-negative integer' in r.stderr or 'subset' in r.stderr or 'cannot be' in r.stderr


def _spend_report_with_sides(
    *,
    baseline_calls: int,
    feature_calls: int,
    total_calls: int,
    baseline_prompt: int = 2_659_336,
    feature_prompt: int = 28_211_410,
    total_prompt: int = 31_106_627,
) -> dict:
    """A report carrying both the total and the per-side split, which is what §13.189 added.

    The two totals are parameters rather than sums, because the case this fixture exists for is
    the one where they disagree: the judge, the phrasing stage and setup answer to neither arm.
    """
    # The cache total is set below the prompt total on purpose: the readout refuses a hit larger
    # than its own prompt, and a fixture that violates that would be testing the refusal.
    report = _spend_report(calls=total_calls, prompt=total_prompt, cached=26_800_000)
    report['usageBySide'] = {
        'baseline': {
            'calls': baseline_calls,
            'unpricedCalls': 0,
            'promptTokens': baseline_prompt,
            'completionTokens': 10_000,
            'cacheHitPromptTokens': 800_000,
        },
        'feature': {
            'calls': feature_calls,
            'unpricedCalls': 0,
            'promptTokens': feature_prompt,
            'completionTokens': 900_000,
            'cacheHitPromptTokens': 26_000_000,
        },
    }
    return report


class TestTheResidualNeitherArmSpent:
    """The judge, the phrasing stage and setup answer to neither side, and the split must say so.

    `report.ts` renders that residual on its own line (`neither arm (judge, phrasing, setup)`), so
    the number was never unrecorded. It was unread at the terminal, which is where the spend
    question is actually asked -- and the two dimensions disagree by an order of magnitude, so a
    readout that prints tokens alone shows a bill that looks complete and is short by one call in
    six. Run `41284575092`: 886 calls of 5,651 (15.7%) against 235,881 prompt tokens of 31.1M
    (0.8%), because a judge call carries about 266 prompt tokens against the feature arm's 13,600.
    """

    @staticmethod
    def _run(tmp_path: Path, report: dict, *flags: str) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), str(path), *flags],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_spend_prints_the_residual_in_calls_and_in_tokens(self, tmp_path: Path) -> None:
        report = _spend_report_with_sides(
            baseline_calls=2_690, feature_calls=2_075, total_calls=5_651
        )
        r = self._run(tmp_path, report, '--spend')
        assert r.returncode == 0, r.stderr
        assert 'by side' in r.stdout
        assert 'baseline 2,690 + feature 2,075 = 4,765 calls' in r.stdout
        # Both dimensions, because they differ by an order of magnitude and only one of them is
        # what a reader assumes when the readout prints tokens alone.
        assert '886 calls (15.7%)' in r.stdout
        assert '235,881 prompt tokens (0.8%)' in r.stdout

    def test_the_residual_names_where_it_comes_from(self, tmp_path: Path) -> None:
        # A residual with no attribution is a defect report; one that names the judge and the
        # phrasing stage is a design decision the reader can check against report.ts.
        report = _spend_report_with_sides(
            baseline_calls=2_690, feature_calls=2_075, total_calls=5_651
        )
        r = self._run(tmp_path, report, '--spend')
        assert 'judge' in r.stdout
        assert 'phrasing' in r.stdout

    @staticmethod
    def _auditable(split: dict | None) -> dict:
        """A small artifact that passes every other audit check, plus or minus the split.

        The three audit tests below need a run whose *other* fields are consistent: an artifact
        that fails `roster` would make the exit code say the same thing about two different
        checks, which is the confusion the spend row exists to avoid.
        """
        report = TestTheArtefactAudit()._artifact()
        report['llmUsage'] = {
            'calls': 5_651,
            'unpricedCalls': 0,
            'promptTokens': 31_106_627,
            'completionTokens': 2_368_373,
            'cacheHitPromptTokens': 26_800_000,
        }
        if split is not None:
            report['usageBySide'] = split
        return report

    def test_the_audit_passes_when_the_sides_are_a_subset_of_the_total(self, tmp_path: Path) -> None:
        report = self._auditable(_spend_report_with_sides(
            baseline_calls=2_690, feature_calls=2_075, total_calls=5_651
        )['usageBySide'])
        r = self._run(tmp_path, report, '--audit')
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'PASS  spend' in r.stdout

    def test_the_audit_fails_when_the_sides_exceed_the_total(self, tmp_path: Path) -> None:
        # Two ledgers cannot both have counted the same call unless one of them is not a subset.
        # This is the only shape the check treats as a contradiction.
        report = self._auditable(_spend_report_with_sides(
            baseline_calls=4_000, feature_calls=3_000, total_calls=5_651
        )['usageBySide'])
        r = self._run(tmp_path, report, '--audit')
        assert r.returncode == 1, r.stdout + r.stderr
        assert 'FAIL  spend' in r.stdout

    def test_an_artifact_with_no_split_is_skipped_and_says_why(self, tmp_path: Path) -> None:
        # Absence is not a partition of zero. A report that predates the split has nothing to
        # check, and printing PASS would claim it did.
        r = self._run(tmp_path, self._auditable(None), '--audit')
        assert 'SKIP  spend' in r.stdout
        assert 'predates' in r.stdout

    def test_the_side_total_is_read_from_the_artifact_rather_than_recomputed(self, tmp_path: Path) -> None:
        # The counters belong to the run. A tool that recomputed the split from `runs` would
        # print a number no artifact contains, which is how §13.38's un-re-derivable figure
        # happened in the first place.
        report = _spend_report_with_sides(
            baseline_calls=2_690, feature_calls=2_075, total_calls=5_651
        )
        r = self._run(tmp_path, report, '--spend')
        assert '4,765' in r.stdout
        assert '4,000' not in r.stdout.split('by side')[1].split('\n')[0]


class TestWhatTheProviderDidWithTheRequests:
    """`transportRetry` is the only field that says a run was throttled.

    `llmUsage` counts the calls that returned, so a call rejected six times and then served is
    one call there and seven requests on the wire. Before §13.216 no artifact in this campaign
    could tell the two apart, and run `41346610318` died on a `429` leaving twelve graded answers
    and no counter anywhere saying what had happened.

    These tests pin the three states the reader must not confuse: a run that was throttled, a run
    that never retried, and an artifact that predates the field. The fourth -- a block that is
    present and unreadable -- has to be its own answer, because "predates the field" is a false
    explanation for a field that is there.
    """

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--transport', str(path)],
            capture_output=True, text=True, check=False,
        )

    @staticmethod
    def _block(**overrides: object) -> dict:
        block = {
            'provider': 'run',
            'scope': 'process',
            'calls': 100,
            'attempts': 180,
            'retried': 80,
            'retriedCalls': 60,
            'cleanCalls': 40,
            'exhaustedCalls': 0,
            'refusedCalls': 0,
            'rateLimited': 80,
            'retryAfterHonoured': 0,
            'retryRate': 0.6,
        }
        block.update(overrides)
        return block

    def test_a_throttled_run_names_both_denominators(self, tmp_path: Path) -> None:
        # 80 of 180 requests against 60 of 100 calls. A reader given only one of the two cannot
        # tell "one call retried eighty times" from "eighty calls each retried once" -- and the
        # rate must be per CALL: dividing 80 retries by 100 calls would print 80.00%, which is the
        # rate of an event that happened eighty times, not the share of calls that had to retry.
        report = _synthetic_report()
        report['transportRetry'] = self._block()
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert '80.00%' not in r.stdout, r.stdout
        assert '60.00%' in r.stdout and '60 of 100 calls' in r.stdout, r.stdout
        assert 'throttled 80 of 180 requests' in r.stdout, r.stdout
        assert 'provider: run' in r.stdout and 'scope: process' in r.stdout, r.stdout

    def test_a_run_that_never_retried_says_so_rather_than_printing_zeroes(self, tmp_path: Path) -> None:
        report = _synthetic_report()
        report['transportRetry'] = self._block(
            attempts=100, retried=0, retriedCalls=0, cleanCalls=100, rateLimited=0,
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'nothing was throttled' in r.stdout, r.stdout
        assert 'the provider throttled' not in r.stdout

    def test_retries_without_a_rate_limit_are_a_different_finding(self, tmp_path: Path) -> None:
        # A 5xx is retried and is not a throttle. Reporting it as one would name a provider
        # behaviour that never happened.
        report = _synthetic_report()
        report['transportRetry'] = self._block(rateLimited=0, retryAfterHonoured=0)
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'none of them a 429' in r.stdout, r.stdout
        assert 'The provider was not throttling' in r.stdout

    def test_an_artifact_that_predates_the_field_is_refused(self, tmp_path: Path) -> None:
        report = _synthetic_report()
        report.pop('transportRetry', None)
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'no transportRetry block' in r.stderr
        assert 'predates the field' in r.stderr
        # And nothing is printed: a table of zeroes would be read as "nothing was throttled",
        # which is the one thing an old artifact cannot say.
        assert r.stdout.strip() == ''

    def test_zero_calls_is_reported_as_a_wiring_defect(self, tmp_path: Path) -> None:
        # The counters increment before the provider answers, so a graded run cannot reach zero.
        # Printing "nothing was throttled" here would hide a broken instrument.
        report = _synthetic_report()
        report['transportRetry'] = self._block(
            calls=0, attempts=0, retried=0, retriedCalls=0, cleanCalls=0, rateLimited=0,
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'NOT WIRED' in r.stdout, r.stdout
        assert 'nothing was throttled' not in r.stdout

    def test_a_partition_that_does_not_close_is_flagged(self, tmp_path: Path) -> None:
        report = _synthetic_report()
        report['transportRetry'] = self._block(cleanCalls=90, retriedCalls=5, exhaustedCalls=0)
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'NOT A PARTITION' in r.stdout, r.stdout
        assert '90 + 5 + 0 + 0 != 100' in r.stdout, r.stdout

    @pytest.mark.parametrize(
        'block',
        [
            {'calls': True},                       # bool is an int: a flag must not read as 1
            {'calls': '100'},                      # a string is not a count
            {'calls': -1},                         # a negative count did not come from a counter
            {'retried': 1.5},                      # a rate is not a count
            {'rateLimited': None},                 # JSON null is not zero
        ],
    )
    def test_a_corrupt_block_is_a_producer_defect_not_an_old_artifact(
        self, tmp_path: Path, block: dict
    ) -> None:
        report = _synthetic_report()
        report['transportRetry'] = {**self._block(), **block}
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'present and unreadable' in r.stderr, r.stderr
        assert 'predates the field' not in r.stderr


class TestTheClassThatWasMissing:
    """`refusedCalls` is the fourth class, and its absence inverted a run's meaning.

    `41393748964` reported `retried: 0`, `rateLimited: 0`, `cleanCalls: 2892` and then died of
    `LLM request failed: 429`. Every number was produced by the retry layer and every one of
    them was, in isolation, true -- and together they said "nothing was throttled, every call
    was served first time" about a process that was ending. The class that was missing is the
    one that names it: a call answered `429` whose retry the ladder declined.

    Absence has to keep its single meaning, which is why the field is optional on this side:
    every artifact written before this round lacks it, and those records are the ones a failure
    investigation actually reads.
    """

    @staticmethod
    def _run(tmp_path: Path, block: dict) -> 'subprocess.CompletedProcess[str]':
        # A whole report, not a lone block: `--transport` reads a finished artifact, and a bare
        # `{"transportRetry": ...}` is refused a layer earlier for having no roster -- a true
        # sentence about a file this test never meant to describe.
        report = _synthetic_report()
        report['transportRetry'] = block
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--transport', str(path)],
            capture_output=True, text=True, check=False,
        )

    @staticmethod
    def _block(**overrides: object) -> dict:
        block = {
            'provider': 'run',
            'scope': 'process',
            'calls': 100,
            'attempts': 100,
            'retried': 0,
            'rateLimited': 0,
            'retryAfterHonoured': 0,
            'retriedCalls': 0,
            'cleanCalls': 100,
            'exhaustedCalls': 0,
            'refusedCalls': 0,
            'retryRate': 0,
        }
        block.update(overrides)
        return block

    def test_the_count_is_printed_when_the_artifact_carries_it(self, tmp_path: Path) -> None:
        r = self._run(tmp_path, self._block(cleanCalls=99, refusedCalls=1, rateLimited=1))
        assert r.returncode == 0, r.stderr
        assert 'retries the ladder declined' in r.stdout
        assert 'NOT A PARTITION' not in r.stdout

    def test_absence_is_a_reading_and_not_a_zero(self, tmp_path: Path) -> None:
        # The archive case. Printing `0` for a field the record does not have would be the same
        # defect the field exists to fix, one level up.
        block = self._block()
        block.pop('refusedCalls')
        r = self._run(tmp_path, block)
        assert r.returncode == 0, r.stderr
        assert 'predates' in r.stdout, r.stdout
        assert 'NOT A PARTITION' not in r.stdout

    def test_a_partition_that_does_not_close_says_so(self, tmp_path: Path) -> None:
        # With the fourth class present the identity has four terms, and a reader who counts
        # three would call a correct artifact broken.
        r = self._run(tmp_path, self._block(cleanCalls=90, retriedCalls=5, refusedCalls=1))
        assert r.returncode == 0, r.stderr
        assert 'NOT A PARTITION: 90 + 5 + 0 + 1 != 100' in r.stdout, r.stdout

    def test_a_refused_count_that_is_not_a_count_is_corruption(self, tmp_path: Path) -> None:
        # A bool is an int in Python, and a producer that wrote `true` reported a flag where a
        # count belongs. That is the block being unreadable, not a run that refused nothing.
        r = self._run(tmp_path, self._block(refusedCalls=True))
        assert r.returncode == 2
        # `--transport` reports a corrupt block on stderr and exits 2; the extent of a partial
        # is printed on stdout, but this mode has no extent to keep.
        assert 'producer defect' in r.stderr, r.stderr
        assert r.stdout.strip() == '', r.stdout


class TestWhatAFailedRunLeftBehind:
    """`--partial` reads the one artifact a failed run produces, and it is the only one.

    `41346610318` died on a `429` at question 13 of 20. The report reader could not say anything
    about it, because a run that dies writes no report: the file that exists is
    `benchmark-cortex-memory-partial.json`. Until this mode existed, the counters the previous
    commit attached to that record had no reader in the pipeline at all -- a field with no reader
    is the same defect as no field, one commit later.

    The fixtures are the archived records rather than invented ones, because the two shapes that
    matter are both in the archives: `41346610318` (a complete baseline, twelve of twenty on the
    feature side, no counters) and `38941095220` (a failure in repetition 1, six keys, no
    `completed`, and two thousand graded answers that were in memory and were never written).
    """

    @staticmethod
    def _run(tmp_path: Path, record: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'benchmark-cortex-memory-partial.json'
        path.write_text(json.dumps(record), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--partial', str(path)],
            capture_output=True, text=True, check=False,
        )

    @staticmethod
    def _record(**overrides: object) -> dict:
        """`41346610318`'s own record, key for key."""
        record = {
            'system': 'cortex-memory',
            'reached': 12,
            'total': 20,
            'run': 0,
            'baselineAnswers': [f'baseline-{i}' for i in range(20)],
            'featureAnswers': [f'feature-{i}' for i in range(12)],
            'completed': [],
        }
        record.update(overrides)
        return record

    def test_the_extent_is_printed_as_a_share_and_not_as_a_count(self, tmp_path: Path) -> None:
        # 12 of 20 is the number the failed artifact could always have given, and nobody read,
        # because the reader took a report path. The share matters: "12" alone is unreadable
        # without knowing whether the dataset is 20 or 500.
        r = self._run(tmp_path, self._record())
        assert r.returncode == 0, r.stderr
        assert 'reached: 12 of 20 questions (60.0% of it)' in r.stdout, r.stdout
        assert 'answers kept -- baseline: 20, feature: 12' in r.stdout, r.stdout
        assert 'died on: cortex-memory, repetition 0' in r.stdout, r.stdout

    def test_the_readings_a_partial_must_not_offer_are_named(self, tmp_path: Path) -> None:
        # The three subtractions. Each produces a number that looks like a measurement -- the
        # baseline here is complete, so scoring it alone yields a real rate that belongs to no
        # arm -- so the section says which are absent and why, instead of leaving silence.
        r = self._run(tmp_path, self._record())
        assert r.returncode == 0, r.stderr
        assert 'ungraded' in r.stdout, r.stdout
        assert 'delta' in r.stdout and 'never happened' in r.stdout, r.stdout
        assert '0/0' in r.stdout, r.stdout
        # And no accuracy is printed, because none can be: there is no `accuracy` string anywhere
        # in this block, so a reader cannot take one away from it.
        assert 'accuracy:' not in r.stdout, r.stdout

    def test_a_complete_report_is_refused_rather_than_read_as_an_empty_partial(
        self, tmp_path: Path
    ) -> None:
        # The dangerous direction. A report has no `reached`, so a lenient reader would print
        # "0 of 0" for a run that answered every question -- the same class of error as a table
        # of zeroes standing in for "not measured".
        r = self._run(tmp_path, _synthetic_report())
        assert r.returncode == 2
        assert 'this is a complete report' in r.stderr, r.stderr
        assert r.stdout.strip() == '', r.stdout

    def test_an_artifact_without_completed_still_says_how_many_repetitions_finished(
        self, tmp_path: Path
    ) -> None:
        # `cortex-run-38941095220-partial.json` exactly: `run: 1`, no `completed`. The ordinal is
        # enough to prove repetition 0 finished on both sides, and the honest sentence says both
        # halves -- that it finished, and that its answers are not in this file.
        record = self._record(
            system='reference-pipeline', reached=390, total=500, run=1,
            baselineAnswers=[f'b{i}' for i in range(390)], featureAnswers=[],
        )
        record.pop('completed')
        r = self._run(tmp_path, record)
        assert r.returncode == 0, r.stderr
        assert '78.0% of it' in r.stdout, r.stdout
        assert 'repetitions finished before it: 1' in r.stdout, r.stdout
        assert '0..0 completed on both sides' in r.stdout, r.stdout
        assert 'NOT in this record' in r.stdout, r.stdout
        assert 'not recorded' not in r.stdout, r.stdout

    def test_a_record_without_completed_and_without_a_second_repetition_says_not_recorded(
        self, tmp_path: Path
    ) -> None:
        # The other half of the branch: at `run: 0` there is nothing to infer, so the reader must
        # not invent "0 finished" -- the field is absent, and absence is not zero.
        record = self._record()
        record.pop('completed')
        r = self._run(tmp_path, record)
        assert r.returncode == 0, r.stderr
        assert 'not recorded' in r.stdout and 'predates the field' in r.stdout, r.stdout
        assert 'repetitions finished before it: 0' not in r.stdout, r.stdout

    def test_completed_repetitions_are_listed_with_their_answer_counts(
        self, tmp_path: Path
    ) -> None:
        # A finished repetition is a complete paired vector. Printing only the count would hide
        # what it holds; printing the pair per repetition is what makes `38520676669`'s three-hour
        # loss legible.
        record = self._record(
            run=2,
            completed=[
                {'run': 0, 'baselineAnswers': ['a', 'b', 'c'], 'featureAnswers': ['a', 'b', 'c']},
                {'run': 1, 'baselineAnswers': ['a', 'b', 'c'], 'featureAnswers': ['a', 'b', 'c']},
            ],
        )
        r = self._run(tmp_path, record)
        assert r.returncode == 0, r.stderr
        assert 'repetitions finished before it: 2' in r.stdout, r.stdout
        assert 'run 0: 3 + 3 answers' in r.stdout and 'run 1: 3 + 3 answers' in r.stdout, r.stdout

    @pytest.mark.parametrize('completed', ['not-a-list', [42], [{'run': 0}], [{'baselineAnswers': []}]])
    def test_a_completed_block_that_cannot_be_read_is_a_defect_not_a_zero(
        self, tmp_path: Path, completed: object
    ) -> None:
        r = self._run(tmp_path, self._record(completed=completed))
        assert r.returncode == 2
        assert 'completed' in r.stderr, r.stderr

    def test_counters_absent_are_an_absence_and_never_a_zero(self, tmp_path: Path) -> None:
        # The record from `41346610318` has no `transportRetry` because it predates it. The
        # sentence has to say that, because the alternative reading -- "nothing was throttled" --
        # is the exact opposite of what happened to that run.
        r = self._run(tmp_path, self._record())
        assert r.returncode == 0, r.stderr
        assert 'not in this record' in r.stdout and 'predates the field' in r.stdout, r.stdout
        assert 'nothing was throttled' not in r.stdout, r.stdout

    def test_counters_present_are_read_with_the_same_three_readings(self, tmp_path: Path) -> None:
        # The mode for the artifact the NEXT failure will leave. It reuses `transport_section`
        # rather than reimplementing it, so the throttle / retried-without-429 / clean readings
        # cannot drift between the report reader and this one.
        record = self._record(
            transportRetry={
                'provider': 'run', 'scope': 'process', 'calls': 100, 'attempts': 180,
                'retried': 80, 'retriedCalls': 60, 'cleanCalls': 40, 'exhaustedCalls': 0,
                'rateLimited': 80, 'retryAfterHonoured': 0, 'retryRate': 0.6,
            }
        )
        r = self._run(tmp_path, record)
        assert r.returncode == 0, r.stderr
        assert 'throttled 80 of 180 requests' in r.stdout, r.stdout
        assert 'provider: run' in r.stdout, r.stdout

    def test_a_corrupt_counter_block_is_a_defect_and_does_not_exit_zero(
        self, tmp_path: Path
    ) -> None:
        # The extent is legible and the counters are not. Exit 0 would say the record was read
        # cleanly; the whole purpose of this record is to explain a failure, so an unreadable
        # counter block on it is a producer defect that must be visible in the exit code.
        record = self._record(
            transportRetry={
                'provider': 'run', 'scope': 'process', 'calls': True, 'attempts': 1,
                'retried': 0, 'retriedCalls': 0, 'cleanCalls': 1, 'exhaustedCalls': 0,
                'rateLimited': 0, 'retryAfterHonoured': 0, 'retryRate': 0,
            }
        )
        r = self._run(tmp_path, record)
        assert r.returncode == 2, r.stdout
        assert 'PRESENT AND UNREADABLE' in r.stdout, r.stdout
        # The extent is still printed: the run's progress is real and is not withheld because a
        # different field is broken.
        assert 'reached: 12 of 20' in r.stdout, r.stdout
        assert 'predates the field' not in r.stdout, r.stdout

    @pytest.mark.parametrize(
        'overrides',
        [
            {'reached': True},                     # bool is an int: a flag must not read as 1
            {'reached': -1},                       # a negative count did not come from a counter
            {'total': '20'},                       # a string is not a count
            {'run': 1.5},                          # an ordinal is a whole number
            {'baselineAnswers': 'twenty answers'},  # not a list
            {'featureAnswers': None},              # JSON null is not an empty list
        ],
    )
    def test_an_unreadable_extent_is_refused(self, tmp_path: Path, overrides: dict) -> None:
        r = self._run(tmp_path, self._record(**overrides))
        assert r.returncode == 2
        assert 'extent is unreadable' in r.stderr, r.stderr

    @pytest.mark.parametrize(
        'missing',
        ['system', 'reached', 'total', 'run', 'baselineAnswers', 'featureAnswers'],
    )
    def test_every_required_key_is_named_when_it_is_missing(
        self, tmp_path: Path, missing: str
    ) -> None:
        record = self._record()
        record.pop(missing)
        r = self._run(tmp_path, record)
        assert r.returncode == 2
        assert missing in r.stderr, r.stderr

    def test_an_empty_system_is_refused_rather_than_printed_as_a_blank_side(
        self, tmp_path: Path
    ) -> None:
        r = self._run(tmp_path, self._record(system=''))
        assert r.returncode == 2
        assert 'no side to attribute' in r.stderr, r.stderr

    def test_a_dataset_with_no_questions_does_not_divide_by_zero(self, tmp_path: Path) -> None:
        # `total: 0` is a legal count and an illegal denominator. The sentence replaces the share
        # rather than the share crashing the readout of a failed run.
        r = self._run(tmp_path, self._record(total=0, reached=0, baselineAnswers=[], featureAnswers=[]))
        assert r.returncode == 0, r.stderr
        assert 'no questions in the dataset' in r.stdout, r.stdout


    def test_the_bill_a_failed_run_ran_up_can_be_read_from_the_failure_record(
        self, tmp_path: Path
    ) -> None:
        """`--spend` on the one artifact a dead run produces.

        Run `43866639154` is why this exists. Two hours, repetition 3 of 8, 432 graded answers in
        memory, and the workflow's spend step exited 2 with `[Errno 2] No such file or directory` --
        so the run could be described as having died and not as having cost anything. A budget that
        cannot price its failures is not a budget, and the numbers were in the process the whole time.

        The divisor is the part worth pinning: a partial states `run` (the ordinal that died) rather
        than `runs`, and `--spend` used to attribute nothing without `runs`. Reading `completed` is
        what turns the bill into a per-pass figure -- the same three repetitions the partial reader
        prints, from the same field.
        """
        record = self._record(
            run=3,
            completed=[
                {'run': 0, 'baselineAnswers': ['a'], 'featureAnswers': ['a']},
                {'run': 1, 'baselineAnswers': ['a'], 'featureAnswers': ['a']},
                {'run': 2, 'baselineAnswers': ['a'], 'featureAnswers': ['a']},
            ],
            llmUsage={
                'calls': 15571,
                'unpricedCalls': 0,
                'promptTokens': 9_100_000,
                'completionTokens': 320_000,
                'cacheHitPromptTokens': 7_400_000,
            },
        )
        path = tmp_path / 'benchmark-cortex-memory-partial.json'
        path.write_text(json.dumps(record), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), '--spend', str(path)],
            capture_output=True, text=True, check=False,
        )
        assert r.returncode == 0, r.stderr
        assert 'calls        15,571' in r.stdout, r.stdout
        assert '9,100,000 tokens' in r.stdout, r.stdout
        # Three finished repetitions, from `completed`, not from a `runs` field the record cannot have.
        assert 'repetitions  3,' in r.stdout, r.stdout

    def test_a_failure_record_without_a_bill_says_so_rather_than_reading_as_free(
        self, tmp_path: Path
    ) -> None:
        """Absence is not zero, on the failure record too.

        `41346610318` predates `llmUsage`, and a record that prints nothing for spend reads as a run
        that cost nothing -- which is the opposite of what a 429-dying run did.
        """
        path = tmp_path / 'benchmark-cortex-memory-partial.json'
        path.write_text(json.dumps(self._record()), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), '--spend', str(path)],
            capture_output=True, text=True, check=False,
        )
        assert r.returncode == 2
        assert 'no llmUsage block' in r.stderr, r.stderr
        assert 'neither is a zero-spend run' in r.stderr, r.stderr

    def test_a_failure_record_is_still_refused_by_the_roster_guard_for_its_own_modes(
        self, tmp_path: Path
    ) -> None:
        """`--spend` moved before the guard and nothing else did.

        The guard exists because the per-question modes need a roster a partial cannot have. Moving
        `--spend` past it is licensed by `--spend` needing only the bill; moving the others would
        turn a true refusal into a crash on a missing key.
        """
        path = tmp_path / 'benchmark-cortex-memory-partial.json'
        path.write_text(json.dumps(self._record(llmUsage=self._usage())), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), '--coverage', str(path)],
            capture_output=True, text=True, check=False,
        )
        assert r.returncode == 2
        assert 'no per-question roster and no ablation block' in r.stderr, r.stderr

    @staticmethod
    def _usage() -> dict:
        return {
            'calls': 1, 'unpricedCalls': 0, 'promptTokens': 1,
            'completionTokens': 1, 'cacheHitPromptTokens': 0,
        }



class TestTheCoverageSplit:
    """`--split`: a question is full when every gold turn the pool surfaced reached the window.

    §13.243.2 chose the next MR experiment from this partition and computed it with an
    uncommitted script. Reading the same two runs through `--coverage` instead gives a different
    partition -- `--coverage` bands `carried / total`, this splits on where the **surfaced** gold
    sat -- and on run `41773546221` the two disagree by seven questions and by an entirely
    different account of what limits the route. So the definition is a mode with a test.
    """

    def _report(self, questions: list[dict]) -> dict:
        return {
            'dataset': 'longmemeval',
            'questionCount': len(questions),
            'questions': questions,
            'baseline': {'system': 'reference-pipeline', 'metrics': {'accuracy': 0.5}},
            'feature': {'system': 'cortex-memory', 'metrics': {'accuracy': 0.5}},
            'ablation': {'delta': 0.0},
            'runs': 4,
        }

    def _question(
        self,
        identifier: str,
        ranks: list[int],
        turns: int,
        correct: bool,
        capability: str = 'MR',
    ) -> dict:
        return {
            'questionId': identifier,
            'capability': capability,
            'correct': correct,
            'answer': '2' if correct else '1',
            'rawOutput': '2' if correct else '1',
            'groundTruth': '2',
            'goldOverlap': {'carried': 1, 'total': 2, 'pool': 2, 'goldRanks': ranks},
            'windowComposition': {'turns': turns, 'offered': turns, 'offeredChars': 0, 'unscoredChars': 0},
        }

    def _run(self, tmp_path: Path, report: dict):
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--split', str(path)],
            capture_output=True,
            text=True,
            check=False,
        )

    @staticmethod
    def _row(stdout: str, capability: str = 'MR') -> list[str]:
        """The row's fields, positionally: cap, n, acc, full n, full acc, part n, part acc, depth."""
        line = next(row for row in stdout.splitlines() if row.split() and row.split()[0] == capability)
        return line.split()

    def test_a_surfaced_gold_turn_outside_the_window_is_partial(self, tmp_path: Path) -> None:
        # ranks [4, 30], window 10: retrieval offered both, the room held one. That is the
        # population a room change can move, and it must read as partial rather than as an
        # ordinary miss.
        report = self._report([self._question('p', [4, 30], 10, correct=True)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert fields[1] == '1'  # the roster
        assert fields[3] == '0'  # full: none
        assert fields[5] == '1'  # partial: the one question
        assert fields[6] == '100.00%'  # and its accuracy, beside its own denominator

    def test_a_gold_turn_the_pool_never_surfaced_is_neither(self, tmp_path: Path) -> None:
        # `-1` means the ranking never reached it. A wider room cannot fix that and a better ask
        # cannot either, so folding it into "partial" would price a pool change as a reading
        # change and make the band mean two things.
        report = self._report([self._question('u', [-1, -1], 10, correct=False)])
        r = self._run(tmp_path, report)
        assert r.returncode == 2
        assert 'goldRanks' in r.stderr

    def test_a_record_without_a_window_is_not_read_as_full(self, tmp_path: Path) -> None:
        broken = self._question('b', [1], 10, correct=True)
        broken['windowComposition'].pop('turns')
        r = self._run(tmp_path, self._report([broken]))
        assert r.returncode == 2
        assert 'windowComposition.turns' in r.stderr

    def test_the_two_halves_are_reported_separately_and_sum_to_the_roster(
        self, tmp_path: Path
    ) -> None:
        report = self._report(
            [
                self._question('f1', [1], 10, correct=True),
                self._question('f2', [2], 10, correct=False),
                self._question('p1', [1, 40], 10, correct=True),
                self._question('p2', [1, 40], 10, correct=False),
            ]
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert fields[1] == '4'  # roster
        assert (fields[3], fields[5]) == ('2', '2')  # the halves partition it
        # each half printed beside its own denominator, and neither inherits the roster's
        assert fields[2] == '50.00%' and fields[4] == '50.00%' and fields[6] == '50.00%'

    def test_the_split_refuses_a_report_with_no_ranks_at_all(self, tmp_path: Path) -> None:
        question = self._question('n', [1], 10, correct=True)
        question.pop('goldOverlap')
        r = self._run(tmp_path, self._report([question]))
        assert r.returncode == 2
        assert 'both' in r.stderr


class TestTheRoomSimulation:
    """`--room`: what a smaller `maxPromptChars` would have done, as a prefix of the window.

    §13.249 ran this by hand and it closed the "shrink the budget" reading of the token axis with a
    −17.0-point reachability loss. That number decided the next registration, so it belongs in a tool
    with a test rather than in a paragraph — the same rule §13.44 applied to the coverage table, and
    the same failure §13.243.2 paid for when it did not.
    """

    def _report(self, questions: list[dict]) -> dict:
        return {
            'dataset': 'longmemeval',
            'questionCount': len(questions),
            'questions': questions,
            'baseline': {'system': 'reference-pipeline', 'metrics': {'accuracy': 0.5}},
            'feature': {'system': 'cortex-memory', 'metrics': {'accuracy': 0.5}},
            'ablation': {'delta': 0.0},
            'runs': 4,
        }

    def _question(
        self,
        identifier: str,
        texts: list[str],
        ranks: list[int],
        overhead: int = 100,
        capability: str = 'MR',
    ) -> dict:
        return {
            'questionId': identifier,
            'capability': capability,
            'correct': True,
            'answer': '2',
            'rawOutput': '2',
            'groundTruth': '2',
            'promptChars': overhead + sum(len(text) for text in texts),
            'turns': [{'index': index, 'text': text} for index, text in enumerate(texts)],
            'goldOverlap': {
                'carried': 1,
                'total': 2,
                'pool': 2,
                'goldRanks': ranks,
            },
            'windowComposition': {
                'turns': len(texts),
                'offered': len(texts),
                'offeredChars': sum(len(text) for text in texts),
                'unscoredChars': 0,
            },
        }

    def _run(self, tmp_path: Path, report: dict, target: int):
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--room', str(target), str(path)],
            capture_output=True,
            text=True,
            check=False,
        )

    @staticmethod
    def _row(stdout: str, capability: str = 'MR') -> list[str]:
        line = next(row for row in stdout.splitlines() if row.split() and row.split()[0] == capability)
        return line.split()

    def test_a_room_that_fits_everything_changes_nothing(self, tmp_path: Path) -> None:
        # 4 turns of 50 characters with the gold at ranks 0 and 3: a 400-character room holds all of
        # them, so the simulation must report 100% at both ends and spend what was spent.
        report = self._report([self._question('fits', ['a' * 50] * 4, [0, 3])])
        r = self._run(tmp_path, report, 400)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert fields[1] == '1'
        assert fields[2] == '100.0%'  # reach@now
        assert fields[3] == '100.0%'  # reach@target
        assert fields[4] == '300'  # 4 x 50 + 100 overhead

    def test_a_room_that_cuts_reports_the_loss_rather_than_a_zero(self, tmp_path: Path) -> None:
        # A 200-character room is 100 of overhead plus two turns, so the gold at rank 3 is gone.
        # The answer is reachability 0% at the target and 100% now -- a loss with its direction
        # visible, not a single number that could be read either way.
        report = self._report([self._question('cut', ['a' * 50] * 4, [0, 3])])
        r = self._run(tmp_path, report, 200)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert fields[2] == '100.0%'
        assert fields[3] == '0.0%'

    def test_the_oracle_prices_the_gold_s_own_depth(self, tmp_path: Path) -> None:
        # gold at rank 2 of 4 turns: the oracle is three turns plus overhead -- 250 -- against the 300
        # actually spent on four. The ratio is the saving a perfect depth rule would have taken here,
        # which is the number gate 3 of §13.249.4 scores a real rule against.
        report = self._report([self._question('o', ['a' * 50] * 4, [2])])
        r = self._run(tmp_path, report, 400)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert fields[5] == '250'  # 3 x 50 + 100
        assert fields[6] == '0.83x'  # 250 needed against 300 spent

    def test_a_question_whose_gold_the_pool_never_surfaced_is_excluded(self, tmp_path: Path) -> None:
        # `-1` everywhere means the ranking never reached the gold, so no room setting is a
        # counterfactual for it. Counting it would make reach@target fall for a reason the room
        # cannot cause.
        report = self._report([self._question('never', ['a' * 50] * 4, [-1, -1])])
        r = self._run(tmp_path, report, 100)
        assert r.returncode == 2
        assert 'goldRanks' in r.stderr

    def test_a_record_without_turn_text_is_refused_rather_than_priced_at_zero(
        self, tmp_path: Path
    ) -> None:
        # The simulation reads the window's own bytes. A record that carries counts instead of text
        # cannot be simulated, and pricing it at zero would report a perfect saving.
        broken = self._question('b', ['a' * 50] * 4, [0])
        broken['turns'] = [{'index': 0}]
        r = self._run(tmp_path, self._report([broken]), 400)
        assert r.returncode == 2
        assert 'turn list with text' in r.stderr


class TestTheCoverageSplitLabel:
    """`--split`'s label says more than its definition supports, and the gap is printed.

    §13.243.2 chose an MR experiment from this table (75 full / 46 partial), and §13.252.5 later
    split the 46 into two populations without noticing that the better half had delivered every gold
    turn. `partial` means "the window did not cover the ranking's prefix"; the window is not a
    prefix of the ranking and unscored gold is admitted by leftover room, so the label can be true
    while nothing is missing (§13.253.2). A reader comparing this table against `--strata` is owed
    the count rather than a footnote.
    """

    def _report(self, questions: list[dict]) -> dict:
        return {
            'dataset': 'longmemeval',
            'questionCount': len(questions),
            'questions': questions,
            'baseline': {'system': 'reference-pipeline', 'metrics': {'accuracy': 0.5}},
            'feature': {'system': 'cortex-memory', 'metrics': {'accuracy': 0.5}},
            'ablation': {'delta': 0.0},
            'runs': 4,
        }

    def _question(self, identifier: str, ranks: list[int], turns: int, carried: int) -> dict:
        return {
            'questionId': identifier,
            'capability': 'MR',
            'correct': True,
            'answer': '2',
            'rawOutput': '2',
            'groundTruth': '2',
            'goldOverlap': {'carried': carried, 'total': 2, 'pool': 2, 'goldRanks': ranks},
            'windowComposition': {'turns': turns, 'offered': turns, 'offeredChars': 0, 'unscoredChars': 0},
        }

    def test_a_partial_question_that_delivered_everything_is_counted(self, tmp_path: Path) -> None:
        # rank 40 against ten delivered turns, with `carried == total`: the label is "partial" and
        # the evidence is whole. Counting it is the only way a reader can see that the label and the
        # measurement disagree for this record.
        report = self._report(
            [
                self._question('partial-but-whole', [1, 40], 10, carried=2),
                self._question('partial-and-short', [1, 40], 10, carried=1),
            ]
        )
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), '--split', str(path)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert r.returncode == 0, r.stderr
        assert '1 of 2 partial questions delivered every gold turn anyway' in r.stdout


class TestTheStrata:
    """`--strata`: what a question is missing, and whether the artifact can say *which* gold.

    The first version of this table read delivery off `goldRanks` -- `rank < turns` was taken as "the
    window held it" and `rank < 0` as "the reader did not get it". On `41860773768` those two
    readings are wrong for 48 and 16 questions respectively: the window is not a prefix of the
    ranking, so a delivered gold can sit beyond `turns`, and a gold the ranking never scored can be
    admitted by leftover room. `carried` is the delivery count; the rank array answers a different
    question. Every test below pins one of the four states against that distinction.
    """

    def _report(self, questions: list[dict]) -> dict:
        return {
            'dataset': 'longmemeval',
            'questionCount': len(questions),
            'questions': questions,
            'baseline': {'system': 'reference-pipeline', 'metrics': {'accuracy': 0.5}},
            'feature': {'system': 'cortex-memory', 'metrics': {'accuracy': 0.5}},
            'ablation': {'delta': 0.0},
            'runs': 4,
        }

    def _question(
        self,
        identifier: str,
        ranks: list[int],
        turns: int,
        correct: bool,
        capability: str = 'MR',
        delivered: list[bool] | None = None,
        carried: int | None = None,
    ) -> dict:
        overlap: dict = {
            'carried': sum(1 for flag in delivered if flag)
            if delivered is not None
            else (carried if carried is not None else sum(1 for rank in ranks if rank >= 0)),
            'total': len(ranks),
            'pool': sum(1 for rank in ranks if rank >= 0),
            'goldRanks': ranks,
        }
        if delivered is not None:
            overlap['goldDelivered'] = delivered
        return {
            'questionId': identifier,
            'capability': capability,
            'correct': correct,
            'answer': '2' if correct else '1',
            'rawOutput': '2' if correct else '1',
            'groundTruth': '2',
            'goldOverlap': overlap,
            'windowComposition': {'turns': turns, 'offered': turns, 'offeredChars': 0, 'unscoredChars': 0},
        }

    def _run(self, tmp_path: Path, report: dict):
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--strata', str(path)],
            capture_output=True,
            text=True,
            check=False,
        )

    @staticmethod
    def _row(stdout: str, capability: str = 'MR') -> list[str]:
        """capability, n, complete n, complete acc, room-cut n, acc, unsurfaced n, acc, undecidable n, acc, reach."""
        line = next(row for row in stdout.splitlines() if row.split() and row.split()[0] == capability)
        return line.split()

    def test_a_delivered_gold_ranked_beyond_the_window_is_complete_not_depth_limited(
        self, tmp_path: Path
    ) -> None:
        # The 48-question defect, as one record: `turns` counts delivered turns including unscored
        # ones, and admission skips a turn that does not fit, so rank 30 with 10 delivered turns is
        # a gold that arrived after a cheaper one was cut. Nothing is missing here, and the old rule
        # put every such question in the population a depth treatment was meant to target.
        report = self._report(
            [self._question('d', [4, 30], 10, correct=True, delivered=[True, True])]
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert (fields[2], fields[4], fields[6]) == ('1', '0', '0')

    def test_a_delivered_gold_the_ranking_never_surfaced_is_complete_not_pool_missing(
        self, tmp_path: Path
    ) -> None:
        # The 16-question defect. `rank < 0` means the ranking did not score it; the room can still
        # buy it, and then the question is answered from evidence that is whole. Filing it under
        # "the ranking missed" prices a room repair as a ranking repair.
        report = self._report([self._question('p', [4, -1], 10, correct=True, delivered=[True, True])])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert (fields[2], fields[4], fields[6]) == ('1', '0', '0')

    def test_a_missing_gold_the_ranking_surfaced_is_room_cut(self, tmp_path: Path) -> None:
        # Every gold was offered; one did not arrive. That is the only population a deeper window
        # can change, and it is the one the depth hypothesis has to be judged on.
        report = self._report(
            [self._question('r', [4, 40], 10, correct=True, delivered=[True, False])]
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert (fields[2], fields[4], fields[6]) == ('0', '1', '0')

    def test_a_missing_gold_the_ranking_never_surfaced_is_unsurfaced(self, tmp_path: Path) -> None:
        # The one state that needs `goldDelivered`: the record has both an unsurfaced gold and an
        # undelivered gold, and only the flags say they are the same turn. Without them the two
        # facts coexist and the intersection is unobservable -- that is the next test.
        report = self._report(
            [self._question('u', [4, -1], 10, correct=False, delivered=[True, False])]
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert (fields[2], fields[4], fields[6]) == ('0', '0', '1')

    def test_without_the_delivery_flags_the_two_missing_states_are_undecidable(
        self, tmp_path: Path
    ) -> None:
        # An archived artifact. `carried = 1` and `total = 2` say a gold is missing; `ranks` has a
        # `-1` so some gold was never surfaced; nothing says the two are the same gold. The tool
        # reports that it cannot tell rather than picking the more quotable of the two.
        report = self._report([self._question('a', [4, -1], 10, correct=True, carried=1)])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert (fields[2], fields[4], fields[6], fields[8]) == ('0', '0', '0', '1')
        assert 'predate goldDelivered' in r.stdout

    def test_a_complete_row_prints_no_undecidable_warning(self, tmp_path: Path) -> None:
        # The warning is about an instrument gap in the artifact. On an artifact that closed it the
        # line would be a claim about a state no record is in.
        report = self._report([self._question('c', [1], 10, correct=True, delivered=[True])])
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'predate goldDelivered' not in r.stdout

    def test_each_stratum_is_reported_beside_its_own_accuracy(self, tmp_path: Path) -> None:
        # Two per stratum, one correct in each: an accuracy inherited from the roster would read 60%
        # beside all four and be wrong for all four.
        report = self._report(
            [
                self._question('c1', [1], 10, correct=True, delivered=[True]),
                self._question('c2', [1], 10, correct=False, delivered=[True]),
                self._question('r1', [1, 40], 10, correct=True, delivered=[True, False]),
                self._question('r2', [1, 40], 10, correct=False, delivered=[True, False]),
                self._question('u1', [1, -1], 10, correct=True, delivered=[True, False]),
                self._question('u2', [1, -1], 10, correct=False, delivered=[True, False]),
                self._question('a1', [1, -1], 10, correct=True, carried=1),
                self._question('a2', [1, -1], 10, correct=False, carried=1),
            ]
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        fields = self._row(r.stdout)
        assert fields[1] == '8'
        for offset in (2, 4, 6, 8):
            assert (fields[offset], fields[offset + 1]) == ('2', '50.00%')
        # reach counts the four rows whose every gold was surfaced, at any depth: the two complete
        # and the two room-cut. The two unsurfaced and the two undecidable carry a `-1`.
        assert fields[10] == '50.0%'

    def test_reach_counts_surfacing_and_not_delivery(self, tmp_path: Path) -> None:
        # A room-cut question has all its gold surfaced and not all of it delivered: reach is about
        # the pool, so it counts here, and the two states must not be confused in the column that
        # the depth question was originally asked with.
        report = self._report(
            [
                self._question('r', [1, 40], 10, correct=True, delivered=[True, False]),
                self._question('u', [1, -1], 10, correct=True, delivered=[True, False]),
            ]
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert self._row(r.stdout)[10] == '50.0%'

    def test_a_record_whose_flags_contradict_its_count_is_dropped_rather_than_classified(
        self, tmp_path: Path
    ) -> None:
        # `carried = 2` with one flag set is a producer defect. Classifying it would be choosing
        # which of the two columns to believe, and the table would then report a population built
        # from a contradiction.
        broken = self._question('x', [1, 2], 10, correct=True, delivered=[True, False])
        broken['goldOverlap']['carried'] = 2
        r = self._run(tmp_path, self._report([broken]))
        assert r.returncode == 2
        assert 'goldDelivered' in r.stderr

    def test_a_dropped_record_is_counted_beside_the_table(self, tmp_path: Path) -> None:
        # A dropped record moves every denominator, and a table whose `n` silently shrinks is a
        # table over a population nobody declared. The count is printed; the four columns stay a
        # partition of `n`.
        broken = self._question('x', [1, 2], 10, correct=True, delivered=[True, False])
        broken['goldOverlap']['carried'] = 2
        kept = self._question('k', [1], 10, correct=True, delivered=[True])
        r = self._run(tmp_path, self._report([broken, kept]))
        assert r.returncode == 0, r.stderr
        assert '1 record(s) could not be classified' in r.stdout
        assert self._row(r.stdout)[1] == '1'

    def test_the_confounder_table_holds_the_gold_set_size_fixed(self, tmp_path: Path) -> None:
        # Accuracy tracks how many gold turns the dataset names -- on `41860773768` it runs 100 / 100
        # / 97.6 / 92.8 / 84.2 across the buckets -- and the strata are not independent of it, so a
        # cross-stratum comparison confounds the stratum with the question. The second table is the
        # same columns inside one bucket, which is the only form the comparison can be read in.
        report = self._report(
            [
                # same bucket, two strata, one correct in each
                self._question('c', [1, 2, 3, 4, 5, 6], 10, correct=True, delivered=[True] * 6),
                self._question(
                    'r', [1, 2, 3, 4, 5, 40], 10, correct=False, delivered=[True] * 5 + [False]
                ),
                # a different bucket, so the split is by gold count and not by stratum
                self._question('big', [1] * 20, 10, correct=True, delivered=[True] * 20),
            ]
        )
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        small = next(row for row in r.stdout.splitlines() if row.split()[:1] == ['5-8']).split()
        assert small[1] == '2'
        assert (small[2], small[3]) == ('1', '100.00%')
        assert (small[4], small[5]) == ('1', '0.00%')
        big = next(row for row in r.stdout.splitlines() if row.split()[:1] == ['17+']).split()
        assert big[1] == '1'

    def test_a_record_with_no_gold_total_is_in_no_bucket(self, tmp_path: Path) -> None:
        # A record whose `total` is not a number cannot be placed in a bucket, and a `0` would file
        # it under "1-4" -- a question with no gold sitting in the bucket of the smallest gold sets.
        report = self._report(
            [
                self._question('c', [1], 10, correct=True, delivered=[True]),
                self._question('x', [1], 10, correct=True, delivered=[True]),
            ]
        )
        report['questions'][1]['goldOverlap']['total'] = None
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        small = next(row for row in r.stdout.splitlines() if row.split()[:1] == ['1-4']).split()
        assert small[1] == '1'  # the classifiable record only
        assert '1 record(s) could not be classified' in r.stdout

    def test_a_render_that_is_not_a_rank_refuses_rather_than_classifying(self, tmp_path: Path) -> None:
        # A `null` in `goldRanks` cannot be read as either `-1` or a rank. Guessing either way would
        # put the record in a stratum on the strength of a type error.
        broken = self._question('b', [1], 10, correct=True, delivered=[True])
        broken['goldOverlap']['goldRanks'] = [1, None]
        r = self._run(tmp_path, self._report([broken]))
        assert r.returncode == 2
        assert 'goldRanks' in r.stderr


class TestTheInstrument:
    """`--instrument`: the structural gates of a run that changes no behaviour.

    §13.253.7's four gates are all statements about the artifact's own consistency, and a gate
    re-typed at readback is a gate typed differently the second time. The mode prints the four
    numbers the bars are compared against, and it counts a **missing** field apart from a **wrong**
    one: the first is an artifact that predates the field, the second is a producer that computed
    two things from two lists.
    """

    def _question(
        self, identifier: str, total: int, delivered: list[bool] | None, ranks: list[int] | None = None
    ) -> dict:
        overlap: dict = {
            'carried': sum(1 for flag in delivered if flag) if delivered is not None else 0,
            'total': total,
            'pool': 0,
            'goldRanks': ranks if ranks is not None else [0] * total,
        }
        if delivered is not None:
            overlap['goldDelivered'] = delivered
        return {
            'questionId': identifier,
            'capability': 'MR',
            'correct': True,
            'answer': '2',
            'rawOutput': '2',
            'groundTruth': '2',
            'goldOverlap': overlap,
            'windowComposition': {'turns': 10, 'offered': 10, 'offeredChars': 0, 'unscoredChars': 0},
        }

    def _run(self, tmp_path: Path, questions: list[dict]):
        report = {
            'dataset': 'longmemeval',
            'questionCount': len(questions),
            'questions': questions,
            'baseline': {'system': 'reference-pipeline', 'metrics': {'accuracy': 0.5}},
            'feature': {'system': 'cortex-memory', 'metrics': {'accuracy': 0.5}},
            'ablation': {'delta': 0.0},
            'runs': 4,
        }
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), '--instrument', str(path)],
            capture_output=True,
            text=True,
            check=False,
        )

    @staticmethod
    def _field(stdout: str, label: str) -> str:
        line = next(row for row in stdout.splitlines() if row.strip().startswith(label))
        return line.split()[-1]

    def test_a_record_without_the_field_is_a_gap_and_not_a_defect(self, tmp_path: Path) -> None:
        # The archived artifact's state. It cannot be audited, and the tool says so instead of
        # printing a `0` beside "carrying goldDelivered", which would read as a measured absence.
        r = self._run(tmp_path, [self._question('a', 2, None)])
        assert r.returncode == 2
        assert 'no record carries' in r.stderr

    def test_a_field_that_disagrees_with_its_count_is_counted_apart(self, tmp_path: Path) -> None:
        # 2 delivered flags against `carried = 1`: a producer computing the two from two lists.
        # Counting it with the missing-field case would file a defect as a gap.
        broken = self._question('b', 2, [True, True])
        broken['goldOverlap']['carried'] = 1
        r = self._run(tmp_path, [self._question('a', 2, [True, True]), broken])
        assert r.returncode == 0, r.stderr
        assert self._field(r.stdout, 'carrying goldDelivered') == '2'
        assert self._field(r.stdout, 'whose sum differs from carried') == '1'
        assert self._field(r.stdout, 'whose length differs from total') == '0'

    def test_a_length_that_differs_from_total_is_not_counted_as_a_sum_defect(self, tmp_path: Path) -> None:
        # A short array has no sum to compare, so it is counted once rather than twice: two counts
        # for one record would read as two independent problems.
        short = self._question('s', 3, [True, True])
        r = self._run(tmp_path, [short])
        assert r.returncode == 0, r.stderr
        assert self._field(r.stdout, 'whose length differs from total') == '1'
        assert self._field(r.stdout, 'whose sum differs from carried') == '0'

    def test_the_partition_line_sums_to_the_roster(self, tmp_path: Path) -> None:
        # Gate 3 in its printed form: the four states are a partition of the classified records, and
        # a reader comparing the two lines is the check rather than a claim about it.
        questions = [
            self._question('c', 2, [True, True]),
            self._question('r', 2, [True, False], ranks=[0, 5]),
            self._question('u', 2, [True, False], ranks=[0, -1]),
            self._question('a', 2, None, ranks=[0, -1]),
        ]
        r = self._run(tmp_path, questions)
        assert r.returncode == 0, r.stderr
        assert '1 complete / 1 room-cut / 1 unsurfaced / 1 undecidable' in r.stdout
        assert self._field(r.stdout, 'classified') == '4'
        # the delivered total, read as the pair the line prints: the sum and its denominator
        assert '4 of 8 (50.00%)' in r.stdout


class TestSummaryProjection:
    """The small projection that lets a judgement happen without the 60 MB download.

    The run this exists for is `44962474136`: `completed / success` at `01:41:26Z` and unread
    at `12:16Z`, because its artifact is 62.8 MB and the transfer that carries it moved at
    ~20 KB/s and timed out. A reading step that can fail on a file transfer is not a reading
    step, so the arm writes a second artifact and this is the projection behind it.

    The assertions below are about what the projection *keeps* and what it *drops*, and the
    third group is the one that matters: a projection that renamed a field would be a second
    definition of a number, and the whole point of copying is that a reader can `grep` the
    same row out of the artifact and compare.
    """

    @staticmethod
    def _run(report: dict, tmp_path: Path, *extra: str) -> tuple['subprocess.CompletedProcess[str]', Path]:
        source = tmp_path / 'report.json'
        source.write_text(json.dumps(report), encoding='utf-8')
        out = tmp_path / 'summary.json'
        r = subprocess.run(
            [sys.executable, str(TOOL), str(source), '--summary-json', str(out), *extra],
            capture_output=True,
            text=True,
            check=False,
        )
        return r, out

    def test_it_writes_the_projection_and_says_what_it_wrote(self, tmp_path: Path) -> None:
        r, out = self._run(_synthetic_report(), tmp_path)
        assert r.returncode == 0, r.stderr
        assert out.is_file()
        # The roster is seven rows in the fixture, and the line that says so is what a reader
        # uses to tell "projected nothing" from "projected an empty run".
        assert '7 roster rows' in r.stdout

    def test_the_projection_keeps_what_a_paired_reading_needs(self, tmp_path: Path) -> None:
        # A paired reading needs three things the headline numbers do not carry: the dataset's name, the
        # question count, and the per-run correctness vectors. They were absent, and the rerank pair's
        # instrument needed exactly those three -- which is how a reading of two vectors came to require
        # 118 MB of transcripts, twice, at ~90 KB/s. A projection that drops them supports every reading
        # except the paired ones, and paired is what a delta is.
        report = _synthetic_report()
        report['dataset'] = 'longmemeval'
        report['questionCount'] = 7
        report['ablation']['featureCorrectByRun'] = [
            ['1', '0', '0', '1', '0', '1', '1'],
            ['1', '1', '0', '1', '0', '1', '1'],
        ]
        r, out = self._run(report, tmp_path)
        assert r.returncode == 0, r.stderr
        summary = json.loads(out.read_text(encoding='utf-8'))
        assert summary['dataset'] == 'longmemeval'
        assert summary['questionCount'] == 7
        assert summary['ablation']['featureCorrectByRun'] == [
            ['1', '0', '0', '1', '0', '1', '1'],
            ['1', '1', '0', '1', '0', '1', '1'],
        ]

    def test_the_projection_carries_the_bill_a_cost_reading_needs(self, tmp_path: Path) -> None:
        """`C3` is a ratio of two bills, and the bill was the one number the projection dropped.

        Every cost criterion in the matrix reads either the context per question (`C1`, `C2`) or the
        **billed** prompt tokens (`C3`), and the billed block is `llmUsage` -- six integers. The
        projection omitted it, so the only way to read a bill was the 60 MB artifact this file
        exists to avoid, at ~20 KB/s. A projection that supports every reading except the cost ones
        is a projection for the readers who happened to be written first.
        """
        report = _synthetic_report()
        report['llmUsage'] = {
            'promptTokens': 9786393,
            'cacheHitPromptTokens': 9157334,
            'completionTokens': 1058301,
            'calls': 4000,
            'retries': 0,
        }
        report['usageBySide'] = {'feature': report['llmUsage'], 'baseline': report['llmUsage']}
        r, out = self._run(report, tmp_path)
        assert r.returncode == 0, r.stderr
        summary = json.loads(out.read_text(encoding='utf-8'))
        assert summary['usage']['promptTokens'] == 9786393, (
            'the bill is not in the projection, so a cost reading still needs the full artifact'
        )
        assert summary['usage']['cacheHitPromptTokens'] == 9157334
        assert summary['usageBySide']['feature']['completionTokens'] == 1058301

    def test_a_report_without_a_bill_says_so_by_absence_rather_than_by_zero(self, tmp_path: Path) -> None:
        # An artifact written before the ledger existed has no `llmUsage`, and a projection that wrote
        # zeros would price it at nothing -- the same defect as a missing census read as a clean stage.
        r, out = self._run(_synthetic_report(), tmp_path)
        assert r.returncode == 0, r.stderr
        summary = json.loads(out.read_text(encoding='utf-8'))
        assert 'usage' not in summary, 'a missing bill was projected as a present one'

    def test_the_schema_is_versioned_so_a_consumer_can_refuse_it(self, tmp_path: Path) -> None:
        r, out = self._run(_synthetic_report(), tmp_path)
        assert r.returncode == 0, r.stderr
        assert json.loads(out.read_text(encoding='utf-8'))['schema'] == 'cortex-readout-summary/1'

    def test_the_roster_keeps_the_answer_so_a_row_stays_checkable(self, tmp_path: Path) -> None:
        r, out = self._run(_synthetic_report(), tmp_path)
        assert r.returncode == 0, r.stderr
        roster = json.loads(out.read_text(encoding='utf-8'))['roster']
        assert [row['correct'] for row in roster] == [True, False, False, True, False, True, True]
        # The wrong answer and the refusal are distinct rows, which is the reason `answer` is
        # carried rather than collapsed into a boolean.
        assert roster[1]['answer'] == '4'
        assert roster[2]['answer'] is None
        assert roster[0]['questionId'] == 'MR-3-True'

    def test_it_drops_what_makes_the_artifact_large(self, tmp_path: Path) -> None:
        report = _synthetic_report()
        report['questions'][0]['turns'] = ['a very long turn ' * 200]
        report['questions'][0]['goldOverlap'] = {'total': 3, 'carried': 2}
        r, out = self._run(report, tmp_path)
        assert r.returncode == 0, r.stderr
        row = json.loads(out.read_text(encoding='utf-8'))['roster'][0]
        assert set(row) == {'questionId', 'capability', 'correct', 'answer'}

    def test_the_five_capability_rows_come_from_the_metrics_not_from_a_recount(
        self, tmp_path: Path
    ) -> None:
        report = _synthetic_report()
        report['feature']['metrics']['perCapability'] = {
            'MR': {'total': 121, 'correct': 110, 'accuracy': 110 / 121, 'abstained': 4},
            'IE': {'total': 150, 'correct': 143, 'accuracy': 143 / 150, 'abstained': 0},
        }
        report['baseline']['metrics']['perCapability'] = {
            'MR': {'total': 121, 'correct': 96, 'accuracy': 96 / 121, 'abstained': 2},
        }
        r, out = self._run(report, tmp_path)
        assert r.returncode == 0, r.stderr
        summary = json.loads(out.read_text(encoding='utf-8'))
        assert summary['feature']['perCapability']['MR']['correct'] == 110
        assert summary['baseline']['perCapability']['MR']['correct'] == 96
        # Absent on the baseline side stays absent. A `null` here would be indistinguishable
        # from a run that scored null on IE, and `null` means something specific in a report.
        assert 'IE' not in summary['baseline']['perCapability']

    def test_a_missing_metric_stays_missing_rather_than_becoming_null(self, tmp_path: Path) -> None:
        report = _synthetic_report()
        report['baseline']['metrics'] = {'accuracy': 0.4}
        r, out = self._run(report, tmp_path)
        assert r.returncode == 0, r.stderr
        baseline = json.loads(out.read_text(encoding='utf-8'))['baseline']
        assert baseline['accuracy'] == 0.4
        assert 'total' not in baseline
        assert baseline['perCapability'] == {}

    def test_a_malformed_capability_row_is_dropped_rather_than_fatal(self, tmp_path: Path) -> None:
        # A producer that wrote a list where a record belongs should not make the small artifact
        # unavailable: the artifact is how the defect is reported in the first place.
        report = _synthetic_report()
        report['feature']['metrics']['perCapability'] = {'MR': [1, 2, 3]}
        report['questions'].append('not a record')
        r, out = self._run(report, tmp_path)
        assert r.returncode == 0, r.stderr
        summary = json.loads(out.read_text(encoding='utf-8'))
        assert summary['feature']['perCapability'] == {}
        assert len(summary['roster']) == 7

    def test_a_report_without_a_roster_still_projects(self, tmp_path: Path) -> None:
        # `serializeReportOrReduce` drops the roster on a large run, and a reduced report is
        # exactly the case where a reader most wants a small file: the headline numbers are all
        # the reading that run can support.
        report = _synthetic_report()
        del report['questions']
        r, out = self._run(report, tmp_path)
        assert r.returncode == 0, r.stderr
        summary = json.loads(out.read_text(encoding='utf-8'))
        assert summary['roster'] == []
        assert summary['ablation']['delta'] == 0.24
        assert '0 roster rows' in r.stdout

    def test_it_wins_over_a_section_that_needs_the_roster(self, tmp_path: Path) -> None:
        # The projection is the one reading that is safe on any shape, so it is answered first.
        # Otherwise `--summary-json --final` on a reduced report would exit 2 with a sentence
        # about a roster the caller never asked to use.
        r, out = self._run(_synthetic_report(), tmp_path, '--final')
        assert r.returncode == 0, r.stderr
        assert out.is_file()

    def test_it_does_not_touch_the_report_it_reads(self, tmp_path: Path) -> None:
        report = _synthetic_report()
        source = tmp_path / 'report.json'
        source.write_text(json.dumps(report), encoding='utf-8')
        before = source.read_bytes()
        r = subprocess.run(
            [
                sys.executable,
                str(TOOL),
                str(source),
                '--summary-json',
                str(tmp_path / 'summary.json'),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert r.returncode == 0, r.stderr
        assert source.read_bytes() == before

    def test_an_unwritable_destination_is_an_error_with_a_reason(self, tmp_path: Path) -> None:
        source = tmp_path / 'report.json'
        source.write_text(json.dumps(_synthetic_report()), encoding='utf-8')
        missing = tmp_path / 'absent' / 'summary.json'
        r = subprocess.run(
            [sys.executable, str(TOOL), str(source), '--summary-json', str(missing)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert r.returncode == 2
        assert 'summary.json' in r.stderr
        # A traceback would say where the interpreter died; the reader needs to know which
        # path it could not write.
        assert 'Traceback' not in r.stderr

    def test_five_hundred_rows_stay_small_enough_to_be_worth_downloading(self, tmp_path: Path) -> None:
        # The number this guards: the artifact this replaces was 62.8 MB for 500 questions.
        # The bound is deliberately tight -- a projection that grows with the transcript would
        # reproduce the problem it was written to remove.
        report = _synthetic_report()
        report['questions'] = [
            {
                'questionId': f'q{i}',
                'capability': 'MR',
                'correct': i % 3 == 0,
                'answer': f'answer {i} with a few words in it',
                'rawOutput': 'x' * 4000,
                'turns': ['y' * 2000] * 8,
            }
            for i in range(500)
        ]
        report['feature']['metrics']['perCapability'] = {
            name: {'total': 100, 'correct': 90, 'accuracy': 0.9, 'abstained': 1}
            for name in ('MR', 'TR', 'KU', 'IE', 'ABS')
        }
        r, out = self._run(report, tmp_path)
        assert r.returncode == 0, r.stderr
        assert out.stat().st_size < 120_000
        assert len(json.loads(out.read_text(encoding='utf-8'))['roster']) == 500


def test_a_non_finite_numeric_token_is_not_a_number():
    """`1e999` and `inf` parse as float infinity but cannot become an int.

    The decline classifier hands `_as_int` the first token `numbers_in` extracted. A gold or an answer
    that reads `1e999` is a number token, and `float('1e999')` is infinity -- `int()` then raises
    `OverflowError`, which was not caught, so a single malformed answer crashed the whole readout
    where the honest result is `None` (no integer difference to compute).
    """
    import importlib.util
    spec = importlib.util.spec_from_file_location('_readout_arm_run', TOOL)
    module = importlib.util.module_from_spec(spec)
    sys.modules['_readout_arm_run'] = module
    spec.loader.exec_module(module)
    assert module._as_int('1e999') is None
    assert module._as_int('inf') is None


class TestTheExtractionCensusAndD1:
    """`D1` is defined on a field of the artifact, so the projection has to carry it out of the artifact.

    `AblationReport.extraction` is written by the arm from a census handed to it through `extractionCensus`,
    and `assertExtractionReached` refuses the two states the producer must never write. Both guards live
    **inside** the process that built the report. This tool is the first reader outside it, and the artifact
    is 60 MB, so a `D1` that only exists in the artifact is a `D1` taken on trust.

    The case that makes this more than plumbing is the third one below: `verbatimShare` is `null` -- not `0` --
    when no atom was published, and a projection that formatted `null` as `0.00%` would certify the guard on an
    arm that extracted nothing. That is the failure mode `report.ts` names when it chooses `null`.
    """

    @staticmethod
    def _run(tmp_path: Path, report: dict) -> 'subprocess.CompletedProcess[str]':
        path = tmp_path / 'report.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        return subprocess.run(
            [sys.executable, str(TOOL), str(path)], capture_output=True, text=True, check=False,
        )

    @staticmethod
    def _report(**overrides: object) -> dict:
        report = _synthetic_report()
        report['memoryArmConfig']['extraction'] = 'atoms'
        report['extraction'] = {
            'turns': 150,
            'calls': 96,
            'atoms': 412,
            'verbatim': 181,
            'verbatimShare': 181 / 412,
            'entityRetention': {'tokens': 1204, 'retained': 807, 'share': 807 / 1204},
            'withoutAtoms': 23,
            'failed': 0,
            'refused': 1,
            'cache': {'hits': 4, 'misses': 18, 'drifted': 0, 'evicted': 2},
        }
        report['extraction'].update(overrides)
        return report

    def test_every_counter_is_printed(self, tmp_path: Path) -> None:
        # The counters are the evidence a reader can check against the proposer's own output: how many turns
        # were offered, how many calls it took, how many atoms came back and how many turns produced none.
        r = self._run(tmp_path, self._report())
        assert r.returncode == 0, r.stderr
        assert 'atoms 412 over 150 turn(s)' in r.stdout
        assert '96 proposer call(s)' in r.stdout
        assert '181 verbatim' in r.stdout
        assert '23 turn(s) with no atom' in r.stdout
        assert '1 refused' in r.stdout
        assert 'cache: hits 4, misses 18, drifted 0, evicted 2' in r.stdout

    def test_the_share_is_printed_against_the_bar(self, tmp_path: Path) -> None:
        # 181/412 = 43.93%, which is under the 45.0% ceiling. The bar is printed with the number because a
        # share with no bar beside it is a number a reader has to remember a document to interpret.
        r = self._run(tmp_path, self._report())
        assert r.returncode == 0, r.stderr
        assert '43.93%' in r.stdout
        assert '<= 45.0% verbatim' in r.stdout
        assert 'within' in r.stdout

    def test_a_share_over_the_bar_voids_the_arm(self, tmp_path: Path) -> None:
        # Above the bar the proposer is cutting sentences rather than drawing facts out, and the registration
        # says the arm is void at any accuracy -- so the verdict has to be a rejection and not a smaller win.
        r = self._run(tmp_path, self._report(verbatim=300, verbatimShare=300 / 412))
        assert r.returncode == 0, r.stderr
        assert '72.82%' in r.stdout
        assert 'OVER -- void at any accuracy' in r.stdout

    def test_the_bar_is_inclusive_at_exactly_45(self, tmp_path: Path) -> None:
        # `<= 45.0%` is the registered criterion, so a share of exactly 0.45 passes. Reading it as `over`
        # would reject an arm the registration admits, and the two differ by one atom at this denominator.
        r = self._run(tmp_path, self._report(verbatim=185, verbatimShare=0.45))
        assert r.returncode == 0, r.stderr
        assert '45.00% -- within' in r.stdout

    def test_a_null_share_is_not_formatted_as_zero(self, tmp_path: Path) -> None:
        # The defect this test exists for: `null` is "no atom was published", and `0.00%` is "every atom was a
        # verbatim slice". One passes the ceiling on the worst possible evidence and the other is the best
        # possible evidence, so a projection that printed the first for the second would invert the reading.
        r = self._run(tmp_path, self._report(atoms=0, verbatim=0, verbatimShare=None))
        assert r.returncode == 0, r.stderr
        assert 'no atom was published, so there is no share to read' in r.stdout
        assert '0.00%' not in r.stdout
        assert 'within' not in r.stdout

    def test_the_retention_share_is_printed_beside_the_verbatim_share(self, tmp_path: Path) -> None:
        # Two failures, two numbers. 43.93% verbatim says the atoms are not slices; 67.03% retention says the
        # atoms kept two thirds of the names, which is the half of the fidelity question `D1` cannot answer.
        r = self._run(tmp_path, self._report())
        assert r.returncode == 0, r.stderr
        assert 'entity retention: 67.03% (807 of 1204 name(s) kept by the atoms)' in r.stdout

    def test_a_census_without_the_retention_field_reads_as_absent(self, tmp_path: Path) -> None:
        # Every artifact archived before the reading existed carries no such key, and the honest projection of
        # an absent field is its absence: printing 100% would say "kept every name" about a run that never
        # counted one, and printing 0% would say the opposite. The line names the state and moves on.
        report = self._report()
        report['extraction'].pop('entityRetention')
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'no field in this census -- the artifact predates the reading' in r.stdout

    def test_a_retention_share_of_null_is_not_printed_as_zero(self, tmp_path: Path) -> None:
        # `share` is `null` when no replaced turn carried a name -- a pipeline that replaced only pleasantries
        # has no opinion about retaining names. 0.00% would be the opposite claim, and it is the one a reader
        # would act on.
        r = self._run(
            tmp_path, self._report(entityRetention={'tokens': 0, 'retained': 0, 'share': None})
        )
        assert r.returncode == 0, r.stderr
        assert 'no replaced turn carried a name' in r.stdout
        assert '0.00%' not in r.stdout

    def test_a_share_that_is_not_a_number_is_not_formatted_as_one(self, tmp_path: Path) -> None:
        # A foreign or hand-edited report can carry a string here, and `'0.44' * 100` raises TypeError -- a
        # traceback where the honest answer is "this field is unreadable". A `0` is worse: it passes the
        # ceiling. The three states are distinct because the remedies are.
        r = self._run(tmp_path, self._report(verbatimShare='0.44'))
        assert r.returncode == 0, r.stderr
        assert "unreadable -- `verbatimShare` is '0.44', not a number" in r.stdout
        assert '44.00%' not in r.stdout
        assert 'within' not in r.stdout

    def test_a_boolean_share_is_not_a_percentage(self, tmp_path: Path) -> None:
        # `True` is an `int` in Python, so `isinstance(share, (int, float))` alone would print `100.00%` for a
        # field that says `true`. A ceiling read off a boolean is not a reading of anything.
        r = self._run(tmp_path, self._report(verbatimShare=True))
        assert r.returncode == 0, r.stderr
        assert 'unreadable' in r.stdout
        assert '100.00%' not in r.stdout

    def test_no_census_says_so_and_names_the_config(self, tmp_path: Path) -> None:
        # Every archived artifact reads this way, and so does every control arm. The line has to name the
        # config value and say there is no reading -- silence must not look like a measured zero.
        report = _synthetic_report()
        report['memoryArmConfig']['extraction'] = 'none'
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'extraction: none, and no census in this report' in r.stdout
        assert 'not a 0% verbatim share' in r.stdout
        assert '<= 45.0%' not in r.stdout

    def test_an_older_artifact_with_no_config_field_reads_as_none(self, tmp_path: Path) -> None:
        # Artifacts written before the option existed carry neither the field nor the census, and "absent" has
        # to read as the shipped rendering rather than as an unreadable value.
        report = _synthetic_report()
        assert 'extraction' not in report['memoryArmConfig']
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'extraction: none, and no census in this report' in r.stdout

    def test_the_producer_forbidden_state_is_named_rather_than_adjudicated(self, tmp_path: Path) -> None:
        # `atoms` with no census is the state `assertExtractionReached` refuses, so no artifact from this build
        # can hold it. The reader does not judge it a second time -- it prints both facts, which is what lets a
        # reader see a hand-edited or foreign report without the tool growing a rule it cannot reach.
        report = _synthetic_report()
        report['memoryArmConfig']['extraction'] = 'atoms'
        r = self._run(tmp_path, report)
        assert r.returncode == 0, r.stderr
        assert 'extraction: atoms, and no census in this report' in r.stdout
        assert '0.00%' not in r.stdout

    def test_the_projection_carries_the_census(self, tmp_path: Path) -> None:
        # The projection exists so a 60 MB artifact can be read as 40 KB. A `D1` that stayed behind in the
        # artifact would leave the one registered reading this arm was built to produce outside the projection.
        report = self._report()
        path = tmp_path / 'report.json'
        out = tmp_path / 'summary.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), str(path), '--summary-json', str(out)],
            capture_output=True, text=True, check=False,
        )
        assert r.returncode == 0, r.stderr
        summary = json.loads(out.read_text(encoding='utf-8'))
        assert summary['extraction'] == report['extraction']

    def test_the_projection_does_not_invent_the_census(self, tmp_path: Path) -> None:
        # The same absence rule the report writes under: no field in the artifact, no field in the projection.
        # A copied `None` would make an unmeasured run indistinguishable from a measured one that published
        # nothing, which is the rule `_summary_metrics` states for every other field.
        report = _synthetic_report()
        path = tmp_path / 'report.json'
        out = tmp_path / 'summary.json'
        path.write_text(json.dumps(report), encoding='utf-8')
        r = subprocess.run(
            [sys.executable, str(TOOL), str(path), '--summary-json', str(out)],
            capture_output=True, text=True, check=False,
        )
        assert r.returncode == 0, r.stderr
        summary = json.loads(out.read_text(encoding='utf-8'))
        assert 'extraction' not in summary
