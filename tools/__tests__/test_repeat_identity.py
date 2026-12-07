#!/usr/bin/env python3
"""One arm's own passes must send one prompt, and that is read off the artifact before any pair is formed.

## The number this file is written against

`47795560434` (`R1c`) reported `promptVariants == 2` on **14 of 121** `MR` questions: four passes, two distinct
prompts. Its same-commit control `47815613441` reported 7 of 121, the shipped 500-question arm
`45760081761` 14 of 500 across **two** passes, and `S16` 15 of 500 across four.

Every one of those numbers was read by hand, after the dispatch had already been registered as a comparison, and
two of them voided the pair (`R1c.3`: 116/121 prompts identical where the registration demanded 121/121). A
measurement that exists only as a manual reading is not an instrument, which is what this file adds.

## What is asserted, and why each is not the same as the others

1. **The self-test runs.** The module's four functions are exercised with fixtures the module itself carries, so a
   change to the counting rule fails here even if the CLI is untouched.
2. **`--require-one` is the gate and its absence is not.** A moved prompt fails only when asked, because an
   archived run is still readable -- and the reading is printed either way, so a gate that is off cannot hide it.
3. **`null` is opaque rather than moved.** `promptVariants: null` is a question whose prompt was not always
   exposed; counting it as a defect would make the capture gap indistinguishable from the arm's state.
4. **An artifact that predates the field is void under the gate, not a pass.** Exit 3, and the sentence says
   `not recorded`, because "no variants" and "no field" are different claims.
5. **A positional vector that disagrees with the roster falls back to the per-question field.** The vector is
   positional; attributing its last entry to the wrong question would name the wrong id.
6. **`--capability` narrows the population.** The armed dispatch is capability-scoped, and a scope that did not
   narrow would report `MR`'s defect on an `IE` reading.
"""

from __future__ import annotations

import json
import pathlib
import subprocess

REPO = pathlib.Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "repeat-identity.mjs"


def _run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["node", str(TOOL), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=False,
    )


def _artifact(path: pathlib.Path, questions: list[dict], vector: list | None = None) -> pathlib.Path:
    body: dict = {"questions": questions}
    if vector is not None:
        body["ablation"] = {"featurePromptVariants": vector}
    path.write_text(json.dumps(body), encoding="utf-8")
    return path


def test_the_self_test_runs() -> None:
    result = _run("--self-test")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "checks passed" in result.stdout


def test_a_clean_artifact_passes_the_gate_and_prints_the_ratio(tmp_path: pathlib.Path) -> None:
    path = _artifact(
        tmp_path / "clean.json",
        [
            {"questionId": "a", "capability": "MR", "promptVariants": 1},
            {"questionId": "b", "capability": "MR", "promptVariants": 1},
        ],
        [1, 1],
    )
    result = _run(str(path), "--require-one")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "2/2" in result.stdout


def test_a_moved_prompt_fails_the_gate_and_is_named(tmp_path: pathlib.Path) -> None:
    # The shape `R1c` reported: fourteen questions at 2, the rest at 1.
    questions = [{"questionId": f"q{i}", "capability": "MR", "promptVariants": 1} for i in range(120)]
    questions.append({"questionId": "36b9f61e", "capability": "MR", "promptVariants": 2})
    path = _artifact(tmp_path / "moved.json", questions, [1] * 120 + [2])

    gated = _run(str(path), "--require-one")
    assert gated.returncode == 1, gated.stdout + gated.stderr
    assert "36b9f61e(2)" in gated.stdout
    assert "120/121" in gated.stdout

    # Without the gate the same file is a reading, and it says the same thing.
    open_read = _run(str(path))
    assert open_read.returncode == 0, open_read.stdout + open_read.stderr
    assert "36b9f61e(2)" in open_read.stdout


def test_null_is_opaque_rather_than_moved(tmp_path: pathlib.Path) -> None:
    path = _artifact(
        tmp_path / "opaque.json",
        [
            {"questionId": "a", "capability": "MR", "promptVariants": 1},
            {"questionId": "b", "capability": "MR", "promptVariants": None},
        ],
    )
    result = _run(str(path), "--require-one")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "opaque: 1" in result.stdout
    assert "moved" not in result.stdout


def test_an_artifact_without_the_field_is_void_under_the_gate(tmp_path: pathlib.Path) -> None:
    path = _artifact(tmp_path / "ancient.json", [{"questionId": "a", "capability": "MR"}])
    gated = _run(str(path), "--require-one")
    assert gated.returncode == 3, gated.stdout + gated.stderr
    assert "not recorded" in gated.stdout

    open_read = _run(str(path))
    assert open_read.returncode == 0
    assert "not recorded" in open_read.stdout


def test_a_vector_that_disagrees_with_the_roster_falls_back_to_the_questions(tmp_path: pathlib.Path) -> None:
    # A positional vector of the wrong length would read the last question's count onto the wrong id.
    path = _artifact(
        tmp_path / "ragged.json",
        [
            {"questionId": "a", "capability": "MR", "promptVariants": 1},
            {"questionId": "b", "capability": "MR", "promptVariants": 2},
        ],
        [1],
    )
    result = _run(str(path), "--json")
    body = json.loads(result.stdout)
    assert body["measured"] is True
    assert [entry["questionId"] for entry in body["moved"]] == ["b"]


def test_a_capability_scope_narrows_the_population(tmp_path: pathlib.Path) -> None:
    path = _artifact(
        tmp_path / "scoped.json",
        [
            {"questionId": "a", "capability": "MR", "promptVariants": 2},
            {"questionId": "b", "capability": "IE", "promptVariants": 1},
        ],
    )
    result = _run(str(path), "--capability", "IE", "--require-one", "--json")
    body = json.loads(result.stdout)
    assert result.returncode == 0, result.stdout + result.stderr
    assert body["total"] == 1
    assert body["moved"] == []
