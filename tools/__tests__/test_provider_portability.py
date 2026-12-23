#!/usr/bin/env python3
"""The P1 provider-portability reading: arithmetic, refusals, and the prompt-identity census."""

from __future__ import annotations

import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOOL = ROOT / 'tools' / 'provider-portability.py'


def load_tool():
    import importlib.util

    spec = importlib.util.spec_from_file_location('provider_portability', TOOL)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def make_report(masks, ids, capabilities, digests, reader='deepseek-chat'):
    questions = [
        {
            'questionId': identifier,
            'capability': capability,
            'promptDigest': digest,
        }
        for identifier, capability, digest in zip(ids, capabilities, digests)
    ]
    return {
        'questionCount': len(questions),
        'runs': len(masks),
        'questions': questions,
        'ablation': {'featureCorrectByRun': masks},
        'memoryArmConfig': {'reader': {'model': reader}},
    }


IDS = ['q1', 'q2', 'q3', 'q4']
CAPS = ['IE', 'IE', 'MR', 'MR']
DIGESTS = ['d1', 'd2', 'd3', 'd4']


class TestProviderPortability(unittest.TestCase):
    def setUp(self) -> None:
        self.tool = load_tool()

    def test_the_loss_is_reference_minus_provider_from_the_masks(self) -> None:
        reference = make_report(['1111', '1110'], IDS, CAPS, DIGESTS, reader='deepseek-chat')
        provider = make_report(['1100', '1000'], IDS, CAPS, DIGESTS, reader='zhipu:glm-4.6')
        result = self.tool.reading(reference, provider, 'run-a', 'run-b')
        self.assertAlmostEqual(result['reference']['accuracy'], 7 / 8)
        self.assertAlmostEqual(result['provider']['accuracy'], 3 / 8)
        self.assertAlmostEqual(result['lossPoints'], 4 / 8)
        self.assertEqual(result['reference']['reader'], 'deepseek-chat')
        self.assertEqual(result['provider']['reader'], 'zhipu:glm-4.6')
        by_cap = {row['capability']: row for row in result['perCapability']}
        self.assertAlmostEqual(by_cap['IE']['reference'], 1.0)
        self.assertAlmostEqual(by_cap['IE']['provider'], 0.75)
        self.assertAlmostEqual(by_cap['MR']['reference'], 0.75)
        self.assertAlmostEqual(by_cap['MR']['provider'], 0.0)

    def test_accuracy_comes_from_the_masks_not_from_feature_metrics(self) -> None:
        reference = make_report(['1111'], IDS, CAPS, DIGESTS)
        reference['feature'] = {'metrics': {'accuracy': 0.25}}
        provider = make_report(['1111'], IDS, CAPS, DIGESTS)
        result = self.tool.reading(reference, provider, 'run-a', 'run-b')
        self.assertAlmostEqual(result['reference']['accuracy'], 1.0)

    def test_two_populations_of_one_size_with_different_ids_are_refused(self) -> None:
        reference = make_report(['1111'], IDS, CAPS, DIGESTS)
        provider = make_report(['1111'], ['q1', 'q2', 'q3', 'q9'], CAPS, DIGESTS)
        with self.assertRaises(SystemExit) as caught:
            self.tool.reading(reference, provider, 'run-a', 'run-b')
        self.assertIn('same question ids', str(caught.exception))

    def test_different_population_sizes_and_repetitions_are_refused(self) -> None:
        reference = make_report(['1111', '1111'], IDS, CAPS, DIGESTS)
        provider = make_report(['1111'], IDS, CAPS, DIGESTS)
        with self.assertRaises(SystemExit) as caught:
            self.tool.reading(reference, provider, 'run-a', 'run-b')
        self.assertIn('different repetition counts', str(caught.exception))
        small = make_report(['111', '111'], IDS[:3], CAPS[:3], DIGESTS[:3])
        with self.assertRaises(SystemExit) as caught:
            self.tool.reading(reference, small, 'run-a', 'run-b')
        self.assertIn('different populations', str(caught.exception))

    def test_prompt_digest_differences_and_absence_are_counted_and_inadmissible(self) -> None:
        reference = make_report(['1111'], IDS, CAPS, DIGESTS)
        provider = make_report(['1111'], IDS, CAPS, ['d1', 'dx', None, 'd4'])
        result = self.tool.reading(reference, provider, 'run-a', 'run-b')
        ident = result['promptIdentity']
        self.assertEqual((ident['identical'], ident['differ'], ident['missing']), (2, 1, 1))
        self.assertEqual(ident['shared'], 4)
        self.assertFalse(ident['admissible'])

    def test_identical_prompts_are_admissible(self) -> None:
        reference = make_report(['1111'], IDS, CAPS, DIGESTS)
        provider = make_report(['1111'], IDS, CAPS, DIGESTS)
        result = self.tool.reading(reference, provider, 'run-a', 'run-b')
        self.assertTrue(result['promptIdentity']['admissible'])

    def test_a_string_mask_or_a_short_mask_is_refused(self) -> None:
        broken = make_report(['1111'], IDS, CAPS, DIGESTS)
        broken['ablation']['featureCorrectByRun'] = '1111'
        with self.assertRaises(SystemExit) as caught:
            self.tool.repetition_mean(broken)
        self.assertIn('is a string', str(caught.exception))
        broken['ablation']['featureCorrectByRun'] = ['111']
        with self.assertRaises(SystemExit) as caught:
            self.tool.repetition_mean(broken)
        self.assertIn('covers 3 questions', str(caught.exception))

    def test_the_cli_writes_json_and_prints_the_table(self) -> None:
        import tempfile

        reference = make_report(['1111', '1110'], IDS, CAPS, DIGESTS)
        provider = make_report(['1110', '1110'], IDS, CAPS, DIGESTS, reader='zhipu:glm-4.6')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path / 'a.json').write_text(json.dumps(reference))
            (path / 'b.json').write_text(json.dumps(provider))
            out = path / 'reading.json'
            done = subprocess.run(
                [
                    sys.executable,
                    str(TOOL),
                    '--reference',
                    str(path / 'a.json'),
                    '--run-reference',
                    'run-a',
                    '--provider',
                    str(path / 'b.json'),
                    '--run-provider',
                    'run-b',
                    '--write',
                    str(out),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('Provider portability', done.stdout)
            self.assertIn('admissible yes', done.stdout)
            written = json.loads(out.read_text())
            self.assertAlmostEqual(written['lossPoints'], 1 / 8)


if __name__ == '__main__':
    unittest.main()
