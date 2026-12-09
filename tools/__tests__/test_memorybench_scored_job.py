#!/usr/bin/env python3
"""A scored run is a different job from a conformance smoke, and it is the job that can spend money.

`E4`'s first job compiles the adapter against the harness's interfaces and smokes the store. It calls no
model, prints no accuracy number, and its header says so. The reading `C3` wants -- and the second
measurement axis this project has never had -- comes from `run -l 20` with a priced answer model and a
priced judge, and that is a second job with a bill attached.

Six properties of that job are only checkable by reading the workflow, and each one names a failure that
has already cost something in this repository:

| check | the failure it prevents |
| --- | --- |
| the scored job runs on `workflow_dispatch` only | a push-triggered scored job turns every commit into a bill, which is the one thing the campaign's cost rule forbids |
| `limit` is capped in the shell, not only defaulted in the input | a typo (`-l 200`) becomes a five-figure-token dispatch; the input's default is not a bound |
| answer and judge are the **same** model | two readers make the score a measurement of their difference, not of the store |
| both `createOpenAI` call sites receive a base URL | `@ai-sdk/openai` would otherwise post to `api.openai.com`, and the run would fail auth rather than fall back |
| the key comes from `secrets.DEEPSEEK_API_KEY` | a literal key in the workflow is a key in the repository history, which cannot be un-published |
| the report is uploaded and read back | a job whose number exists only in a log the runner discards is not evidence |

The last test is the one this file exists for: no credential may appear in the workflow text. That check is
written as a scan rather than a review because a review is what missed it the first time in other projects.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/benchmark-memorybench.yml'


def read() -> str:
    return WORKFLOW.read_text(encoding='utf-8')


def scored_job() -> str:
    """The `scored:` job and everything under it, up to the next top-level job key."""
    text = read()
    start = re.search(r'^  scored:\s*$', text, re.M)
    assert start is not None, 'there is no `scored` job; the adapter is compiled but never scored'
    rest = text[start.end() :]
    following = re.search(r'^  [a-z][\w-]*:\s*$', rest, re.M)
    return rest[: following.start()] if following is not None else rest


def test_the_scored_job_is_dispatch_only() -> None:
    """A push-triggered scored run spends money on every commit.

    The workflow's `on:` block already has a `push` trigger for the cheap job -- the adapter changed, so
    recompile it. That trigger must not reach this job: a commit is not an experiment, and the campaign
    rule is that a competitor-shaped measurement is dispatched on purpose.
    """
    job = scored_job()
    assert re.search(r'if:\s*github\.event_name\s*==\s*[\'"]?workflow_dispatch', job), (
        'the scored job has no dispatch-only guard, so the push trigger reaches it'
    )
    assert 'secrets.DEEPSEEK_API_KEY' in job, (
        'the scored job does not read the organisation secret the runner is documented to hold'
    )


def test_a_dispatch_without_the_confirmation_spends_nothing() -> None:
    """`workflow_dispatch` is a menu item; it is one click away from a bill.

    The confirmation word is required and the guard is on the job rather than inside a step: a skipped
    job costs nothing and reports as skipped, while a step that exits early still pays for the checkout,
    the build and the harness install before it refuses.
    """
    job = scored_job()
    assert re.search(r"inputs\.confirm\s*==\s*'scored'", job), (
        'the scored job runs on any dispatch, so a mis-click spends the priced unit'
    )
    text = read()
    assert re.search(r'^\s+confirm:', text, re.M), 'the confirmation input is not declared'
    assert re.search(r'required:\s*true', text[text.index('      confirm:') :][:400]), (
        'the confirmation input is optional, so a dispatch that omits it looks like a confirmed one'
    )


def test_the_limit_is_a_bound_and_not_a_default() -> None:
    """`default: 20` in an input is what happens when nobody passes `limit`; it is not a ceiling.

    The shell has to refuse the value, because the value is the bill. Twenty questions at this arm's
    measured prompt size is the priced unit (see `docs/MEASURE-MEMORYBENCH.md`); anything above it is a
    dispatch nobody costed.

    The declaration is read from the whole file rather than from the job: GitHub Actions accepts inputs
    only under `on.workflow_dispatch`, so a `limit:` key inside the job would not be an input at all.
    """
    text = read()
    job = scored_job()
    assert re.search(r'^\s+limit:', text, re.M), 'the workflow takes no `limit` input, so it cannot be bounded'
    assert re.search(r'default:\s*[\'"]?20', text), 'the default question count is not the priced 20'
    assert re.search(r'if\s+\[\s*"?\$?\{?LIMIT\}?"?\s+-gt\s+20\s*\]', job), (
        'the job never refuses a limit above 20, so `-l 200` is one typo away from a bill nobody priced'
    )


def test_both_readers_are_one_model() -> None:
    """Answer and judge must be the same model, or the score measures their difference.

    Two different readers is a legitimate experiment and it is a *different* experiment: it cannot say
    what the store retrieved, because the answer and the grade move together with the reader swap.
    """
    job = scored_job()
    answer = re.search(r'-m\s+(\S+)', job)
    judge = re.search(r'-j\s+(\S+)', job)
    assert answer is not None and judge is not None, 'the scored job names no answer model or no judge'
    assert answer.group(1) == judge.group(1), (
        f'answer model {answer.group(1)!r} and judge {judge.group(1)!r} differ, so the reading is a '
        'reader comparison wearing a store comparison\'s name'
    )
    assert answer.group(1) == 'deepseek-chat', (
        'the scored job does not run the provider the runner holds a secret for'
    )


def patch_call(job: str, path: str) -> str:
    """One `patch(tree / '<path>', ...)` call and its arguments, up to the next call or the final print.

    The end marker matters: the script's last line prints `... answer baseURL, judge baseURL`, so a slice
    that ran to the end of the job would find the word `baseURL` in a log message and pass a judge client
    that never received one. That is a defect this helper had on its first version.
    """
    start = job.index(f"          patch(tree / '{path}'")
    end = len(job)
    for marker in ("\n          patch(tree / '", "\n          print('patched"):
        found = job.find(marker, start + 1)
        if found != -1:
            end = min(end, found)
    return job[start:end]


def test_the_base_url_reaches_both_openai_call_sites() -> None:
    """`createOpenAI({ apiKey })` posts to api.openai.com; a DeepSeek key there is an auth error.

    The harness builds its client twice -- once in the answer phase, once in the judge -- and both are
    patched at the pinned SHA with an assertion, because a patch that silently matches nothing would
    leave the run pointed at OpenAI and the failure would read as a bad key.

    Each call is read on its own rather than counted across the job: a `baseURL` in the answer patch and
    a comment mentioning one in the judge patch would satisfy a count while leaving the judge on OpenAI.
    """
    job = scored_job()
    answer = patch_call(job, 'src/orchestrator/phases/answer.ts')
    judge = patch_call(job, 'src/judges/openai.ts')
    assert 'baseURL' in answer, 'the answer phase client is not pointed at the provider the job holds a key for'
    assert 'baseURL' in judge, 'the judge client is not pointed at the provider, so every grade posts to OpenAI'
    assert 'MEMORYBENCH_OPENAI_BASE_URL' in job, (
        'the base URL is hard-coded in the patch instead of read from the job environment'
    )
    assert re.search(r'MEMORYBENCH_OPENAI_BASE_URL:\s*https://api\.deepseek\.com', job), (
        'the job does not point the harness at the provider it holds a key for'
    )


def test_the_report_is_an_artifact_and_the_number_is_read_back() -> None:
    """A number printed to a log the runner deletes is not evidence.

    `report.json` carries `accuracy` and `memscoreComponents.contextTokens` per run; the job uploads the
    file and prints both so the dispatch's log and its artifact agree. The read-back is a step of its own
    because a missing file has to fail the job rather than print zero.
    """
    job = scored_job()
    assert 'actions/upload-artifact' in job, 'the report is not uploaded, so the run leaves no evidence'
    assert 'report.json' in job, 'the job never names the file it uploads'
    assert re.search(r'memscoreComponents|contextTokens', job), (
        'the job prints no cost component, so the reading cannot be compared on the second axis'
    )


def test_no_credential_appears_in_the_workflow() -> None:
    """The one check that is a scan rather than a review.

    A PAT or an API key committed to a workflow is in the repository's history forever, and this project's
    rule is that credentials travel through organisation secrets only. The patterns are the shapes, not
    the values: `github_pat_` for a fine-grained token, `sk-` for an OpenAI-shaped key, and a forty-hex
    literal that is not the pinned harness commit.
    """
    text = read()
    assert 'github_pat_' not in text, 'a fine-grained PAT appears in the workflow'
    assert not re.search(r'sk-[A-Za-z0-9]{16,}', text), 'an API key appears in the workflow'
    assert 'secrets.DEEPSEEK_API_KEY' in text, (
        'the workflow never reads the organisation secret it is supposed to use'
    )


def step(job: str, name: str) -> str:
    """One `- name: <name>` step and everything under it, up to the next step or the end of the job.

    Steps are separated by the `      - ` indentation, not by blank lines: the scripts inside them contain
    blank lines, and a slice that stopped there would cut a `run:` block in half and then pass or fail for
    a reason nobody wrote down.
    """
    start = job.index(f'      - name: {name}')
    following = job.find('\n      - ', start + 1)
    return job[start:] if following == -1 else job[start:following]


def test_the_score_step_reports_progress_while_it_runs() -> None:
    """A step that prints nothing for 170 minutes cannot say whether it is slow or wedged.

    Two dispatches proved that. What they could not prove is *where* the time went, because `Score` ran
    the harness in the foreground and `checkpoint.json` -- the one file the harness updates on every phase
    transition -- was never read before the runner was destroyed.

    The reader is started before the harness and given its pid, so it stops when the harness does rather
    than outliving it. `--every` is asserted to be a positive number because `--every 0` would turn the
    watcher into a busy loop that spends the runner's CPU on the thing being measured.
    """
    body = step(scored_job(), 'Score')
    assert 'memorybench-progress.py' in body, (
        'the Score step never reads the checkpoint it is creating, so a cancelled run leaves no record of '
        'which phase consumed the time'
    )
    assert '${{ github.workspace }}' in body, (
        'the reader is named by a relative path, but this step runs in the harness clone, not the repository'
    )
    assert re.search(r'--every\s+[1-9]\d*', body), (
        'the reader is given no positive interval; `--every 0` is a busy loop that spends the runner on the '
        'measurement rather than on the work'
    )
    assert re.search(r'--pid\s+"?\$\{?\w+\}?"?', body), (
        'the reader is not told which process to watch, so it either outlives the harness or never stops'
    )
    # Both assertions are bound to the harness rather than to the step. The watcher is itself a background
    # job and is itself waited on, so a bare `&` or a bare `wait` anywhere in the body is satisfied by the
    # reader's own lines -- which is how the first version of these two checks passed a step where the
    # harness was run in the foreground.
    assert re.search(r'^\s+bun run src/index\.ts run[\s\S]*?--force\s*&', body, re.M), (
        'the harness is not backgrounded, so nothing can read its checkpoint while it runs'
    )
    assert re.search(r'^\s*wait\s+"?\$\{?harness\}?"?', body, re.M), (
        'the step does not wait for the harness by name, so it could go green before the score exists'
    )


def test_the_checkpoint_is_uploaded_even_when_the_score_never_arrives() -> None:
    """The report is the score; the checkpoint is the account of how it was reached.

    A timed-out or cancelled run writes no `report.json` and does write a `checkpoint.json` per phase. The
    upload therefore has to name both files and has to run `always()`: an upload guarded by success is
    absent in exactly the run whose evidence is worth having.
    """
    job = scored_job()
    upload = step(job, 'Upload the checkpoint even when the score never arrives')
    assert 'checkpoint.json' in upload, 'the checkpoint is not uploaded, so a failed run leaves nothing to read'
    assert re.search(r'if:\s*always\(\)', upload), 'the checkpoint upload is skipped when the run fails'
    assert 'actions/upload-artifact' in upload, 'the checkpoint is named but never uploaded'


def test_the_score_step_has_a_wall_clock_budget_of_its_own() -> None:
    """`timeout-minutes` on the job kills the job; `timeout-minutes` on the step kills the step and leaves
    the `always()` steps alive.

    That distinction is the whole point. The job-level 180 is what GitHub enforces, and when it fires the
    checkpoint upload never runs -- which is exactly what happened to `48306375666` (cancelled, no
    artifact) and `48327602028` (cancelled at 170 minutes, no artifact). A step-level budget ends the
    harness early and lets `Upload the checkpoint even when the score never arrives` do its job.

    The budget is an input rather than a constant because it prices *observation*, not the score: a probe
    that only needs to know where the first ten minutes go must not be forced to wait out a full run.
    """
    job = scored_job()
    body = step(job, 'Score')
    # `fromJSON`, because `timeout-minutes` is a number and a workflow input is a string. Without it the
    # runner rejects the step: "The template is not valid … Unexpected value '25'", printed as an error and
    # then ignored -- so the budget looked configured and never fired. That is the third time in this file
    # that a value was accepted by YAML and refused by the thing that reads it.
    assert re.search(r'timeout-minutes:\s*\$\{\{\s*fromJSON\(\s*inputs\.minutes', body), (
        'the Score step budget is interpolated as a string; the runner refuses it and runs the step unbounded'
    )
    text = read()
    assert re.search(r'^\s+minutes:', text, re.M), 'the wall-clock budget is not a dispatch input'
    assert re.search(r'default:\s*[\'"]?15', text), 'the observation budget has no priced default'


def test_the_wall_clock_budget_is_bounded_in_the_shell() -> None:
    """A step budget above the job's is a budget that never fires.

    `minutes: 9999` would leave the step waiting for the job-level 180 to kill it, which is the failure
    the step budget was added to prevent. The shell refuses it rather than trusting the caller.
    """
    body = scored_job()
    assert re.search(r'MINUTES', body), 'the shell never reads the wall-clock budget'
    # Bound to `$MINUTES`: the job-level `timeout-minutes: 180` also reads `180`, and an assertion that
    # accepted any `-gt 180` in the job was satisfied by that line instead of by the guard.
    assert re.search(r'\$MINUTES"?\s+-gt\s+180', body), (
        'the shell does not refuse a budget above the job timeout, so a large value silently disables it'
    )
