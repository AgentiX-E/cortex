#!/usr/bin/env python3
"""Argument handling of the OAEI Conference CLI, exercised without a model or a build.

The dispatch workflow passes kebab-case flags (`--budget-cny`, `--reasoning-effort`,
`--verify-batch`) and the tool stores them under camel-case keys. A regression once left those
flags unparsed — the default values were used instead of the caller's — so every check that can
be answered before any module is loaded is pinned here.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "tools" / "oaei-conference.mjs"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(CLI), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=False,
    )


def test_help_lists_the_verification_flags() -> None:
    result = run_cli("--help")
    assert result.returncode == 0
    assert "--verify" in result.stderr
    assert "--verify-batch" in result.stderr
    assert "--verify-profile" in result.stderr


def test_verify_profile_must_be_strict_or_concept() -> None:
    for value in ("loose", "STRICT", "any"):
        result = run_cli("--input", "unused.json", "--verify-profile", value)
        assert result.returncode == 1, value
        assert "--verify-profile must be one of strict, concept, concept-correspondence" in result.stderr, value

    missing = run_cli("--input", "unused.json", "--verify-profile")
    assert missing.returncode == 1
    assert "--verify-profile needs a value" in missing.stderr


def test_verify_requires_the_oracle_arm() -> None:
    result = run_cli("--input", "unused.json", "--oracle", "none", "--verify")
    assert result.returncode == 1
    assert "--verify requires --oracle deepseek" in result.stderr


def test_verify_batch_must_be_a_positive_integer() -> None:
    for value in ("0", "-3", "2.5", "many"):
        result = run_cli("--input", "unused.json", "--oracle", "none", "--verify-batch", value)
        assert result.returncode == 1, value
        assert "--verify-batch must be a positive integer" in result.stderr, value


def test_kebab_case_flags_reach_their_validators() -> None:
    budget = run_cli("--input", "unused.json", "--budget-cny", "abc")
    assert budget.returncode == 1
    assert "--budget-cny must be a positive number of CNY" in budget.stderr

    zero = run_cli("--input", "unused.json", "--budget-cny", "0")
    assert zero.returncode == 1
    assert "--budget-cny must be a positive number of CNY" in zero.stderr

    effort = run_cli("--input", "unused.json", "--reasoning-effort", "impossible")
    assert effort.returncode == 1
    assert "--reasoning-effort must be one of default, low, high, max" in effort.stderr

    thinking = run_cli("--input", "unused.json", "--thinking", "sometimes")
    assert thinking.returncode == 1
    assert "--thinking must be one of default, enabled, disabled" in thinking.stderr


def test_unknown_arguments_and_missing_values_are_refused() -> None:
    unknown = run_cli("--input", "unused.json", "--mystery", "1")
    assert unknown.returncode == 1
    assert "unknown argument --mystery" in unknown.stderr

    missing = run_cli("--input")
    assert missing.returncode == 1
    assert "--input needs a value" in missing.stderr
