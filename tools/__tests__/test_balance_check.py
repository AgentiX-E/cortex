#!/usr/bin/env python3
"""A dispatch the account cannot pay for should be refused in five seconds, not seventy minutes.

Run `48447192991` was the `idf` arm: 500 questions, four repetitions, a projection of **17.16 CNY** the
dispatcher printed before it fired. It spent **15.7 CNY** and seventy minutes placing 4,530 calls, then died
on run three of four with

    402 Payment Required -- {"error":{"message":"Insufficient Balance ..."}}

and produced no reading. Every instrument in the dispatch path priced that run and none asked the one
question the bill depends on: **what does the account hold right now**. `tools/spend-projection.mjs` answers
"what will this cost", `tools/job-budget.py` answers "will it fit in the wall clock", and
`probe-quota.yml` answers "can the provider be reached" -- as a separate dispatch nobody runs before
spending.

This file tests the step that closes it, and the properties are about the three ways a balance can be
unreadable, because each of them used to be indistinguishable from "yes":

| property | the failure it prevents |
| --- | --- |
| a balance below the projection refuses, naming both numbers | the refusal has to be actionable; "insufficient balance" with no figures sends the operator to the provider's console to guess |
| a balance equal to the projection passes | the boundary is a bill that can be paid exactly, and an off-by-one-cent refusal is a gate that fails on rounding |
| `is_available: false` refuses even with money in the account | the provider states both; a funded-but-suspended account is not a payable one |
| a response with no CNY entry refuses | the currency is a field, not an assumption: a USD balance compared to a CNY projection is a unit error with money attached |
| a string balance is read as a decimal, not a float | `17.16` as a float is `17.159999999999996`, which is below `17.16` and would refuse a payable dispatch |
| a missing or malformed response refuses | an instrument that cannot run is not evidence of solvency, and the whole point of this one is the money |
| the floor is the larger of the projection and a named minimum | a dispatch with no projection (the dispatcher could not price it) still must not start on an empty account |
| the workflow runs it before the arm, on the number the operator was quoted | a gate placed after the spend is a post-mortem, and one that prices a different number than the dispatch quoted is a second opinion |

The last row is the wiring, and it is the half that failed in §13.383: a check nobody calls is a check that
does not exist.
"""

from __future__ import annotations

import importlib.util
import sys
from decimal import Decimal
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools/balance-check.py'
WORKFLOW = ROOT / '.github/workflows/benchmark-cortex-memory.yml'
DISPATCHER = ROOT / 'tools/dispatch-cortex-memory-ab.py'


def load_module():
    """Import the script by path, so the tests exercise the file the job runs."""
    spec = importlib.util.spec_from_file_location('balance_check', SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


BALANCE = load_module()


def payload(total: str, currency: str = 'CNY', available: bool = True) -> dict:
    return {
        'is_available': available,
        'balance_infos': [{'currency': currency, 'total_balance': total, 'granted_balance': '0.00', 'topped_up_balance': total}],
    }


def test_a_balance_above_the_projection_passes() -> None:
    ok, message = BALANCE.verdict(Decimal('20.00'), Decimal('17.16'))
    assert ok is True
    # Both numbers travel with the verdict, because a pass that prints nothing cannot be told from a gate
    # that never ran.
    assert '20.00' in message and '17.16' in message


def test_a_balance_equal_to_the_projection_passes() -> None:
    """A bill that can be paid exactly is payable; refusing at the boundary is a rounding gate."""
    ok, _ = BALANCE.verdict(Decimal('17.16'), Decimal('17.16'))
    assert ok is True


def test_a_balance_below_the_projection_refuses_and_names_both() -> None:
    ok, message = BALANCE.verdict(Decimal('15.70'), Decimal('17.16'))
    assert ok is False
    assert '15.70' in message and '17.16' in message
    # The shortfall is the number that tells an operator how much to top up.
    assert '1.46' in message


def test_a_string_balance_is_read_as_a_decimal_and_not_a_float() -> None:
    """`float('17.16')` is 17.159999999999997 and would lose a payable dispatch to its own rounding."""
    balance = BALANCE.read_balance(payload('17.1600'))
    assert balance == Decimal('17.16')
    ok, _ = BALANCE.verdict(balance, Decimal('17.16'))
    assert ok is True


def test_the_cny_entry_is_the_one_read() -> None:
    """A projection is in CNY, so the balance compared to it has to be the CNY balance."""
    mixed = {
        'is_available': True,
        'balance_infos': [
            {'currency': 'USD', 'total_balance': '9.00'},
            {'currency': 'CNY', 'total_balance': '42.50'},
        ],
    }
    assert BALANCE.read_balance(mixed) == Decimal('42.50')


def test_a_balance_with_no_cny_entry_is_unreadable() -> None:
    one_currency = {'is_available': True, 'balance_infos': [{'currency': 'USD', 'total_balance': '9.00'}]}
    assert BALANCE.read_balance(one_currency) is None


def test_an_unavailable_account_has_no_balance_to_compare() -> None:
    assert BALANCE.read_balance(payload('100.00', available=False)) is None


@pytest.mark.parametrize(
    'broken',
    [
        {},
        {'is_available': True},
        {'is_available': True, 'balance_infos': []},
        {'is_available': True, 'balance_infos': [{'currency': 'CNY'}]},
        {'is_available': True, 'balance_infos': [{'currency': 'CNY', 'total_balance': 'not a number'}]},
        {'is_available': True, 'balance_infos': [{'currency': 'CNY', 'total_balance': True}]},
        None,
        'a string where the object was expected',
    ],
)
def test_an_unreadable_response_refuses_rather_than_allowing(broken) -> None:
    assert BALANCE.read_balance(broken) is None


def test_the_floor_is_the_larger_of_the_projection_and_the_minimum() -> None:
    """A dispatch the dispatcher could not price still must not start on an empty account."""
    assert BALANCE.floor(Decimal('17.16'), Decimal('10')) == Decimal('17.16')
    assert BALANCE.floor(Decimal('3.00'), Decimal('10')) == Decimal('10')
    assert BALANCE.floor(None, Decimal('10')) == Decimal('10')


def test_the_cli_passes_and_prints_the_two_numbers(monkeypatch, capsys) -> None:
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-key')
    monkeypatch.setattr(BALANCE, 'fetch_balance', lambda *a, **k: payload('20.00'))
    assert BALANCE.main(['--projection', '17.16']) == 0
    out = capsys.readouterr().out
    assert '20.00' in out and '17.16' in out


def test_the_cli_refuses_a_balance_below_the_projection(monkeypatch, capsys) -> None:
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-key')
    monkeypatch.setattr(BALANCE, 'fetch_balance', lambda *a, **k: payload('15.70'))
    assert BALANCE.main(['--projection', '17.16']) == 3
    err = capsys.readouterr().err
    assert '15.70' in err and '17.16' in err


def test_the_cli_refuses_an_unreadable_balance_with_its_own_code(monkeypatch, capsys) -> None:
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-key')
    """Two refusal codes, because the fix differs: top up, or repair the credential/endpoint."""
    monkeypatch.setattr(BALANCE, 'fetch_balance', lambda *a, **k: None)
    # `3` would send the operator to the billing page for a credential problem.
    assert BALANCE.main(['--projection', '17.16']) == 4
    assert 'unreadable' in capsys.readouterr().err.lower()


def test_the_cli_uses_the_floor_when_no_projection_was_quoted(monkeypatch, capsys) -> None:
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-key')
    monkeypatch.setattr(BALANCE, 'fetch_balance', lambda *a, **k: payload('4.00'))
    assert BALANCE.main(['--min-cny', '10']) == 3
    assert '10' in capsys.readouterr().err


def test_the_cli_refuses_a_malformed_projection_rather_than_ignoring_it(monkeypatch) -> None:
    """A projection that parsed to nothing would turn the gate off while still printing a verdict."""
    monkeypatch.setattr(BALANCE, 'fetch_balance', lambda *a, **k: payload('100.00'))
    assert BALANCE.main(['--projection', 'seventeen']) == 2


def test_the_workflow_runs_the_check_before_the_arm_on_the_quoted_number() -> None:
    text = WORKFLOW.read_text(encoding='utf-8')
    assert 'tools/balance-check.py' in text
    check = text.index('tools/balance-check.py')
    arm = text.index('- name: Run cortex-memory A/B')
    assert check < arm, 'the balance check has to precede the spend, not describe it'
    # The number compared is the one the dispatcher quoted to the operator, not a second projection.
    assert 'CORTEX_DISPATCH_PROJECTION' in text[check - 600 : check + 600]


def test_the_dispatcher_records_the_projection_it_quoted() -> None:
    """The write has to be fed by a **figure**, which this test could not tell until it was rewritten.

    Its first version asserted that the string `projection = projected_spend(` appears in the
    dispatcher and that it appears before the write. Both were true for a year while `projected_spend`
    returned `None` on every path that did not raise -- so the variable was deleted on every dispatch
    and the workflow's gate fell back to `--min-cny 10`. That is `48575420551`: a 94.78 CNY account
    passed a gate that logged *"covers the 10.00 CNY this dispatch is projected to spend"* and died at
    question 100 of 150 with `402 Insufficient Balance`.

    A text assertion can check that a call is written; only a behaviour test can check that it returns
    something. `test_dispatch_spend.py::TestTheGateIsFedWhatTheOperatorWasShown` runs `main` and
    asserts the value on the write path. What stays here is the ordering, which is about the file.
    """
    text = DISPATCHER.read_text(encoding='utf-8')
    assert 'CORTEX_DISPATCH_PROJECTION' in text
    # The quote is taken, converted to the figure the gate checks, and only then written.
    assert 'quote = projected_spend(' in text
    assert 'projection = projection_for(quote, finance["budget"])' in text
    quoted = text.index('quote = projected_spend(')
    converted = text.index('projection = projection_for(quote')
    write = text.index('write_variable(PROJECTION_VARIABLE')
    assert quoted < converted < write, (
        'the variable has to be written from the projection, through the figure the gate should '
        'check, and not before either of them'
    )


def test_the_cli_says_which_variable_is_missing_when_the_credential_is(monkeypatch, capsys) -> None:
    """A credential problem is not a billing problem, and the message has to say which one it is."""
    monkeypatch.delenv('DEEPSEEK_API_KEY', raising=False)
    assert BALANCE.main(['--projection', '17.16']) == 4
    assert 'DEEPSEEK_API_KEY' in capsys.readouterr().err


class _Response:
    """The part of an `http.client.HTTPResponse` this module reads."""

    def __init__(self, body: str) -> None:
        self._body = body

    def read(self) -> bytes:
        return self._body.encode('utf-8')

    def __enter__(self):
        return self

    def __exit__(self, *exc) -> bool:
        return False


def test_fetch_balance_reads_the_documented_endpoint(monkeypatch) -> None:
    import json
    import urllib.request

    seen = {}

    def fake_urlopen(request, timeout=0):
        seen['url'] = request.full_url
        seen['authorization'] = request.get_header('Authorization')
        seen['timeout'] = timeout
        return _Response(json.dumps(payload('42.00')))

    monkeypatch.setattr(urllib.request, 'urlopen', fake_urlopen)
    assert BALANCE.read_balance(BALANCE.fetch_balance('k')) == Decimal('42.00')
    assert seen['url'] == BALANCE.BALANCE_URL
    assert seen['authorization'] == 'Bearer k'


def test_fetch_balance_answers_none_when_the_call_fails(monkeypatch) -> None:
    """A 401, a timeout and an HTML error page are one answer here: cannot be read."""
    import urllib.error
    import urllib.request

    def boom(*args, **kwargs):
        raise urllib.error.URLError('no route')

    monkeypatch.setattr(urllib.request, 'urlopen', boom)
    assert BALANCE.fetch_balance('k') is None


@pytest.mark.parametrize('raw', ['0', '-5', 'NaN', 'Infinity', 'seventeen', ''])
def test_a_projection_that_is_not_a_positive_amount_is_refused(raw: str) -> None:
    assert BALANCE.positive_decimal('--projection', raw) is None


def test_help_is_a_usage_line_and_not_a_dispatch(monkeypatch, capsys) -> None:
    assert BALANCE.main(['--help']) == 0
    assert 'balance-check.py' in capsys.readouterr().out


def test_a_trailing_flag_is_refused_rather_than_read_as_no_projection(monkeypatch, capsys) -> None:
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-key')
    assert BALANCE.main(['--projection']) == 2
    assert 'needs a value' in capsys.readouterr().err


def test_an_unknown_argument_is_refused(monkeypatch, capsys) -> None:
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-key')
    assert BALANCE.main(['--budget', '3']) == 2
    assert 'unrecognised' in capsys.readouterr().err


def test_the_script_runs_as_a_program_and_exits_on_its_own_code(monkeypatch) -> None:
    """The workflow calls the file, not the function, so the guard is part of the contract."""
    import runpy

    monkeypatch.delenv('DEEPSEEK_API_KEY', raising=False)
    monkeypatch.setattr(sys, 'argv', [str(SCRIPT), '--projection', '17.16'])
    with pytest.raises(SystemExit) as raised:
        runpy.run_path(str(SCRIPT), run_name='__main__')
    assert raised.value.code == 4
