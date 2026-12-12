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
7. **A remote order stage is the one thing that can move a prompt without contradicting itself.**
   `48917346674` (the reranking arm's confirmation run) moved **1 of 500** prompts where its own first extraction
   moved none. The arm's order is decided by Zhipu's `/rerank`, a hosted cross-encoder whose logits are not
   bit-reproducible across calls -- so the treated prompt is a random variable at the 0.2% level, and a gate
   that reads any movement as a defect reports a property of the stage as a defect of the arm.
   The repair is **arithmetic rather than a widened bar**: movement is tolerated only when it cannot overturn
   the smallest bar the pair is judged by (`--moved-cap`, in questions, passed by the workflow that knows the
   bar), and only for an arm whose artifact records an off-process order stage. A deterministic arm fails on
   any movement at all, because it promised there would be none.
8. **A local stage is not a remote one, and an absent host is not a remote one.** `local` reranking runs the
   cross-encoder in this process on fixed weights; a missing `host` is an artifact that did not record where the
   stage ran. Both fail closed, because an exemption nobody can read off the artifact is a hole.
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


# A hosted cross-encoder's artifact, as `48917346674` wrote one: the stage's identity in `memoryArmConfig`.
def _remote(questions: list[dict]) -> dict:
    return {
        "memoryArmConfig": {
            "rerank": {
                "provider": "openai-compatible",
                "model": "rerank",
                "host": "open.bigmodel.cn",
                "bounds": {"maxDocuments": 128, "maxDocumentChars": 768},
            }
        },
        "questions": questions,
    }


def _write(path: pathlib.Path, body: dict) -> pathlib.Path:
    path.write_text(json.dumps(body), encoding="utf-8")
    return path


def _population(moved: int, capability: str = "TR", size: int = 500) -> list[dict]:
    questions = [
        {"questionId": f"q{i}", "capability": capability, "promptVariants": 1} for i in range(size)
    ]
    for index in range(moved):
        questions[index] = {
            "questionId": f"moved{index}",
            "capability": capability,
            "promptVariants": 2,
        }
    return questions


def test_one_moved_prompt_under_a_remote_stage_is_a_property_of_the_stage(tmp_path: pathlib.Path) -> None:
    path = _write(tmp_path / "remote.json", _remote(_population(1)))
    result = _run(str(path), "--require-one", "--moved-cap", "2")
    assert result.returncode == 0, result.stdout + result.stderr
    # The reading is unchanged: one moved prompt is still one moved prompt, named.
    assert "499/500" in result.stdout
    assert "moved0(2)" in result.stdout
    # And the log says why the gate let it through, with the number that justifies it.
    assert "open.bigmodel.cn" in result.stdout
    assert "0.20 pp" in result.stdout
    assert "::warning::" in result.stdout


def test_movement_that_reaches_the_bar_still_fails_with_a_remote_stage(tmp_path: pathlib.Path) -> None:
    # Two questions in one capability can overturn a two-question bar, so the exemption stops there.
    path = _write(tmp_path / "remote-two.json", _remote(_population(2)))
    result = _run(str(path), "--require-one", "--moved-cap", "2")
    assert result.returncode == 1, result.stdout + result.stderr
    assert "::warning::" not in result.stdout


def test_a_deterministic_arm_fails_on_any_movement_regardless_of_the_cap(tmp_path: pathlib.Path) -> None:
    # No rerank block at all is `none`: this arm promised one prompt per question, and it broke the promise.
    path = tmp_path / "plain.json"
    path.write_text(json.dumps({"questions": _population(1)}), encoding="utf-8")
    result = _run(str(path), "--require-one", "--moved-cap", "2")
    assert result.returncode == 1, result.stdout + result.stderr


def test_a_local_stage_does_not_earn_the_exemption(tmp_path: pathlib.Path) -> None:
    # `local` reranks in this process on fixed weights, and `host: null` is what the identity carries for it.
    # An exemption for a stage that runs here would be an exemption for every deterministic pipeline.
    body = _remote(_population(1))
    body["memoryArmConfig"]["rerank"] = {"provider": "local", "model": "ms-marco", "host": None}
    path = _write(tmp_path / "local.json", body)
    result = _run(str(path), "--require-one", "--moved-cap", "2")
    assert result.returncode == 1, result.stdout + result.stderr


def test_a_stage_with_no_host_recorded_fails_closed(tmp_path: pathlib.Path) -> None:
    body = _remote(_population(1))
    body["memoryArmConfig"]["rerank"] = {"provider": "openai-compatible", "model": "rerank"}
    path = _write(tmp_path / "hostless.json", body)
    result = _run(str(path), "--require-one", "--moved-cap", "2")
    assert result.returncode == 1, result.stdout + result.stderr


def test_the_cap_without_the_gate_is_a_reading(tmp_path: pathlib.Path) -> None:
    path = _write(tmp_path / "open.json", _remote(_population(3)))
    result = _run(str(path), "--moved-cap", "2")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "moved2(2)" in result.stdout


def test_movement_is_counted_per_capability_not_in_total(tmp_path: pathlib.Path) -> None:
    # One question in each of two capabilities cannot overturn a two-question bar in either of them, and the
    # total is not the unit the bar is stated in -- the per-capability reading is.
    questions = _population(1, capability="TR", size=250) + [
        {
            "questionId": f"mr{i}",
            "capability": "MR",
            "promptVariants": 2 if i == 0 else 1,
        }
        for i in range(250)
    ]
    path = _write(tmp_path / "spread.json", _remote(questions))
    result = _run(str(path), "--require-one", "--moved-cap", "2", "--json")
    body = json.loads(result.stdout)
    assert result.returncode == 0, result.stdout + result.stderr
    assert body["movedByCapability"] == {"TR": 1, "MR": 1}

