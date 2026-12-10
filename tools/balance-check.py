#!/usr/bin/env python3
"""Refuse a dispatch the provider account cannot pay for, before it spends seventy minutes proving it.

## The failure this exists for

Run `48447192991` was dispatched to measure `lexicalWeighting: idf` on the lexical-only arm. The dispatcher
priced it at **17.16 CNY** and printed that number; the run then placed 4,530 calls, spent about **15.7
CNY**, and died on repetition three of four with

    402 Payment Required -- {"error":{"message":"Insufficient Balance ...","type":"insufficient_balance_error"}}

The artifact it uploaded was a 0.1 MB partial that carries answers and no verdicts, so the experiment cost
seventy minutes and its whole budget and produced **no reading**.

Every instrument in that path was working and none of them asked the question the bill depends on. The
dispatcher asks *what will this cost* (`tools/spend-projection.mjs`), `tools/job-budget.py` asks *will it fit
in the wall clock*, and the account asks *is there money* — to a different workflow (`probe-quota.yml`) that
nobody runs before spending, because running it is itself a dispatch.

## What this reads, and the three states that are not "yes"

`GET /user/balance` answers

    {"is_available": true, "balance_infos": [{"currency": "CNY", "total_balance": "110.00", ...}]}

and each field is a way for the answer to be "no":

1. **`is_available` is `false`.** A funded account can be suspended, and the number beside it is not spendable.
2. **There is no CNY entry.** The projection is in CNY because the price table is; comparing it to a USD
   balance is a unit error with money attached.
3. **The field is absent or malformed.** An instrument that cannot run is not evidence of solvency — the same
   rule `projected_spend` follows for a missing baseline, inverted because here the cost of being wrong is a
   bill rather than a footnote.

## Why the comparison is a floor and not the projection alone

A dispatch the dispatcher could not price (a missing baseline, a model it cannot price) has no projection, and
"no projection" must not mean "no gate". `--min-cny` is that floor, and the required balance is the larger of
the two. The default is deliberately modest: the gate's job is to catch an account that cannot start, not to
second-guess an operator's ceiling, which the dispatcher already enforces against the projection.

## Exit codes

`0` the account covers the run · `3` it does not, and the message names the shortfall · `4` the balance could
not be read · `2` the arguments could not. Two refusal codes rather than one because the repairs differ: `3`
is a top-up and `4` is a credential or an endpoint, and a single "failed" for both sends an operator to the
billing page for a problem that is in `secrets.DEEPSEEK_API_KEY`.

    python3 tools/balance-check.py --projection 17.16
    python3 tools/balance-check.py --min-cny 10
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from decimal import Decimal, InvalidOperation

BALANCE_URL = 'https://api.deepseek.com/user/balance'

# The floor when no projection was quoted. Ten CNY is above the screening configuration's own price
# (`--screening`: 200 questions x 2 passes, about 4 CNY) and below a full pass, which is the region where
# "the account is nearly empty" and "the run is affordable" stop being the same statement.
DEFAULT_MIN_CNY = Decimal('10')


def read_balance(payload: object) -> Decimal | None:
    """The spendable CNY balance, or `None` when the response does not state one.

    `None` is the answer for a suspended account, for a response with no CNY entry and for one that is not
    the shape this endpoint documents. All three are "cannot be compared", and the caller refuses on them
    rather than reading an absent number as zero or, worse, as unlimited.
    """
    if not isinstance(payload, dict):
        return None
    if payload.get('is_available') is not True:
        return None
    infos = payload.get('balance_infos')
    if not isinstance(infos, list):
        return None
    for entry in infos:
        if not isinstance(entry, dict) or entry.get('currency') != 'CNY':
            continue
        raw = entry.get('total_balance')
        # `True` is an `int` in Python and would read as a balance of one yuan.
        if isinstance(raw, bool) or not isinstance(raw, (str, int, float)):
            return None
        try:
            return Decimal(str(raw))
        except InvalidOperation:
            return None
    return None


def floor(projection: Decimal | None, minimum: Decimal) -> Decimal:
    """What the account must hold: the quoted projection when there is one, the floor otherwise."""
    return minimum if projection is None else max(projection, minimum)


def verdict(balance: Decimal, required: Decimal) -> tuple[bool, str]:
    """Whether the balance pays for the run, with both numbers and the shortfall in the sentence."""
    if balance >= required:
        return True, f'balance {balance:.2f} CNY covers the {required:.2f} CNY this dispatch is projected to spend'
    shortfall = required - balance
    return False, (
        f'balance {balance:.2f} CNY is below the {required:.2f} CNY this dispatch is projected to spend '
        f'(short by {shortfall:.2f} CNY); the run would stop on 402 part way and produce no reading'
    )


def fetch_balance(key: str, url: str = BALANCE_URL, timeout: float = 30.0) -> object | None:
    """Ask the provider what the account holds, or `None` when it cannot be asked.

    Every failure returns `None` rather than raising: the caller's decision is the same for a 401, a timeout
    and an HTML error page -- refuse, and say the balance is unreadable -- and a traceback from a pre-flight
    step is a worse message than the one this module writes.
    """
    request = urllib.request.Request(url, method='GET')
    request.add_header('Authorization', f'Bearer {key}')
    request.add_header('Accept', 'application/json')
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode('utf-8'))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError, OSError):
        return None


def positive_decimal(name: str, raw: str) -> Decimal | None:
    """A positive amount, or `None` for anything that is not one, so the caller can refuse by name."""
    try:
        value = Decimal(raw.strip())
    except (InvalidOperation, AttributeError):
        return None
    if not value.is_finite() or value <= 0:
        return None
    return value


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    projection: Decimal | None = None
    minimum = DEFAULT_MIN_CNY

    index = 0
    while index < len(args):
        argument = args[index]
        if argument in ('--projection', '--min-cny'):
            if index + 1 >= len(args):
                print(f'{argument} needs a value', file=sys.stderr)
                return 2
            value = positive_decimal(argument, args[index + 1])
            if value is None:
                print(f'{argument} must be a positive amount, got {args[index + 1]!r}', file=sys.stderr)
                return 2
            if argument == '--projection':
                projection = value
            else:
                minimum = value
            index += 2
            continue
        if argument in ('--help', '-h'):
            print(__doc__)
            return 0
        print(f'unrecognised argument {argument}', file=sys.stderr)
        return 2

    key = os.environ.get('DEEPSEEK_API_KEY') or ''
    if key == '':
        print('balance unreadable: DEEPSEEK_API_KEY is not set, so the account cannot be asked', file=sys.stderr)
        return 4

    required = floor(projection, minimum)
    balance = read_balance(fetch_balance(key))
    if balance is None:
        print(
            'balance unreadable: the provider did not answer with an available CNY balance. A dispatch is '
            'refused rather than started on an account whose state is unknown',
            file=sys.stderr,
        )
        return 4

    ok, message = verdict(balance, required)
    print(message, file=sys.stdout if ok else sys.stderr)
    return 0 if ok else 3


if __name__ == '__main__':
    sys.exit(main())
