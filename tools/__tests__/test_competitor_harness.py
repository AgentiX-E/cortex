"""The competition harness on a real-shaped corpus, and the one property that separates the two gold paths.

## Why this file exists

`tools/competitor-harness.mjs` has two datasets. On the synthetic one the gold is *derived* — "the context
turns that state the expected answer" — which is true by construction for a generated corpus and false for a
real one. On the LongMemEval path the gold is *annotated*: `answer_session_ids`, resolved by the loader into
`Question.goldTurns`.

Those two are not interchangeable, and the difference is invisible in a score. It is visible in one field: a
question whose answer text does not appear verbatim in any turn is **unmeasurable** under derivation and
**measurable** under annotation. The fixture in `fixtures/longmemeval-sample.json` contains exactly such a
question (`ie-001`, whose answer is a locker combination discussed nowhere in the sessions), so the first test
below fails the moment the real path starts deriving its gold.

That is the whole argument for running a tool against a fixture rather than only against the corpus: the
corpus cannot tell you which branch you are on.

## Why subprocess and not an import

The tool is a script with top-level `await` and `process.exit`; its contract is what it prints. Testing the
printed table tests the thing a reader reads.
"""

from __future__ import annotations

import json
import os
import pytest
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "competitor-harness.mjs"
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "longmemeval-sample.json"


def run(*args: str) -> dict:
    """Run the harness with `--json` and return the parsed payload."""
    completed = subprocess.run(
        ["node", str(TOOL), "--json", *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    if completed.returncode != 0:
        raise AssertionError(
            f"harness exited {completed.returncode}\nstdout:\n{completed.stdout}\nstderr:\n{completed.stderr}"
        )
    return json.loads(completed.stdout)


def by_provider(scores: list[dict]) -> dict[str, dict]:
    return {score["provider"]: score for score in scores}


def test_real_path_uses_annotated_gold() -> None:
    """A question whose answer appears in no turn is still measurable, which only annotation can do."""
    payload = run("--data", str(FIXTURE), "--questions", "4")
    scores = payload["scores"]
    assert scores, "no provider rows"
    for score in scores:
        assert score["unmeasurable"] == 0, (
            f"{score['provider']} marked {score['unmeasurable']} question(s) unmeasurable; "
            "the real path must read goldTurns from answer_session_ids rather than deriving "
            "the gold from the answer text"
        )
        assert score["measured"] == 4


def test_real_path_names_the_dataset_and_its_provenance() -> None:
    payload = run("--data", str(FIXTURE), "--questions", "4")
    assert payload["config"]["dataset"] == "longmemeval/s/4"
    assert payload["config"]["reader"] == "none (retrieval only)"


def test_every_capability_in_the_file_is_represented() -> None:
    """The sampler rounds across capabilities, so a four-row file cannot sample into one capability."""
    payload = run("--data", str(FIXTURE), "--questions", "4")
    scores = by_provider(payload["scores"])
    cortex = scores["cortex-session"]
    assert set(cortex["byCapability"]) == {"IE", "MR", "TR", "KU"}


def test_subset_is_reproducible_from_the_file_and_the_count_alone() -> None:
    """Two runs must agree, or no later comparison against these numbers means anything."""
    first = run("--data", str(FIXTURE), "--questions", "4")
    second = run("--data", str(FIXTURE), "--questions", "4")
    assert first["scores"] == second["scores"]


def test_the_synthetic_path_is_untouched() -> None:
    """The default invocation still generates its corpus, so the archived synthetic readings stay comparable."""
    payload = run("--people", "2")
    assert payload["config"]["dataset"].startswith("synthetic/")
    # The synthetic generator emits no `goldTurns`, so some questions are legitimately unmeasurable there.
    assert by_provider(payload["scores"])["cortex-session"]["unmeasurable"] > 0


def test_the_adapter_declares_a_model_free_build() -> None:
    payload = run("--data", str(FIXTURE), "--questions", "4")
    scores = by_provider(payload["scores"])
    assert scores["cortex-session"]["build"] == "none"
    assert scores["lexical-reference"]["build"] == "none"


def test_both_granularity_arms_are_on_the_table() -> None:
    """A granularity claim that is not measured beside the shipped rule on one corpus is a preference."""
    payload = run("--data", str(FIXTURE), "--questions", "4")
    names = {score["provider"] for score in payload["scores"]}
    assert "cortex/whole-8t" in names, names
    assert any(name.startswith("cortex/trim-") for name in names), names


def test_a_tiny_token_budget_actually_bounds_the_context() -> None:
    """`--budget-tokens` has to reach the plan: a budget that does not bound anything is a recorded no-op."""
    payload = run("--data", str(FIXTURE), "--questions", "4", "--budget-tokens", "120")
    priced = next(s for s in payload["scores"] if s["provider"].startswith("cortex/trim-"))
    assert priced["meanContextChars"] <= 120 * 4, priced["meanContextChars"]
    # And a tiny budget must still return something: an empty context answers every question from nothing.
    assert priced["empty"] == 0


def test_the_cost_column_is_reported_for_every_provider() -> None:
    """The only axis on which a vendor figure can be set beside ours."""
    payload = run("--data", str(FIXTURE), "--questions", "4")
    for score in payload["scores"]:
        assert isinstance(score["meanContextChars"], (int, float))
        assert score["meanContextChars"] >= 0


def test_an_unknown_reader_mode_is_rejected() -> None:
    """A mode the reader does not implement must fail, not fall back to the control.

    A silent fallback would produce a run whose artifact names `dispatch` and whose prompts were `con` -- the
    recorded-configuration defect this repository has already been audited for twice.
    """
    completed = subprocess.run(
        ["node", str(TOOL), "--read", "--reader", "bogus"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert completed.returncode != 0
    assert "must be 'con', 'dispatch' or 'dispatch2'" in completed.stderr


def test_json_survives_a_pipe_whose_reader_is_slow() -> None:
    """A payload over the pipe buffer must come out whole.

    `process.exit` does not wait for stdout to drain, so the tool truncated its own JSON whenever the payload
    exceeded the kernel pipe buffer and the reader was not already draining it. Measured before the fix: a
    73,480-byte payload arrived as exactly 65,536 bytes — the pipe buffer, not a coincidence — and every
    downstream reader saw a document that stopped mid-string rather than an error.

    Two details make this a test rather than a hope. The payload has to exceed 64 KiB, or the whole thing fits in
    the buffer and the exit is harmless. And the reader has to be **slow**, because a reader that drains
    immediately keeps the buffer empty and the race goes the other way — which is why the bug survived until a
    tool started piping this output, and why the earlier version of this test passed on the broken code.
    """
    command = f"node {TOOL} --json --people 20 | (sleep 0.5; cat)"
    completed = subprocess.run(
        ["sh", "-c", command],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    assert len(completed.stdout) > 65536, (
        f"output was {len(completed.stdout)} bytes; a payload inside the pipe buffer cannot detect the truncation"
    )
    # `json.loads` is the assertion: a truncated document raises here rather than being read as a smaller run.
    payload = json.loads(completed.stdout)
    assert len(payload["scores"]) > 0


def test_json_out_writes_the_same_run_it_prints(tmp_path: Path) -> None:
    """One invocation, two outputs, and they describe one experiment.

    The pipeline used to run every reading stage twice -- once with `--json > file` for the paired test, once
    piped to `tee` for the table. Both invocations call the model, so the artifact and the table came from two
    different samples: 344 against 339 correct for the same arm, same questions, same prompt. A reader comparing
    the table with the paired report then sees a 17-question movement in one and 10 in the other and cannot tell
    which is the run.

    The assertion is equality, not plausibility: the number the table prints must be the number the file carries.
    """
    out = tmp_path / "run.json"
    completed = subprocess.run(
        ["node", str(TOOL), "--data", str(FIXTURE), "--questions", "4", "--json-out", str(out)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    # The table still prints, so a human reader loses nothing.
    assert "provider" in completed.stdout and "recall@k" in completed.stdout
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert len(payload["scores"]) > 0

    # Every provider's found/measured pair must appear in the printed table exactly as the file records it.
    for score in payload["scores"]:
        assert score["provider"] in completed.stdout, score["provider"]
    # And the one number both artifacts carry is the same number: `~tok` is derived from `meanContextChars`.
    for score in payload["scores"]:
        tokens = round(score["meanContextChars"] / 4)
        row = next(line for line in completed.stdout.splitlines() if line.startswith(score["provider"]))
        assert str(tokens) in row.replace(" ", ""), (score["provider"], tokens, row)


def test_json_out_does_not_print_the_json(tmp_path: Path) -> None:
    """`--json-out` writes a file; it does not change what stdout is for.

    Conflating the two would make the flag useless in a pipeline and would break every existing `--json`
    consumer, which is why they are separate switches.
    """
    out = tmp_path / "run.json"
    completed = subprocess.run(
        ["node", str(TOOL), "--data", str(FIXTURE), "--questions", "4", "--json-out", str(out)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    with pytest.raises(json.JSONDecodeError):
        json.loads(completed.stdout)


def test_the_floor_stays_at_zero() -> None:
    """A comparison whose bottom row is not zero is measuring arithmetic."""
    payload = run("--data", str(FIXTURE), "--questions", "4")
    floor = by_provider(payload["scores"])["null-floor"]
    assert floor["recallAtK"] == 0
    assert floor["recallAllAtK"] == 0
    assert floor["mrr"] == 0


def test_a_malformed_corpus_is_rejected_rather_than_scored(tmp_path: Path) -> None:
    """A JSON object where an array was expected must fail loudly, not produce an empty table."""
    broken = tmp_path / "broken.json"
    broken.write_text('{"not": "an array"}', encoding="utf-8")
    completed = subprocess.run(
        ["node", str(TOOL), "--json", "--data", str(broken)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert completed.returncode != 0
    assert "JSON array" in completed.stderr


def test_offset_takes_a_block_of_the_same_sample() -> None:
    """`--offset` splits one sample across dispatches; it does not draw a different one.

    The alternative a run reaches for when an arm does not fit in a job is fewer questions, which changes what
    the number is *about*: `--questions 50` is not the first half of the hundred-question sample, it is a
    round-robin subset that reaches further across capabilities per question. `--questions 50 --offset 50` is
    the second half of the **hundred**-question block, which is why the two can be reported as one number.
    """
    whole = run("--data", str(FIXTURE), "--questions", "4")
    first = run("--data", str(FIXTURE), "--questions", "2")
    second = run("--data", str(FIXTURE), "--questions", "2", "--offset", "2")

    ids = lambda payload: [record["id"] for record in payload["scores"][0]["records"]]  # noqa: E731
    # The prefix property: the two-question sample is the head of the four-question one, and the block taken at
    # offset 2 is its tail. Without this, a shard taken by offset would be a different experiment wearing the same
    # name -- which is the failure the harness's own docstring about `--questions` warns about.
    assert ids(first) == ids(whole)[:2]
    assert ids(second) == ids(whole)[2:4]
    assert not set(ids(first)) & set(ids(second))
    # And the provenance says so, because a table that reports a block without naming it is a table about a subset
    # that reads as the whole sample.
    assert "block [2, 4)" in payload_provenance("--questions", "2", "--offset", "2")


def payload_provenance(*args: str) -> str:
    """The provenance line the tool prints, which is where the sample is described."""
    completed = subprocess.run(
        ["node", str(TOOL), "--data", str(FIXTURE), *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    for line in completed.stdout.splitlines():
        if line.startswith("gold: "):
            return line
    raise AssertionError(f"no provenance line in:\n{completed.stdout}")


def test_progress_lines_say_which_question_and_what_it_cost() -> None:
    """A slow arm has to be observable while it is slow.

    Run 45002769709 spent thirty-six minutes in one competitor's ingest and left an **empty** artifact: the table
    is printed after the last question is graded, and the step piped a silent program into a file. These lines are
    the difference between "it ran for an hour and produced nothing" and "question two's ingest is still going".
    They go to stderr so `--json` stays parseable.
    """
    completed = subprocess.run(
        ["node", str(TOOL), "--data", str(FIXTURE), "--questions", "2", "--limit", "5", "--sut", "reference"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    lines = [line for line in completed.stderr.splitlines() if line.startswith("[sut] ")]
    # Two questions, an ingest and a search each, and the question number is the question's -- not the
    # operation's. A per-operation counter printed `ingest 1, search 2`.
    assert any("question 1/2: ingest started" in line for line in lines), completed.stderr
    assert any("question 1/2: search started" in line for line in lines), completed.stderr
    assert any("question 2/2: ingest started" in line for line in lines), completed.stderr
    assert any("returned in" in line for line in lines), completed.stderr
    # No proxy in this test, so no token claim. An invented number is worse than an absent one.
    assert not any("token" in line for line in lines), completed.stderr


def test_a_self_answering_system_is_not_ingested_for_a_column_it_cannot_fill() -> None:
    """The retrieval-only stage has nothing to say about a system whose context is built while it answers.

    `search` on Mastra and MemCog returns no hits by construction, so the only recall they can print is 0.0% --
    an artefact of the instrument. Meanwhile the reading stage re-launches the driver and the protocol resets the
    store before every question, so the store this stage builds is gone before anything reads it. Run 45011905117
    paid for that twice: ¥6.71 and 39 minutes on two questions, then the same two stores built again.

    The reference driver is the case that can be tested offline: `STUB_ANSWERS=1` makes it declare
    `answers: true`, so the same binary goes down both branches.
    """
    env = {**os.environ, "STUB_ANSWERS": "1"}
    skipped = subprocess.run(
        ["node", str(TOOL), "--json", "--data", str(FIXTURE), "--questions", "2", "--limit", "2", "--sut", "reference"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
        env=env,
    )
    assert skipped.returncode == 0, skipped.stderr
    names = {score["provider"] for score in json.loads(skipped.stdout)["scores"]}
    assert "reference/lexical" not in names, names
    # And it did not silently run: the harness says why the row is absent, because a table that omits a system
    # someone asked for is the failure this file is written against.
    printed = subprocess.run(
        ["node", str(TOOL), "--data", str(FIXTURE), "--questions", "2", "--limit", "2", "--sut", "reference"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
        env=env,
    )
    assert printed.returncode == 0, printed.stderr
    assert "has no\ncolumn to fill" in printed.stdout or "no column to fill" in printed.stdout, printed.stdout
    # Nothing was ingested, so no question was announced. One `ingest` per question is what the skip removes.
    assert not any("ingest" in line for line in printed.stderr.splitlines()), printed.stderr


def test_a_retrieving_system_is_still_ingested_there() -> None:
    """The control for the skip: Mem0 and Letta have a ranked list, so their recall column is a measurement.

    Without this, the skip could be widened to every system under test and no table would notice -- the reading
    stage would still print accuracy for each one.
    """
    payload = run("--data", str(FIXTURE), "--questions", "2", "--limit", "2", "--sut", "reference")
    assert "reference/lexical" in by_provider(payload["scores"]), payload["scores"]


@pytest.mark.parametrize(
    "flag_name",
    ["--limit", "--people", "--questions", "--offset", "--budget-tokens"],
)
@pytest.mark.parametrize("bad", ["abc", "NaN", "Infinity", "-1", "2.5"])
def test_a_malformed_numeric_flag_is_refused_not_silently_ignored(flag_name: str, bad: str) -> None:
    """A bare Number() turns 'abc' into NaN, and every comparison/arithmetic against NaN is false.

    `--budget-tokens abc` used to trim to NaN chars (no bound) and print `cortex/trim-NaNk`;
    `--questions abc` silently changed what the number is about. A malformed count is a broken
    reading, not a permissive one, so the tool must name the offending flag and stop.
    """
    completed = subprocess.run(
        ["node", str(TOOL), "--json", "--data", str(FIXTURE), flag_name, bad],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert completed.returncode != 0, completed.stdout
    assert flag_name in completed.stderr, completed.stderr


if __name__ == "__main__":
    sys.exit(subprocess.call(["pytest", "-q", __file__]))
