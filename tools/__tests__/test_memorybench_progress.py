#!/usr/bin/env python3
"""A scored run that cannot say where its minutes went is a timeout with extra steps.

Two dispatches at three questions each -- LongMemEval and LoCoMo -- both sat inside the harness's `Score`
step for over an hour, and both left the same evidence behind: nothing. The step is opaque. `status`
exists and reads a checkpoint, but the job never calls it, and a cancelled run's checkpoint is destroyed
with the runner.

This file tests the reader that fixes that: `tools/memorybench-progress.py` turns the harness's own
`checkpoint.json` into lines a log can carry. The properties below are about *reading* a file that is
being written by someone else, which is why most of them are about the shapes that are not a well-formed
run:

| property | the failure it prevents |
| --- | --- |
| an absent checkpoint is a line, not a crash | the first minute of every run has no checkpoint yet, and a diagnostic that fails there kills the run it was watching |
| an unreadable checkpoint is a line, not a crash | `checkpoint.json` is written via temp-file rename, but a reader can still catch a half-written read on another filesystem; the watcher must not be the thing that fails the job |
| an in-progress phase reports elapsed, not zero | the whole point is the phase that has not finished; a reader that only prints `durationMs` prints nothing for exactly the phase under suspicion |
| a clock that runs backwards reports zero | a runner's clock can step; a negative duration in a log reads as a bug in the harness rather than in the clock |
| a completed phase without `durationMs` is still timed | the harness writes `startedAt`/`completedAt` on every phase it finishes, and a reader that trusts only the derived field goes blind on the one field an older run may lack |
| the run's own `updatedAt` is reported | a checkpoint that has not moved in ten minutes and a checkpoint that is advancing look identical if you print only the phase name |

The reader is deliberately tolerant of unknown keys: the harness is pinned, but a pinned SHA is not a
promise that nothing was added, and a diagnostic that refuses a new field is a diagnostic that stops
working on the day it is needed.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools/memorybench-progress.py'

UTC = timezone.utc
NOW = datetime(2026, 12, 9, 16, 0, 0, tzinfo=UTC)


def load_module():
    """Import the script by path, so the tests exercise the file the job runs."""
    import importlib.util

    spec = importlib.util.spec_from_file_location('memorybench_progress', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def phase(status: str, **extra: object) -> dict:
    return {'status': status, **extra}


def question(*, ingest: dict | None = None, answer: dict | None = None, **rest: dict) -> dict:
    phases = {
        'ingest': ingest or phase('completed', durationMs=1000),
        'indexing': phase('completed', durationMs=0),
        'search': phase('completed', durationMs=500),
        'answer': answer or phase('completed', durationMs=2000),
        'evaluate': phase('completed', durationMs=100),
    }
    phases.update(rest)
    return {'questionId': 'q', 'phases': phases}


def run(checkpoint: object, *, now: datetime = NOW) -> dict:
    module = load_module()
    return module.summarise(checkpoint, now)


def at(minutes: float) -> str:
    return (NOW - timedelta(minutes=minutes)).isoformat().replace('+00:00', 'Z')


def test_a_run_with_no_questions_still_produces_a_line() -> None:
    """The first checkpoint is written before any question is initialised.

    `status: initializing`, `questions: {}`. A reader that divided by the question count would raise
    there, at the exact moment a dispatch is most likely to be watched.
    """
    summary = run({'runId': 'r1', 'status': 'initializing', 'questions': {}})
    assert summary['questions'] == 0
    assert summary['finished'] == 0
    assert summary['active'] is None
    assert summary['line'].startswith('[progress]')


def test_a_finished_phase_reports_its_recorded_duration() -> None:
    """`durationMs` is the harness's own arithmetic; the reader must not re-derive it and disagree."""
    summary = run({'runId': 'r1', 'status': 'completed', 'questions': {'q1': question()}})
    # `questions` is the count and `durations` is the per-question table: a summary that reused one key
    # for both would be a dict in one test and an int in the next, which is the defect this case had.
    timings = summary['durations']['q1']
    assert timings['ingest'] == 1.0
    assert timings['answer'] == 2.0
    assert timings['evaluate'] == 0.1
    assert summary['questions_detail'][0]['live'] is False


def test_an_unfinished_phase_reports_elapsed_rather_than_zero() -> None:
    """The phase under suspicion is the one with no `durationMs`.

    LongMemEval's probe was cancelled inside `Score`; LoCoMo's is inside it now. If the reader prints only
    finished durations, both runs produce a line that says nothing about where the hour went -- which is
    the state this file was written to end.
    """
    summary = run(
        {
            'runId': 'r1',
            'status': 'running',
            'questions': {'q1': question(answer=phase('in_progress', startedAt=at(37.5), basePromptTokens=6100))},
        }
    )
    assert summary['active'] == 'answer'
    detail = summary['questions_detail'][0]
    assert detail['live'] is True
    assert detail['phase'] == 'answer'
    assert abs(detail['elapsed'][ 'answer'] - 37.5 * 60) < 1.0
    assert 37.4 < summary['oldest_minutes'] < 37.6


def test_a_start_time_after_now_is_zero_and_not_a_negative_duration() -> None:
    """Runner clocks step. A `-0.3s` in a log reads as a harness bug and sends the next hour the wrong way.

    The clamp is on the *reading*, not on the file: the checkpoint is evidence and is not rewritten.
    """
    future = (NOW + timedelta(minutes=5)).isoformat().replace('+00:00', 'Z')
    summary = run(
        {'runId': 'r1', 'status': 'running', 'questions': {'q1': question(answer=phase('in_progress', startedAt=future))}}
    )
    detail = summary['questions_detail'][0]
    assert detail['elapsed']['answer'] == 0.0
    assert summary['oldest_minutes'] == 0.0


def test_a_completed_phase_without_duration_is_timed_from_its_timestamps() -> None:
    """The pinned harness writes all three; a run recorded by an older checkout writes two.

    Trusting only `durationMs` makes the reader silently skip a phase, which is worse than reporting a
    number derived from the timestamps the file does carry.
    """
    summary = run(
        {
            'runId': 'r1',
            'status': 'completed',
            'questions': {'q1': question(ingest=phase('completed', startedAt=at(10), completedAt=at(4)))},
        }
    )
    assert summary['durations']['q1']['ingest'] == 6.0 * 60


def test_the_last_write_time_is_reported_so_a_stalled_run_looks_stalled() -> None:
    """A phase that is 40 minutes old and a phase that is 40 minutes old *and not advancing* differ.

    `updatedAt` is written on every save; printing it is what distinguishes "slow" from "wedged" without
    a second dispatch.
    """
    summary = run(
        {
            'runId': 'r1',
            'status': 'running',
            'updatedAt': at(12),
            'questions': {'q1': question(answer=phase('in_progress', startedAt=at(3)))},
        }
    )
    assert summary['stale_minutes'] is not None
    assert 11.9 < summary['stale_minutes'] < 12.1
    assert 'stale=' in summary['line']


def test_an_empty_or_foreign_phase_object_is_skipped_rather_than_fatal() -> None:
    """The harness may add a phase, and a diagnostic that raises on it stops working on the day it matters."""
    summary = run(
        {
            'runId': 'r1',
            'status': 'running',
            'questions': {'q1': {'questionId': 'q1', 'phases': {'ingest': {}, 'future_phase': 'nonsense'}}},
        }
    )
    assert summary['questions'] == 1
    assert summary['questions_detail'][0]['phase'] is None


def test_a_single_line_carries_the_phase_the_count_and_the_age() -> None:
    """The log viewer is the reader's only surface for a live run, so the summary has to be one line.

    The assertion is on the *content* rather than on the formatting, because the format is the part most
    likely to change; what must not change is that a phase, a finished count and an age are all present.
    """
    summary = run(
        {
            'runId': 'cortex-memorybench-9',
            'status': 'running',
            'questions': {
                'q1': question(),
                'q2': question(answer=phase('in_progress', startedAt=at(9))),
            },
        }
    )
    line = summary['line']
    assert 'questions=2' in line
    assert 'finished=1' in line
    assert 'active=answer' in line
    assert 'cortex-memorybench-9' in line


def test_the_cli_prints_one_line_for_an_absent_file_and_does_not_fail(tmp_path: Path) -> None:
    """A watcher that exits non-zero when the checkpoint has not appeared yet fails the job it watches."""
    missing = tmp_path / 'checkpoint.json'
    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(missing)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert 'no checkpoint' in result.stdout


def test_the_cli_prints_one_line_for_a_half_written_file(tmp_path: Path) -> None:
    """The harness writes through a temp file *and renames*, but the reader is on another mount.

    The reader must survive it: one line saying the file could not be parsed, exit 0. The next tick two
    minutes later will read the finished file.
    """
    broken = tmp_path / 'checkpoint.json'
    broken.write_text('{"runId": "r1", "questions": {"q1": ', encoding='utf-8')
    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(broken)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert 'unreadable' in result.stdout


def test_the_cli_reads_a_real_checkpoint_and_names_every_question(tmp_path: Path) -> None:
    """The end-to-end shape: a file on disk, two questions, one of them mid-answer."""
    path = tmp_path / 'checkpoint.json'
    path.write_text(
        json.dumps(
            {
                'runId': 'r1',
                'status': 'running',
                'updatedAt': at(2),
                'questions': {
                    'q1': question(),
                    'q2': question(answer=phase('in_progress', startedAt=at(7))),
                },
            }
        ),
        encoding='utf-8',
    )
    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(path)], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    assert 'active=answer' in result.stdout
    assert 'q2' in result.stdout


def test_a_timestamp_that_is_not_a_time_is_treated_as_absent() -> None:
    """A checkpoint is JSON; `startedAt` is only a timestamp by convention.

    A reader that raised here would stop working on the first field the harness changed the shape of, and
    it would stop working during a run rather than in CI.
    """
    summary = run(
        {'runId': 'r1', 'status': 'running', 'questions': {'q1': question(answer=phase('in_progress', startedAt='yesterday'))}}
    )
    assert summary['questions_detail'][0]['live'] is False
    assert summary['active'] is None


def test_a_timestamp_without_a_zone_is_read_as_utc() -> None:
    """`datetime.fromisoformat('2026-12-09T15:30:00')` is naive, and subtracting it from an aware `now`
    raises `TypeError` -- inside the watcher, during the run. The zone is assumed rather than required,
    because a naive timestamp from a runner is UTC in every case this file reads.
    """
    summary = run(
        {
            'runId': 'r1',
            'status': 'running',
            'questions': {'q1': question(answer=phase('in_progress', startedAt='2026-12-09T15:30:00'))},
        }
    )
    assert summary['questions_detail'][0]['live'] is True
    assert abs(summary['questions_detail'][0]['elapsed']['answer'] - 1800.0) < 1.0


def test_a_phase_value_that_is_not_an_object_is_ignored() -> None:
    """A status string where a record is expected: skipped, not fatal, and not reported as a duration."""
    summary = run(
        {'runId': 'r1', 'status': 'running', 'questions': {'q1': {'questionId': 'q1', 'phases': {'ingest': 'completed'}}}}
    )
    assert 'ingest' not in summary['durations']['q1']
    assert summary['questions_detail'][0]['phase'] is None


def test_a_directory_where_the_checkpoint_should_be_is_a_line(tmp_path: Path) -> None:
    """The path comes from a shell variable; a wrong `RUN_ID` can leave a directory there.

    `IsADirectoryError` is an `OSError`, and the reader reports it rather than raising: the next tick may
    be reading a path that has since been replaced by the file.
    """
    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(tmp_path)], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    assert 'unreadable checkpoint' in result.stdout


def test_the_watcher_stops_when_the_process_it_watches_is_gone(tmp_path: Path) -> None:
    """The loop has to terminate on the watched process, not on a tick count.

    The harness's wall clock is unknown before it starts -- that is the whole problem -- so any fixed
    number of ticks is either a watcher that ends before the run or a step that hangs after it.
    """
    path = tmp_path / 'checkpoint.json'
    path.write_text(json.dumps({'runId': 'r1', 'status': 'running', 'questions': {}}), encoding='utf-8')
    ended = subprocess.Popen([sys.executable, '-c', 'pass'])
    ended.wait()

    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(path), '--every', '1', '--pid', str(ended.pid)],
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    assert '[progress]' in result.stdout
    assert 'watched process exited' in result.stdout


def test_liveness_treats_an_unreadable_process_as_alive(monkeypatch) -> None:
    """`os.kill(pid, 0)` raises `PermissionError` for a process owned by another user, and that process is
    alive. Treating a permission error as death would stop the watcher on a live run -- the opposite of the
    failure it exists to catch.
    """
    module = load_module()

    def denied(_pid: int, _signal: int) -> None:
        raise PermissionError('not ours')

    def gone(_pid: int, _signal: int) -> None:
        raise ProcessLookupError('gone')

    monkeypatch.setattr(module.os, 'kill', denied)
    assert module._alive(1234) is True
    monkeypatch.setattr(module.os, 'kill', gone)
    assert module._alive(1234) is False


def test_a_failed_phase_reports_its_time_without_claiming_to_be_running() -> None:
    """The harness writes `error` and leaves `completedAt` unset on a failed phase.

    Two readings are wrong here. Reporting zero hides the phase that went wrong. Reporting it as `active`
    says the run is still working when it has already decided not to. The time is reported and the phase
    is not counted as running -- which is what makes `active=none finished=0` legible as "stuck, not busy".
    """
    summary = run(
        {
            'runId': 'r1',
            'status': 'running',
            'questions': {'q1': question(answer=phase('failed', startedAt=at(8), error='reader 401'))},
        }
    )
    assert abs(summary['durations']['q1']['answer'] - 480.0) < 1.0
    assert summary['questions_detail'][0]['live'] is False
    assert summary['active'] is None


def test_liveness_returns_true_for_a_process_that_answers(monkeypatch) -> None:
    """The success path: `os.kill(pid, 0)` returning normally is the only signal that means alive."""
    module = load_module()
    monkeypatch.setattr(module.os, 'kill', lambda _pid, _signal: None)
    assert module._alive(4321) is True


def test_the_watcher_ticks_more_than_once_while_the_process_lives(tmp_path: Path) -> None:
    """One tick says where the run is; a series says whether it is advancing.

    The interval is a real sleep, so this case costs about two seconds. It is worth them: a loop that
    prints once and then blocks forever is indistinguishable from a step that hangs, and the whole point
    of the step is a run whose wall clock is unknown before it starts.
    """
    path = tmp_path / 'checkpoint.json'
    path.write_text(json.dumps({'runId': 'r1', 'status': 'running', 'questions': {}}), encoding='utf-8')
    alive = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(2.5)'])

    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(path), '--every', '1', '--pid', str(alive.pid)],
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    alive.wait()
    assert result.returncode == 0, result.stderr
    ticks = [line for line in result.stdout.splitlines() if line.startswith('[progress] run=')]
    assert len(ticks) >= 2, f'the watcher printed {len(ticks)} tick(s); it does not loop'


def test_liveness_returns_true_for_the_reading_process_itself() -> None:
    """The one pid every process can name. A reader that mis-answers this would stop on tick one."""
    module = load_module()
    assert module._alive(os.getpid()) is True
