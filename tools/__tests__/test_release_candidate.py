"""Tests for tools/release-candidate.mjs — the frozen release candidate and its check.

## What this file protects

`pnpm check` ends with `release:signal` saying publishable, which is a statement about the
acceptance matrix and says nothing about the artifact. `tools/release-candidate.mjs` turns that
yes into a manifest: eight package names, eight versions, and per tarball a canonical content
digest, file count and unpacked byte size, frozen against a date. `--check` re-packs the tree and refuses if any byte moved.

The tests cover the pure comparison through `--self-test` and the committed evidence through the
same fields the check compares, so a manifest edited by hand, a package that lost its version pin
or a candidate frozen while not publishable all fail on the next push.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'release-candidate.mjs'
DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if (root / 'evidence').is_dir()), None)
EVIDENCE = None if DOCS is None else DOCS / 'evidence' / 'release-candidate-0.1.0.json'

PACKAGES = (
    '@agentix-e/cortex-core',
    '@agentix-e/cortex-otel',
    '@agentix-e/cortex-storage',
    '@agentix-e/cortex-ai',
    '@agentix-e/cortex-eval',
    '@agentix-e/cortex-memory',
    '@agentix-e/cortex-io',
    '@agentix-e/cortex-playground',
)


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ['node', str(TOOL), *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
    )


def test_self_test_passes() -> None:
    result = run('--self-test')
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'release-candidate self-test: 12/12' in result.stdout


def test_committed_candidate_carries_every_package_and_a_green_signal() -> None:
    assert EVIDENCE is not None, 'the cortex-docs checkout is not present beside this repository'
    assert EVIDENCE.is_file(), f'missing commit-frozen candidate: {EVIDENCE}'
    data = json.loads(EVIDENCE.read_text())

    assert data['schema'] == 'cortex-release-candidate/1'
    assert data['candidate'] == '0.1.0'
    assert re.fullmatch(r'\d{4}-\d{2}-\d{2}', data['generated'])
    assert data['packageManager'] == 'pnpm@9.15.0'

    artifacts = data['artifacts']
    assert [artifact['name'] for artifact in artifacts] == list(PACKAGES)
    for artifact in artifacts:
        assert artifact['version'] == data['candidate']
        assert isinstance(artifact['files'], int) and artifact['files'] > 0
        assert isinstance(artifact['unpackedBytes'], int) and artifact['unpackedBytes'] > 0
        assert re.fullmatch(r'[0-9a-f]{64}', artifact['digest'])

    signal = data['signal']
    assert signal['publishable'] is True
    assert signal['blockers'] == []
    assert signal['clauses']['gatesPass']['ok'] is True
    assert signal['clauses']['gatesPass']['failing'] == []
    assert signal['clauses']['productRead']['ok'] is True
    assert signal['clauses']['aimAction']['ok'] is True


def test_check_accepts_the_tree_the_candidate_was_frozen_from() -> None:
    assert EVIDENCE is not None and EVIDENCE.is_file()
    result = run('--check', str(EVIDENCE))
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'matches' in result.stdout
    assert '8 package(s)' in result.stdout


def test_check_names_a_package_whose_digest_moved(tmp_path: Path) -> None:
    assert EVIDENCE is not None and EVIDENCE.is_file()
    data = json.loads(EVIDENCE.read_text())
    data['artifacts'][0]['digest'] = '0' * 64
    drifted = tmp_path / 'drifted.json'
    drifted.write_text(json.dumps(data))

    result = run('--check', str(drifted))
    assert result.returncode == 1, result.stdout + result.stderr
    assert 'DRIFT' in result.stdout
    assert '@agentix-e/cortex-core' in result.stdout
    assert 'digest' in result.stdout
