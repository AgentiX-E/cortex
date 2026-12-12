"""Tests for `tools/bill-from-log.py` — the bill of an arm whose artifact cannot be downloaded.

## What this file protects

`C3` is a ratio of two bills. The control arm's artifact moved at **9 KB/s** on 2026-12-12 (63 MB, 1.9
hours), and the same six integers were already in the run's step summary: `report.ts` prints them from
`llmUsage`. Transporting them is legitimate only if the transport is checkable, and the printer states two
things about itself that make it so -- the attribution line, and a per-side table whose prompt tokens sum
to the total. A parser that trusted the table alone would happily quote a side of a bill that does not add
up, which is `§13.189` one level down.

The fixture is the real block from run `48934124252`, leading whitespace and timestamps included, because a
regex written against a cleaned-up copy of the log is a regex that fails on the log.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'bill-from-log.py'

BLOCK = """cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.7998151Z | Field | Value |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.7998151Z | --- | --- |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.7998200Z | calls that returned a response | 5639 |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.7998725Z | prompt tokens | 17,799,415 |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.7999210Z | completion tokens | 2,177,354 |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.7999826Z | prompt tokens served from the prefix cache | 16,676,453 |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.8000000Z | Side | calls | prompt tokens | completion tokens | cached prompt |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.8001000Z | baseline (`reference-pipeline`) | 2759 | 2,939,855 | 88,096 | 2,420,004 |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.8002000Z | feature (`cortex-memory`) | 2032 | 14,667,201 | 2,088,410 | 14,238,292 |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.8003000Z | neither arm (judge, phrasing, setup) | 848 | 192,359 | 848 | 18,157 |
cortex-memory A/B\tUNKNOWN STEP\t2026-12-12T06:07:43.8010441Z - Attribution closes: **yes** (17,607,056 + 192,359 prompt tokens)
"""


def run(tmp_path: Path, log: str, *args: str) -> subprocess.CompletedProcess:
    path = tmp_path / 'run.log'
    path.write_text(log, encoding='utf-8')
    return subprocess.run(
        [sys.executable, str(TOOL), str(path), *args],
        capture_output=True,
        text=True,
        cwd=str(tmp_path),
        timeout=120,
    )


def test_the_feature_side_reads_as_the_arm_bill(tmp_path: Path) -> None:
    result = run(tmp_path, BLOCK, '--run', '48934124252', '--label', 'reference', '--side', 'feature')
    assert result.returncode == 0, result.stderr
    bill = json.loads(result.stdout)
    assert bill['promptTokens'] == 14_667_201
    assert bill['cacheHitPromptTokens'] == 14_238_292
    assert bill['completionTokens'] == 2_088_410
    assert bill['calls'] == 2032
    assert bill['arm'] == 'reference'
    assert bill['run'] == '48934124252'
    # The row it read is recorded, so a reader can find the line rather than trust the parse.
    assert bill['source']['row'] == '| feature (`cortex-memory`) | 2032 | 14,667,201 | 2,088,410 | 14,238,292 |'
    assert bill['source']['attributionCloses'] is True


def test_the_baseline_side_reads_as_its_own_bill(tmp_path: Path) -> None:
    result = run(tmp_path, BLOCK, '--run', '48934124252', '--label', 'baseline', '--side', 'baseline')
    assert result.returncode == 0, result.stderr
    bill = json.loads(result.stdout)
    assert bill['promptTokens'] == 2_939_855
    assert bill['cacheHitPromptTokens'] == 2_420_004


def test_a_log_with_no_provider_block_is_refused(tmp_path: Path) -> None:
    result = run(tmp_path, 'nothing to see here\n', '--run', '1', '--label', 'x', '--side', 'feature')
    assert result.returncode == 2
    assert 'states no attribution line' in result.stderr


def test_an_attribution_that_does_not_close_is_refused(tmp_path: Path) -> None:
    broken = BLOCK.replace('Attribution closes: **yes**', 'Attribution closes: **no**')
    result = run(tmp_path, broken, '--run', '1', '--label', 'x', '--side', 'feature')
    assert result.returncode == 2
    assert 'does NOT close' in result.stderr


def test_a_side_the_table_does_not_name_is_refused(tmp_path: Path) -> None:
    result = run(tmp_path, BLOCK, '--run', '1', '--label', 'x', '--side', 'judge')
    assert result.returncode == 2
    assert "names ['baseline', 'feature', 'neither arm']" in result.stderr


def test_a_table_that_does_not_sum_to_its_total_is_refused(tmp_path: Path) -> None:
    """The printer's own cross-check, applied to the parser's reading: 14,667,201 against 17,799,415."""
    broken = BLOCK.replace('| 192,359 | 848 |', '| 192,3599 | 848 |')
    result = run(tmp_path, broken, '--run', '1', '--label', 'x', '--side', 'feature')
    assert result.returncode == 2
    assert 'the sides sum to' in result.stderr


def test_more_cached_than_prompt_tokens_is_refused(tmp_path: Path) -> None:
    broken = BLOCK.replace('| 2,088,410 | 14,238,292 |', '| 2,088,410 | 15,238,292 |')
    result = run(tmp_path, broken, '--run', '1', '--label', 'x', '--side', 'feature')
    assert result.returncode == 2
    assert 'more cached than prompt tokens' in result.stderr


def test_a_total_is_not_a_side(tmp_path: Path) -> None:
    result = run(tmp_path, BLOCK, '--run', '1', '--label', 'x', '--side', 'all')
    assert result.returncode == 2
    assert 'a total is not a side' in result.stderr


def test_the_run_id_has_to_be_a_number(tmp_path: Path) -> None:
    result = run(tmp_path, BLOCK, '--run', 'master', '--label', 'x', '--side', 'feature')
    assert result.returncode == 2
    assert 'not a workflow run id' in result.stderr
