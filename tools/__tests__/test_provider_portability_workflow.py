#!/usr/bin/env python3
"""The provider-portability workflow is the registered arm, sharded, on a second provider.

## The defect this file is written against

A workflow that runs the arm "by leaving the defaults alone" is a second statement of the
registration, and two statements drift: a product default changed in one commit moves the arm the
workflow runs while `tools/dispatch-cortex-memory-ab.py` keeps naming the old value. The arm's
workflow forwards every input blank for this reason; this file cannot (it is not dispatched through
the script, for the 25-input ceiling reason the workflow's own header gives), so the next best
thing is a test that binds the literals to the registration it copies.

The other invariants are the experiment's premises: the split reaches the runner, the judge is
pinned rather than following the second reader, and the reading is produced by the tool that
refuses mismatched populations, repetitions and prompt digests.
"""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github' / 'workflows' / 'provider-portability.yml'


def load_document() -> dict:
    return yaml.safe_load(WORKFLOW.read_text(encoding='utf-8'))


def registered_inputs() -> dict[str, str]:
    path = ROOT / 'tools' / 'dispatch-cortex-memory-ab.py'
    spec = importlib.util.spec_from_file_location('dispatch_cortex_memory_ab', path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return {str(k): str(v) for k, v in module.INPUTS.items()}


def run_step(document: dict) -> dict:
    steps = document['jobs']['provider-portability']['steps']
    for step in steps:
        if step.get('name') == 'Run cortex-memory A/B, this shard':
            return step
    raise AssertionError('the run step is missing')


class TestProviderPortabilityWorkflow(unittest.TestCase):
    def test_the_input_surface_stays_below_the_ceiling_and_declares_a_matrix(self) -> None:
        document = load_document()
        inputs = document[True]['workflow_dispatch']['inputs']
        self.assertLess(len(inputs), 25)
        self.assertIn('shards', inputs)
        self.assertIn('control_run', inputs)
        strategy = document['jobs']['provider-portability']['strategy']
        self.assertIn('fromJSON(needs.plan.outputs.matrix)', strategy['matrix'])

    def test_the_shard_matrix_runs_at_most_four_shards_concurrently(self) -> None:
        # Run `51223389241` ran all eight shards at once and every one ended on the transport-loss
        # ceiling: at 8 x 12 s pacing the account answered 429 throughput the pass, shard 5's body
        # code 1113, and a lone two-token probe 21 minutes later was still refused with 1113.
        # The concurrent count is the lever that halves the rate on the account without touching
        # shards, inputs or budget, so it is pinned here rather than left to the next editor.
        strategy = load_document()['jobs']['provider-portability']['strategy']
        self.assertEqual(strategy.get('max-parallel'), 4)
        self.assertFalse(strategy.get('fail-fast'))

    def test_the_shard_reaches_the_runner_from_the_matrix(self) -> None:
        env = run_step(load_document())['env']
        self.assertEqual(env['CORTEX_SHARD'], "${{ matrix.shard }}")
        self.assertEqual(env['CORTEX_SHARDS'], "${{ matrix.shards }}")

    def test_the_judge_is_pinned_to_the_reference_provider(self) -> None:
        env = run_step(load_document())['env']
        self.assertEqual(env['CORTEX_JUDGE_MODEL'], 'deepseek-chat')
        self.assertEqual(env['DEEPSEEK_MODEL'], "${{ inputs.model }}")

    def test_every_arm_input_matches_the_registrations_value(self) -> None:
        document = load_document()
        env = run_step(document)['env']
        inputs = document[True]['workflow_dispatch']['inputs']
        registered = registered_inputs()
        for name, expected in registered.items():
            if name == 'model':
                # The treatment is the one departure: the workflow's default model is the second
                # provider, and the reference run is named by `control_run`.
                self.assertNotEqual(inputs['model']['default'], expected)
                continue
            if name == 'thinking':
                self.assertEqual(inputs['thinking']['default'], expected)
                continue
            if name == 'ablation_runs':
                self.assertEqual(inputs['ablation_runs']['default'], expected)
                continue
            if name == 'limit':
                self.assertEqual(inputs['limit']['default'], expected)
                continue
            if name == 'capability':
                self.assertEqual(env['CORTEX_CAPABILITY'], expected)
                continue
            key = name.upper()
            self.assertIn(key, env, f'{key} is missing from the run env')
            self.assertEqual(str(env[key]), expected, f'{key} drifted from the registration')

    def test_each_shard_carries_its_own_share_of_the_ceiling(self) -> None:
        # Run `51354405144` declared 140 CNY and spent 188.07 because the budget only fed a
        # pre-flight projection. The ceiling has to reach each shard's process, and it has to be
        # that shard's share: a cap every shard read as the whole ceiling would be eight ceilings.
        document = load_document()
        env = run_step(document)['env']
        self.assertEqual(env['CORTEX_SPEND_CAP_CNY'], '${{ matrix.cap }}')
        plan_body = '\n'.join(step.get('run', '') for step in document['jobs']['plan']['steps'])
        self.assertIn('tools/provider-portability-shard-caps.py', plan_body)

    def test_the_budget_default_covers_the_measured_bill(self) -> None:
        inputs = load_document()[True]['workflow_dispatch']['inputs']
        self.assertGreater(float(inputs['budget_cny']['default']), 188.07)

    def test_the_reading_is_computed_by_the_tool_that_refuses_a_non_pair(self) -> None:
        document = load_document()
        compare = document['jobs']['compare']
        self.assertEqual(compare['needs'], 'merge')
        body = '\n'.join(step.get('run', '') for step in compare['steps'])
        self.assertIn('tools/provider-portability.py', body)
        merge_body = '\n'.join(step.get('run', '') for step in document['jobs']['merge']['steps'])
        self.assertIn('tools/merge-ablation.mjs', merge_body)
        self.assertIn('--departs "${DEPARTS}"', merge_body)


if __name__ == '__main__':
    unittest.main()
