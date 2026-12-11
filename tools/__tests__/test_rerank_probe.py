"""The rerank ladder: what a `fallbacks` count cannot say, asked of the provider directly.

## The reading that started this

Smoke `48781032069` ran twelve reranking invocations, four of them returned nothing usable, and the
artifact said so in the words §13.115 registered:

    Assembly failure, not a null result. 4 of 12 invocations returned nothing usable, so the
    questions behind them were ranked by the retriever and this arm did not administer its treatment.

That sentence is the right one and it is not actionable. `fallbacks` counts *invocations whose reply
could not be trusted* -- a thrown request, a short reply, a non-finite score -- and those three need
opposite next steps: a narrower pool, a different model, or credit. The arm's own census cannot
separate them, because the wrapper that counts rethrows without reading why.

## Why the provider is asked instead of the artifact being read again

Because the answer is a fact about an endpoint, it costs four requests to obtain, and the
alternatives are a schema change to carry a reason or a seventeen-yuan pair that would report the
same assembly failure a day later. `probe-quota.yml` exists for exactly this reason one service
over: a `402` and a `429` were read as each other for a whole planning round, and the provider
answers for free.

The discriminator has to be the body rather than the status, and that is specific to this provider:
Zhipu answers **429** both for "slow down" and for "the balance is gone", so a probe that branches on
the status alone reproduces the very confusion it was written to end. The `code` in the body is what
separates `1113` (no balance) from a rate limit.

## Why a ladder and not one call

A single refusal at the arm's ceiling would not say the arm is broken -- the ceiling is a limit the
arm *permits*, not one it usually reaches. The smoke's own counters say so: `clipped: 8` of 1,536
documents, so nearly every passage sent was short. Four rungs separate the four hypotheses, and each
failure names the next step:

    rung                             a refusal here means
    ------------------------------   ------------------------------------------------
    8 x 200                          the account, the key, or the model -- nothing else was asked
    128 x 400                        the pool width itself
    127 x 400 + 1 x 4096             one long passage is enough to lose the question
    128 x 4096                       the total, at the ceiling the arm permits

## What it must not do

Fail the job for a refusal above the control. That refusal is the finding. A probe that treats every
non-200 as breakage reports a dial as an outage, and an operator who sees it red for a dial learns to
ignore it -- which is how the rerank stage's four fallbacks survived to the point of this file.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import yaml

PROBE = Path('.github/workflows/probe-quota.yml')
ARM = Path('.github/workflows/benchmark-cortex-memory.yml')


def probe_document() -> dict:
    assert PROBE.exists(), f'{PROBE} is missing, so nothing can settle the fallbacks question'
    return yaml.safe_load(PROBE.read_text(encoding='utf-8'))


def rerank_step() -> str:
    """The one step that asks the rerank endpoint, by what it executes.

    Found by its URL rather than by its name: a step renamed is a step this file would stop
    checking, and a check that quietly covers nothing is the shape §13.191 found in the pair tool.
    """
    for job in probe_document()['jobs'].values():
        for step in job.get('steps', []):
            script = step.get('run') or ''
            if '/rerank' in script:
                return script
    raise AssertionError(
        'no step in probe-quota.yml posts to /rerank, so the four fallbacks it was written for have '
        'no probe at all'
    )


def code_only() -> str:
    """The step with whole-line comments removed: what the shell and Python execute.

    The step's own prose contains every number this file asserts about (it explains the four rungs),
    so a test that searched the raw block would pass on the explanation. That is the trap
    `test_quota_probe.py` documents after it let two reverse mutations through.
    """
    return '\n'.join(
        line for line in rerank_step().splitlines() if not line.lstrip().startswith('#')
    )


def arm_bounds() -> tuple[int, int]:
    """The width the arm ships, read from the workflow that ships it rather than restated."""
    env = yaml.safe_load(ARM.read_text(encoding='utf-8'))['env']
    return (
        int(env['CORTEX_MEMORY_RERANK_MAX_DOCUMENTS']),
        int(env['CORTEX_MEMORY_RERANK_MAX_DOCUMENT_CHARS']),
    )


def ladder() -> list[tuple[str, int, int, int | None]]:
    """The rungs, parsed out of the step as `(label, documents, chars, long_chars)` tuples.

    A rung may name `documents_bound` or `chars_bound` instead of a number, which is what lets the
    operator probe a candidate width before changing the arm. Those two names resolve to the arm's
    values here, so a ladder whose top rung stopped reaching the arm's ceiling fails as a number
    rather than as a missing string.
    """
    documents_bound, chars_bound = arm_bounds()
    names = {'documents_bound': documents_bound, 'chars_bound': chars_bound, 'None': None}
    pattern = re.compile(
        r"\(\s*'(?P<label>[^']*)'\s*,\s*(?P<documents>[0-9]+|documents_bound)\s*,\s*"
        r"(?P<chars>[0-9]+|chars_bound)\s*,\s*(?P<long>[0-9]+|chars_bound|None)\s*\)"
    )
    rungs = pattern.findall(code_only())
    assert rungs, 'the rerank step declares no ladder, so it asks one question and infers the rest'

    def resolve(raw: str) -> int | None:
        return int(raw) if raw.isdigit() else names[raw]

    return [(label, resolve(documents), resolve(chars), resolve(long)) for label, documents, chars, long in rungs]


def test_the_ladder_has_a_control_below_every_rung_that_could_fail() -> None:
    """The smallest rung is what separates "the account" from "the request".

    Without it a refusal at 128 documents is ambiguous in the same way the `fallbacks` count was: it
    could be the width, the account, or the model name, and the probe would have spent four requests
    to produce a second ambiguous sentence.
    """
    rungs = ladder()
    assert len(rungs) >= 4, f'the ladder has {len(rungs)} rung(s); four hypotheses need four'
    label, documents, chars, _long = rungs[0]
    assert documents * chars <= 8 * 200, (
        f'the first rung ({label}) sends {documents} x {chars} characters; it is meant to be the '
        'smallest request the endpoint can refuse, because its refusal is the only one that '
        'condemns the account rather than the arm'
    )


def test_the_ladder_reaches_the_bound_the_arm_declares() -> None:
    """The top rung has to be the arm's own ceiling, or the probe cannot speak about the arm.

    Read from the benchmark workflow rather than restated: two copies of `128` and `4096` are two
    things to keep in step, and the copy that stops matching is the one nobody executes.
    """
    env = yaml.safe_load(ARM.read_text(encoding='utf-8'))['env']
    documents, chars = arm_bounds()
    inputs = probe_document()[True]['workflow_dispatch']['inputs']
    assert str(documents) == str(inputs['rerank_max_documents']['default']), (
        'the probe defaults to a different width than the arm ships, so its ceiling rung is a '
        'different request from the one the arm can send'
    )
    assert str(chars) == str(inputs['rerank_max_document_chars']['default']), (
        'the probe defaults to a different per-document limit than the arm ships'
    )
    assert env['CORTEX_MEMORY_RERANK_MODEL'], 'the arm names no rerank model'
    # And the code uses those parsed bounds for the ceiling rung rather than the literals.
    assert 'documents_bound' in code_only() and 'chars_bound' in code_only(), (
        'the ladder is written with literals instead of the bounds it parsed, which is how a probe '
        'and an arm come to describe different endpoints'
    )
    _label, top_documents, top_chars, _long = ladder()[-1]
    assert (top_documents, top_chars) == (documents, chars), (
        f'the widest rung is {top_documents} x {top_chars}, not the arm\'s {documents} x {chars}'
    )


def test_one_rung_isolates_a_single_long_passage() -> None:
    """The arm clips per document, so "the total broke it" and "one passage broke it" both survive.

    `clipped: 8` of 1,536 says long passages are rare and present, which is exactly the shape that
    produces four failures out of twelve rather than twelve out of twelve. A ladder without this
    rung can only say the ceiling is broken, not whether the arm may keep its per-document limit and
    narrow the sum.
    """
    rungs = ladder()
    long_rungs = [rung for rung in rungs if rung[3] is not None]
    assert long_rungs, 'no rung carries a single long passage, so the two hypotheses stay fused'
    for label, documents, chars, long_chars in long_rungs:
        assert long_chars > chars, (
            f'{label} declares a long passage of {long_chars} characters, which is not longer than '
            f'the {chars} it uses for the rest'
        )
        assert documents > 8, (
            f'{label} sends {documents} documents; a short list would let the provider accept the '
            'long passage and prove nothing about a full pool'
        )


def test_the_probe_prints_the_body_because_this_provider_uses_429_twice() -> None:
    """Zhipu answers 429 for a throttle *and* for an empty balance.

    So a probe that branches on the status reproduces the confusion it exists to end. The body's
    `code` is the only field that separates them, and it has to be printed rather than parsed into a
    verdict the probe then states on the reader's behalf -- the reader is the one deciding whether to
    buy credit or narrow a pool.
    """
    text = code_only()
    assert 'error.read()' in text or 'error.code' in text, (
        'the step never reads the response body, so a 429 from this provider cannot be classified'
    )
    assert re.search(r'\bcode\b', text), (
        'the body is read but its `code` field is not printed, which is the field that separates '
        'insufficient balance from a rate limit'
    )
    assert re.search(r'\[:\s*[0-9]+\]|head -c [0-9]+|truncat', text), (
        'the body is printed unbounded; one 415-character provider message would bury the table'
    )


def test_only_the_control_can_fail_the_job() -> None:
    """A dial is not an outage. Exactly one exit, and it is the control's.

    Asserted as a count rather than as "an exit exists": two other steps in this workflow already
    exit non-zero, so `'exit 1' in text` would have stayed green with the control branch deleted --
    the "assert one of them" mistake `test_quota_probe.py` records twice.
    """
    text = code_only()
    exits = re.findall(r'sys\.exit\(1\)', text)
    assert len(exits) == 1, (
        f'the rerank step exits non-zero {len(exits)} time(s); every rung but the control reports a '
        'measurement, and a probe that fails on a measurement teaches its operator to ignore it'
    )
    assert 'if control_failed:' in text, (
        'the single exit is not guarded by the control verdict, so it fires on a ceiling refusal'
    )
    guard_at = text.index('if control_failed:')
    exit_at = text.index('sys.exit(1)')
    assert guard_at < exit_at, 'the exit is not inside the control branch'


def test_the_requests_are_distinct_so_a_cache_cannot_answer_them() -> None:
    """A repeated passage and a repeated query are a cacheable request.

    The arm sends real turns; a probe that sends the same 4,096 characters 128 times can be answered
    from a cache and report a width that was never exercised. One nonce per run makes every request
    unique, and it costs nothing.
    """
    text = code_only()
    assert 'nonce' in text.lower(), (
        'the documents carry no per-run nonce, so a cached answer can stand in for the request under '
        'test'
    )
    assert 'GITHUB_RUN_ID' in text or 'uuid' in text.lower() or 'time.time' in text, (
        'the nonce is not derived from anything that changes per run'
    )


def test_the_verdict_names_the_next_step_for_each_rung() -> None:
    """The probe's output is read by whoever decides between credit and a narrower pool.

    A table of statuses is not that. Each failing rung has to print the sentence that says which
    change it licenses, or the probe produces four numbers and a fifth conversation.
    """
    text = code_only()
    for phrase in ('narrow', 'credit', 'model'):
        assert phrase in text.lower(), (
            f'the verdict never mentions `{phrase}`, so a failure at that rung has no stated next step'
        )


# ---------------------------------------------------------------------------------------------
# The verdicts, executed
#
# The probe's judgement is the part that decides whether money is spent, and it lives inside a YAML
# heredoc where nothing can call it. Reading the source proves the sentences exist; it cannot prove
# which sentence a given set of statuses produces, and a ladder whose four rungs all print the same
# verdict would pass every test above. So the script is executed against a fake transport.
# ---------------------------------------------------------------------------------------------

PROBE_SCRIPT = re.compile(r"^(?P<source>import json$.*?)^PY$", re.M | re.S)


def probe_source() -> str:
    match = PROBE_SCRIPT.search(rerank_step())
    assert match is not None, 'the rerank step has no `import json` ... `PY` block to execute'
    return match.group('source')


class _Response:
    def __init__(self, status: int, payload: bytes) -> None:
        self.status = status
        self._payload = payload

    def read(self) -> bytes:
        return self._payload

    def __enter__(self) -> '_Response':
        return self

    def __exit__(self, *exception: object) -> bool:
        return False


def run_probe(monkeypatch, statuses: list, shapes: list = (200, 200)) -> tuple[int, str]:
    """Execute the step's Python with these replies, and return `(code, output)`.

    `statuses` answers the four width rungs, `shapes` the repeated and the empty passage. A `200` is
    answered with one score per document asked for, because the probe reads the reply's length as well
    as its status: a fake returning a fixed vector would exercise the short-reply branch by accident
    and report a refusal that never happened. An entry may be `(status, count)` to answer with a
    specific number of scores -- which is what a provider that de-duplicates does.
    """
    import contextlib
    import io
    import urllib.error
    import urllib.request

    replies = list(statuses) + list(shapes)

    def fake_urlopen(request, timeout=None):  # noqa: ANN001, ARG001 - the transport's signature
        asked = len(json.loads(request.data)['documents'])
        item = replies.pop(0)
        status, count = item if isinstance(item, tuple) else (item, asked if item == 200 else 0)
        if status == 200:
            body = {'results': [{'index': index, 'relevance_score': 0.5} for index in range(count)]}
            return _Response(200, json.dumps(body).encode())
        refusal = {'error': {'code': '1113', 'message': 'insufficient balance'}}
        raise urllib.error.HTTPError(
            request.full_url, status, 'refused', {}, io.BytesIO(json.dumps(refusal).encode())
        )

    monkeypatch.setattr(urllib.request, 'urlopen', fake_urlopen)
    monkeypatch.setenv('ZHIPU_API_KEY', 'not-a-real-key')
    monkeypatch.setenv('GITHUB_RUN_ID', 'test-run')
    monkeypatch.setattr(sys, 'argv', ['probe', '128', '4096', ''])
    output = io.StringIO()
    code = 0
    try:
        with contextlib.redirect_stdout(output):
            exec(compile(probe_source(), '<probe>', 'exec'), {'__name__': '__main__'})
    except SystemExit as exit_signal:
        code = int(exit_signal.code or 0)
    return code, output.getvalue()


def test_a_refusal_at_the_control_fails_the_job_and_names_the_account(monkeypatch) -> None:
    code, output = run_probe(monkeypatch, [429, 429, 429, 429])
    assert code == 1, output
    assert '::error::' in output, output
    assert 'credit' in output, (
        'the control failed and the verdict does not send the reader to the balance, which is the one '
        'thing a refusal at the smallest rung proves'
    )
    assert '1113' in output, (
        'the provider\'s own code is not printed, so `429` for a throttle and `429` for an empty '
        'balance are the same line -- the confusion this workflow exists to end'
    )


def test_a_refusal_at_the_arm_s_width_is_the_width_and_not_the_account(monkeypatch) -> None:
    code, output = run_probe(monkeypatch, [200, 400, 400, 400])
    assert code == 0, (
        'the control passed, so the account can pay: a refusal above it is a measurement and must not '
        f'red the job\n{output}'
    )
    lowered = output.lower()
    assert 'narrow' in lowered and 'relevance_top_k' in lowered, output


def test_one_long_passage_is_told_apart_from_the_total(monkeypatch) -> None:
    """The distinction the arm cannot make for itself: it clips per document, so a single long turn
    can lose a question while the pool keeps its width."""
    code, output = run_probe(monkeypatch, [200, 200, 400, 200])
    assert code == 0, output
    assert 'MAX_DOCUMENT_CHARS' in output, output
    assert 'narrow' not in output.lower(), (
        f'a single long passage was read as the pool width, which licenses the wrong change\n{output}'
    )


def test_the_ceiling_refusal_is_the_total(monkeypatch) -> None:
    code, output = run_probe(monkeypatch, [200, 200, 200, 429])
    assert code == 0, output
    assert 'the total' in output.lower(), output


def test_every_rung_passing_says_the_fallbacks_were_not_the_width(monkeypatch) -> None:
    """The answer that sends the next round to the balance rather than to the pool."""
    code, output = run_probe(monkeypatch, [200, 200, 200, 200])
    assert code == 0, output
    lowered = output.lower()
    assert 'transient' in lowered and 'credit' in lowered, output


def test_a_short_reply_is_a_refusal_even_when_the_status_is_200(monkeypatch) -> None:
    """`parseRerankResponse` refuses a reply with fewer scores than documents, so a `200` that is
    short produces a `fallback` exactly as a `500` does. A probe reading only the status would call
    that rung a pass and clear the width of a failure it caused."""
    import urllib.error
    import urllib.request

    def short_urlopen(request, timeout=None):  # noqa: ANN001, ARG001
        return _Response(200, json.dumps({'results': []}).encode())

    monkeypatch.setattr(urllib.request, 'urlopen', short_urlopen)
    monkeypatch.setenv('ZHIPU_API_KEY', 'not-a-real-key')
    monkeypatch.setenv('GITHUB_RUN_ID', 'test-run')
    monkeypatch.setattr(sys, 'argv', ['probe', '128', '4096', ''])
    import contextlib
    import io

    output = io.StringIO()
    code = 0
    try:
        with contextlib.redirect_stdout(output):
            exec(compile(probe_source(), '<probe>', 'exec'), {'__name__': '__main__'})
    except SystemExit as exit_signal:
        code = int(exit_signal.code or 0)
    assert code == 1, (
        'every reply was an empty 200, and the probe called it a pass; a short reply is the third '
        f'cause of a fallback and the only one a status cannot see\n{output.getvalue()}'
    )
    assert '0 of 8 scores' in output.getvalue(), output.getvalue()



def test_the_filler_tokenises_like_a_turn_and_not_like_a_byte() -> None:
    """The limit is counted in tokens, so a ladder filled with one repeated character measures nothing.

    The first version of this ladder sent `'x' * 400`, which tokenises at a fraction of what 400
    characters of a turn cost -- so it would pass rungs that real passages fail, and it would clear
    the arm of the fault the arm's own `fallbacks` had already reported. The filler is prose for the
    same reason the corpus is prose.
    """
    text = code_only()
    assert "PROSE = (" in text, 'the ladder has no prose filler, so its sizes are not comparable to turns'
    assert "'x' *" not in text, (
        'the ladder still builds its passages from a repeated character; the measured limit is on '
        'tokens, and a repeated byte under-counts them by an order of magnitude'
    )
    assert 'def prose(' in text, 'the filler is not a function of the width, so the rungs disagree'


# ---------------------------------------------------------------------------------------------
# The bound the ladder measured, and the arm's declaration being inside it
#
# The ladder is not only a diagnosis; it is the evidence for a number the arm now ships. Both are
# asserted here, because a measurement recorded in prose is a measurement that stops being true the
# next time somebody raises the clip to make a long turn fit.
# ---------------------------------------------------------------------------------------------

# What the endpoint answered, in the order it was asked (128 documents unless stated). Prose, because
# the limit is counted in tokens. The three `ok` rows are the ladder's own rungs; the rest are the
# bisection that followed it.
MEASURED_TOTALS = [
    (8, 200, True),
    (128, 400, True),
    (128, 4096, False),  # the ceiling the arm declared before this file existed
    (128, 600, True),
    (128, 800, True),
    (128, 768, True),
    (128, 1000, False),
    (128, 1200, False),
]

# The largest total the endpoint was seen to accept, and the smallest it refused. The arm's clip has
# to keep a full pool under the first, and the distance between them is how much margin it has.
MEASURED_PASS = max(documents * chars for documents, chars, passed in MEASURED_TOTALS if passed)
MEASURED_FAIL = min(documents * chars for documents, chars, passed in MEASURED_TOTALS if not passed)


def declared_bounds(workflow: Path) -> tuple[int, int]:
    env = yaml.safe_load(workflow.read_text(encoding='utf-8'))['env']
    return (
        int(env['CORTEX_MEMORY_RERANK_MAX_DOCUMENTS']),
        int(env['CORTEX_MEMORY_RERANK_MAX_DOCUMENT_CHARS']),
    )


def test_a_full_pool_fits_inside_what_the_endpoint_accepted() -> None:
    """`documents x chars` is the quantity the endpoint counts, and the arm declared 524,288 of them.

    The refusal is `400 {"code":"1214","message":"query+document超长"}`, measured at 128,000 and at
    1,000 characters per document; 102,400 was accepted. The registered `4096` was four to five times
    the cap, so every question whose pool ran long lost its rerank -- and the pool runs long exactly
    on the multi-session questions `S7` reads, which makes the loss biased rather than noisy.

    Asserted as a product rather than as a number: the next person who raises the clip to make a long
    turn fit gets this message instead of a third of a run's questions silently unreranked.
    """
    documents, chars = declared_bounds(ARM)
    total = documents * chars
    assert total <= MEASURED_PASS, (
        f'a full pool is {documents} x {chars} = {total} characters, and the endpoint accepted '
        f'{MEASURED_PASS} and refused {MEASURED_FAIL}. The refusal is 400 code 1214 '
        '(`query+document超长`), which `rerankHits` degrades to the retrieved order -- so the '
        'question loses the stage and `fallbacks` reports it as an assembly failure. Lower '
        'CORTEX_MEMORY_RERANK_MAX_DOCUMENT_CHARS, or bound the sum; raising it is what this '
        'assertion exists to stop.'
    )


def test_the_three_workflows_declare_one_endpoint() -> None:
    """The clip is a property of the endpoint, so three copies of it have to be one value.

    `semantic-carry.yml` and `restore-counterfactual.yml` build artifacts that are compared against
    the arm's, and an artifact whose `rerank.bounds.maxDocumentChars` differs from the arm's is a
    different configuration being read as the same one -- the two-copies defect, one file further out.
    """
    arm = declared_bounds(ARM)
    for name in ('semantic-carry.yml', 'restore-counterfactual.yml'):
        other = declared_bounds(ARM.parent / name)
        assert other == arm, (
            f'{name} declares {other} and {ARM.name} declares {arm}; the two produce artifacts that '
            'are read side by side, so the bound is one value or it is two experiments'
        )


def test_a_repeated_passage_is_a_shape_and_not_a_size(monkeypatch) -> None:
    """A provider that de-duplicates returns fewer scores than documents, and that is a `fallback`.

    This is the hypothesis the length ladder cannot reach: `parseRerankResponse` refuses a reply with
    an unscored document, so a pool carrying the same turn twice would lose the question with no
    length involved at all -- and the fix is in the product (de-duplicate before scoring), not in the
    width.
    """
    code, output = run_probe(monkeypatch, [200, 200, 200, 200], shapes=[(200, 127), 200])
    assert code == 0, output
    assert 'repeated passage' in output, output
    assert 'SHAPE' in output or 'shape' in output, output
    assert '127 of 128' in output, output


def test_an_empty_passage_is_the_same_kind_of_finding(monkeypatch) -> None:
    """A turn of only whitespace is what a provider may refuse outright, one document or not."""
    code, output = run_probe(monkeypatch, [200, 200, 200, 200], shapes=[200, (400, 0)])
    assert code == 0, output
    assert 'empty passage' in output, output


def test_the_shape_rungs_do_not_hide_a_size_finding(monkeypatch) -> None:
    """Independent findings rather than an `elif` chain: a pool can be too wide *and* carry a repeat.

    A verdict that reported only the first would send the next round back with half the answer, and
    the second half would be discovered as four fallbacks on the pair that cost seventeen yuan.
    """
    code, output = run_probe(monkeypatch, [200, 400, 400, 400], shapes=[(200, 127), 200])
    assert code == 0, output
    lowered = output.lower()
    assert 'narrow' in lowered and 'repeated passage' in lowered, output
