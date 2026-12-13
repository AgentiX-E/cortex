"""The structural gate over the queue, and the six mutations that must turn it red.

`§236.204` recorded the defect and its criterion before either was implemented: `guard:queue-price`
ran `--self-test`, which pins `41.82`, `10.45` and `23.60`. Those are the right assertions for a file
under edit and the wrong ones for a queue under extension, because every figure has to be rewritten
when a row is added -- so the person adding the row rewrites the assertions that are supposed to
police the addition. `--check` asserts only properties that hold for any queue.

So these tests do two separate things, and the second is the one that matters:

  - **the committed queue passes**, printed with counts that add up (six rows, five buyable, one
    refused -- not seven verdicts for six rows, which is what counting a non-null price produces
    because a refused row can still be priced);
  - **each mutation turns it red**, one mutation per invariant, because an invariant with no failing
    case is a sentence rather than a check. The probe mutation is the one the criterion named: drop
    `probeCny` from the second row, which prices above the threshold, and `--check` must exit 1.

The last test asserts a property of the design rather than of the data: `probeCny: 0` passes the
threshold rule and `probeCny: undefined` does not. `0` is a real probe -- a retrieval-side census
that calls no model -- and `absent` is the absence of one, so a check that treated them alike would
either demand a probe the first row already has or accept a row that named nothing.
"""

import json
import pathlib
import subprocess

import pytest

TOOL = pathlib.Path(__file__).resolve().parents[1] / "queue-price.mjs"


def _module(body: str):
    """Run `body` against the tool's own exports and return its JSON-decoded stdout."""
    script = f"import {{ readFileSync }} from 'node:fs';\nimport * as mod from {json.dumps(TOOL.as_uri())};\n{body}"
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def _problems(mutation: str = "") -> list:
    """Check the frozen queue, optionally after applying a JS snippet to a copy of it."""
    body = (
        "const rates = mod.ratesOf(JSON.parse(readFileSync(mod.BASELINE_PATH, 'utf8')));\n"
        "const queue = JSON.parse(JSON.stringify(mod.QUEUE));\n"
        f"{mutation}\n"
        "process.stdout.write(JSON.stringify(mod.checkQueue(queue, rates)));\n"
    )
    return _module(body)


def _cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["node", str(TOOL), *args],
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_the_committed_queue_passes():
    assert _problems() == []


def test_the_cli_reports_counts_that_add_up():
    result = _cli("--check")
    assert result.returncode == 0, result.stderr
    # Six rows, five buyable, one refused, zero violated. The refused row carries a price and is not
    # buyable, so `buyable + refused` is the only split that equals the row count.
    assert result.stdout.strip() == "queue-price check: 6 rows, 5 buyable, 1 refused, 0 violated"


def test_the_cli_ignores_a_path_so_the_gate_cannot_be_pointed_at_a_fixture():
    # A `--check <path>` flag would let a caller point the gate at whatever passes it. The mode takes
    # no argument; an extra one is still the frozen queue.
    result = _cli("--check", "/dev/null")
    assert result.returncode == 0, result.stderr
    assert "6 rows" in result.stdout


def test_dropping_a_probe_from_an_expensive_row_turns_it_red():
    # The mutation the criterion named. `expand-population` prices at 10.45, above the 10 CNY
    # threshold, and its probe is the free retrieval-side census in the row above it.
    problems = _problems("delete queue[1].probeCny;")
    assert len(problems) == 1
    assert problems[0].startswith("expand-population:")
    assert "declares no probe" in problems[0]


def test_a_probe_above_the_ceiling_turns_it_red():
    # 0.60 name a probe that costs more than the reading it is meant to cancel.
    problems = _problems("queue[1].probeCny = 0.6;")
    assert len(problems) == 1
    assert "above the 0.50 ceiling" in problems[0]


def test_a_probe_of_zero_passes_where_an_absent_probe_does_not():
    # The distinction the criterion insisted on: `0` is a probe, `absent` is not.
    assert _problems("queue[1].probeCny = 0;") == []
    assert _problems("delete queue[1].probeCny;") != []


def test_a_cheap_row_needs_no_probe():
    # The rule must not spread to rows it was never about, or every future row pays for it.
    assert _problems("queue.push({ id: 'tiny', label: 'x', note: 'y', capability: 'MR', questions: 10, reps: 1, probeCny: undefined });") == []


def test_a_refused_row_without_its_reason_turns_it_red():
    problems = _problems("queue[5].refused = '';")
    assert any("no refusal reason" in problem for problem in problems)


def test_the_delivery_class_is_refused_by_arithmetic_and_not_by_price():
    # The interesting fact about row six, and the reason the gate must not confuse the two kinds of
    # refusal: at 0.15 CNY it is cheap enough to buy. What refuses it is the plan's arithmetic --
    # three members in a 121-question population cannot reach a six-question rejection region. Drop
    # the plan-level reason and the row becomes buyable, which is exactly why the reason is a field
    # and not a comment: removing it changes what the queue says is purchasable.
    assert _problems("delete queue[5].refused; queue[5].plan = 'minimum';") == []
    assert _problems("delete queue[5].refused;") != []


def test_a_duplicate_id_turns_it_red():
    problems = _problems("queue[1].id = queue[0].id;")
    assert any("duplicate id" in problem for problem in problems)


def test_a_row_without_a_note_turns_it_red():
    problems = _problems("delete queue[0].note;")
    assert any("note must be non-empty" in problem for problem in problems)


def test_an_unknown_plan_turns_it_red():
    problems = _problems("queue[0].plan = 'maybe';")
    assert any("is not one of minimum|alternative|refused" in problem for problem in problems)


def test_an_unpriced_row_planned_as_buyable_turns_it_red():
    # A capability with no bill and no proxy cannot be bought; planning it as `minimum` would put a
    # row in the total that no dispatch can execute.
    problems = _problems(
        "queue.push({ id: 'ghost', label: 'x', note: 'y', capability: 'TR', questions: 10, reps: 1, plan: 'minimum' });"
    )
    assert len(problems) == 1
    assert problems[0].startswith("ghost:")
    assert "no bill covers TR" in problems[0]


def test_the_probe_threshold_is_the_one_the_receipt_names():
    # `§166.5`: a 0.28 reading killed a 14 CNY dispatch. A threshold moved to make a row pass would
    # silently retire that receipt.
    assert _module("process.stdout.write(JSON.stringify(mod.PROBE_THRESHOLD_CNY))") == 10
