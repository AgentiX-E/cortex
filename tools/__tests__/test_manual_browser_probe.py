"""Tests for packages/cortex-memory/test/browser/manual-probe.mjs -- the manual example as a gate.

The probe itself needs a Chromium, so `pnpm check` cannot re-run the whole suite. What this file
protects without a browser is the part that would otherwise rot silently:

  * the probe's own rules can fail (`--self-test`: missing heading, missing fence, lost placeholders,
    and every comparison mutation);
  * the committed reading describes the manual the tree currently ships -- its `manual.sha256` is
    recomputed from `docs/USER-MANUAL.md` through the probe's own fence parser, so editing the
    example without re-running the probe is a red test rather than a stale digest;
  * the committed reading claims the distribution leg (six green checks, `installedOnly`, both
    tiers OPFS, digest equality, restart survival) instead of a file that merely parses;
  * the `--check` comparator rejects a reading whose pinned prompt digest moved.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PROBE = REPO / 'packages' / 'cortex-memory' / 'test' / 'browser' / 'manual-probe.mjs'
READING = REPO / 'packages' / 'cortex-memory' / 'test' / 'browser' / 'manual-run.json'
MANUAL = REPO / 'docs' / 'USER-MANUAL.md'


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ['node', str(PROBE), *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_self_test_passes_and_exercises_failures() -> None:
    result = run('--self-test')
    assert result.returncode == 0, result.stderr
    assert 'ok self-test' in result.stdout


def test_committed_reading_claims_all_six_green_checks_and_distribution() -> None:
    reading = json.loads(READING.read_text())
    assert reading['engine'] == 'chromium'
    assert reading['summary']['checks'] == 6
    assert reading['summary']['failed'] == 0
    assert reading['summary']['digestMatches'] is True
    assert reading['summary']['survivesRestart'] is True
    assert reading['built']['installedOnly'] is True
    assert reading['built']['mainInputs'] > 1
    assert reading['baseline']['promptDigest'] == reading['phases']['write']['facts']['promptDigest']
    assert reading['baseline']['promptDigest'] == reading['phases']['read']['facts']['promptDigest']
    assert [check['ok'] for check in reading['checks']] == [True] * 6
    assert reading['phases']['write']['facts']['transcriptTier'] == 'opfs'
    assert reading['phases']['write']['facts']['publishedTier'] == 'opfs'
    assert reading['phases']['read']['facts']['transcriptTier'] == 'opfs'


def test_committed_reading_names_the_current_manual_example() -> None:
    reading = json.loads(READING.read_text())
    script = (
        "import { manualExample } from './packages/cortex-memory/test/browser/manual-probe.mjs';"
        "import { readFileSync } from 'node:fs';"
        "import { createHash } from 'node:crypto';"
        "const example = manualExample(readFileSync('docs/USER-MANUAL.md', 'utf8'));"
        "process.stdout.write(JSON.stringify({"
        "heading: example.heading, fenceLine: example.fenceLine, lines: example.lines,"
        "sha256: createHash('sha256').update(example.code).digest('hex')}));"
    )
    result = subprocess.run(
        ['node', '--input-type=module', '-e', script],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    current = json.loads(result.stdout)
    assert reading['manual']['heading'] == current['heading']
    assert reading['manual']['fenceLine'] == current['fenceLine']
    assert reading['manual']['lines'] == current['lines']
    assert reading['manual']['sha256'] == current['sha256'], (
        'docs/USER-MANUAL.md section 6.8 changed without re-running manual-probe.mjs'
    )
    assert reading['manual']['path'] == 'docs/USER-MANUAL.md'
    assert MANUAL.exists()


def test_check_accepts_the_committed_reading_against_itself() -> None:
    result = run('--check', '--committed', str(READING), '--fresh', str(READING))
    assert result.returncode == 0, result.stdout + result.stderr
    assert '6 checks identical in order and verdict' in result.stdout


def test_check_refuses_a_reading_whose_prompt_digest_moved(tmp_path: Path) -> None:
    mutated = tmp_path / 'moved-digest.json'
    data = json.loads(READING.read_text())
    data['baseline']['promptDigest'] += 1
    mutated.write_text(json.dumps(data))
    result = run('--check', '--committed', str(READING), '--fresh', str(mutated))
    assert result.returncode == 1, result.stdout
    assert 'baseline.promptDigest' in result.stderr


def test_check_refuses_a_reading_with_a_failed_check(tmp_path: Path) -> None:
    mutated = tmp_path / 'failed-check.json'
    data = json.loads(READING.read_text())
    data['checks'][3]['ok'] = False
    data['summary']['failed'] = 1
    mutated.write_text(json.dumps(data))
    result = run('--check', '--committed', str(READING), '--fresh', str(mutated))
    assert result.returncode == 1, result.stdout
    assert 'was true, fresh false' in result.stderr


def test_check_refuses_missing_files(tmp_path: Path) -> None:
    missing = tmp_path / 'absent.json'
    result = run('--check', '--committed', str(missing), '--fresh', str(READING))
    assert result.returncode == 1
    assert 'no committed reading' in result.stderr
    result = run('--check', '--committed', str(READING), '--fresh', str(missing))
    assert result.returncode == 1
    assert 'no fresh reading' in result.stderr
