#!/usr/bin/env python3
"""The retry count has to reach the reader from the workflow that dispatches the arms.

Run `44575952564` stopped at q22/121 with `attempts=9 retried=8 rateLimited=8 ... attempts-exhausted`:
all eight default retries were throttled and the ladder ran out of rungs while the wall-clock budget
still had room. `reader-transport.ts` now reads `CORTEX_LLM_MAX_RETRIES` and threads it to the adapter,
but a resolver with no workflow forwarding it is a lever nobody can pull -- the variable would never
be set on a dispatched run. These assertions hold the two ends together so the log line that prints
`maxRetries=` is a number a run actually chose, not a default nobody could override.
"""

from __future__ import annotations

from pathlib import Path

import yaml

WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/benchmark-cortex-memory.yml"
TRANSPORT = Path(__file__).resolve().parents[2] / "packages/cortex-eval/src/reader-transport.ts"


def job_environment() -> dict:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["env"]


def transport_source() -> str:
    return TRANSPORT.read_text(encoding="utf-8")


def test_the_job_environment_forwards_the_retry_count() -> None:
    # Job scope, not a single step: the reader is built in one step and the transport line is printed
    # in another, and a count visible to only one would let the artifact describe a ladder the run
    # did not use.
    assert "CORTEX_LLM_MAX_RETRIES" in job_environment()


def test_the_count_comes_from_a_repository_variable() -> None:
    value = str(job_environment()["CORTEX_LLM_MAX_RETRIES"]).strip()
    assert value == "${{ vars.CORTEX_LLM_MAX_RETRIES }}"
    # Not a secret (a count is not a credential) and not an input (the input list sits one below the
    # GitHub ceiling and adding a 25th would stop the workflow from starting).
    assert "secrets." not in value
    assert "inputs." not in value


def test_the_reader_resolver_reads_the_same_variable_name() -> None:
    # Two ends, one name. A workflow that forwards `CORTEX_LLM_MAX_RETRIES` while the resolver reads a
    # differently spelled variable is a lever that silently does nothing -- the same class of drift the
    # judge pin and the pace forward guard against.
    assert "CORTEX_LLM_MAX_RETRIES" in transport_source()


def test_the_input_surface_stays_below_the_ceiling() -> None:
    # Why the count travels as a variable rather than an input.
    inputs = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))[True]["workflow_dispatch"]["inputs"]
    assert len(inputs) < 25


# ── The backoff ceiling: fourth lever, same two-end discipline ─────────────────
#
# Run `46276146752` raised CORTEX_LLM_MAX_RETRIES to 16 and still died at attempt
# 11, because a 1000 ms base that doubles spends a 20-minute budget by retry 10.
# The ceiling makes the count reachable, but only if the workflow forwards the
# same name the resolver reads -- otherwise it is a lever nobody can pull.


def test_the_job_environment_forwards_the_backoff_ceiling() -> None:
    assert "CORTEX_LLM_MAX_BACKOFF_MS" in job_environment()


def test_the_backoff_ceiling_comes_from_a_repository_variable() -> None:
    value = str(job_environment()["CORTEX_LLM_MAX_BACKOFF_MS"]).strip()
    assert value == "${{ vars.CORTEX_LLM_MAX_BACKOFF_MS }}"
    assert "secrets." not in value
    assert "inputs." not in value


def test_the_reader_resolver_reads_the_same_backoff_variable_name() -> None:
    assert "CORTEX_LLM_MAX_BACKOFF_MS" in transport_source()


def test_input_surface_still_below_ceiling_after_backoff_lever() -> None:
    # The ceiling is a `var`, not an input, so the input count must be unchanged.
    inputs = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))[True]["workflow_dispatch"]["inputs"]
    assert len(inputs) < 25
