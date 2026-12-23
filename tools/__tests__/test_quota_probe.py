"""Checks on the provider probe: it must answer "can this key spend", not "is the model good".

The probe exists because two readings contradicted each other on 2026-12-08. Run `47845545655` printed

    402 Payment Required -- {"error":{"message":"Insufficient Balance (request_id: ...)",
                                     "type":"insufficient_balance_error"}}

and the account holder said the account has money. Both can be true at different times, and neither
can be settled by reading the other's sentence: the 402 is a fact about 15:51 on 12-07, and "it has
money" is a fact about whenever it was said. The only thing that settles it is asking the provider,
which is what this workflow does -- and it asks the balance endpoint first, because a `chat` call that
succeeds only proves the key works, while `balance_infos` proves what a dispatch can afford.

Three properties are load-bearing here, and each is a way a probe can lie:

  * **It must be dispatch-only.** A probe on `push` would bill on every commit, which is the exact
    rule the standing instructions put first.
  * **It must separate 429 from 402.** They are different facts -- a throttle clears in minutes, an
    empty balance does not clear at all -- and the whole point of this file is that one of them was
    read as the other.
  * **It must be tiny.** A probe that sends a real prompt can pass while the arm cannot run, and it
    also stops being a probe. `max_tokens` is bounded at 2 and the prompt is one token.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

WORKFLOW = Path('.github/workflows/probe-quota.yml')


def read() -> str:
    assert WORKFLOW.exists(), f'{WORKFLOW} is missing, so nothing can settle the 402 question'
    return WORKFLOW.read_text(encoding='utf-8')


def run_blocks() -> str:
    """Every step's `run:` script, joined.

    Not the file text. The first version of these tests searched the whole document and passed two
    reverse mutations that should have killed them: the header comment explains *why* the balance is
    read before the first paid call and contains both `/user/balance` and the phrase `429 ... throttle`,
    so `text.index` found the explanation and never the code. A test satisfied by the comment above the
    thing it checks is a test that says "the author wrote a sentence", which is what this repository
    keeps paying for. The assertions below read only what the shell executes.
    """
    document = yaml.safe_load(read())
    blocks = []
    for job in document['jobs'].values():
        for step in job.get('steps', []):
            script = step.get('run')
            if script:
                blocks.append(script)
    assert blocks, 'the probe has no `run:` step, so it executes nothing'
    return '\n'.join(blocks)


def code_only() -> str:
    """The `run:` scripts with whole-line shell comments removed.

    The same trap one level down: the step carrying the probe explains `` `max_tokens: 2` `` in a
    comment, so a search for the smallest bound found the explanation and a mutation to 400 stayed
    green. What the shell executes is what the test reads.
    """
    return '\n'.join(
        line for line in run_blocks().splitlines() if not line.lstrip().startswith('#')
    )


def dispatch_only() -> str:
    """The `on:` block, so a `push:` elsewhere in the file cannot satisfy a search."""
    text = read()
    start = text.index('\non:')
    end = re.search(r'\n(?:permissions|env|jobs):', text[start:])
    assert end is not None, 'the workflow has no `permissions`/`env`/`jobs` after `on:`'
    return text[start : start + end.start()]


def test_the_probe_never_runs_on_a_commit() -> None:
    block = dispatch_only()
    assert 'workflow_dispatch' in block, 'the probe has no dispatch trigger'
    for forbidden in ('push:', 'pull_request:', 'schedule:'):
        assert forbidden not in block, (
            f'the probe runs on `{forbidden}`, which bills every commit -- the standing rule is that '
            'model measurements are dispatched by hand'
        )


def test_the_probe_asks_the_balance_endpoint_before_it_spends_anything() -> None:
    text = code_only()
    assert '/user/balance' in text, (
        'the probe never reads the provider\'s own balance endpoint, so it cannot distinguish "the key '
        'is rejected" from "the key is fine and the account is empty"'
    )
    # The balance reading must come before the first call that would cost money.
    balance_at = text.index('/user/balance')
    chat_at = text.index('chat/completions')
    assert balance_at < chat_at, (
        'the probe spends before it reads the balance, so an empty account is reported as a failed call'
    )
    assert 'is_available' in text, (
        'the probe prints the response but not the field that answers the question'
    )


def test_the_probe_separates_a_throttle_from_an_empty_account() -> None:
    text = code_only()
    for status in ('429', '402'):
        assert status in text, f'the probe cannot report {status}'
    # Every error line, not one of them. The first version of this check passed a mutation that made
    # the chat 429 branch say "cannot pay": the embedding step has a 429 branch too, and one match
    # anywhere in the file satisfied it. Two providers means two places to get it wrong, and a check
    # that can be satisfied by the other provider is not a check on either.
    throttle_lines = re.findall(r'echo\s+"::error::[^"]*HTTP 429[^"]*"', text)
    balance_lines = re.findall(r'echo\s+"::error::[^"]*HTTP 402[^"]*"', text)
    assert throttle_lines, 'no 429 branch names its status in an error line'
    assert balance_lines, 'no 402 branch names its status in an error line'
    for line in throttle_lines:
        assert re.search(r'throttl|rate.?limit', line, re.IGNORECASE), (
            f'a 429 branch does not say it is a throttle, which is the reading that was wrong: {line}'
        )
    for line in balance_lines:
        assert re.search(r'balance|credit|payment|cannot pay', line, re.IGNORECASE), (
            f'a 402 branch does not say it is a balance, which is the reading that was right: {line}'
        )
    assert 'retry-after' in text.lower(), (
        'a throttle without its `retry-after` cannot say when the window ends, so the next dispatch '
        'is a guess'
    )


def test_the_probe_is_too_small_to_be_an_evaluation() -> None:
    text = code_only()
    bounds = [int(value) for value in re.findall(r'max_tokens\W{0,12}(\d+)', text)]
    assert bounds, 'the probe sends an unbounded completion, so it is not a probe'
    for bound in bounds:
        assert bound <= 2, (
            f'the probe asks for {bound} completion tokens; a probe that produces an answer is '
            'an evaluation wearing a probe\'s name'
        )


def test_the_probe_fails_the_job_when_the_key_cannot_spend() -> None:
    text = code_only()
    # A probe that reports "unavailable" and exits 0 reads as a green run in the Actions list, which
    # is how a blocked account survived a whole round of planning.
    assert re.search(r'exit 1', text), (
        'the probe never exits non-zero, so an account that cannot spend produces a green run'
    )


def test_the_probe_refuses_a_balance_below_the_stated_budget() -> None:
    """The lesson D2 paid for: a balance that cannot cover the run is a 402 halfway through it.

    Reading `is_available` is not enough. An account with 3 CNY is available and cannot pay for a
    30-CNY dispatch, and that dispatch would spend its first hour producing two passes and then die --
    which is exactly what `D2` did at 15:51 on 12-07, for a different reason. The probe therefore
    takes the budget and compares, rather than reporting a number and leaving the comparison to whoever
    reads it.
    """
    text = code_only()
    assert 'budget' in text.lower(), 'the probe does not take the budget it is checking against'
    assert re.search(r'total_balance', text), (
        'the probe never reads `total_balance`, so "is_available" is the only thing it can say'
    )
    # The comparison has to fail the job, and it has to be *this* comparison. `'exit 1' in text` was
    # the first version of this check and two other steps satisfy it, so removing the comparison's own
    # exit stayed green -- the same "assert one of them" mistake as the status branches.
    assert re.search(r'if total < budget:.*?sys\.exit\(1\)', text, re.DOTALL), (
        'the balance comparison does not fail the job, so a short balance reads as a green probe'
    )


def test_zhipu_429_code_1113_is_reported_as_a_rate_limit_not_a_balance() -> None:
    """The operator's correction: a Zhipu 429 is a rate limit, including code 1113.

    Code 1113 reuses the balance wording for a saturated resource pack, so a probe that reads that
    wording as insolvency sends an operator to top up an account that is already paying. Every 429
    branch must name the throttle, and none may say "balance, not a throttle".
    """
    text = code_only()
    zhipu_429 = [line for line in text.splitlines() if 'HTTP 429 from Zhipu' in line]
    assert zhipu_429, 'the Zhipu 429 branch is missing its error line'
    for line in zhipu_429:
        assert re.search(r'throttl|rate.?limit', line, re.IGNORECASE), (
            f'a Zhipu 429 line does not name the rate limit: {line}'
        )
        assert 'balance, not a throttle' not in line, (
            f'a Zhipu 429 line still calls the refusal a balance: {line}'
        )
    assert '1113' in read(), (
        'the workflow no longer mentions code 1113 anywhere; the correction would be silent'
    )


def test_the_probe_does_not_spend_on_a_zhipu_llm_unless_asked() -> None:
    """Zhipu serves embedding-3 in this product; the LLM is DeepSeek.

    The probe's Zhipu chat input defaulted to `glm-4.6`, so every dispatch billed a Zhipu LLM call
    even when nobody asked for one. The P1 pass then spent 102 CNY on `zhipu:glm-4.6` and drained
    the resource pack. A probe that runs by default must not call an LLM the product does not use:
    the default is now empty, and an empty model skips the step instead of falling back to glm-4.6.
    """
    document = yaml.safe_load(read())
    inputs = document[True]['workflow_dispatch']['inputs']
    assert inputs['zhipu_model']['default'] == '', (
        'zhipu_model defaults to a model, so an unprompted probe bills a Zhipu LLM call'
    )
    text = code_only()
    assert '${ZHIPU_MODEL:-glm-4.6}' not in text, (
        'the Zhipu chat step still falls back to glm-4.6 when the input is empty'
    )
    assert re.search(r'if \[ -z "\$model" \]; then', text), (
        'the Zhipu chat step has no skip guard for an empty model'
    )
    assert 'skipped: no zhipu_model requested' in text, (
        'the skip guard does not say why it skipped'
    )
