#!/usr/bin/env python3
"""Read the harness's own checkpoint and say where a scored run is.

## Why this exists

A `Score` step that prints nothing for an hour is indistinguishable from a hung step, and a cancelled run
takes its `checkpoint.json` to the grave with the runner. Two dispatches -- `48306375666` at three
LongMemEval questions and `48327602028` at three LoCoMo questions -- both ended without a single line
saying which phase had consumed the time. The second one was still inside `Score` after 170 minutes on a
corpus an order of magnitude smaller than the first, which is what made the missing instrument the queue
head rather than the slowness itself.

This reads `data/runs/<runId>/checkpoint.json` -- the file the harness writes after every phase
transition -- and prints one line per tick plus one line per question. It calls no model, opens no socket,
and costs nothing to run. It is a **reader**: the checkpoint is evidence, and this file never writes to it,
never rewrites a timestamp it dislikes, and never fails a run because the file was not there yet.

## What the two units mean

`elapsed` is seconds and comes from one of three places, in this order: the harness's own `durationMs`; the
span between `startedAt` and `completedAt` for a phase that finished; and `now - startedAt` for a phase
that has not. The third is the one that matters during a run, because the phase under suspicion is by
definition the one with no duration yet.

`oldest` is minutes, and it is the age of the **longest-running unfinished phase**. That is the number to
watch: `active=answer oldest=37.5m` says the run is in the answer phase and has been there since before
you started reading.

## Exit status

Always zero. A watcher that exits non-zero when the checkpoint has not been written yet, or when it catches
a half-written read, fails the job it was added to diagnose. The failures this can report are all in the
line it prints, not in its status.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# The five phases a question passes through. A checkpoint may carry more (the harness is pinned, not
# frozen); anything not in this tuple is ignored rather than refused.
PHASES: tuple[str, ...] = ('ingest', 'indexing', 'search', 'answer', 'evaluate')

OPEN_STATUSES = frozenset({'pending', 'in_progress'})


def _parse_time(value: Any) -> datetime | None:
    """An ISO timestamp from the harness, with either `Z` or an offset."""
    if not isinstance(value, str) or value == '':
        return None
    text = value[:-1] + '+00:00' if value.endswith('Z') else value
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


def _number(value: Any) -> float | None:
    """A finite number, or `None`. `bool` is excluded on purpose: `True` is not a duration."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def phase_seconds(record: Any, now: datetime) -> tuple[float | None, bool]:
    """`(seconds, still running)` for one phase record.

    Order is deliberate. A recorded `durationMs` is the harness measuring itself, and re-deriving it would
    let this reader disagree with the file it is supposed to explain. Only when that field is absent does
    the timestamp span get used, and only for a phase that is actually in progress does `now` enter the
    arithmetic.
    """
    if not isinstance(record, dict):
        return None, False

    recorded = _number(record.get('durationMs'))
    if recorded is not None:
        return max(0.0, recorded / 1000.0), False

    started = _parse_time(record.get('startedAt'))
    if started is None:
        return None, False

    completed = _parse_time(record.get('completedAt'))
    if completed is not None:
        return max(0.0, (completed - started).total_seconds()), False

    # A phase with a start and no end has spent that time whatever its status says. `failed` is the case
    # that matters: the harness records the error and leaves `completedAt` unset, and a reader that
    # dropped it would report zero for the one phase that goes wrong.
    #
    # The clamp is here because a runner's clock can step backwards: a negative number in a log reads as a
    # harness bug and sends the next hour the wrong way. The file keeps its own arithmetic untouched.
    elapsed = max(0.0, (now - started).total_seconds())
    return elapsed, record.get('status') == 'in_progress'


def summarise(checkpoint: Any, now: datetime | None = None) -> dict[str, Any]:
    """Turn a parsed checkpoint into counts, per-question timings, and one line.

    Every branch below has a case in `tools/__tests__/test_memorybench_progress.py`, including the ones
    that exist because the file is written by another process: an empty `questions`, a phase that is not a
    dict, a phase the harness does not have today.
    """
    moment = now or datetime.now(timezone.utc)
    run = checkpoint if isinstance(checkpoint, dict) else {}
    questions = run.get('questions')
    questions = questions if isinstance(questions, dict) else {}

    durations: dict[str, dict[str, float]] = {}
    detail: list[dict[str, Any]] = []
    finished = 0
    longest = 0.0

    for question_id, question in questions.items():
        phases = question.get('phases') if isinstance(question, dict) else None
        phases = phases if isinstance(phases, dict) else {}

        timings: dict[str, float] = {}
        live: dict[str, float] = {}
        for name in PHASES:
            seconds, running = phase_seconds(phases.get(name), moment)
            if seconds is None:
                continue
            timings[name] = seconds
            if running:
                live[name] = seconds

        # Finished means every phase this reader knows about is closed. A question whose phases are all
        # absent is not finished -- it has not started, and counting it as done would overstate progress
        # on exactly the run that is stuck before its first transition.
        closed = all(
            isinstance(phases.get(name), dict) and phases[name].get('status') == 'completed'
            for name in PHASES
        )
        if closed:
            finished += 1

        current = max(live.items(), key=lambda item: item[1])[0] if live else None
        if current is not None:
            longest = max(longest, live[current])

        durations[str(question_id)] = timings
        detail.append(
            {
                'questionId': str(question_id),
                'phase': current,
                'live': current is not None,
                'elapsed': timings,
            }
        )

    # Outside the loop on purpose: with no questions at all, a `current` read from the last iteration
    # would be a `NameError` at the moment a dispatch is first watched -- the case `test_a_run_with_no_
    # questions_still_produces_a_line` exists for, and the defect this function had on its first version.
    active = _active_phase(detail)

    updated = _parse_time(run.get('updatedAt'))
    stale = None if updated is None else max(0.0, (moment - updated).total_seconds())

    parts = [
        '[progress]',
        f"run={run.get('runId', 'unknown')}",
        f"status={run.get('status', 'unknown')}",
        f'questions={len(questions)}',
        f'finished={finished}',
        f"active={active if active is not None else 'none'}",
        f'oldest={(longest / 60.0):.1f}m',
    ]
    if stale is not None:
        parts.append(f'stale={(stale / 60.0):.1f}m')

    return {
        'runId': run.get('runId'),
        'status': run.get('status'),
        'questions': len(questions),
        'finished': finished,
        'active': active,
        'oldest_minutes': longest / 60.0,
        'stale_minutes': None if stale is None else stale / 60.0,
        'durations': durations,
        'questions_detail': detail,
        'line': ' '.join(parts),
    }


def _active_phase(detail: list[dict[str, Any]]) -> str | None:
    """The name of the longest-running unfinished phase, or `None` when nothing is running."""
    live = [item for item in detail if item['live']]
    if not live:
        return None
    return max(live, key=lambda item: item['elapsed'][item['phase']])['phase']


def question_line(item: dict[str, Any]) -> str:
    """One question, one line: the phase it is in and every phase that has a duration."""
    timings = ' '.join(f'{name}={seconds:.1f}s' for name, seconds in item['elapsed'].items())
    where = item['phase'] if item['phase'] is not None else 'closed' if not item['live'] else 'unknown'
    return f"[progress]   {item['questionId']} phase={where} {timings}".rstrip()


def render(path: Path, now: datetime | None = None) -> list[str]:
    """Every line for one tick. Absent and unparseable both produce a line and no exception."""
    try:
        text = path.read_text(encoding='utf-8')
    except FileNotFoundError:
        return [f'[progress] no checkpoint at {path} yet']
    except OSError as error:
        return [f'[progress] unreadable checkpoint at {path}: {error}']

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as error:
        return [f'[progress] unreadable checkpoint at {path}: {error}']

    summary = summarise(parsed, now)
    return [summary['line'], *[question_line(item) for item in summary['questions_detail']]]


def _alive(pid: int) -> bool:
    """Whether `pid` is a running process.

    `os.kill(pid, 0)` is not enough. A process that has exited but has not been reaped by its parent still
    answers it -- that is a zombie -- and a watcher that trusts the signal never stops. This was a
    hang in the first version of this file: the test that watches a short-lived child sat for thirty
    seconds, because the child had finished and was still listed.

    `/proc` is where the state is legible, and its absence is not an error: on a platform without it the
    signal's answer is the only one there is.
    """
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True

    try:
        # `pid (comm) state ...` -- `comm` can contain spaces and parentheses, so the split is from the
        # right-hand side and the state is the first field after it.
        fields = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
    except (OSError, IndexError):
        return True
    return fields[0] != 'Z'


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description='Read a MemoryBench run checkpoint and say where it is.')
    parser.add_argument('checkpoint', type=Path, help='path to data/runs/<runId>/checkpoint.json')
    parser.add_argument('--every', type=float, default=0.0, metavar='SECONDS',
                        help='repeat until the watched process exits; 0 prints one tick and stops')
    parser.add_argument('--pid', type=int, default=0, metavar='PID',
                        help='the process to watch; only meaningful with --every')
    args = parser.parse_args(argv)

    if args.every <= 0:
        for line in render(args.checkpoint):
            print(line, flush=True)
        return 0

    while True:
        for line in render(args.checkpoint):
            print(line, flush=True)
        if args.pid and not _alive(args.pid):
            print('[progress] watched process exited; last tick above', flush=True)
            return 0
        time.sleep(max(1.0, args.every))


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
