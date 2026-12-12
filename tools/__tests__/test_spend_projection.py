"""The spend a dispatch will incur, computed before it is dispatched.

Every other cost instrument in this repository divides an artifact that already exists, which is
the right instrument for a ledger row and useless for the decision that spends the money. The
archived total this tool was written against is 14.26 CNY for one full pass of the cortex-memory
A/B, and the configuration that answers most questions about a change -- 200 questions, 2
repetitions -- is 2.85 CNY of the same measurement. Nothing in the dispatch path said either number
while the inputs were still editable.

So these tests pin the projection, and pin the four ways a plausible implementation would print a
number that means something else:

  - **a projection is not a model.** The arithmetic is `observed x (questions/N) x (runs/R)` and
    nothing else; a test that let a per-turn heuristic in would be testing a second opinion.
  - **cached input is not uncached input.** They differ by 10x and `42467` hits the prefix cache on
    96% of its input. Reporting one input price would either hide the cache or hide its absence.
  - **a sample is not a subsample when the shares move.** Per-question cost is route-scoped, so a
    sample that drops multi-session costs less per question than the run it is scaled from, and the
    refusal must fire rather than be absorbed into the total.
  - **a changed thinking reach is not a cheaper run.** Reasoning tokens are a property of the
    questions asked. The completion line is therefore not re-priced, and the total is labelled a
    lower bound instead of being presented as the cost of the new reach.
"""

import json
import re
import pathlib
import subprocess

import pytest

TOOL = pathlib.Path(__file__).resolve().parents[1] / "spend-projection.mjs"
REPO = pathlib.Path(__file__).resolve().parents[2]


def _run_js(body: str) -> subprocess.CompletedProcess:
    script = f"import * as mod from {json.dumps(TOOL.as_uri())};\n{body}"
    return subprocess.run(
        ["node", "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
    )


def _call(body: str) -> object:
    result = _run_js(f"const out = ({body});\nprocess.stdout.write(JSON.stringify(out));")
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def _call_error(body: str) -> subprocess.CompletedProcess:
    return _run_js(f"const out = ({body});\nprocess.stdout.write(JSON.stringify(out));")


def _cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["node", str(TOOL), *args], capture_output=True, text=True)


# One observed run small enough to price by hand: 1M prompt of which 800K cached, 100K output, over
# 100 questions x 2 runs. 0.8 x 0.2 + 0.2 x 2 + 0.1 x 3 = 0.86 CNY.
OBSERVED = {
    "promptTokens": 1_000_000,
    "cacheHitPromptTokens": 800_000,
    "completionTokens": 100_000,
}
OBSERVED_QUESTIONS = 100
OBSERVED_RUNS = 2
OBSERVED_LITERAL = json.dumps(OBSERVED)

OBSERVED_CENSUS = {"IE": 150, "MR": 121, "TR": 127, "KU": 72, "ABS": 30}


def _project(limit: int, runs: int, **extra) -> str:
    """A `mod.project(...)` call over the fixture, with `extra` passed through as JS literals."""
    parts = [
        f"observed: {OBSERVED_LITERAL}",
        f"observedQuestions: {OBSERVED_QUESTIONS}",
        f"observedRuns: {OBSERVED_RUNS}",
        f"limit: {limit}",
        f"runs: {runs}",
    ]
    for key, value in extra.items():
        parts.append(f"{key}: {json.dumps(value) if not isinstance(value, str) else json.dumps(value)}")
    return "mod.project({" + ", ".join(parts) + "})"


class TestPriceUsage:
    def test_cached_and_uncached_input_are_priced_apart(self):
        # Same token count, different cache outcome, 10x apart on the input line only.
        cold = _call("mod.priceUsage({promptTokens: 1000000, cacheHitPromptTokens: 0, completionTokens: 0})")
        hot = _call(
            "mod.priceUsage({promptTokens: 1000000, cacheHitPromptTokens: 1000000, completionTokens: 0})"
        )
        assert cold["total"] == 2.0
        assert hot["total"] == 0.2
        assert cold["output"] == 0.0

    def test_output_is_priced_at_its_own_rate(self):
        priced = _call(
            "mod.priceUsage({promptTokens: 0, cacheHitPromptTokens: 0, completionTokens: 1000000})"
        )
        assert priced["output"] == 3.0
        assert priced["total"] == 3.0

    def test_a_cache_hit_larger_than_its_prompt_is_refused(self):
        # A provider that reported this would be crediting a discount that was not earned, and
        # pricing it would print a bill below the one that could have happened.
        result = _call_error(
            "mod.priceUsage({promptTokens: 10, cacheHitPromptTokens: 11, completionTokens: 0})"
        )
        assert result.returncode != 0
        assert "exceeds promptTokens" in result.stderr

    def test_a_boolean_is_not_a_token_count(self):
        # JavaScript would coerce `true` to 1 in the multiplication without complaint.
        result = _call_error(
            "mod.priceUsage({promptTokens: true, cacheHitPromptTokens: 0, completionTokens: 0})"
        )
        assert result.returncode != 0
        assert "non-negative integer" in result.stderr

    def test_a_fractional_token_count_is_refused(self):
        result = _call_error(
            "mod.priceUsage({promptTokens: 1.5, cacheHitPromptTokens: 0, completionTokens: 0})"
        )
        assert result.returncode != 0


class TestProject:
    def test_identity_projection_reproduces_the_observed_bill(self):
        projection = _call(_project(OBSERVED_QUESTIONS, OBSERVED_RUNS))
        assert projection["scaled"] is True
        assert projection["factor"] == 1
        assert projection["cost"]["total"] == pytest.approx(0.86)

    def test_the_question_axis_and_the_repetition_axis_both_scale(self):
        # 50 of 100 questions at 1 of 2 runs is a quarter of the measurement.
        projection = _call(_project(50, 1))
        assert projection["factor"] == 0.25
        assert projection["usage"]["promptTokens"] == 250_000
        assert projection["usage"]["cacheHitPromptTokens"] == 200_000
        assert projection["usage"]["completionTokens"] == 25_000
        # 0.2 x 0.2 + 0.05 x 2 + 0.025 x 3
        assert projection["cost"]["total"] == pytest.approx(0.215)

    def test_per_question_per_run_is_one_of_the_projections_own_divisions(self):
        projection = _call(_project(OBSERVED_QUESTIONS, OBSERVED_RUNS))
        assert projection["perQuestionPerRun"]["total"] == pytest.approx(0.86 / 200)

    def test_a_zero_run_count_is_refused_rather_than_divided_by(self):
        projection = _call(_project(10, 0))
        assert projection["scaled"] is False
        assert "zero" in projection["reason"]

    def test_a_second_window_is_a_second_question_per_corpus(self):
        # `windows` is the axis `CORTEX_WINDOWS` adds: one corpus asked twice is two prompts, so the
        # question axis doubles and nothing else does. Priced as `limit = 2N` it would be the same
        # arithmetic under a name that means something else -- and `limit` is a sample of the file,
        # so on a 500-question baseline `limit = 1000` reads as a sample larger than its population.
        single = _call(_project(OBSERVED_QUESTIONS, OBSERVED_RUNS))
        doubled = _call(_project(OBSERVED_QUESTIONS, OBSERVED_RUNS, windows=2))
        assert doubled["population"]["windows"] == 2
        assert doubled["factor"] == 2
        assert doubled["usage"]["promptTokens"] == 2 * single["usage"]["promptTokens"]
        assert doubled["usage"]["completionTokens"] == 2 * single["usage"]["completionTokens"]
        assert doubled["cost"]["total"] == pytest.approx(2 * single["cost"]["total"])

    def test_one_window_is_the_identity_and_is_still_reported(self):
        # Absent and `1` are the same population, and the field is present either way: a projection
        # that omitted it would leave a reader unable to tell a one-window run from an old artifact.
        projection = _call(_project(OBSERVED_QUESTIONS, OBSERVED_RUNS))
        assert projection["population"]["windows"] == 1
        assert projection["population"]["corpora"] == OBSERVED_QUESTIONS
        assert projection["factor"] == 1

    def test_a_zero_window_count_is_refused_rather_than_priced_at_nothing(self):
        projection = _call(_project(OBSERVED_QUESTIONS, OBSERVED_RUNS, windows=0))
        assert projection["scaled"] is False
        assert "window" in projection["reason"]

    def test_a_fractional_window_count_is_refused(self):
        result = _call_error(_project(OBSERVED_QUESTIONS, OBSERVED_RUNS, windows=1.5))
        assert result.returncode != 0
        assert "windows must be a non-negative integer" in result.stderr

    def test_a_sample_that_moves_the_capability_shares_is_not_projected(self):
        # Removing multi-session is the case that matters: it is where thinking is enabled, so a
        # sample without it is cheaper per question than the run it would be scaled from.
        projection = _call(
            _project(
                100,
                1,
                observedCensus=OBSERVED_CENSUS,
                census={"IE": 300, "MR": 0, "TR": 127, "KU": 72, "ABS": 30},
            )
        )
        assert projection["scaled"] is False
        assert "MR" in projection["reason"]

    def test_a_sample_that_keeps_the_shares_is_projected(self):
        projection = _call(
            _project(
                200,
                1,
                observedCensus=OBSERVED_CENSUS,
                census={"IE": 60, "MR": 48, "TR": 51, "KU": 29, "ABS": 12},
            )
        )
        assert projection["scaled"] is True

    def test_a_changed_thinking_reach_does_not_repricethe_completion_line(self):
        # The saving from disabling thinking is real and is not this tool's to compute: the
        # reasoning tokens are a property of the questions that were asked.
        same = _call(
            _project(
                OBSERVED_QUESTIONS,
                OBSERVED_RUNS,
                observedThinkingReach="multi-session+temporal",
                thinkingReach="multi-session+temporal",
            )
        )
        changed = _call(
            _project(
                OBSERVED_QUESTIONS,
                OBSERVED_RUNS,
                observedThinkingReach="multi-session+temporal",
                thinkingReach="temporal",
            )
        )
        assert same["thinkingReachChanged"] is False
        assert changed["thinkingReachChanged"] is True
        assert changed["lowerBound"] is True
        assert changed["cost"]["total"] == pytest.approx(same["cost"]["total"])


class TestCli:
    def test_no_arguments_prints_usage_and_exits_two(self):
        result = _cli()
        assert result.returncode == 2
        assert "usage:" in result.stderr

    def test_a_budget_breach_exits_nonzero_and_says_so(self, tmp_path):
        report = tmp_path / "report.json"
        report.write_text(
            json.dumps(
                {
                    "questionCount": OBSERVED_QUESTIONS,
                    "runs": OBSERVED_RUNS,
                    "llmUsage": OBSERVED,
                    "ablation": {"questionsByCapability": {"IE": 60, "MR": 40}},
                    "memoryArmConfig": {"reader": {"thinkingRoutes": ["multi-session", "temporal"]}},
                }
            )
        )
        result = _cli("--report", str(report), "--limit", "100", "--runs", "2", "--budget", "0.5")
        assert result.returncode == 1
        assert "BUDGET EXCEEDED" in result.stderr

    @pytest.mark.parametrize("bad", ["abc", "NaN", "Infinity", "-1", "0"])
    def test_a_malformed_budget_is_refused_not_silently_ignored(self, tmp_path, bad):
        # `Number('abc')` is NaN and `total > NaN` is always false, so a malformed ceiling used
        # to disable the gate silently: the tool printed a price, exited 0, and the operator
        # believed a budget had been enforced. A budget is a finite, strictly positive CNY
        # amount; anything else is a broken gate, not a permissive one. The rejection must name
        # the bad value at parse time -- a negative or zero that happens to trip BUDGET EXCEEDED
        # is the right exit code for the wrong reason and would still let NaN through.
        report = tmp_path / "report.json"
        report.write_text(
            json.dumps(
                {
                    "questionCount": OBSERVED_QUESTIONS,
                    "runs": OBSERVED_RUNS,
                    "llmUsage": OBSERVED,
                    "ablation": {"questionsByCapability": {"IE": 60, "MR": 40}},
                    "memoryArmConfig": {"reader": {"thinkingRoutes": ["multi-session", "temporal"]}},
                }
            )
        )
        result = _cli("--report", str(report), "--limit", "100", "--runs", "2", "--budget", bad)
        assert result.returncode == 1
        assert "budget" in result.stderr.lower()
        assert "BUDGET EXCEEDED" not in result.stderr
        assert bad in result.stderr

    def test_a_finite_positive_budget_stays_legal(self, tmp_path):
        # The guard must not over-reach: a plain finite ceiling still enforces normally.
        report = tmp_path / "report.json"
        report.write_text(
            json.dumps(
                {
                    "questionCount": OBSERVED_QUESTIONS,
                    "runs": OBSERVED_RUNS,
                    "llmUsage": OBSERVED,
                    "ablation": {"questionsByCapability": {"IE": 60, "MR": 40}},
                    "memoryArmConfig": {"reader": {"thinkingRoutes": ["multi-session", "temporal"]}},
                }
            )
        )
        result = _cli("--report", str(report), "--limit", "100", "--runs", "2", "--budget", "1000")
        assert result.returncode == 0, result.stderr

    def test_a_report_without_a_billed_block_is_refused_not_defaulted(self, tmp_path):
        report = tmp_path / "report.json"
        report.write_text(json.dumps({"questionCount": 10, "runs": 1}))
        result = _cli("--report", str(report), "--limit", "10", "--runs", "1")
        assert result.returncode == 1
        assert "needs a run that was billed" in result.stderr

    def test_the_command_line_prices_a_two_window_population(self, tmp_path):
        # The run this exists for is `semantic-carry.yml`, whose population is one corpus asked
        # twice. The bill for it has to be printable from the same tool the gate reads, or the two
        # will disagree about what was dispatched -- which is the defect the gate was written for.
        report = tmp_path / "report.json"
        report.write_text(
            json.dumps(
                {
                    "questionCount": OBSERVED_QUESTIONS,
                    "runs": OBSERVED_RUNS,
                    "llmUsage": OBSERVED,
                    "ablation": {"questionsByCapability": {"IE": 60, "MR": 40}},
                    "memoryArmConfig": {"reader": {"thinkingRoutes": []}},
                }
            )
        )
        single = _cli("--report", str(report), "--limit", "100", "--runs", "2")
        doubled = _cli("--report", str(report), "--limit", "100", "--runs", "2", "--windows", "2")
        assert single.returncode == 0, single.stderr
        assert doubled.returncode == 0, doubled.stderr
        # The population line is the only place the multiplication is visible in the log, which is
        # the reason `two-window.ts` prints one too.
        assert "population" in doubled.stdout
        assert "100 corpora x 2 windows = 200 questions" in doubled.stdout
        assert "population" not in single.stdout


class TestShippedArtifact:
    """One reading of the archived run, so the tool is not only ever tested on a fixture."""

    def test_the_archived_full_pass_is_the_number_the_ledger_states(self):
        archived = REPO / "tools" / "__tests__" / "fixtures" / "spend-projection-42467.json"
        if not archived.exists():
            pytest.skip("archived usage fixture is not present")
        result = _cli("--report", str(archived), "--limit", "500", "--runs", "4")
        assert result.returncode == 0, result.stderr
        assert "14.2" in result.stdout

    def test_the_screening_configuration_is_one_fifth_of_it(self):
        archived = REPO / "tools" / "__tests__" / "fixtures" / "spend-projection-42467.json"
        if not archived.exists():
            pytest.skip("archived usage fixture is not present")
        result = _cli("--report", str(archived), "--limit", "200", "--runs", "2")
        assert result.returncode == 0, result.stderr
        assert "2.85" in result.stdout


class TestCapabilityScopedRuns:
    """§13.345's population selector, on the pricing side.

    A capability-scoped dispatch is a fifth of a pass, so the gate has to price it as one. Without
    this the budget default of 3.00 CNY refuses every capability run -- a gate that fires on the
    cheap configuration while letting the expensive one through is worse than no gate.

    ## What changed here, and why the old assertion had to go

    `MR` used to read **0.86** for one repetition, from the census factor `121/500 x 1/4` applied to
    the file's token counts. That number was a **floor** and the tool said so: the same dispatch
    billed **5.87** at two repetitions, 3.4x the projection. So the test that pinned 0.86 was pinning
    the defect's symptom, and the fix is not a tighter threshold -- it is the baseline carrying the
    bill. `capabilityRates.measured.MR` records 5.87 over 121 questions x 2 repetitions, and the rate
    is derived from those three numbers at read time.
    """

    BASELINE = REPO / "tools" / "spend-baseline.json"

    def _run(self, *args):
        if not self.BASELINE.exists():
            pytest.skip("the spend baseline is not present")
        # §236.151: the `MR` bill was rendered at `raw`, and this class pins **that** arithmetic.
        # The rendering axis has its own file (`test_spend_rendering.py`), including the layered
        # case in which the same bill correctly answers a floor.
        return _cli("--report", str(self.BASELINE), "--runs", "1", "--rendering", "raw", *args)

    def test_a_billed_capability_is_priced_from_its_bill_not_from_the_census(self):
        # One repetition of `MR` is half the bill: 121 question-runs at 0.0243. The census floor said
        # 0.86; the invoice says 2.94, and the invoice is the one that gets paid.
        result = self._run("--limit", "0", "--capability", "MR")
        assert result.returncode == 0, result.stderr
        assert "Measured spend for capability MR" in result.stdout
        assert "2.94" in result.stdout
        assert "LOWER BOUND" not in result.stdout
        # The rate is printed so the bill can be re-derived: 5.87 / (121 x 2).
        assert "0.0243 CNY per question-run" in result.stdout

    def test_the_billed_repetition_count_reproduces_the_invoice_exactly(self):
        # The identity that makes this a price rather than a second opinion: at the repetitions the
        # bill was rendered at, the projection must return the bill. Anything else means the rate and
        # its denominator have drifted apart.
        result = _cli("--report", str(self.BASELINE), "--limit", "0", "--capability", "MR", "--runs", "2", "--rendering", "raw")
        assert result.returncode == 0, result.stderr
        assert "5.87" in result.stdout
        assert "*" not in result.stdout.split("TOTAL")[1].splitlines()[0]

    def test_a_dispatch_on_another_model_is_priced_on_the_floor_not_on_the_bill(self):
        """§236.147, end to end: the bill and the `--model` selection must name one model.

        This is `D2`'s shape. A `v4-pro` capability-scoped dispatch used to print
        `Measured spend ... 5.87` with `prices: deepseek-v4-pro ... which is the price the bill was
        rendered at` -- a sentence that was false, over a rate that was chat's. The floor is the
        honest answer: it says `LOWER BOUND`, and the dispatch gate then refuses it without a stated
        budget, which is the behaviour a run that costs 5.7x needs.
        """
        result = _cli("--report", str(self.BASELINE), "--limit", "0", "--capability", "MR", "--model", "deepseek-v4-pro", "--rendering", "raw")
        assert result.returncode == 0, result.stderr
        assert "Measured spend" not in result.stdout
        assert "LOWER BOUND" in result.stdout

    def test_a_design_above_the_billed_repetitions_is_labelled_as_extrapolated(self):
        # Repetitions are linear in tokens and the cache behaviour at a count nobody billed is not
        # measured. The mark is the same one `scoped-spend.mjs` prints, so two tools cannot disagree
        # about which of their figures is measured.
        result = _cli("--report", str(self.BASELINE), "--limit", "0", "--capability", "MR", "--runs", "4", "--rendering", "raw")
        assert result.returncode == 0, result.stderr
        assert "11.74" in result.stdout
        assert "above the 2 the bill was rendered at" in result.stdout

    def test_a_capability_without_a_bill_keeps_the_floor_and_its_label(self):
        # All or nothing on the selection. `TR` has no billed rate, so a `MR+TR` total would be one
        # measured row added to one floored row -- a floor, and the label has to say so rather than
        # inherit the measured heading from its neighbour.
        result = _cli("--report", str(self.BASELINE), "--limit", "0", "--capability", "MR,TR", "--runs", "2", "--rendering", "raw")
        assert result.returncode == 0, result.stderr
        assert "Projected spend for capability MR+TR" in result.stdout
        assert "LOWER BOUND" in result.stdout
        assert "Measured spend" not in result.stdout

    def test_the_whole_file_is_either_zero_or_its_own_size(self):
        # Two spellings of one state: the workflow says `limit=0` and the tool's default is the file's
        # size. A capability projection must read the same for both or two callers price one run twice.
        zero = self._run("--limit", "0", "--capability", "MR")
        filesize = self._run("--limit", "500", "--capability", "MR")
        assert zero.returncode == 0 and filesize.returncode == 0
        assert zero.stdout.splitlines()[0] == filesize.stdout.splitlines()[0]

    def test_a_sample_plus_a_capability_is_refused(self):
        # The sampler round-robins over seven buckets, so `limit=200` then `MR` yields whatever the
        # first two hundred questions happened to contain. A number there would be a guess dressed as
        # a measurement, which §22.68's rule two forbids.
        result = self._run("--limit", "200", "--capability", "MR")
        assert result.returncode == 1
        assert "not projectable" in result.stdout

    def test_an_unknown_capability_names_the_census(self):
        result = self._run("--limit", "0", "--capability", "XX")
        assert result.returncode == 1
        assert "carries no XX" in result.stdout
        assert "ABS, IE, KU, MR, TR" in result.stdout


class TestMeasuredScopedCost:
    """The rate arithmetic, without a baseline file in the way.

    Each refusal here has a default that would produce a confident number: a missing bill priced at
    nothing, a zero denominator read as a free run, a negative bill credited as a discount.
    """

    CENSUS = {"MR": 121, "TR": 127}
    BILL = {
        "MR": {
            "billedCny": 5.87,
            "billedQuestions": 121,
            "billedRuns": 2,
            "source": "fixture",
            "model": "deepseek-chat",
            # §236.151: a bill prices the rendering it was rendered at.
            "rendering": "raw",
        }
    }

    def _cost(self, **override) -> object:
        call = {
            "capability": ["MR"],
            "census": self.CENSUS,
            "runs": 2,
            "capabilityRates": {"measured": self.BILL},
            "model": "deepseek-chat",
            "rendering": "raw",
        }
        call.update(override)
        return _call(f"mod.measuredScopedCost({json.dumps(call)})")

    def test_the_rate_is_the_bill_over_its_own_question_runs(self):
        cost = self._cost()
        assert cost["rows"][0]["cnyPerQuestionRun"] == pytest.approx(5.87 / 242)
        assert cost["total"] == pytest.approx(5.87)

    def test_a_bill_prices_only_the_model_it_was_rendered_for(self):
        """§236.147. `D2`'s shape, one level up: a 5.87 CNY bill cannot price a v4-pro dispatch.

        The measured branch is the one path that prints a number under the heading "MEASURED", so a
        rate carried across models is a confident figure at 7.3x the wrong price -- the same defect
        the dispatch gate refuses on the price-list axis, and this is the bill axis. `null` hands the
        caller back to the floor, which prints `LOWER BOUND` and needs a stated budget.
        """
        assert self._cost(model="deepseek-v4-pro") is None

    def test_a_bill_with_no_model_is_not_a_measurement_of_any_model(self):
        # Absent rather than wrong: the same answer, because an unattributed price is not evidence
        # about the dispatch being priced. `null` is the direction that under-claims.
        bill = {
            "MR": {
                "billedCny": 5.87,
                "billedQuestions": 121,
                "billedRuns": 2,
                "source": "fixture",
                "rendering": "raw",
            }
        }
        assert self._cost(capabilityRates={"measured": bill}) is None

    def test_a_projection_that_names_no_model_is_refused(self):
        # Not defaulted to the bill's model: that default is the defect with a friendlier name.
        result = _call_error(
            "mod.measuredScopedCost("
            + json.dumps(
                {
                    "capability": ["MR"],
                    "census": self.CENSUS,
                    "runs": 2,
                    "capabilityRates": {"measured": self.BILL},
                    "rendering": "raw",
                }
            )
            + ")"
        )
        assert result.returncode != 0
        assert "model" in result.stderr

    def test_an_uncovered_capability_answers_null_rather_than_a_mixture(self):
        assert self._cost(capability=["MR", "TR"]) is None

    def test_no_rates_at_all_answers_null(self):
        assert self._cost(capabilityRates=None) is None

    def test_a_bill_with_no_denominator_is_refused(self):
        broken = {"measured": {"MR": {"billedCny": 5.87, "billedQuestions": 0, "billedRuns": 2, "model": "deepseek-chat", "rendering": "raw"}}}
        result = _call_error(
            "mod.measuredScopedCost("
            + json.dumps({"capability": ["MR"], "census": self.CENSUS, "runs": 2, "capabilityRates": broken, "model": "deepseek-chat", "rendering": "raw"})
            + ")"
        )
        assert result.returncode != 0
        assert "cannot be zero" in result.stderr

    def test_a_bill_that_is_not_positive_is_refused(self):
        broken = {"measured": {"MR": {"billedCny": -1, "billedQuestions": 121, "billedRuns": 2, "model": "deepseek-chat", "rendering": "raw"}}}
        result = _call_error(
            "mod.measuredScopedCost("
            + json.dumps({"capability": ["MR"], "census": self.CENSUS, "runs": 2, "capabilityRates": broken, "model": "deepseek-chat", "rendering": "raw"})
            + ")"
        )
        assert result.returncode != 0
        assert "must be a positive number" in result.stderr

    def test_a_capability_the_census_does_not_carry_is_refused(self):
        result = _call_error(
            "mod.measuredScopedCost("
            + json.dumps(
                {"capability": ["MR"], "census": {"TR": 127}, "runs": 2, "capabilityRates": {"measured": self.BILL}, "model": "deepseek-chat", "rendering": "raw"}
            )
            + ")"
        )
        assert result.returncode != 0


def test_the_per_thousand_questions_line_is_the_observed_price_times_a_thousand() -> None:
    """The one figure comparable to a published bill without a scale factor.

    `perQuestionPerRun` is exact for the run it came from, so x 1,000 is what a thousand questions
    cost at the same rates -- and it must be printed beside the note that embeddings are absent,
    because a floor presented as a total is the defect every other cost row in this repository was
    written to prevent.
    """
    described = _run_js(
        "const projection = {"
        " scaled: true, factor: 1, questionFactor: 1, runFactor: 1,"
        " usage: { promptTokens: 0, cacheHitPromptTokens: 0, completionTokens: 0 },"
        " cost: { cached: 0, uncached: 0, output: 0, total: 0 },"
        " perQuestionPerRun: { cached: 0, uncached: 0, output: 0, total: 0.00658 },"
        " thinkingReachChanged: false,"
        " prices: { model: 'x', asOf: 'y', cacheHitCnyPerMillion: 1, cacheMissCnyPerMillion: 1, outputCnyPerMillion: 1 } };"
        "process.stdout.write(mod.describe(projection, { limit: 500, runs: 4 }).join('\\n'));"
    )
    assert described.returncode == 0, described.stderr
    assert "per 1,000 qs" in described.stdout
    assert "6.58 CNY" in described.stdout
    assert "embeddings not in the artifact" in described.stdout


class TestTheModelSelector:
    """A dispatch that runs a different model must be priced at that model or not at all.

    `D2` is the case: the reader rung's registration carried a 30-CNY ceiling, the dispatch ran
    `deepseek-v4-pro`, and 2.44 passes had already cost 35.63 at its peak rate while the same tokens
    were 4.89 at chat's. The gate refused to price it (correctly -- see
    `dispatch-cortex-memory-ab.py`), which left the experiment either unpriced or refused. The header of
    this file had promised `--prices` for that day and `parseArgs` never implemented it, so the promise
    was one more capability that existed only in a comment.
    """

    def _report(self, tmp_path):
        report = tmp_path / "report.json"
        report.write_text(
            json.dumps(
                {
                    "questionCount": OBSERVED_QUESTIONS,
                    "runs": OBSERVED_RUNS,
                    "llmUsage": OBSERVED,
                    "ablation": {"questionsByCapability": {"IE": 60, "MR": 40}},
                }
            ),
            encoding="utf-8",
        )
        return report

    def test_the_cli_prices_a_run_at_the_named_model(self, tmp_path):
        result = _cli(
            "--report", str(self._report(tmp_path)), "--limit", "100", "--runs", "2",
            "--model", "deepseek-v4-pro",
        )
        assert result.returncode == 0, result.stderr
        assert "deepseek-v4-pro" in result.stdout, (
            'the output does not name the model it was priced at, so a reader cannot tell this run '
            'from one priced at chat'
        )

    def test_an_unknown_model_is_refused_rather_than_priced_at_chats_rate(self, tmp_path):
        result = _cli(
            "--report", str(self._report(tmp_path)), "--limit", "100", "--runs", "2",
            "--model", "glm-4.6",
        )
        assert result.returncode != 0, (
            'an unpriced model was priced anyway: the number in the output would be chat\'s rate '
            'wearing another model\'s name, which is the failure the dispatch gate refuses'
        )
        assert "no price list" in result.stderr.lower() or "no prices" in result.stderr.lower()

    def test_the_off_peak_flag_halves_the_same_tokens(self, tmp_path):
        def total(*extra: str) -> float:
            result = _cli(
                "--report", str(self._report(tmp_path)), "--limit", "100", "--runs", "2",
                "--model", "deepseek-v4-pro", *extra,
            )
            assert result.returncode == 0, result.stderr
            match = re.search(r"TOTAL\s+([0-9.]+) CNY", result.stdout)
            assert match is not None, result.stdout
            return float(match.group(1))

        peak_cny = total()
        off_cny = total("--off-peak")
        assert off_cny == pytest.approx(peak_cny / 2, rel=1e-9), (
            f"off-peak priced {off_cny} against peak {peak_cny}; every v4-pro rate halves, so a "
            "ratio other than 2 means one of the three rates was left at its peak value"
        )

    def test_the_prices_line_names_the_band_the_run_was_priced_in(self, tmp_path):
        """A record of the price is part of the price.

        Two dispatches of the same size differ by 50% on this model, so a projection that printed only
        CNY would be un-comparable across the day -- the same reason `DEEPSEEK_PRICES` carries `asOf`.
        """
        result = _cli(
            "--report", str(self._report(tmp_path)), "--limit", "100", "--runs", "2",
            "--model", "deepseek-v4-pro", "--off-peak",
        )
        assert result.returncode == 0, result.stderr
        assert "0.15/4.5/13.5" in result.stdout, (
            "the price line prints the peak rates for an off-peak run, so the record of what was "
            "charged would be wrong by exactly the factor the flag exists to apply"
        )


class TestADeclaredPriceTable:
    """A provider this file has no table for, priced from a table the caller declares.

    The tool refuses to price an unknown model at another model's rate, and that refusal is right:
    `46652319719` was a `zhipu:glm-4.6` dispatch certified at 5.87 CNY against a bill near 24. The
    refusal has one consequence the campaign kept tripping over -- a provider whose official rate the
    repository cannot state offline could not be budgeted at all, so every such dispatch went out
    `--no-budget` and the gate stopped existing for exactly the runs that cost the most.

    `--prices` is the third option, and it is the one the module's own docstring has named since the
    table was written: the caller declares three rates **with their source and their date**, and the
    tool prices at those, printing that it did. The table is not trusted -- it is validated field by
    field, it must name the model it prices, and it must carry provenance, because a rate with no
    source is a number and the whole point of this file is that numbers are attributed.
    """

    DECLARED = {
        "asOf": "2026-12-12",
        "source": "the caller's own reading of open.bigmodel.cn/pricing",
        "model": "glm-4.6",
        "cacheHitCnyPerMillion": 1,
        "cacheMissCnyPerMillion": 4,
        "outputCnyPerMillion": 16,
    }

    def _table(self, tmp_path, **overrides) -> pathlib.Path:
        path = tmp_path / "prices.json"
        body = dict(self.DECLARED)
        for key, value in overrides.items():
            if value is None:
                body.pop(key, None)
            else:
                body[key] = value
        path.write_text(json.dumps(body))
        return path

    def _report(self, tmp_path) -> pathlib.Path:
        report = tmp_path / "report.json"
        report.write_text(
            json.dumps(
                {
                    "questionCount": OBSERVED_QUESTIONS,
                    "runs": OBSERVED_RUNS,
                    "llmUsage": OBSERVED,
                    "ablation": {"questionsByCapability": {"IE": 60, "MR": 40}},
                    "memoryArmConfig": {"reader": {"thinkingRoutes": []}},
                }
            )
        )
        return report

    def test_a_declared_table_prices_the_model_it_names(self):
        body = (
            "mod.pricesFor('zhipu:glm-4.6', { declared: "
            + json.dumps(self.DECLARED)
            + " })"
        )
        table = _call(body)
        assert table["cacheMissCnyPerMillion"] == 4
        assert table["model"] == "glm-4.6", (
            "the provider prefix is folded for the lookup and must not leak into the priced model"
        )

    def test_a_declared_table_for_another_model_is_refused_by_name(self):
        # The failure this prevents is the one the audit names: a price labelled with the wrong model
        # is corrupted in the same way a bill with the wrong model is, because neither says what it
        # actually charged.
        body = (
            "mod.pricesFor('zhipu:glm-4.6', { declared: "
            + json.dumps({**self.DECLARED, "model": "glm-4.5"})
            + " })"
        )
        result = _call_error(body)
        assert result.returncode != 0
        assert "glm-4.5" in result.stderr and "glm-4.6" in result.stderr, (
            "the refusal must name both models, or the operator cannot tell which side is wrong"
        )

    @pytest.mark.parametrize(
        ("field", "message"),
        [
            ("cacheHitCnyPerMillion", "must be a finite number"),
            ("cacheMissCnyPerMillion", "must be a finite number"),
            ("outputCnyPerMillion", "must be a finite number"),
            ("source", "must carry"),
            ("asOf", "must carry"),
        ],
    )
    def test_a_table_missing_a_field_is_refused_rather_than_defaulted(self, field, message):
        # The refusal, not the crash. `table.source.trim()` on an absent field throws a TypeError,
        # which exits non-zero and whose stack frame happens to contain the field's name -- so a
        # test that only looked for the name would pass on a table that was never validated. The
        # message is asserted because it is the difference between "this tool told me what to add"
        # and "this tool crashed on my file".
        table = {key: value for key, value in self.DECLARED.items() if key != field}
        result = _call_error(
            "mod.pricesFor('glm-4.6', { declared: " + json.dumps(table) + " })"
        )
        assert result.returncode != 0
        assert message in result.stderr, result.stderr
        assert field in result.stderr, (
            f"the refusal does not name {field}, so the operator has to guess which of six fields "
            "is the one that was missing"
        )
        assert "TypeError" not in result.stderr, (
            "the table reached the arithmetic and crashed there: the validation is not load-bearing"
        )

    @pytest.mark.parametrize("bad", [-1, "2", None, 0])
    def test_a_rate_that_is_not_a_positive_number_is_refused(self, bad):
        # Zero is excluded on purpose: a rate of 0 is a claim that the model is free, and it would
        # certify any budget at once. `"2"` is a string and `null` is absent; both would price at
        # NaN and print a total that no comparison can be made against.
        if bad is None:
            table = {key: value for key, value in self.DECLARED.items()}
            table.pop("cacheMissCnyPerMillion")
            table["cacheHitCnyPerMillion"] = None
        else:
            table = {**self.DECLARED, "cacheHitCnyPerMillion": bad}
        result = _call_error(
            "mod.pricesFor('glm-4.6', { declared: " + json.dumps(table) + " })"
        )
        assert result.returncode != 0
        assert "cacheHitCnyPerMillion" in result.stderr

    def test_the_command_line_prices_at_the_declared_rates(self, tmp_path):
        # 0.8M cached x 1 + 0.2M uncached x 4 + 0.1M output x 16 = 0.8 + 0.8 + 1.6 = 3.20 CNY.
        # The same fixture at `deepseek-chat`'s rates is 0.86, so the two totals are 3.7x apart and
        # a test that passed at the wrong table would be visible.
        result = _cli(
            "--report", str(self._report(tmp_path)),
            "--limit", str(OBSERVED_QUESTIONS), "--runs", str(OBSERVED_RUNS),
            "--model", "zhipu:glm-4.6", "--prices", str(self._table(tmp_path)),
        )
        assert result.returncode == 0, result.stderr
        assert "3.20 CNY" in result.stdout, result.stdout
        assert "declared" in result.stdout.lower(), (
            "the projection does not say the rates came from the caller, so a reader cannot tell a "
            "vendor table from an operator's estimate"
        )

    def test_the_prices_line_carries_the_declared_provenance(self, tmp_path):
        result = _cli(
            "--report", str(self._report(tmp_path)),
            "--limit", str(OBSERVED_QUESTIONS), "--runs", str(OBSERVED_RUNS),
            "--model", "zhipu:glm-4.6", "--prices", str(self._table(tmp_path)),
        )
        assert result.returncode == 0, result.stderr
        assert "2026-12-12" in result.stdout, "the date the rate was read is not printed"
        assert "open.bigmodel.cn" in result.stdout, "the source the rate was read from is not printed"

    def test_a_declared_table_without_a_model_is_refused(self, tmp_path):
        # A table that prices nothing in particular is an operator error with a silent failure mode:
        # it would be applied to whatever the default model is, which is the foreign-rate defect
        # this whole path exists to prevent.
        result = _cli(
            "--report", str(self._report(tmp_path)),
            "--limit", str(OBSERVED_QUESTIONS), "--runs", str(OBSERVED_RUNS),
            "--prices", str(self._table(tmp_path)),
        )
        assert result.returncode == 1
        assert "--model" in result.stderr

    def test_an_unknown_model_without_a_table_is_still_refused(self):
        # The escape hatch must not become a default: `pricesFor` alone still refuses.
        result = _call_error("mod.pricesFor('zhipu:glm-4.6')")
        assert result.returncode != 0
        assert "no price list" in result.stderr

    def test_the_usage_text_names_the_flag_the_parser_accepts(self):
        # The module's docstring has named `--prices` since the table was written and the parser did
        # not have it, which is a documented capability that did not exist -- the same defect class as
        # a criterion `acceptance.ts` has no row for.
        usage = _cli().stderr
        assert "--prices" in usage

    def test_a_declared_table_cannot_replace_a_builtin_vendor_rate(self):
        # The escape hatch is for a provider this file cannot price. Using it on one this file *does*
        # price would replace a dated, checkable vendor rate with an operator estimate, and the
        # projection would be uncomparable to the ledger it exists to be checked against.
        body = (
            "mod.pricesFor('deepseek-chat', { declared: "
            + json.dumps({**self.DECLARED, "model": "deepseek-chat"})
            + " })"
        )
        result = _call_error(body)
        assert result.returncode != 0
        assert "already" in result.stderr and "deepseek-chat" in result.stderr
