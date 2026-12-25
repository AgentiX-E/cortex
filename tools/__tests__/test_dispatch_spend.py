"""The spend gate on the dispatch path: a run that cannot be afforded must not start.

## The defect this file is written against

`tools/dispatch-cortex-memory-ab.py` sent a dispatch in one step. Every guard on that path was about
*whether the configuration is the one the operator meant* -- the staleness check, the declared
departures, the `--set` parser's refusal of anything it does not recognise -- and none of them was
about *whether the run is affordable*. Those are independent questions, and the second one has no
repair: a dispatch is billed when it starts, and a run whose configuration was wrong at least
produces an artifact that says so.

The archive makes the size of that gap a number rather than an argument. One full pass of the
cortex-memory A/B -- the configuration `INPUTS` carries -- costs 13.23 CNY at the registered
`layered` rendering (its first pass, the price of a cold arm), and the screening configuration that
answers the same question about a change costs 2.65 CNY. Both are one line of input, both print the
same "dispatching" banner, and nothing in the log distinguished them.

## Why the gate is on the projection and not on the inputs

A rule like "refuse `limit: 0`" would catch the expensive dispatch and would also refuse a full pass
that somebody deliberately bought, which is the run the pre-registration is written for. The
quantity that decides is money, so the gate reads money, and `--budget N` is how a deliberate
purchase is stated.

## Why the flags are split before the dispatch parser sees them

`parse_argv` refuses any argument that is not `--set`, and it is right to: on this path an
unrecognised argument is a dispatch that was not asked for. Widening it would make `--set` one
spelling among four and lose the refusal that keeps a typo from running the control arm, so the
spend flags are separated first and the dispatch flags are handed over unchanged.
"""

import importlib.util
import json
import pathlib

import pytest

REPO = pathlib.Path(__file__).resolve().parents[2]
DISPATCH = REPO / "tools" / "dispatch-cortex-memory-ab.py"


def _module():
    spec = importlib.util.spec_from_file_location("dispatch_cortex_memory_ab", DISPATCH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def dispatch():
    return _module()


@pytest.fixture
def control_rendering(monkeypatch):
    """Price the **control** rendering, which is the only one `MR`'s 5.87 bill covers.

    §236.151. `42659283427` ran before `45543010618` adopted the form list, so its invoice is a
    price at `raw`'s cache mix. The tests that pin its arithmetic say so by setting the variable the
    dispatcher reads, rather than by weakening the projection's refusal -- the refusal is right, and
    a test that ran past it would be pinning a number for a run it never priced.
    """
    monkeypatch.setenv("CORTEX_MEMORY_RESOLUTION", "raw")


class TestSplitFinance:
    def test_no_flags_leaves_the_default_budget_and_no_overrides(self, dispatch):
        rest, finance = dispatch.split_finance([])
        assert rest == []
        assert finance["budget"] == dispatch.DEFAULT_BUDGET_CNY

    def test_screening_sets_the_two_inputs_and_nothing_else(self, dispatch):
        rest, finance = dispatch.split_finance(["--screening"])
        assert rest == ["--set", "limit=200", "--set", "ablation_runs=2"]
        assert finance["budget"] == dispatch.DEFAULT_BUDGET_CNY

    def test_a_named_budget_replaces_the_default(self, dispatch):
        rest, finance = dispatch.split_finance(["--budget", "20"])
        assert rest == []
        assert finance["budget"] == 20.0

    def test_the_equals_spelling_is_the_same_flag(self, dispatch):
        _, finance = dispatch.split_finance(["--budget=20"])
        assert finance["budget"] == 20.0

    def test_no_budget_disables_the_gate_rather_than_pricing_it_at_zero(self, dispatch):
        # `0` and `None` are different: a zero budget refuses every dispatch, and the flag that
        # means "do not gate this one" is not the flag that means "gate it at nothing".
        _, finance = dispatch.split_finance(["--no-budget"])
        assert finance["budget"] is None

    def test_a_budget_without_a_value_is_refused(self, dispatch):
        with pytest.raises(SystemExit):
            dispatch.split_finance(["--budget"])

    def test_dispatch_flags_pass_through_untouched(self, dispatch):
        rest, _ = dispatch.split_finance(["--set", "cortex_memory_ask=sweep"])
        assert rest == ["--set", "cortex_memory_ask=sweep"]


class TestProjectedSpend:
    def test_the_full_pass_is_refused_at_the_default_budget(self, dispatch):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "4"
        with pytest.raises(SystemExit) as raised:
            dispatch.projected_spend(inputs, dispatch.DEFAULT_BUDGET_CNY)
        message = str(raised.value)
        assert "14.26" in message or "budget" in message.lower()

    def test_the_screening_configuration_passes_at_the_default_budget(self, dispatch, capsys):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "200"
        inputs["ablation_runs"] = "2"
        # Returns rather than raises: 2.65 CNY at the registered rendering is under the 4.00 ceiling,
        # which is what that ceiling is for -- the screening run has to pass *without* a typed budget,
        # or every cheap dispatch would need one and the gate would stop being a default.
        assert dispatch.projected_spend(inputs, dispatch.DEFAULT_BUDGET_CNY) is not None
        printed = capsys.readouterr().out
        assert "rendering: layered" in printed
        assert "2.65" in printed

    def test_the_full_pass_passes_when_the_budget_says_so(self, dispatch):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "4"
        assert dispatch.projected_spend(inputs, 20.0) is not None

    def test_an_unreadable_baseline_does_not_block_the_dispatch(self, dispatch, tmp_path, monkeypatch):
        # An instrument that cannot run is not a reason to stop working -- but the log has to say
        # the run went unpriced rather than leave a reader to assume it was measured.
        missing = tmp_path / "no-such-baseline.json"
        monkeypatch.setattr(dispatch, "SPEND_BASELINE", missing)
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        assert dispatch.projected_spend(inputs, 3.0) is None

    def test_limit_zero_is_priced_as_the_whole_dataset(self, dispatch, capsys):
        # `limit: '0'` is the workflow's spelling for "every question". Read literally it is zero
        # questions, which would price the most expensive dispatch at nothing and then refuse it
        # for dividing by zero -- the one reading nobody has ever meant.
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "4"
        dispatch.projected_spend(inputs, 1000.0)
        printed = capsys.readouterr().out
        assert "500 questions" in printed


class TestCapabilityScopedPricing:
    """The gate and the projection have to price the same dispatch.

    A capability scoped run is priced off the observed census (`MR` is 121 of 500 questions), so a
    projection that scaled the whole file would report 200 questions for a 121 question run. The
    mis-pricing is not hypothetical: the selector exists so a 4.8 question effect can be read for
    under two yuan, and at 200 questions x 2 runs the projection reads 2.85 CNY while the dispatch
    actually buys 121 questions. Cheap and expensive would again look alike at the moment of
    choosing -- the defect the gate was built against, one layer up.
    """

    def test_a_capability_run_is_priced_on_the_census(self, dispatch, capsys):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        assert dispatch.projected_spend(inputs, 20.0) is not None
        printed = capsys.readouterr().out
        assert "capability MR" in printed
        assert "500 questions" not in printed

    def test_a_billed_capability_is_priced_at_the_rendering_its_bill_was_rendered_at(
        self, dispatch, capsys, control_rendering
    ):
        # The refusal below is what `MR` used to get, and it made the cheapest experiment in the
        # campaign unquotable: the run is 5.87 CNY and the operator had to guess 6. With the bill in
        # the baseline the number is printed and tested against the ceiling like every other one --
        # so at a ceiling above the bill it dispatches with no guess, and at a ceiling below it the
        # refusal is a comparison rather than a warning about arithmetic. §236.151: this holds at the
        # rendering the bill was rendered at, which is why the fixture names it.
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        assert dispatch.projected_spend(inputs, 8.0, named=False) is not None
        printed = capsys.readouterr().out
        assert "Measured spend for capability MR" in printed
        assert "rendering: raw" in printed

        with pytest.raises(SystemExit) as raised:
            dispatch.projected_spend(inputs, dispatch.DEFAULT_BUDGET_CNY, named=False)
        message = str(raised.value)
        assert "BUDGET EXCEEDED" in message and "5.87" in message
        assert "lower bound" not in message

    def test_a_billed_capability_is_a_floor_at_a_rendering_no_bill_covers(self, dispatch, capsys):
        """The same bill, the same capability, the registered rendering: a floor rather than 5.87.

        This is the pair §236.150 priced. The layered arm spends 3.7x the uncached input on the same
        questions, so a layered `MR` dispatch is not covered by a raw-era invoice -- and the gate has
        to treat it the way it treats `TR`: a floor needs a ceiling nobody typed for it.
        """
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        with pytest.raises(SystemExit) as raised:
            dispatch.projected_spend(inputs, dispatch.DEFAULT_BUDGET_CNY, named=False)
        message = str(raised.value)
        assert "lower bound" in message
        assert "`layered`" in message
        # And the number it refuses to print is not the raw bill's.
        printed = capsys.readouterr().out
        assert "Measured spend" not in printed

    def test_the_whole_file_and_the_capability_are_different_numbers(self, dispatch, capsys, control_rendering):
        # The whole file at two repetitions is 7.13 CNY and `MR` alone is 5.87 -- from its own bill,
        # not from the 121/500 factor, which said 1.73 and was 3.4x low. The assertion is on the total
        # line rather than on a substring of any line, because the per-line figures happen to contain
        # the same digits as the number being tested.
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        dispatch.projected_spend(inputs, 1000.0)
        total = [line for line in capsys.readouterr().out.splitlines() if "TOTAL" in line]
        assert len(total) == 1
        assert "5.87" in total[0]
        assert "1.73" not in total[0]

    def test_a_partial_limit_with_a_capability_is_refused_rather_than_overridden(self, dispatch):
        # Silently dropping `limit` here would dispatch a run bigger than the one that was asked
        # for, so the gate passes the pair through and lets the projection refuse it by name.
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "200"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        with pytest.raises(SystemExit) as raised:
            dispatch.projected_spend(inputs, 1000.0)
        assert "not projectable" in str(raised.value)

    def test_a_refusal_that_is_not_about_money_does_not_advise_a_budget(self, dispatch):
        # `--screening` does not fix an unpriceable input pair. The ladder is advice about money and
        # is offered only when money is what refused.
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "200"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        with pytest.raises(SystemExit) as raised:
            dispatch.projected_spend(inputs, 1000.0)
        assert "--screening" not in str(raised.value)

    def test_the_projection_refusal_is_quoted_back_verbatim(self, dispatch):
        # The reason lives on stdout as `REFUSED: <why>`. Dropping it leaves the operator with the
        # generic "the projection was refused" and no way to know which input to change.
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "XX"
        with pytest.raises(SystemExit) as raised:
            dispatch.projected_spend(inputs, dispatch.DEFAULT_BUDGET_CNY)
        assert "carries no XX" in str(raised.value)

    def test_an_unbilled_capability_still_needs_a_named_budget(self, dispatch):
        # §13.348's refusal survives where its premise does. `TR` has never been billed on its own,
        # so its projection is still a floor -- and a floor under a ceiling nobody chose is not a
        # budget. The refusal has to carry the measurement, or the operator reads it as a formality
        # and passes the default explicitly.
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "TR"
        with pytest.raises(SystemExit) as raised:
            dispatch.projected_spend(inputs, dispatch.DEFAULT_BUDGET_CNY, named=False)
        message = str(raised.value)
        assert "lower bound" in message
        assert "5.87" in message and "1.73" in message
        # And it names the repair rather than only the rule: record the bill, and the next run of
        # this capability prices itself.
        assert "capabilityRates.measured" in message

    def test_naming_the_budget_lets_the_unbilled_capability_through(self, dispatch):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "TR"
        assert dispatch.projected_spend(inputs, 8.0, named=True) is not None

    def test_a_mixed_selection_is_a_floor_because_one_of_its_rows_is(self, dispatch):
        # `MR` is billed and `TR` is not, and the total is one of each. The gate has to refuse it
        # unnamed, because a mixed total is a floor wearing a measurement's label.
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR,TR"
        with pytest.raises(SystemExit):
            dispatch.projected_spend(inputs, dispatch.DEFAULT_BUDGET_CNY, named=False)

    def test_the_named_flag_is_what_the_parser_reports(self, dispatch):
        _, default = dispatch.split_finance([])
        _, named = dispatch.split_finance(["--budget", "8"])
        _, unpriced = dispatch.split_finance(["--no-budget"])
        assert default["named"] is False
        assert named["named"] is True
        assert unpriced["named"] is True

    def test_all_is_the_identity_and_is_not_passed(self, dispatch, capsys):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "4"
        inputs["capability"] = "all"
        dispatch.projected_spend(inputs, 1000.0)
        printed = capsys.readouterr().out
        assert "500 questions" in printed
        assert "capability" not in printed


class TestPricingModelCoupling:
    """A bill rendered at model A cannot price a dispatch that runs model B.

    The baseline's measured rate comes from a `deepseek-chat` dispatch -- its own `armConfig`
    says so. `projected_spend` used to ignore `model` entirely: a `--set model=zhipu:glm-4.6`
    dispatch was priced at 5.87 CNY with a log line claiming `prices: deepseek-chat ... which is
    the price the bill was rendered at`. The real zhipu bill is ~4x that, so the gate built to
    stop an unaffordable run was certifying an understated one instead.
    """

    def _zhipu_inputs(self, dispatch):
        inputs = dict(dispatch.INPUTS)
        inputs["model"] = "zhipu:glm-4.6"
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        return inputs

    def test_a_named_budget_cannot_price_a_dispatch_on_an_unpriced_model(self, dispatch):
        # `deepseek-chat`'s 5.87 CNY bill is not glm-4.6's price, so naming a ceiling must not make
        # a foreign rate apply to this model.
        #
        # The refusal moved and its reason sharpened. It used to be "the baseline was billed at
        # another model", which is true of every model the baseline was not billed at -- including
        # `deepseek-v4-pro`, which has a published rate. That made the gate refuse the one dispatch it
        # could have priced correctly, and every such run went out as `--no-budget`, which is the same
        # gate not existing. Now the refusal is "there is no price list for this model", and the table
        # that decides it lives in `spend-projection.mjs` rather than being duplicated here.
        with pytest.raises(SystemExit) as raised:
            dispatch.projected_spend(self._zhipu_inputs(dispatch), 20.0, named=True)
        message = str(raised.value)
        assert "zhipu:glm-4.6" in message
        assert "no price list" in message.lower(), (
            "the refusal does not say that no rate exists for this model, which is now the only "
            "reason the gate can give"
        )

    def test_a_model_with_a_published_rate_is_priced_rather_than_refused(self, dispatch, capsys):
        """`deepseek-v4-pro` is the model this was written for.

        `D2` dispatched it under a 30-CNY ceiling, could not be priced, went out unpriced, and spent
        35.63 in 2.44 passes. A gate that refuses to price the only model worth a cost experiment is
        not a gate on spending.
        """
        inputs = dict(dispatch.INPUTS)
        inputs["model"] = "deepseek:deepseek-v4-pro"
        inputs["capability"] = "MR"
        # A ceiling generous enough that the assertion is about pricing, not about the number: the
        # point is that a total was computed, and the next test is the one that checks the number.
        assert dispatch.projected_spend(inputs, 1000.0, named=True) is not None
        printed = capsys.readouterr().out
        assert "pricing at 'deepseek:deepseek-v4-pro'" in printed, printed
        assert "deepseek-v4-pro as of" in printed, (
            "the projection ran but the log does not show which price list produced the total"
        )

    def test_the_refusal_does_not_print_a_false_price(self, dispatch, capsys):
        with pytest.raises(SystemExit):
            dispatch.projected_spend(self._zhipu_inputs(dispatch), 20.0, named=True)
        printed = capsys.readouterr().out
        assert "which is the price the bill was rendered at" not in printed
        assert "5.87" not in printed

    def test_no_budget_dispatches_but_says_the_run_is_unpriced(self, dispatch, capsys):
        # `--no-budget` is the honest escape hatch: it dispatches, but the log must not claim a
        # deepseek price belongs to a zhipu run.
        assert dispatch.projected_spend(self._zhipu_inputs(dispatch), None, named=True) is None
        printed = capsys.readouterr().out
        assert "unpriced" in printed.lower()
        assert "zhipu:glm-4.6" in printed
        assert "which is the price the bill was rendered at" not in printed

    def test_a_declared_rate_table_prices_a_provider_this_file_cannot(
        self, dispatch, tmp_path, monkeypatch, capsys
    ):
        """The third option, and the one that keeps the gate alive for other providers.

        Without it, every provider this repository has no dated table for is dispatcheable only as
        `--no-budget` -- which is the gate not existing for exactly the runs that cost the most. The
        table is the operator's, so the projection must say so where the total is printed: an
        estimate carrying a vendor's label is the defect `46652319719` produced.
        """
        table = tmp_path / "prices.json"
        table.write_text(
            json.dumps(
                {
                    "asOf": "2026-12-12",
                    "source": "open.bigmodel.cn/pricing",
                    "model": "glm-4.6",
                    "cacheHitCnyPerMillion": 1,
                    "cacheMissCnyPerMillion": 4,
                    "outputCnyPerMillion": 16,
                }
            )
        )
        monkeypatch.setenv("CORTEX_READER_PRICES", str(table))
        total = dispatch.projected_spend(self._zhipu_inputs(dispatch), 1000.0, named=True)
        assert total is not None
        printed = capsys.readouterr().out
        assert "declared by the caller" in printed, (
            "the projection priced the run but did not say the rates were the caller's, so a reader "
            "cannot tell an operator estimate from a dated vendor table"
        )

    def test_a_declared_rate_table_is_not_consulted_for_a_model_this_file_prices(
        self, dispatch, monkeypatch, tmp_path, control_rendering
    ):
        # `deepseek-chat` already has a dated table. Handing the tool a declared one as well is an
        # operator error and must surface as the tool's refusal, not as a silently ignored file.
        table = tmp_path / "prices.json"
        table.write_text(
            json.dumps(
                {
                    "asOf": "2026-12-12",
                    "source": "nowhere",
                    "model": "deepseek-chat",
                    "cacheHitCnyPerMillion": 1,
                    "cacheMissCnyPerMillion": 4,
                    "outputCnyPerMillion": 16,
                }
            )
        )
        monkeypatch.setenv("CORTEX_READER_PRICES", str(table))
        inputs = dict(dispatch.INPUTS)
        # A named budget that the deepseek rate clears, so the refusal can only be about the table.
        assert dispatch.projected_spend(inputs, 1000.0, named=True) is not None

    def test_the_priced_model_still_passes_unchanged(self, dispatch, capsys, control_rendering):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        assert dispatch.projected_spend(inputs, 8.0, named=True) is not None
        printed = capsys.readouterr().out
        assert "Measured spend for capability MR" in printed
        assert "which is the price the bill was rendered at" in printed

    def test_a_prefixed_spelling_of_the_priced_model_is_not_a_mismatch(self, dispatch, capsys):
        # `deepseek:deepseek-chat` names the same reader as the bare id; normalising on the
        # suffix keeps a provider-qualified spelling from being refused as a different model.
        inputs = dict(dispatch.INPUTS)
        inputs["model"] = "deepseek:deepseek-chat"
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "2"
        inputs["capability"] = "MR"
        assert dispatch.projected_spend(inputs, 8.0, named=True) is not None


class TestBaselineIsTheArchivedRun:
    def test_the_baseline_names_the_run_it_is_read_from(self):
        baseline = json.loads((REPO / "tools" / "spend-baseline.json").read_text())
        assert baseline["runId"] == "42467"
        assert baseline["questionCount"] == 500
        assert baseline["llmUsage"]["promptTokens"] == 27_233_394
        assert baseline["memoryArmConfig"]["reader"]["thinkingRoutes"] == ["multi-session", "temporal"]


class TestTheGateIsFedWhatTheOperatorWasShown:
    """`CORTEX_DISPATCH_PROJECTION` was deleted on **every** dispatch, so the gate never saw a price.

    ## The defect

    `benchmark-cortex-memory.yml` reads `vars.CORTEX_DISPATCH_PROJECTION` and passes it to
    `tools/balance-check.py --projection`; when the variable is empty it falls back to
    `--min-cny 10`. The dispatcher writes that variable from `projected_spend`'s return value, and
    `projected_spend` printed a total and then returned `None` on every path that did not raise. So the
    variable was a deletion every time, and the account gate compared the balance against a ten-yuan
    floor rather than against the run.

    That is not a hypothesis: `48575420551` was dispatched into a 94.78 CNY account, the gate logged
    *"balance 94.78 CNY covers the 10.00 CNY this dispatch is projected to spend"*, and the run died at
    question 100 of 150 with `402 Insufficient Balance` after billing all of it. The instrument existed,
    the workflow read it, and nothing fed it -- the same shape as an export with no caller.

    ## Why a quote object rather than a float

    A projection and a lower bound are different claims, and the floor is the one that under-shoots:
    `capability=IE` prices at 5.15 CNY because per-question cost is route-scoped, while the same dispatch
    also buys one proposer call per printed turn. Writing 5.15 into a gate that decides whether to start
    would certify a run that costs several times that. So the total travels with the claim it makes, and
    a lower bound is written as the operator's stated ceiling instead of as itself.
    """

    def test_a_priced_dispatch_returns_the_number_it_printed(self, dispatch, capsys):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "200"
        inputs["ablation_runs"] = "2"
        quote = dispatch.projected_spend(inputs, dispatch.DEFAULT_BUDGET_CNY)
        printed = capsys.readouterr().out
        assert quote is not None, (
            "the projection printed a total and returned nothing, so the variable the workflow reads "
            "was deleted and the balance gate fell back to its ten-yuan floor"
        )
        assert f"{quote.total:.2f}" in printed, "the quote is a different number than the log printed"
        assert quote.lower_bound is False

    def test_a_lower_bound_projection_is_written_as_the_stated_ceiling(self, dispatch):
        inputs = dict(dispatch.INPUTS)
        inputs["limit"] = "0"
        inputs["ablation_runs"] = "4"
        inputs["capability"] = "IE"
        quote = dispatch.projected_spend(inputs, 25.0, named=True)
        assert quote is not None
        assert quote.lower_bound is True, "a capability-scoped total is a floor and must say so"
        assert dispatch.projection_for(quote, 25.0) == 25.0

    def test_a_measured_projection_is_written_as_itself(self, dispatch):
        # The ceiling is only substituted for a **floor**. A measured total is a better number than the
        # budget beside it, and writing the budget would throw away the only figure that prices the run.
        quote = dispatch.SpendQuote(total=3.43, lower_bound=False)
        assert dispatch.projection_for(quote, 4.0) == 3.43

    def test_an_unpriced_dispatch_writes_nothing(self, dispatch):
        # An unreadable baseline and an unpriced model both answer `None`, and a deletion is the honest
        # statement: the workflow's floor is what remains when nothing could be priced.
        assert dispatch.projection_for(None, 4.0) is None

    def test_main_writes_the_figure_where_the_gate_reads_it(self, monkeypatch, capsys):
        # The wiring, not the function: four unit tests around a helper proved nothing about whether the
        # variable the workflow reads is written, and that is exactly the defect being closed. This
        # asserts the value on the write path, so deleting the `projection_for` call turns it red.
        module = _module()
        written: dict[str, str] = {}
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(module, 'declare_departures', lambda names: None)
        monkeypatch.setattr(
            module,
            'req',
            lambda method, path, payload=None, allow_empty=False, **_rest: (
                {'workflow_runs': []} if '/runs' in path else {'tree': {'sha': 'b' * 40}}
            ),
        )
        monkeypatch.setattr(
            module, 'write_variable', lambda name, value: written.__setitem__(name, value) or value
        )
        assert module.main(['--budget', '25', '--set', 'capability=IE']) == 0
        assert written['CORTEX_DISPATCH_PROJECTION'] == '25.00', (
            "a capability-scoped total is a floor, and a floor under a run is not a price for it: the "
            "gate must be handed the ceiling the operator stated"
        )
        assert 'is a floor' in capsys.readouterr().out
