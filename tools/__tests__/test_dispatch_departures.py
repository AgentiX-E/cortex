"""The dispatcher declares its own departures, so the gate has a producer.

`§13.220.5` installed a step that reads the artifact against the registration and fails on a
departure nobody named. `41560510937` was its first live catch, and it caught exactly the shape the
step was built for: a 60-question glm smoke whose artifact said `reader.model: "deepseek-chat"
(registered) -> "glm-4.6" (ran)`, whose gate reported *"the run is an experiment that has not said
so"*, and which exited 1 -- after producing a complete, correct, unthrottled measurement (237 of 237
requests clean, zero refusals).

The gate was right and useless: the declaration it compares against was a repository variable that
a human had to remember to set. A check whose input is a human's memory is the defect `§13.220`
wrote the check to remove, one level up. So the dispatcher -- the only process that knows which
inputs it moved -- writes the variable itself, before dispatching, always.

## Why every call here passes `--no-budget`

These tests are about which variable is written and in what order. The spend gate added in
`test_dispatch_spend.py` prices the dispatch before any of that and refuses a full pass at the
default ceiling, so a call that left it on would be asserting the gate rather than the order --
and would start failing the first time the baseline's price moved. Passing `--no-budget` states
which question each test is asking; the gate is measured in its own file, against its own two
configurations.
"""

from __future__ import annotations

import importlib.util
import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'dispatch-cortex-memory-ab.py'


def _module():  # noqa: ANN202 - the dispatch script, imported by path
    spec = importlib.util.spec_from_file_location('dispatch_cortex_memory_ab', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TestTheDepartureList:
    def test_the_registered_configuration_declares_nothing(self) -> None:
        # The control, and the one that matters most: a registered dispatch must clear whatever the
        # last experiment left behind, or that experiment's declaration would excuse a run that
        # never made it.
        module = _module()
        assert module.departures(dict(module.INPUTS)) == []

    def test_a_moved_input_is_named_by_its_dispatch_name(self) -> None:
        # `model`, not `reader.model`: `--departs` resolves against the dispatch table, and the
        # artifact path is what the gate prints, not what it accepts. Naming the path would make
        # the declaration resolve to nothing, which is `§13.192.7.3` applied to the declaration.
        module = _module()
        inputs = dict(module.INPUTS, model='zhipu:glm-4.6')
        assert module.departures(inputs) == ['model']

    def test_an_input_set_to_its_registered_value_is_not_a_departure(self) -> None:
        # `--set limit=500` on a table that already says 500 moves nothing, and declaring it would
        # describe an intention rather than what ran.
        module = _module()
        inputs = dict(module.INPUTS)
        assert module.departures(inputs) == []
        inputs['limit'] = module.INPUTS['limit']
        assert module.departures(inputs) == []

    def test_several_moves_are_sorted_so_the_variable_is_stable(self) -> None:
        module = _module()
        inputs = dict(module.INPUTS, limit='60', model='zhipu:glm-4.6')
        assert module.departures(inputs) == ['limit', 'model']


class TestWritingTheVariable:
    def _recording(self, module, variables: list[dict]) -> list[tuple]:
        calls: list[tuple] = []

        def fake_req(method: str, path: str, payload=None, allow_empty: bool = False, **_rest):  # noqa: ANN001, ANN202
            # `allow_empty` is recorded, not swallowed. It used to be a parameter this fake
            # accepted and dropped, which made every write path look identical to the test while
            # the PATCH branch was sending `allow_empty=False` to an endpoint that answers 204
            # with no body -- and the re-dispatch of §13.234 died on precisely that, after writing
            # the variable, leaving a declaration for a run that was never sent.
            calls.append((method, path, payload, allow_empty))
            if method == 'GET':
                return {'variables': variables}
            return None

        module.req = fake_req
        return calls

    def test_an_existing_variable_is_updated_rather_than_duplicated(self) -> None:
        module = _module()
        calls = self._recording(
            module, [{'name': 'CORTEX_MEMORY_WORKERS', 'value': '1'},
                     {'name': module.DECLARED_DEPARTURES_VARIABLE, 'value': 'limit'}]
        )
        module.declare_departures(['model'])
        writes = [call for call in calls if call[0] != 'GET']
        assert len(writes) == 1
        assert writes[0][0] == 'PATCH'
        assert writes[0][1].endswith(module.DECLARED_DEPARTURES_VARIABLE)
        assert writes[0][2]['value'] == 'model'
        # GitHub answers this endpoint 204 with no body, and `req` parses JSON: without the flag
        # the write succeeds and the process still exits, which is the worst of both.
        assert writes[0][3] is True

    def test_a_missing_variable_is_created(self) -> None:
        # The two branches are not symmetric in consequence: PATCHing a name that does not exist
        # is a 404 that `req` turns into a process exit, and that would be a dispatch that never
        # happened for a reason unrelated to the run.
        module = _module()
        calls = self._recording(module, [{'name': 'CORTEX_MEMORY_WORKERS', 'value': '1'}])
        module.declare_departures(['model'])
        writes = [call for call in calls if call[0] != 'GET']
        assert [call[0] for call in writes] == ['POST']
        assert writes[0][1].endswith('/actions/variables')
        assert writes[0][2]['value'] == 'model'
        # A create answers 201 with a body, so the flag is not needed here -- and asserting it is
        # absent keeps the two branches from silently acquiring the same call shape.
        assert writes[0][3] is False

    def test_an_empty_list_deletes_rather_than_writing_an_empty_value(self) -> None:
        # Found by calling the API once instead of trusting the fake: GitHub answers
        # `422 Variable value cannot be empty`, so a write here would crash the dispatcher on the
        # commonest dispatch there is -- a registered one. Absence is also the precise meaning,
        # because `vars.X` interpolates to the empty string when the variable does not exist.
        module = _module()
        calls = self._recording(module, [{'name': module.DECLARED_DEPARTURES_VARIABLE, 'value': 'model'}])
        module.declare_departures([])
        writes = [call for call in calls if call[0] != 'GET']
        assert [call[0] for call in writes] == ['DELETE']
        # 204 with no body, the same shape as the update branch and the same failure if unread.
        assert writes[0][3] is True
        assert writes[0][1].endswith(module.DECLARED_DEPARTURES_VARIABLE)

    def test_an_empty_list_with_no_variable_writes_nothing(self) -> None:
        # A registered dispatch on a clean repository has nothing to say and nothing to undo. A
        # DELETE against a name that is not there is a 404, i.e. a dispatch that never happened.
        module = _module()
        calls = self._recording(module, [{'name': 'CORTEX_MEMORY_WORKERS', 'value': '1'}])
        module.declare_departures([])
        assert [call for call in calls if call[0] != 'GET'] == []

    def test_the_value_is_comma_joined_without_spaces(self) -> None:
        # The reading side splits on `,` and strips, so spaces would survive; they would also make
        # two dispatches that declare the same thing produce different variable values, which
        # makes a diff of the variable unreadable for the one thing it is for.
        module = _module()
        self._recording(module, [])
        assert module.declare_departures(['limit', 'model']) == 'limit,model'


class TestTheOrderOfOperations:
    def test_the_variable_is_written_before_the_dispatch_that_reads_it(self, monkeypatch, capsys) -> None:  # noqa: ANN001
        # The whole point of the round, and the assertion is about ORDER: the workflow reads the
        # variable when the job starts, so a write after the dispatch would describe the next run.
        # `41560510937` is what "written by nobody" costs -- a complete measurement refused for
        # bookkeeping.
        module = _module()
        order: list[str] = []

        def fake_req(method: str, path: str, payload=None, allow_empty: bool = False, **_rest):  # noqa: ANN001, ANN202
            if 'variables' in path:
                order.append(f'variable-{method}')
                return {'variables': []} if method == 'GET' else None
            if path.endswith('/dispatches'):
                order.append('dispatch')
                return None
            return {'tree': {'sha': 'b' * 40}}

        monkeypatch.setattr(module, 'req', fake_req)
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)

        # The model departs by its *spelling* (`deepseek:deepseek-chat` against the registered
        # `deepseek-chat`) rather than by its identity. These tests need a non-empty departure list
        # and nothing about models, and since §139.2 a dispatch that changes the reader's model
        # without pinning a judge is refused -- correctly, because that is `R1` and `D2`. Using a
        # foreign model here would make five tests about *variables* fail for a reason that belongs
        # to the judge gate, which is how a gate gets weakened to keep a helper green.
        assert module.main(['--no-budget', '--set', 'model=deepseek:deepseek-chat']) == 0
        assert 'dispatch' in order, order
        assert order.index('dispatch') > order.index('variable-GET'), order
        out = capsys.readouterr().out
        assert 'declaring departures: ' in out
        assert "['model']" in out


class TestTheOracleSwitch:
    """The evidence-source variable, which is a repository variable rather than an input.

    It cannot be a workflow input: `benchmark-cortex-memory.yml` sits at 24 of GitHub's 25
    `workflow_dispatch` inputs and `test_dispatch_inputs.py` refuses a workflow that reaches the
    limit, so the switch lives where `CORTEX_DECLARED_DEPARTURES` already lives -- written by the
    dispatcher through the API, read by the job from `vars`. The tests below are about the two
    properties that makes load-bearing: the value is never inherited, and a typo is never read as
    the corpus.
    """

    def test_absent_means_the_shipped_corpus(self) -> None:
        module = _module()
        assert module.oracle_switch({}) == '0'

    def test_the_empty_string_means_the_shipped_corpus(self) -> None:
        # What an unset repository variable interpolates to in the workflow's `|| '0'`.
        module = _module()
        assert module.oracle_switch({module.ORACLE_VARIABLE: ''}) == '0'

    def test_zero_and_one_are_the_two_states(self) -> None:
        module = _module()
        assert module.oracle_switch({module.ORACLE_VARIABLE: '0'}) == '0'
        assert module.oracle_switch({module.ORACLE_VARIABLE: '1'}) == '1'

    def test_a_typo_is_refused_instead_of_read_as_off(self) -> None:
        module = _module()
        with pytest.raises(SystemExit) as refusal:
            module.oracle_switch({module.ORACLE_VARIABLE: 'oracle'})
        assert module.ORACLE_VARIABLE in str(refusal.value)

    def test_the_variable_is_written_on_every_dispatch(self, monkeypatch, capsys) -> None:  # noqa: ANN001
        # The property that stops a `1` from outliving the run that asked for it: the dispatcher
        # writes `0` even when nobody asked for anything, so a dispatch made outside this script is
        # the only way to inherit the previous experiment's mode.
        module = _module()
        written: list[tuple[str, str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'write_variable',
            lambda name, value: written.append((name, value)) or value,
        )
        monkeypatch.delenv(module.ORACLE_VARIABLE, raising=False)

        assert module.main(['--no-budget', '--set', 'model=deepseek:deepseek-chat']) == 0
        assert (module.ORACLE_VARIABLE, '0') in written, written
        assert f'{module.ORACLE_VARIABLE} = 0' in capsys.readouterr().out

    def test_the_condition_is_declared_as_a_departure(self, monkeypatch) -> None:  # noqa: ANN001
        # The artifact will say `evidenceSource: gold-sessions`; a declaration that did not name it
        # would leave the gate's reader with a departure nobody asked for.
        module = _module()
        declared: list[list[str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(module, 'write_variable', lambda name, value: value)
        monkeypatch.setattr(module, 'declare_departures', lambda names: declared.append(names))
        monkeypatch.setenv(module.ORACLE_VARIABLE, '1')

        assert module.main(['--no-budget']) == 0
        # The artifact's field, not the repository variable's name: a declaration that names
        # no field is refused by the gate (`42500412709`), so the record has to point at
        # something a reader can look up in the artifact.
        assert declared and declared[0] == ['evidenceSource'], declared


class TestTheReaderSearchSwitch:
    """The second look's variable, and the departure it has to declare.

    Two properties, both learned from the same class of defect. It cannot be an input (the workflow sits
    one below GitHub's ceiling of 25), so it is written by the dispatcher and read by the job from `vars`;
    and because `memoryArmConfig.readerSearch` is on every artifact, a run that turned it on without
    declaring it would be filed by the registration gate as the shipped configuration.
    """

    def test_absent_means_the_registered_control(self) -> None:
        module = _module()
        assert module.reader_search_switch({}) == '0'
        assert module.reader_search_switch({module.READER_SEARCH_VARIABLE: ''}) == '0'

    def test_a_typo_is_refused_rather_than_read_as_off(self) -> None:
        # The defect this prevents is the one the whole switch exists against: a dispatch that asked for the
        # treatment, ran the control, and published `readerSearch: false` -- a field that is true and
        # useless.
        module = _module()
        with pytest.raises(SystemExit) as refusal:
            module.reader_search_switch({module.READER_SEARCH_VARIABLE: 'yes'})
        assert module.READER_SEARCH_VARIABLE in str(refusal.value)

    def test_the_switch_joins_the_declaration_only_when_it_is_on(self, monkeypatch) -> None:  # noqa: ANN001
        module = _module()
        declared: list[list[str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(module, 'write_variable', lambda name, value: value)
        monkeypatch.setattr(module, 'declare_departures', lambda names: declared.append(names))
        monkeypatch.setenv(module.READER_SEARCH_VARIABLE, '1')

        assert module.main(['--no-budget']) == 0
        # The artifact's field name, not the variable's: the gate resolves declarations against the
        # artifact, and `CORTEX_MEMORY_READER_SEARCH` resolves to nothing.
        assert declared and declared[0] == ['readerSearch'], declared

    def test_the_control_declares_nothing(self, monkeypatch) -> None:  # noqa: ANN001
        # `readerSearch: false` is the shipped arm, so declaring it would be the "names a field this run
        # did not move" case the gate reports as an intention rather than as a departure.
        module = _module()
        declared: list[list[str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(module, 'write_variable', lambda name, value: value)
        monkeypatch.setattr(module, 'declare_departures', lambda names: declared.append(names))
        monkeypatch.setenv(module.READER_SEARCH_VARIABLE, '0')

        assert module.main(['--no-budget']) == 0
        assert declared and declared[0] == [], declared


class TestTheReplyRepairSwitch:
    """The reply-contract repair's variable, on the same two properties as the evidence source.

    It cannot be a workflow input (the 24-of-25 ceiling), so it is written by the dispatcher and read by
    the job from `vars`. What has to hold is that it is never inherited and that a typo is refused here
    rather than three hours into a run -- `readReplyRepair` in `cortex-eval` would refuse it too, but a
    refused dispatch costs a second while a refused run costs the whole queue behind it.
    """

    def test_absent_means_the_registered_control(self) -> None:
        module = _module()
        assert module.reply_repair_switch({}) == 'off'
        assert module.reply_repair_switch({module.REPLY_REPAIR_VARIABLE: ''}) == 'off'

    def test_every_value_the_product_implements_round_trips(self) -> None:
        # The list is the arm's, not a second copy: `REPLY_REPAIRS` is what the error message offers and
        # what `readReplyRepair` accepts, and a value in one and not the other is a dispatch that dies late.
        module = _module()
        for name in module.REPLY_REPAIRS:
            assert module.reply_repair_switch({module.REPLY_REPAIR_VARIABLE: name}) == name

    def test_case_and_padding_are_normalised(self) -> None:
        # The repository variable is typed by a human in a settings page, and `Both` is not a different
        # treatment from `both`.
        module = _module()
        assert module.reply_repair_switch({module.REPLY_REPAIR_VARIABLE: ' Both '}) == 'both'

    def test_a_typo_is_refused_instead_of_read_as_off(self) -> None:
        module = _module()
        with pytest.raises(SystemExit) as refusal:
            module.reply_repair_switch({module.REPLY_REPAIR_VARIABLE: 'commit'})
        assert module.REPLY_REPAIR_VARIABLE in str(refusal.value)

    def test_the_variable_is_written_on_every_dispatch(self, monkeypatch, capsys) -> None:  # noqa: ANN001
        # The property that stops a `both` from outliving the run that asked for it.
        module = _module()
        written: list[tuple[str, str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'write_variable',
            lambda name, value: written.append((name, value)) or value,
        )
        monkeypatch.delenv(module.ORACLE_VARIABLE, raising=False)
        monkeypatch.delenv(module.REPLY_REPAIR_VARIABLE, raising=False)

        assert module.main(['--no-budget', '--set', 'model=deepseek:deepseek-chat']) == 0
        assert (module.REPLY_REPAIR_VARIABLE, 'off') in written, written
        assert f'{module.REPLY_REPAIR_VARIABLE} = off' in capsys.readouterr().out

    def test_the_treatment_is_declared_and_the_control_is_not(self, monkeypatch) -> None:  # noqa: ANN001
        # The artifact's field name, and only when the treatment is on: `off` is the registered value, so a
        # declaration there would name a field the run did not move -- which the gate reports as an
        # intention rather than a departure.
        module = _module()
        declared: list[list[str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(module, 'write_variable', lambda name, value: value)
        monkeypatch.setattr(module, 'declare_departures', lambda names: declared.append(names))
        monkeypatch.delenv(module.ORACLE_VARIABLE, raising=False)

        monkeypatch.setenv(module.REPLY_REPAIR_VARIABLE, 'both')
        assert module.main(['--no-budget']) == 0
        assert declared[0] == ['replyRepair'], declared

        monkeypatch.setenv(module.REPLY_REPAIR_VARIABLE, 'off')
        assert module.main(['--no-budget']) == 0
        assert declared[1] == [], declared


class TestTheAdmissionGateSwitches:
    """The gate's two axes, on the same properties as the three switches above.

    `CORTEX_MEMORY_THRESHOLD` and `CORTEX_MEMORY_CONFIDENCE` used to be literals in the workflow,
    and the reason was measurable rather than stylistic: with both at their floor (`0` and `none`)
    the value function is bounded below by the threshold, so `value >= 0` admits every turn and the
    confidence signal cannot change a single decision. The pair was unreachable, which is why every
    archived artifact -- including the registered 91.25% row -- carries the same configuration.

    Making them settable is not the same as making them change: what these tests hold is that the
    *default* still spells the registered configuration, that a value the arm cannot act on is
    refused here rather than three hours in, and that the names this file carries are the arm's
    names rather than a second copy that can drift.
    """

    def test_absent_means_the_registered_configuration(self) -> None:
        # Both, together: the registered pair is the floor of both axes, and a default that moved one
        # of them would silently change what "the registered configuration" means for every dispatch
        # that names nothing.
        module = _module()
        assert module.admission_threshold_switch({}) == '0'
        assert module.admission_threshold_switch({module.ADMISSION_THRESHOLD_VARIABLE: ''}) == '0'
        assert module.confidence_switch({}) == 'none'
        assert module.confidence_switch({module.CONFIDENCE_SIGNAL_VARIABLE: ''}) == 'none'

    def test_the_threshold_is_canonicalised_before_it_is_written(self) -> None:
        # The value crosses four boundaries as a string. `.25`, `0.250`, ` 0.25 ` and `0.25` are one
        # number and four spellings; a reader diffing the artifact's `threshold` against the
        # dispatcher's log should be comparing measurements.
        module = _module()
        for typed in ('0.25', '.25', '0.250', ' 0.25 ', '0.2500'):
            assert module.admission_threshold_switch({module.ADMISSION_THRESHOLD_VARIABLE: typed}) == '0.25', typed

    def test_the_two_boundaries_are_values_and_not_special_cases(self) -> None:
        # `0` is "admit everything" and `1` is "admit only a turn whose value is the ceiling". Both are
        # legitimate configurations -- the first is the registered one -- so both must round-trip
        # rather than be refused as degenerate.
        module = _module()
        assert module.admission_threshold_switch({module.ADMISSION_THRESHOLD_VARIABLE: '0'}) == '0'
        assert module.admission_threshold_switch({module.ADMISSION_THRESHOLD_VARIABLE: '1.0'}) == '1'

    @pytest.mark.parametrize('typed', ['1.5', '-0.1', 'quarter', '0,25', 'nan', 'inf', '0.25.1'])
    def test_a_value_the_arm_cannot_act_on_is_refused_here(self, typed: str) -> None:
        # `nan` and `inf` are the ones that matter: they parse as floats, they compare false against
        # every bound, and a gate configured with either rejects nothing for a reason no artifact
        # states. `Decimal` refuses neither, so the range check is what catches them.
        module = _module()
        with pytest.raises(SystemExit) as refusal:
            module.admission_threshold_switch({module.ADMISSION_THRESHOLD_VARIABLE: typed})
        assert module.ADMISSION_THRESHOLD_VARIABLE in str(refusal.value)

    def test_every_signal_name_the_arm_accepts_round_trips(self) -> None:
        module = _module()
        for name in module.CONFIDENCE_SIGNALS:
            assert module.confidence_switch({module.CONFIDENCE_SIGNAL_VARIABLE: name}) == name

    def test_the_signal_names_are_the_arms_names(self) -> None:
        # The one duplication in this file: the dispatcher is Python and the arm is TypeScript, so the
        # list cannot be imported. Without this test the copy would be a copy -- and a name the arm has
        # dropped would be refused three hours into a run instead of here.
        module = _module()
        source = (REPO / 'packages' / 'cortex-eval' / 'src' / 'bench-memory-arm.ts').read_text(
            encoding='utf-8'
        )
        block = re.search(r'const CONFIDENCE_SIGNALS = \{(.*?)\} as const;', source, re.S)
        assert block is not None, 'CONFIDENCE_SIGNALS not found in bench-memory-arm.ts'
        declared = tuple(re.findall(r'^\s{2}(\w+):', block.group(1), re.M))
        assert declared == tuple(module.CONFIDENCE_SIGNALS), (declared, module.CONFIDENCE_SIGNALS)

    def test_a_misspelled_signal_is_refused_instead_of_read_as_none(self) -> None:
        # Falling back to `none` would run the constant behaviour and the artifact would read as
        # evidence that per-turn variation does not help -- a negative result about a mechanism that
        # was never administered.
        module = _module()
        with pytest.raises(SystemExit) as refusal:
            module.confidence_switch({module.CONFIDENCE_SIGNAL_VARIABLE: 'lenght'})
        assert module.CONFIDENCE_SIGNAL_VARIABLE in str(refusal.value)

    def test_both_variables_are_written_on_every_dispatch(self, monkeypatch, capsys) -> None:  # noqa: ANN001
        # The property that stops a `0.25` from outliving the experiment that asked for it: a dispatch
        # that names nothing must reset the gate to the registered floor, or the next control would run
        # gated and its artifact would have to be read as a gate experiment nobody registered.
        module = _module()
        written: list[tuple[str, str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'write_variable',
            lambda name, value: written.append((name, value)) or value,
        )
        for name in (
            module.ORACLE_VARIABLE,
            module.REPLY_REPAIR_VARIABLE,
            module.CONFLICTS_VARIABLE,
            module.ADMISSION_THRESHOLD_VARIABLE,
            module.CONFIDENCE_SIGNAL_VARIABLE,
        ):
            monkeypatch.delenv(name, raising=False)

        assert module.main(['--no-budget', '--set', 'model=deepseek:deepseek-chat']) == 0
        assert (module.ADMISSION_THRESHOLD_VARIABLE, '0') in written, written
        assert (module.CONFIDENCE_SIGNAL_VARIABLE, 'none') in written, written
        out = capsys.readouterr().out
        assert f'{module.ADMISSION_THRESHOLD_VARIABLE} = 0' in out
        assert f'{module.CONFIDENCE_SIGNAL_VARIABLE} = none' in out

    def test_a_gated_dispatch_says_so_on_the_log(self, monkeypatch, capsys) -> None:  # noqa: ANN001
        # The marker is the only place a reader can see that this dispatch differs from the registered
        # one *before* the artifact exists -- the artifact takes four hours.
        module = _module()
        written: list[tuple[str, str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'write_variable',
            lambda name, value: written.append((name, value)) or value,
        )
        monkeypatch.setenv(module.ADMISSION_THRESHOLD_VARIABLE, '0.25')
        monkeypatch.setenv(module.CONFIDENCE_SIGNAL_VARIABLE, 'length')
        monkeypatch.delenv(module.ORACLE_VARIABLE, raising=False)
        monkeypatch.delenv(module.REPLY_REPAIR_VARIABLE, raising=False)
        monkeypatch.delenv(module.CONFLICTS_VARIABLE, raising=False)

        assert module.main(['--no-budget', '--set', 'model=deepseek:deepseek-chat']) == 0
        assert (module.ADMISSION_THRESHOLD_VARIABLE, '0.25') in written, written
        assert (module.CONFIDENCE_SIGNAL_VARIABLE, 'length') in written, written
        out = capsys.readouterr().out
        assert f'{module.ADMISSION_THRESHOLD_VARIABLE} = 0.25 *' in out
        assert f'{module.CONFIDENCE_SIGNAL_VARIABLE} = length *' in out


class TestTheInFlightLock:
    """One dispatch at a time, because the channel is thirteen repository variables.

    `main` writes the declaration, the oracle, the conflicts switch, the reader search, the reply repair,
    the superseded rendering, the index embedding, the lexical weighting, the session clock, the
    resolution, the admission threshold, the confidence signal and the judge pin -- before the POST. The workflow
    reads them when the job **starts**, which is not when it was dispatched, so a second dispatch
    landing in the gap makes the first run execute a configuration nobody asked for, with an artifact
    that accurately records what it applied and therefore cannot be read as wrong.

    It had never mattered: every archived experiment is one dispatch at a time, because a pair of arms
    meant two rounds. `§13.377.9` asks for two arms **at one sha**, which is the first experiment here
    that cannot be run one dispatch at a time -- and the first one where "dispatch both, they are
    independent" is false. The lock is the mechanism; the plan's paragraph was the discipline.
    """

    def test_an_idle_workflow_is_free(self) -> None:
        module = _module()
        assert module.in_flight_refusal([]) is None

    def test_completed_runs_do_not_hold_the_channel(self) -> None:
        # The overwhelmingly common case, and the one a naive "any run in the list" check would fail
        # on: the last twenty runs of this workflow are completed and none of them is in flight.
        module = _module()
        done = [
            {'id': 44711009470, 'status': 'completed', 'conclusion': 'failure'},
            {'id': 44689033513, 'status': 'completed', 'conclusion': 'success'},
        ]
        assert module.in_flight_refusal(done) is None

    def test_a_queued_run_holds_it_before_anything_is_written(self) -> None:
        # Queued is the state that matters most: the job has not started, so it has not read the
        # variables, and an overwrite now would be read by it later.
        module = _module()
        refusal = module.in_flight_refusal(
            [{'id': 1, 'status': 'queued', 'display_title': 'cortex-memory A/B'}]
        )
        assert refusal is not None
        assert '44711009470' not in refusal
        assert '1 queued' in refusal

    def test_a_running_run_is_named_so_the_reader_knows_what_to_wait_for(self) -> None:
        module = _module()
        refusal = module.in_flight_refusal(
            [{'id': 44711018477, 'status': 'in_progress', 'display_title': 'MR / llm'}]
        )
        assert refusal is not None
        assert '44711018477' in refusal
        assert 'MR / llm' in refusal
        # The refusal has to say why, because "wait" with no reason reads as an arbitrary gate.
        assert 'thirteen repository variables' in refusal
        assert '--allow-concurrent' in refusal

    def test_the_refusal_names_both_channels_it_is_protecting(self) -> None:
        """The sentence was narrower than the thing it guarded, and that is why it was bypassed.

        On 2026-12-12 two 500-question x 4-repetition arms were dispatched seconds apart because the
        refusal's reason was *"the channel is thirteen repository variables"* and the operator could
        show those had already been read. They had -- and the arms still spoiled each other, on a
        channel the sentence never mentioned: both point at the same hosted `/rerank` endpoint, whose
        quota is shared. One arm degraded on 1,000 of its 2,000 scoring calls and became unreadable.

        A gate whose stated reason is a subset of what it protects teaches the reader to look for the
        gap. Both channels are named here, and `--allow-concurrent` says which two things it is
        risking rather than "the channel".
        """
        module = _module()
        refusal = module.in_flight_refusal(
            [{'id': 44711018477, 'status': 'in_progress', 'display_title': 'cortex-memory A/B'}]
        )
        assert refusal is not None
        assert 'endpoint' in refusal and 'rerank' in refusal, (
            'the refusal names only the variable channel, which is the sentence that was used to '
            'justify dispatching two arms at once'
        )

    def test_main_refuses_before_writing_a_single_variable(self, monkeypatch) -> None:
        # Order is the assertion: a refusal after the first write has already clobbered the run it
        # was trying to protect.
        module = _module()
        written: list[str] = []
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'req',
            lambda method, path, payload=None, allow_empty=False, **_rest: (
                {'workflow_runs': [{'id': 9, 'status': 'in_progress'}]}
                if '/runs' in path
                else {'tree': {'sha': 'b' * 40}}
            ),
        )
        monkeypatch.setattr(
            module, 'write_variable', lambda name, value: written.append(name) or value
        )
        with pytest.raises(SystemExit) as raised:
            module.main(['--no-budget', '--set', 'capability=MR'])
        assert 'refusing to dispatch' in str(raised.value)
        assert written == []

    def test_the_override_says_what_it_is_risking_and_proceeds(self, monkeypatch, capsys) -> None:
        # `--allow-concurrent` exists for a dispatch that means to share the channel. It must not be
        # the default and it must not be silent about what it does.
        module = _module()
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'req',
            lambda method, path, payload=None, allow_empty=False, **_rest: (
                {'workflow_runs': [{'id': 9, 'status': 'in_progress'}]}
                if '/runs' in path
                else {'tree': {'sha': 'b' * 40}}
            ),
        )
        monkeypatch.setattr(module, 'write_variable', lambda name, value: value)
        assert module.main(['--no-budget', '--allow-concurrent', '--set', 'capability=MR']) == 0
        assert 'dispatched' in capsys.readouterr().out


class TestThePairCheck:
    """Two arms of one pair have to run one commit, and a push is the other way the ground moves.

    `S18`'s control went out at `a7eafcce` and a documentation commit was pushed to `master` while it
    ran. The treatment would then have been dispatched at the new sha, so two artifacts would have
    carried two `revision.sha` values and `E0` would have refused the pair -- for a difference that
    touched one Markdown file and not one line of the code that renders a prompt
    (`git diff a7eafcce 4de966c7 -- packages tools .github` is empty).

    `in_flight_refusal` guards the run channel and says nothing about pushes. This is the check for the
    other one, and it is deliberately not something the operator has to remember.
    """

    def test_the_sibling_on_the_same_commit_is_the_pair(self) -> None:
        module = _module()
        assert module.pair_refusal('a' * 40, {'id': 1, 'head_sha': 'a' * 40}) is None

    def test_a_push_between_the_arms_is_refused_and_both_shas_are_named(self) -> None:
        module = _module()
        refusal = module.pair_refusal('a' * 40, {'id': 44717750493, 'head_sha': 'b' * 40})
        assert refusal is not None
        assert 'refusing to pair' in refusal
        assert '44717750493' in refusal
        assert 'bbbbbbbbbbbb' in refusal and 'aaaaaaaaaaaa' in refusal
        # Nothing has been written when this fires, and the message has to say so, or an operator who
        # has just been refused will assume a run was spent.
        assert 'Nothing has been written and nothing has been spent' in refusal

    def test_an_unreadable_sibling_is_not_a_refusal(self) -> None:
        # A check whose input it cannot read must not fail the dispatch; `main` prints what it could not
        # compare instead. The alternative is a gate that stops working when an API shape changes.
        module = _module()
        assert module.pair_refusal('a' * 40, {}) is None
        assert module.pair_refusal('a' * 40, None) is None

    def test_the_flag_parses_with_its_value_and_does_not_reach_the_set_parser(self) -> None:
        module = _module()
        rest, finance = module.split_finance(['--pair-with', '44717750493', '--set', 'a=b'])
        assert rest == ['--set', 'a=b'], rest
        assert finance['flags']['--pair-with'] == '44717750493'

    def test_main_refuses_before_writing_anything_when_the_pair_moved(self, monkeypatch) -> None:
        module = _module()
        written: list[str] = []
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'req',
            lambda method, path, payload=None, allow_empty=False, **_rest: (
                {'id': 44717750493, 'head_sha': 'c' * 40}
                if '/runs/' in path
                else {'workflow_runs': []} if '/runs?' in path else {'tree': {'sha': 'b' * 40}}
            ),
        )
        monkeypatch.setattr(
            module, 'write_variable', lambda name, value: written.append(name) or value
        )
        with pytest.raises(SystemExit) as raised:
            module.main(['--no-budget', '--pair-with', '44717750493', '--set', 'capability=MR'])
        assert 'refusing to pair' in str(raised.value)
        assert written == []


class TestTheExtractionPrompt:
    """Which question the extraction asks, and why the answer is written on every dispatch.

    `PREREGISTRATION-EXTRACTION.md` §6 read the admission question at −12.17 points of `IE` while keeping
    35.6% of the names; `PREREGISTRATION-EXTRACTION-V2.md` §2 asks the coverage question under bars of its
    own. The two runs are one variable apart, so a dispatch that could not say which one it meant would make
    the second reading indistinguishable from a repeat of the first -- and a stale `coverage` left in the
    repository variable would silently make the *next* dispatch the wrong experiment.
    """

    def test_absent_means_the_question_every_archived_artifact_was_asked(self) -> None:
        module = _module()
        assert module.extraction_prompt_switch({}) == 'triage'
        assert module.extraction_prompt_switch({module.EXTRACTION_PROMPT_VARIABLE: ''}) == 'triage'

    def test_every_value_the_arm_implements_round_trips(self) -> None:
        # The two names are the arm's two label spellings, held here rather than imported because this is a
        # Python process talking to the API -- the same reason the pairing list is duplicated.
        module = _module()
        for name in ('triage', 'coverage', 'alongside'):
            assert module.extraction_prompt_switch({module.EXTRACTION_PROMPT_VARIABLE: name}) == name
        assert module.extraction_prompt_switch({module.EXTRACTION_PROMPT_VARIABLE: ' COVERAGE '}) == (
            'coverage'
        )

    def test_a_value_the_arm_cannot_read_is_refused_here(self) -> None:
        # Refused rather than read as triage: a run that fell back would publish the admission question's
        # accuracy under the coverage question's name, which is the one comparison this variable makes.
        module = _module()
        with pytest.raises(SystemExit) as refusal:
            module.extraction_prompt_switch({module.EXTRACTION_PROMPT_VARIABLE: 'exhaustive'})
        assert module.EXTRACTION_PROMPT_VARIABLE in str(refusal.value)

    def test_the_variable_is_reset_on_every_dispatch(self, monkeypatch, capsys) -> None:  # noqa: ANN001
        # The delete is the reset: the workflow falls back to `atoms` for an absent variable, so a dispatch
        # that says nothing restores the archived question instead of inheriting the last experiment's.
        module = _module()
        written: list[tuple[str, str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'write_variable',
            lambda name, value: written.append((name, value)) or value,
        )
        monkeypatch.delenv(module.EXTRACTION_PROMPT_VARIABLE, raising=False)
        monkeypatch.setenv(module.PAIRING_VARIABLE, 'extraction')

        assert module.main(['--no-budget', '--set', 'model=deepseek:deepseek-chat']) == 0
        assert (module.EXTRACTION_PROMPT_VARIABLE, '') in written, written
        out = capsys.readouterr().out
        # The composed value, not the variable: `atoms` is what the artifact will say, and it is what a
        # reader compares against the previous artifact before this run finishes.
        assert 'extraction=atoms' in out
        assert 'extraction=atoms-coverage' not in out

    def test_a_coverage_dispatch_says_which_artifact_label_it_will_produce(
        self, monkeypatch, capsys
    ) -> None:  # noqa: ANN001
        module = _module()
        written: list[tuple[str, str]] = []
        monkeypatch.setattr(module, 'req', lambda *a, **k: {'tree': {'sha': 'b' * 40}})
        monkeypatch.setattr(module, 'remote_head', lambda: 'a' * 40)
        monkeypatch.setattr(module, 'local_tree', lambda: 'b' * 40)
        monkeypatch.setattr(module, 'staleness_refusal', lambda *_: None)
        monkeypatch.setattr(
            module,
            'write_variable',
            lambda name, value: written.append((name, value)) or value,
        )
        monkeypatch.setenv(module.PAIRING_VARIABLE, 'extraction')
        monkeypatch.setenv(module.EXTRACTION_PROMPT_VARIABLE, 'coverage')

        assert module.main(['--no-budget', '--set', 'model=deepseek:deepseek-chat']) == 0
        assert (module.EXTRACTION_PROMPT_VARIABLE, 'coverage') in written, written
        assert 'extraction=atoms-coverage' in capsys.readouterr().out
