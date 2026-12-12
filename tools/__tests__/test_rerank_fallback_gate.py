"""Bar 1 (`fallbacks = 0`) had no enforcer, and the run that broke it passed every gate but one.

The bar is registered in the workflow's own input description: "fallbacks must be zero ... `fallbacks > 0`
is registered as an ASSEMBLY FAILURE, not as evidence that reranking does not help". The report prints the
counter and the sentence beside it -- and nothing read it. Dispatch `48925857293` degraded on **1,000 of
its 2,000** scoring calls, and the job that should have refused it failed on a *different* gate
(repeat identity: 378 questions sent two different prompts, because half the passes ran without the
stage). A criterion that no checker evaluates is the defect `C2` produced a round earlier: a document
claiming a bar the build does not read.

Five states, and the tool distinguishes all five rather than folding them into a pass:

  - the stage is **not configured** -- bar 1 does not apply, and saying "0 fallbacks" would be a claim
    about a stage that never existed;
  - the product owns the index -- the counters are on `selfIndex`, not on the harness census, which is
    `48774999372`'s finding;
  - the harness owns the index -- the counters are on `rerank.census`;
  - the stage ran and did not degrade -- the pass;
  - the stage ran and degraded -- the refusal, with the counts and the bar's own sentence;
  - and the stage is configured with **no counter at all**, which is a refusal too: a missing counter is
    not a zero, the same rule `readout-arm-run.py` applies to a missing ledger.
"""

from __future__ import annotations

import json
import pathlib
import subprocess

import pytest

TOOL = pathlib.Path(__file__).resolve().parents[1] / "rerank-fallback-gate.mjs"


def _artifact(tmp_path: pathlib.Path, body: dict) -> pathlib.Path:
    path = tmp_path / "report.json"
    path.write_text(json.dumps(body))
    return path


def _cli(path: pathlib.Path) -> subprocess.CompletedProcess:
    return subprocess.run(["node", str(TOOL), str(path)], capture_output=True, text=True)


def _product(calls: int, degraded: int, *, provider: str = "openai-compatible") -> dict:
    return {
        "memoryArmConfig": {
            "relevanceSignal": "self-index",
            "rerank": {"provider": provider, "model": "rerank"},
            "selfIndex": {
                "rerankCalls": calls,
                "rerankPairs": calls * 128,
                "rerankDegraded": degraded,
                "rerankChanged": calls,
                "rerankClipped": 0,
                "rerankChars": calls * 40000,
            },
        }
    }


class TestTheStates:
    def test_a_stage_that_is_not_configured_does_not_claim_zero_fallbacks(self, tmp_path):
        report = _artifact(
            tmp_path,
            {"memoryArmConfig": {"relevanceSignal": "self-index", "rerank": {"provider": "none"}}},
        )
        result = _cli(report)
        assert result.returncode == 0
        assert "not configured" in result.stdout
        assert "0 fallback" not in result.stdout.replace("0 fallbacks of 0", ""), (
            "a run with no stage printed a fallback count, which reads as a measurement of a stage "
            "that never ran"
        )

    def test_the_product_counters_are_read_when_the_product_owns_the_index(self, tmp_path):
        # `48774999372`: the harness census is absent by construction on a `self-index` arm, and a tool
        # that only read it would say the stage was unmeasured while five counters sat in the same file.
        report = _artifact(tmp_path, _product(2000, 0))
        result = _cli(report)
        assert result.returncode == 0, result.stdout + result.stderr
        assert "2,000" in result.stdout
        assert "product" in result.stdout

    def test_the_harness_census_is_read_when_the_harness_owns_the_index(self, tmp_path):
        report = _artifact(
            tmp_path,
            {
                "memoryArmConfig": {
                    "relevanceSignal": "retrieval-anchored",
                    "rerank": {
                        "provider": "openai-compatible",
                        "census": {"calls": 1000, "pairs": 128000, "fallbacks": 0, "changed": 1000},
                    },
                }
            },
        )
        result = _cli(report)
        assert result.returncode == 0, result.stdout + result.stderr
        assert "1,000" in result.stdout
        assert "harness" in result.stdout

    def test_a_degraded_stage_is_refused_with_the_bar_sentence(self, tmp_path):
        report = _artifact(tmp_path, _product(2000, 1000))
        result = _cli(report)
        assert result.returncode == 1, result.stdout
        assert "1,000 fallback(s) of 2,000" in result.stdout
        assert "assembly failure" in result.stdout.lower(), (
            "the refusal does not use the bar's own words, so a reader cannot connect it to section "
            "13.115 without opening the workflow"
        )

    def test_a_configured_stage_with_no_counter_is_refused_rather_than_read_as_zero(self, tmp_path):
        report = _artifact(
            tmp_path,
            {"memoryArmConfig": {"rerank": {"provider": "openai-compatible", "model": "rerank"}}},
        )
        result = _cli(report)
        assert result.returncode == 2, result.stdout
        assert "no counter" in result.stdout.lower() or "no census" in result.stdout.lower()

    def test_a_missing_file_is_an_error_not_a_pass(self, tmp_path):
        result = _cli(tmp_path / "absent.json")
        assert result.returncode == 2


class TestTheArithmetic:
    def test_the_counters_are_the_sum_of_both_sources_when_both_exist(self, tmp_path):
        # A run can configure the stage on the harness index *and* leave a product census behind from a
        # previous shape of the arm. Reading one and ignoring the other would understate the calls.
        body = _product(2000, 500)
        body["memoryArmConfig"]["rerank"]["census"] = {
            "calls": 100,
            "pairs": 12800,
            "fallbacks": 0,
            "changed": 100,
        }
        report = _artifact(tmp_path, body)
        result = _cli(report)
        assert result.returncode == 1
        assert "product+harness" in result.stdout, (
            "the product's counters were dropped because a harness census existed: the arm's calls are "
            "the sum, and quoting only one of them makes a degraded run look healthy"
        )
        assert "of 2,100" in result.stdout, "the two homes were not summed"


class TestTheWiring:
    def test_the_workflow_runs_the_gate_on_the_artifact(self):
        workflow = (pathlib.Path(__file__).resolve().parents[2] / ".github" / "workflows" / "benchmark-cortex-memory.yml").read_text()
        assert "tools/rerank-fallback-gate.mjs" in workflow, (
            "bar 1 is registered and no step evaluates it, which is how a 1,000-of-2,000 degradation "
            "reached a green artifact"
        )

    def test_each_workflow_that_dispatches_the_stage_runs_it(self):
        # The stage exists in three arms (the A/B, semantic carry and the restore counterfactual). A gate
        # in one of them is a gate on a third of the ways the stage is run.
        root = pathlib.Path(__file__).resolve().parents[2] / ".github" / "workflows"
        for name in ("benchmark-cortex-memory.yml", "semantic-carry.yml", "restore-counterfactual.yml"):
            text = (root / name).read_text()
            if "cortex_memory_rerank" not in text:
                continue
            assert "rerank-fallback-gate.mjs" in text, f"{name} dispatches the stage and does not gate it"
