#!/usr/bin/env python3
"""The query-shard path through the `BEIR hybrid arm` workflow is wired end to end.

## Why this is asserted

Runs `50347453054` (`arguana`, `jina-reranker-v2`) and `50347856328` (`arguana`,
`bge-reranker-v2-m3-int8`) were cancelled at the 350-minute job ceiling after the dense document
channel had finished: the cross-encoder over 1,406 long queries is the cost, and cutting documents
cannot move it because the reranker runs after the fusion. The repair is a second shard unit --
queries -- in which every shard scores the whole corpus on its own queries including the reranker
and one merge job re-adds the ledgers.

A workflow is not covered by `pnpm check`. A missing `--query-shard`, a merge step still gated on
documents, or an artifact pattern one dash away from the upload would each parse perfectly and
fail only in a paid dispatch, after the artifact existed as a partial reading. These assertions
name the job, the flag, the gate and the artifact pattern.

## What is checked

1. `shard_unit` is offered as `documents` (default) or `queries`.
2. The single-job path and the document-shard path are unchanged for `shard_unit=documents`, and
   the document shard job is gated off for `queries`.
3. The query shard job runs only above one shard, starts both local servers, calls the bench with
   `--query-shard`/`--query-shards` and the rerank flags, and uploads `beir-query-shard-<i>`.
4. The merge job waits for either shard job, downloads the matching artifact pattern, and calls
   the bench with `--from-query-shards` without a reranker server or rerank environment.
5. Both local servers live in composite actions that every job which needs them uses, so the
   single-job readings and the shard jobs cannot drift into serving different models.
"""

from __future__ import annotations

import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "beir-hybrid.yml"
EMBEDDING_ACTION = ROOT / ".github" / "actions" / "start-local-embedding" / "action.yml"
RERANK_ACTION = ROOT / ".github" / "actions" / "start-local-rerank" / "action.yml"


class TestBeirQueryShardWiring(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.workflow = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        cls.jobs = cls.workflow["jobs"]

    def steps(self, job: str) -> dict[str, dict]:
        return {step["name"]: step for step in self.jobs[job]["steps"]}

    def test_shard_unit_is_an_offered_choice(self) -> None:
        inputs = self.workflow[True]["workflow_dispatch"]["inputs"]
        self.assertIn("shard_unit", inputs)
        unit = inputs["shard_unit"]
        self.assertEqual(unit["default"], "documents")
        self.assertEqual(unit["type"], "choice")
        self.assertEqual(unit["options"], ["documents", "queries"])

    def test_single_job_and_document_shards_are_untouched_for_documents(self) -> None:
        self.assertEqual(
            self.jobs["beir-hybrid"]["if"],
            "${{ (github.event.inputs.shard_count || '1') == '1' }}",
        )
        dense = self.steps("beir-hybrid-shard")["Score the dense shard"]
        self.assertIn("--shard ${{ matrix.shard }}", dense["run"])
        self.assertNotIn("--query-shard", dense["run"])
        self.assertIn("== 'documents'", self.jobs["beir-hybrid-shard"]["if"])
        self.assertIn("shard_count", self.jobs["beir-hybrid-shard"]["if"])

    def test_query_shards_start_both_servers_and_score_their_queries(self) -> None:
        job = self.jobs["beir-hybrid-query-shard"]
        self.assertEqual(job["needs"], "plan")
        self.assertIn("(github.event.inputs.shard_count || '1') != '1'", job["if"])
        self.assertIn("== 'queries'", job["if"])
        self.assertEqual(job["timeout-minutes"], 350)
        self.assertEqual(job["strategy"]["fail-fast"], False)
        steps = self.steps("beir-hybrid-query-shard")
        self.assertEqual(
            steps["Start the local embedding server"]["uses"],
            "./.github/actions/start-local-embedding",
        )
        self.assertEqual(
            steps["Start the local cross-encoder rerank server"]["uses"],
            "./.github/actions/start-local-rerank",
        )
        score = steps["Score the query shard"]
        self.assertTrue(score["run"].strip().startswith("set -euo pipefail"))
        self.assertIn("--query-shard ${{ matrix.shard }}", score["run"])
        self.assertIn('--query-shards "$SHARD_COUNT"', score["run"])
        self.assertIn("--rerank --rerank-pool", score["run"])
        self.assertIn('--only "$dataset"', score["run"])
        self.assertEqual(score["env"]["SHARD_COUNT"], "${{ github.event.inputs.shard_count }}")
        self.assertIn("http://127.0.0.1:8788/v1", score["env"]["RERANK_BASE_URL"])
        upload = steps["Upload the query shard"]
        self.assertEqual(upload["if"], "always()")
        self.assertEqual(upload["with"]["name"], "beir-query-shard-${{ matrix.shard }}")
        self.assertIn("query-shard-${{ matrix.shard }}.json", upload["with"]["path"])

    def test_merge_recombines_either_shard_unit(self) -> None:
        merge = self.jobs["beir-hybrid-merge"]
        self.assertEqual(merge["needs"], ["plan", "beir-hybrid-shard", "beir-hybrid-query-shard"])
        self.assertIn("needs.beir-hybrid-shard.result == 'success'", merge["if"])
        self.assertIn("needs.beir-hybrid-query-shard.result == 'success'", merge["if"])
        steps = self.steps("beir-hybrid-merge")
        self.assertEqual(
            steps["Download the query shards"]["with"]["pattern"], "beir-query-shard-*"
        )
        self.assertIn("== 'queries'", steps["Download the query shards"]["if"])
        self.assertIn("== 'queries'", steps["Merge the query shards"]["if"])
        self.assertIn("== 'documents'", steps["Merge and score the hybrid arm"]["if"])
        query = steps["Merge the query shards"]
        self.assertIn('--from-query-shards "$RUNNER_TEMP/beir/query-shards"', query["run"])
        self.assertIn('--out "$RUNNER_TEMP/beir/hybrid-report.json"', query["run"])
        self.assertNotIn("RERANK_BASE_URL", query["env"])
        self.assertNotIn("ZHIPU_API_KEY", query["env"])
        document = steps["Merge and score the hybrid arm"]
        self.assertIn('--from-shards "$RUNNER_TEMP/beir/shards"', document["run"])
        self.assertNotIn("--query-shard", document["run"])

    def test_server_scripts_live_once_in_composite_actions(self) -> None:
        embedding = yaml.safe_load(EMBEDDING_ACTION.read_text(encoding="utf-8"))
        rerank = yaml.safe_load(RERANK_ACTION.read_text(encoding="utf-8"))
        self.assertEqual(embedding["runs"]["using"], "composite")
        self.assertEqual(rerank["runs"]["using"], "composite")
        embed_steps = embedding["runs"]["steps"]
        self.assertEqual(len(embed_steps), 1)
        self.assertEqual(embed_steps[0]["env"]["EMBEDDING_BACKEND"], "${{ inputs.backend }}")
        self.assertIn("fastembed", embed_steps[0]["run"])
        self.assertIn("BAAI/bge-small-en-v1.5", embed_steps[0]["run"])
        self.assertIn("BAAI/bge-base-en-v1.5", embed_steps[0]["run"])
        self.assertIn("127.0.0.1', 8787", embed_steps[0]["run"])
        self.assertIn("unknown local embedding backend", embed_steps[0]["run"])
        names = [step["name"] for step in rerank["runs"]["steps"]]
        self.assertEqual(
            names, ["Name the local cross-encoder model", "Serve the local cross-encoder model"]
        )
        for step in rerank["runs"]["steps"]:
            self.assertEqual(step["env"]["RERANK_BACKEND"], "${{ inputs.backend }}")
        self.assertIn("RERANK_MODEL=$name", rerank["runs"]["steps"][0]["run"])
        serve = rerank["runs"]["steps"][1]["run"]
        self.assertIn("fastembed", serve)
        self.assertIn("jinaai/jina-reranker-v2-base-multilingual", serve)
        self.assertIn("127.0.0.1', 8788", serve)

    def test_every_job_that_serves_a_local_model_uses_the_actions(self) -> None:
        expected_embedding = {"beir-hybrid", "beir-hybrid-shard", "beir-hybrid-query-shard"}
        expected_rerank = {"beir-hybrid", "beir-hybrid-query-shard", "beir-hybrid-merge"}
        for job, steps in ((name, self.steps(name)) for name in self.jobs):
            embed_uses = [
                step
                for step in steps.values()
                if step.get("uses") == "./.github/actions/start-local-embedding"
            ]
            rerank_uses = [
                step
                for step in steps.values()
                if step.get("uses") == "./.github/actions/start-local-rerank"
            ]
            self.assertEqual(bool(embed_uses), job in expected_embedding, job)
            self.assertEqual(bool(rerank_uses), job in expected_rerank, job)
            # No job keeps an inline copy of either server.
            for step in steps.values():
                run = step.get("run", "")
                self.assertNotIn("embedding_server.py", run, job)
                self.assertNotIn("rerank_server.py", run, job)


class TestBeirDatasetFetchResilience(unittest.TestCase):
    """A dataset fetch outlives a runner whose route to the mirror stalls.

    Run `50412448671` shard 1 and run `50412459086` shard 3 failed in `Fetch the query shard`
    with `curl: (28) Connection timed out after 30002 milliseconds` after three attempts, each
    noticing only a connection timeout, so the retry budget was spent on one stall per attempt
    and the other five shards of the same dispatch scored normally. Retrying every error five
    times at ten-second spacing spends the same wall clock on a stalled route but does not
    give up on the first three stalls.
    """

    WORKFLOWS = ("beir-bm25.yml", "beir-dense.yml", "beir-hybrid.yml")

    def test_every_beir_fetch_retries_every_error(self) -> None:
        for name in self.WORKFLOWS:
            workflow = yaml.safe_load((ROOT / ".github" / "workflows" / name).read_text("utf-8"))
            fetches = [
                step["run"]
                for job in workflow["jobs"].values()
                for step in job.get("steps", [])
                if "public.ukp.informatik.tu-darmstadt.de" in step.get("run", "")
            ]
            self.assertTrue(fetches, name)
            for run in fetches:
                self.assertIn("curl -4 ", run, name)
                self.assertIn("--retry-all-errors", run, name)
                self.assertRegex(run, r"--retry [5-9]|--retry 1\d", name)
                self.assertRegex(run, r"--retry-delay (1\d|[2-9]\d)", name)
                self.assertIn("--connect-timeout 30", run, name)


if __name__ == "__main__":
    unittest.main()
