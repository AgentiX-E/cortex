"""Tests for `tools/registration-attest.py`, the gate that keeps a bill from outliving its configuration.

`C1` published **12,137** prompt tokens per question for a round in which the registered configuration
billed **9,201**. The file it read named its run (`42355323615`) and was a correct record of that run.
What it was not was a record of the configuration §13.336 adopted, and nothing in the file said which
configuration the project registers -- so the row went on printing a number that was 24.2% too high
with every check green.

The tests below pin the four things that have to be true for this gate to be a gate rather than a
formality:

  - **the fingerprint is stable and order-free.** An artifact's `memoryArmConfig` is a JSON object, and
    two spellings of the same configuration must hash the same or the gate fires on formatting.
  - **the fingerprint crosses languages.** `efficiency-frontier.mjs` writes the shipping arm's
    fingerprint from Node and this file computes the baseline's from Python; a disagreement would fire
    the gate on every green run, which is how a gate gets deleted. `test_the_two_languages_agree`
    builds the same fixture in both and compares.
  - **the refusal names the field that moved.** A refusal that says only "the configuration differs"
    sends the reader to diff two JSON files; §13.336's difference is one input with six values in it.
  - **a matched fingerprint wins over a non-empty difference list.** The two answer different
    questions -- "is this the registered configuration" and "which inputs would a dispatch have to
    send to reproduce it" -- and the first is the one that decides. This is pinned rather than left to
    reading the code, because the tempting implementation ANDs them and that turns every artifact
    recorded before a projection gained a field into a false failure.
"""

from __future__ import annotations

import hashlib
import json
import pathlib
import subprocess
import sys

from importlib import import_module

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

attest = import_module("registration-attest")

REPO = pathlib.Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "registration-attest.py"
BASELINE = REPO / "tools" / "arm-config-baseline.json"


CONFIG = {
    "ask": "verbatim-acts",
    "maxTurnChars": 400,
    "maxTurnCharsRoutes": ["multi-session", "temporal"],
    "evidenceRoles": ["user"],
    "evidenceRolesRoutes": ["multi-session", "temporal"],
    "relevanceSignal": "retrieval-anchored",
    "relevanceTopK": 256,
    "relevanceUnits": "turn",
    "promptContract": "evidence-blocks-unsourced",
    "queryExpansion": "none",
    "reviewPass": "bare",
    "selfConsistency": "none",
    "sourceTrust": 0.5,
    "retrievalThreshold": 0,
    "maxPromptCharsByRoute": {
        "abstention": 24000,
        "assistant": 24000,
        "flat": 24000,
        "knowledge-update": 24000,
        "multi-session": 48460,
        "temporal": 48000,
    },
    "rerank": {"provider": "none"},
    "reader": {"model": "deepseek-chat", "temperature": 0, "thinking": "enabled",
               "thinkingRoutes": ["multi-session", "temporal"]},
}


def artifact(config: dict | None = None) -> dict:
    return {"memoryArmConfig": dict(config or CONFIG), "runs": 4, "questionCount": 500}


def baseline_of(config: dict | None = None) -> dict:
    """A registration record that agrees with `artifact(config)`.

    `dispatch` is deliberately rebuilt from `project()` rather than typed, because a hand-written table
    here would be a second statement of the projection and the comparison below is about the projection.
    """
    record = import_module("arm-config-record")
    return {
        "run": "42533236864",
        "adoptedBy": "13.336",
        "memoryArmConfig": dict(config or CONFIG),
        "memoryArmConfigFingerprint": attest.fingerprint(config or CONFIG),
        "dispatch": record.project(artifact(config)),
    }


# ------------------------------------------------------------------------------ the fingerprint

class TestTheFingerprint:
    def test_key_order_does_not_change_it(self):
        forward = attest.fingerprint({"a": 1, "b": 2})
        backward = attest.fingerprint({"b": 2, "a": 1})
        assert forward == backward

    def test_it_names_the_algorithm(self):
        # `datasetFingerprint` in the artifacts uses the same spelling, so a reader who sees one without
        # the other can tell the algorithm is stated rather than implied.
        assert attest.fingerprint(CONFIG).startswith("sha256:")
        assert len(attest.fingerprint(CONFIG)) == len("sha256:") + 64

    def test_one_changed_room_is_a_different_configuration(self):
        wider = json.loads(json.dumps(CONFIG))
        wider["maxPromptCharsByRoute"]["temporal"] = 47000
        assert attest.fingerprint(wider) != attest.fingerprint(CONFIG)

    def test_a_nested_number_and_its_string_are_different_configurations(self):
        # The artifact's `temperature` is `0` and the dispatch table's is `'0'`; the projection renders one
        # into the other, which is why the projection compares strings and the fingerprint does not. A
        # fingerprint over the rendered form would call these equal and the gate would pass an artifact the
        # registration does not describe.
        assert attest.fingerprint({"maxTurnChars": 400}) != attest.fingerprint({"maxTurnChars": "400"})


# --------------------------------------------------------------------------------- the comparison

class TestTheComparison:
    def test_a_matching_artifact_is_matched(self):
        reading = attest.attestation(artifact(), baseline_of())
        assert reading["matched"] is True
        assert reading["differences"] == []
        assert reading["applied"] == reading["registered"]

    def test_the_room_map_is_named_as_the_input_that_moved(self):
        narrow = json.loads(json.dumps(CONFIG))
        narrow["maxPromptCharsByRoute"] = {"multi-session": 48460}
        reading = attest.attestation(artifact(narrow), baseline_of())
        assert reading["matched"] is False
        assert len(reading["differences"]) == 1
        # The dispatch input, not the artifact field: a refusal is read by whoever has to re-dispatch.
        assert reading["differences"][0].startswith("cortex_memory_max_prompt_chars:")
        assert "multi-session:48460" in reading["differences"][0]

    def test_a_configuration_that_is_not_an_object_is_still_hashable(self):
        """The census filter must not turn `None` into a traceback.

        Two tools compute a fingerprint *before* they refuse an artifact for carrying no configuration --
        `capability-ledger.py` and `cost-ledger.py` -- so the refusal is the message a caller should meet. A
        `TypeError` from the filter reads as "the tool is broken", which is a different and worse sentence
        than "this artifact cannot be attested". Caught by four tests in `test_capability_ledger.py` the
        first time the filter shipped.
        """
        assert attest.fingerprint(None) == "sha256:" + hashlib.sha256(b"null").hexdigest()

    def test_a_census_block_does_not_make_two_runs_two_configurations(self):
        """The fingerprint identifies the **configuration**; a tally taken after the run is not one.

        `selfIndex` and `admission` are classified `census` in `arm-config-record.py` -- "counted after the
        questions were answered, so two runs of one configuration disagree here by design and a difference is
        a measurement rather than a departure" -- and they arrived *inside* `memoryArmConfig` in the build
        that shipped `S16`. Hashing them made the docstring on `fingerprint` false: two dispatches of one
        configuration would have produced two fingerprints, and the strict path would have demanded a
        declared departure for a run that departed from nothing.
        """
        first = dict(CONFIG, selfIndex={"embedCalls": 10_325, "embedTexts": 529_456, "turns": 742_080})
        second = dict(CONFIG, selfIndex={"embedCalls": 10_422, "embedTexts": 536_099, "turns": 742_080})
        assert attest.fingerprint(first) == attest.fingerprint(second)
        assert attest.fingerprint(CONFIG) == attest.fingerprint(first)

        admitted = dict(CONFIG, admission={"admitted": 987_000, "candidates": 987_000, "rejected": 0})
        assert attest.fingerprint(admitted) == attest.fingerprint(CONFIG)

    def test_a_census_block_is_dropped_without_dropping_its_neighbours(self):
        """The filter is the classified names, not "anything that looks like a count"."""
        with_census = dict(CONFIG, voteCounts={"agree": 3}, queryExpansionCounts={"expanded": 19})
        assert attest.fingerprint(with_census) == attest.fingerprint(CONFIG)
        # A field that is not census still moves the identity, including one added inside the same block
        # a census field lives in -- `indexEmbedding` sits beside `selfIndex` and is an identity.
        assert attest.fingerprint(dict(CONFIG, indexEmbedding="none")) != attest.fingerprint(CONFIG)
        assert (
            attest.fingerprint(dict(CONFIG, selfIndex={"embedCalls": 1}, indexEmbedding="none"))
            != attest.fingerprint(CONFIG)
        )

    def test_the_fingerprint_decides_and_the_difference_list_only_diagnoses(self):
        # A baseline recorded before the projection gained an input still describes the same configuration.
        # ANDing the two tests would report it as a defect, and the repair a reader would then make is to
        # re-record a baseline that is not wrong.
        stale_projection = baseline_of()
        stale_projection["dispatch"].pop("cortex_memory_max_turn_chars")
        reading = attest.attestation(artifact(), stale_projection)
        assert reading["matched"] is True
        assert any("cortex_memory_max_turn_chars" in line for line in reading["differences"])

    def test_an_artifact_without_the_configuration_is_not_matched(self):
        reading = attest.attestation(artifact(), {"run": "x", "adoptedBy": "y"})
        assert reading["matched"] is False
        assert reading["registered"] is None

    def test_a_fixed_input_is_not_reported(self):
        # `temperature` is projected out of the artifact and no dispatch input carries it; §10.3 states it
        # as a property of the arm. Comparing it would report a difference on every green run.
        assert not any(line.startswith("temperature:") for line in attest.differences(artifact(), baseline_of()))


# -------------------------------------------------------------------------------------- the CLI

class TestTheCommandLine:
    def run(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(TOOL), *args], capture_output=True, text=True
        )

    def write(self, tmp_path: pathlib.Path, body: dict) -> pathlib.Path:
        path = tmp_path / "report.json"
        path.write_text(json.dumps(body))
        return path

    def test_a_registered_artifact_exits_zero_and_names_the_run(self, tmp_path: pathlib.Path):
        report = self.write(tmp_path, artifact())
        baseline = tmp_path / "baseline.json"
        baseline.write_text(json.dumps(baseline_of()))
        completed = self.run(str(report), "--baseline", str(baseline))
        assert completed.returncode == 0
        assert "42533236864" in completed.stdout
        assert "13.336" in completed.stdout

    def test_a_departed_artifact_exits_one_and_says_what_to_do(self, tmp_path: pathlib.Path):
        narrow = json.loads(json.dumps(CONFIG))
        narrow["maxPromptCharsByRoute"] = {"multi-session": 48460}
        report = self.write(tmp_path, artifact(narrow))
        baseline = tmp_path / "baseline.json"
        baseline.write_text(json.dumps(baseline_of()))
        completed = self.run(str(report), "--baseline", str(baseline))
        assert completed.returncode == 1
        assert "Refusing to write" in completed.stdout
        assert "arm-config-record.py --record" in completed.stdout

    def test_the_json_form_carries_both_fingerprints(self, tmp_path: pathlib.Path):
        report = self.write(tmp_path, artifact())
        baseline = tmp_path / "baseline.json"
        baseline.write_text(json.dumps(baseline_of()))
        completed = self.run(str(report), "--baseline", str(baseline), "--json")
        parsed = json.loads(completed.stdout)
        assert parsed["applied"] == parsed["registered"]
        assert parsed["matched"] is True


# ------------------------------------------------------------------- the two languages, one answer

class TestTheTwoLanguagesAgree:
    """`efficiency-frontier.mjs` and this file must hash the same configuration to the same string."""

    def test_the_shipping_fingerprint_matches_the_python_one(self, tmp_path: pathlib.Path):
        # The frontier tool needs a report to read, and its shipping block is the only place a Node process
        # writes a fingerprint. A one-arm invocation is refused, so the fixture carries a reference and a
        # candidate that are the same artifact -- the comparison is meaningless and the fingerprint is not.
        body = {
            "dataset": "longmemeval",
            "datasetFingerprint": "sha256:" + "0" * 64,
            "questionCount": 1,
            "runs": 1,
            "generatedAt": "2026-11-10T00:00:00.000Z",
            "memoryArmConfig": CONFIG,
            "questions": [{"questionId": "q", "capability": "IE"}],
            "feature": {
                "metrics": {
                    "correct": 1,
                    "total": 1,
                    "perCapability": {"IE": {"correct": 1, "total": 1}},
                }
            },
            "usageBySide": {"feature": {"promptTokens": 1, "completionTokens": 1, "calls": 1}},
            "ablation": {
                "featureCorrectByRun": ["1"],
                "featureByCapability": {"IE": {"avg": 1, "min": 1, "max": 1}},
            },
        }
        path = tmp_path / "report.json"
        path.write_text(json.dumps(body))
        completed = subprocess.run(
            [
                "node",
                str(REPO / "tools" / "efficiency-frontier.mjs"),
                str(path),
                str(path),
                "--label",
                "reference",
                "--label",
                "route-room",
                "--ship",
                "route-room",
                "--json",
            ],
            capture_output=True,
            text=True,
        )
        assert completed.returncode == 0, completed.stderr
        written = json.loads(completed.stdout)["shipping"]["configurationFingerprint"]
        assert written == attest.fingerprint(CONFIG)


    def test_the_two_languages_also_agree_on_a_configuration_carrying_census(self, tmp_path: pathlib.Path):
        """The shared fixture had no census block, so the pin did not cover the field that broke it.

        `S16`'s artifact arrived with `selfIndex` and `admission` inside `memoryArmConfig`. Python dropped
        them and Node hashed them, and the two would have disagreed on every real artifact while agreeing
        on the fixture -- the shape of gate that passes forever and fails the first time it matters.
        """
        config = dict(CONFIG, selfIndex={"embedCalls": 7, "embedTexts": 70}, admission={"admitted": 9})
        body = {
            "dataset": "longmemeval",
            "datasetFingerprint": "sha256:" + "0" * 64,
            "questionCount": 1,
            "runs": 1,
            "generatedAt": "2026-11-10T00:00:00.000Z",
            "memoryArmConfig": config,
            "questions": [{"questionId": "q", "capability": "IE"}],
            "feature": {
                "metrics": {
                    "correct": 1,
                    "total": 1,
                    "perCapability": {"IE": {"correct": 1, "total": 1}},
                }
            },
            "usageBySide": {"feature": {"promptTokens": 1, "completionTokens": 1, "calls": 1}},
            "ablation": {
                "featureCorrectByRun": ["1"],
                "featureByCapability": {"IE": {"avg": 1, "min": 1, "max": 1}},
            },
        }
        path = tmp_path / "report.json"
        path.write_text(json.dumps(body))
        completed = subprocess.run(
            [
                "node",
                str(REPO / "tools" / "efficiency-frontier.mjs"),
                str(path),
                str(path),
                "--label",
                "reference",
                "--label",
                "route-room",
                "--ship",
                "route-room",
                "--json",
            ],
            capture_output=True,
            text=True,
        )
        assert completed.returncode == 0, completed.stderr
        written = json.loads(completed.stdout)["shipping"]["configurationFingerprint"]
        assert written == attest.fingerprint(config)
        assert written == attest.fingerprint(CONFIG)


# ------------------------------------------------------------------- conditions and the empty refusal

class TestAConditionIsComparedAndNeverSilentlyAbsent:
    """The refusal a reader could not act on: `matched` false, `differences()` empty.

    `memoryArmConfig`'s key set grows by design -- `conflicts` and `replyRepair` are spelled on every
    run from the change that introduced them and on none before it -- and the fingerprint covers the
    whole block. So a repeat of the **same** configuration, produced after those fields appeared,
    hashed differently from a record written before them, and `differences()` projected onto
    `PROJECTED` so it had nothing to say. The gate was right that the artifact was not the record and
    wrong about every reason a reader needs.
    """

    def test_a_condition_at_its_registered_value_is_not_a_departure(self) -> None:
        # The record predates the fields; the artifact spells both at the registered values, so the
        # arm did not move and the conditions must not be reported as if it had.
        newer = artifact({**CONFIG, "conflicts": False, "replyRepair": "off"})
        assert attest.condition_differences(newer, baseline_of()) == []

    def test_a_raw_artifact_is_not_read_as_the_registered_rendering(self) -> None:
        """§236.152. Absence-as-registered is true of eight conditions and false of `resolution`.

        `44017278305` is the same arm as `48098500569`, printed the old way, and it carries no
        `resolution` key because the field did not exist when it ran -- the renderer had one form and that
        form is `raw`. Once the re-record made `layered` the registered value, the shared rule "an
        artifact omitting a condition reads as the registered value" started reading that artifact as a
        layered run. That is a false pass in the direction this table's own comment calls the worse one:
        a rendered control's number published as the arm's, with nothing in the file to contradict it.
        """
        recorded = baseline_of({**CONFIG, "resolution": "layered"})
        assert attest.condition_differences(artifact(CONFIG), recorded) != []
        lines = attest.condition_differences(artifact(CONFIG), recorded)
        assert any(line.startswith("resolution:") and "raw" in line for line in lines)
        # And the arm that really was rendered by form is silent, which is the other direction.
        assert attest.condition_differences(artifact({**CONFIG, "resolution": "layered"}), recorded) == []

    def test_a_census_that_differs_is_not_a_departure(self) -> None:
        """Counted-after-the-run fields disagree between any two runs of one configuration.

        `selfIndex`, `admission`, `voteCounts` and `queryExpansionCounts` live in `memoryArmConfig`
        because the configuration line renders them beside the count that produced it -- but they are
        measurements, not inputs. Treating a difference there as a departure would make every re-run of
        the registered configuration a departure, and the declaration mechanism would be unusable for the
        rows it exists for. `indexEmbedding`'s own bill is the sharpest case: it is the reading that
        *contradicts* a wrong channel claim, so it must be free to differ.
        """
        newer = artifact(
            {
                **CONFIG,
                "indexEmbedding": "injected",
                "selfIndex": {"indexes": 501, "turns": 2_500, "embedCalls": 5, "embedTexts": 500,
                              "memoHits": 0, "reuse": True, "rerankCalls": 0, "rerankDegraded": 0},
                "admission": {"admitted": 2_500, "rejected": 0},
            }
        )
        recorded = baseline_of({**CONFIG, "indexEmbedding": "injected"})
        assert attest.differences(newer, recorded) == []
        assert attest.unprojected_differences(newer, recorded) == []

    def test_a_channel_that_moved_is_named_even_though_the_census_is_ignored(self) -> None:
        # The control for the test above: ignoring censuses must not ignore the field beside them. A
        # `none` artifact against an `injected` record is a departure and has to say so.
        newer = artifact({**CONFIG, "indexEmbedding": "none"})
        recorded = baseline_of({**CONFIG, "indexEmbedding": "injected"})
        lines = attest.unprojected_differences(newer, recorded)
        assert any(line.startswith("indexEmbedding:") for line in lines)

    def test_a_condition_that_moved_is_named_with_both_values(self) -> None:
        newer = artifact({**CONFIG, "conflicts": True, "replyRepair": "repair"})
        lines = attest.condition_differences(newer, baseline_of())
        assert any(line.startswith("conflicts:") and "True" in line for line in lines)
        assert any(line.startswith("replyRepair:") and "'repair'" in line for line in lines)

    def test_a_control_run_of_a_record_that_names_the_condition_agrees(self) -> None:
        # The other direction: once the record carries the field, a control run must still be silent,
        # or every reading after the re-record would be refused for being correct.
        config = {**CONFIG, "conflicts": False, "replyRepair": "off"}
        assert attest.condition_differences(artifact(config), baseline_of(config)) == []

    def test_the_refusal_names_the_vocabulary_gap_rather_than_nothing(self) -> None:
        """A refusal must name something -- but the name has to be a *field the record does not have*.

        This test used to require the two gap lines in `differences`, and that is the defect the class
        below this one is about: a line in `differences` is a declaration the writer may file, and
        "the record predates this field" is not something a dispatch can be said to have departed from.
        The requirement kept is the one that survives: the refusal text names both fields.
        """
        newer = artifact({**CONFIG, "conflicts": False, "replyRepair": "off"})
        reading = attest.attestation(newer, baseline_of())
        assert reading["matched"] is False
        assert reading["differences"] == []
        text = attest.refusal(reading, pathlib.Path("tools/arm-config-baseline.json"))
        assert "conflicts:" in text
        assert "replyRepair:" in text
        assert "declaration" in text

    def test_a_field_the_record_carries_and_the_artifact_dropped_is_named(self) -> None:
        config = {**CONFIG, "conflicts": False}
        reading = attest.attestation(artifact(CONFIG), baseline_of(config))
        assert reading["matched"] is False
        assert [gap["field"] for gap in reading["predates"]] == ["conflicts"]
        assert reading["differences"] == []

    def test_a_value_outside_every_class_is_named_rather_than_left_to_the_hash(self) -> None:
        # `embedding` is `identity`: outside the projection, deliberately not compared. When it moves,
        # the fingerprint is the only witness, and this is the sentence that makes the witness readable.
        config = {**CONFIG, "embedding": {"provider": "openai-compatible", "model": "embedding-3"}}
        moved = {**CONFIG, "embedding": {"provider": "openai-compatible", "model": "embedding-2"}}
        reading = attest.attestation(artifact(moved), baseline_of(config))
        assert reading["matched"] is False
        assert any(line.startswith("embedding:") and "only the fingerprint sees it" in line
                   for line in reading["differences"])


class TestVocabularyGap:
    """A field one document carries and the other does not is a gap in the **vocabulary**, not a departure.

    ## The defect

    `memoryArmConfig`'s key set grows by design. A field added after the record was written appears in
    the artifact and not in the record; a field added after the artifact ran appears in the record and
    not in the artifact. Both change the fingerprint, so both have to refuse -- but `unprojected_
    differences()` put both in the same list as a **moved value**, and that list is what
    `declared_attestation()` offers the writer as declarable. A writer following it would file
    `--departs conflicts,replyRepair` for a run that moved nothing, and the file would then say a control
    was a treatment with no number in it to contradict the claim. §236.152's debt item one: "declaring
    them is writing a false departure record".

    ## The split

    Two origins, two repairs, one reason to keep both in the refusal: a **value** difference is a field
    the dispatch moved (declare it, or regenerate from the registered arm); a **vocabulary** gap is a
    field one document cannot speak (regenerate from a newer artifact, or re-record the baseline from
    this one). Naming the second as the first sends the reader to a `--departs` line that no run can
    honestly support.

    The gap is never declarable, and `declared_attestation()` refuses a declaration that names one --
    the same rule it already applies to a declared field that did not move, because a gap is a field
    that did not move: it was not there to move.
    """

    def test_a_field_the_artifact_carries_is_a_gap_in_the_record(self) -> None:
        newer = artifact({**CONFIG, "conflicts": False, "replyRepair": "off"})
        reading = attest.attestation(newer, baseline_of())
        assert reading["matched"] is False
        assert reading["differences"] == [], "nothing moved, so nothing is declarable"
        assert [(gap["field"], gap["behind"]) for gap in reading["predates"]] == [
            ("conflicts", "record"),
            ("replyRepair", "record"),
        ]

    def test_a_field_the_record_carries_names_the_artifact_as_behind(self) -> None:
        recorded = baseline_of({**CONFIG, "conflicts": False})
        reading = attest.attestation(artifact(CONFIG), recorded)
        assert reading["matched"] is False
        assert [(gap["field"], gap["behind"]) for gap in reading["predates"]] == [
            ("conflicts", "artifact")
        ]

    def test_a_census_the_record_predates_is_not_a_gap(self) -> None:
        # The rule that made the census skips necessary is not the rule this change adds: a census is
        # counted after the run, so the field's absence says nothing about either document's age.
        census_only = {key: value for key, value in {
            "selfIndex": {"indexes": 1}, "admission": {"admitted": 1}}.items()}
        newer = artifact({**CONFIG, **census_only})
        recorded = baseline_of(CONFIG)
        reading = attest.attestation(newer, recorded)
        assert reading["predates"] == []

    def test_a_value_that_moved_is_still_declarable_when_the_keys_agree(self) -> None:
        # The control for the split: `embedding` is an `identity` field both documents carry, so a
        # difference there is a value and stays in the list a declaration may name.
        config = {**CONFIG, "embedding": {"provider": "openai-compatible", "model": "embedding-3"}}
        moved = {**CONFIG, "embedding": {"provider": "openai-compatible", "model": "embedding-2"}}
        reading = attest.attestation(artifact(moved), baseline_of(config))
        assert reading["predates"] == []
        assert any(line.startswith("embedding:") for line in reading["differences"])

    def test_no_declaration_turns_a_gap_into_a_measurement(self) -> None:
        newer = artifact({**CONFIG, "conflicts": False})
        reading = attest.declared_attestation(newer, baseline_of(), ["conflicts"])
        assert reading["accepted"] is False
        assert reading["undeclared"] == []
        # Declared and not moved: the gap is a field that was not there to move, so the declaration is
        # stale in the strict sense the mechanism already refuses.
        assert reading["stale"] == ["conflicts"]

    def test_the_declaration_refusal_says_which_repair_a_gap_needs(self) -> None:
        newer = artifact({**CONFIG, "conflicts": False})
        reading = attest.declared_attestation(newer, baseline_of(), ["conflicts"])
        text = attest.declaration_refusal(reading, pathlib.Path("tools/arm-config-baseline.json"))
        assert "conflicts" in text
        assert "--departs" in text, "the reader has to learn that more `--departs` is not the repair"

    def test_a_gap_and_a_moved_value_together_keep_their_own_origins(self) -> None:
        # The realistic case: an artifact from just after a field landed, on an arm that also departed
        # on a value. The refusal has to say both, and only the second is declarable. `embedding` is
        # `identity`, so it keeps its own name in the line -- a projected field would appear under its
        # dispatch input name (`cortex_memory_relevance`), which is the vocabulary a declaration uses.
        newer = artifact({
            **CONFIG,
            "conflicts": False,
            "embedding": {"provider": "openai-compatible", "model": "embedding-2"},
        })
        config = {**CONFIG, "embedding": {"provider": "openai-compatible", "model": "embedding-3"}}
        reading = attest.attestation(newer, baseline_of(config))
        assert [gap["field"] for gap in reading["predates"]] == ["conflicts"]
        assert any(line.startswith("embedding:") for line in reading["differences"])

    def test_the_cli_refuses_and_does_not_print_a_departs_recipe(self) -> None:
        # The end of the chain: what a writer actually reads. Exit 1 with the gap named and the two
        # repairs distinguished -- a `--departs` recipe for a gap is the false record this class exists
        # to make unwritable.
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            artifact_path = pathlib.Path(directory) / "report.json"
            artifact_path.write_text(
                json.dumps(artifact({**CONFIG, "conflicts": False})), encoding="utf-8"
            )
            baseline_path = pathlib.Path(directory) / "baseline.json"
            baseline_path.write_text(json.dumps(baseline_of()), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(TOOL), str(artifact_path), "--baseline", str(baseline_path)],
                capture_output=True, text=True,
            )
        assert result.returncode == 1, result.stderr
        assert "conflicts:" in result.stdout
        assert "predates" in result.stdout

    def test_a_condition_whose_absence_reads_as_another_value_is_a_departure(self) -> None:
        """`resolution` is the one field that is both absent and a different value, and the difference wins.

        `condition_absence()` says an artifact omitting `resolution` applied `raw` -- the renderer had one
        form before the field existed. So that artifact is a **departure** from a record registering
        `layered`, and the departure is what a declaration may name; listing it as a vocabulary gap as
        well would put one fact in the declarable list and in the list no declaration reaches. The rule
        is asked of the same table (`absence_is_a_value`), so a second field that joins `CONDITION_ABSENCE`
        moves the boundary with it.
        """
        recorded = baseline_of({**CONFIG, "resolution": "layered"})
        reading = attest.attestation(artifact(CONFIG), recorded)
        assert any(line.startswith("resolution:") for line in reading["differences"])
        assert [gap["field"] for gap in reading["predates"]] == []

    def test_a_condition_whose_absence_reads_as_its_registered_value_is_only_a_gap(self) -> None:
        # The other side of the same table: `sessionClock`'s registered value is what an omitting
        # artifact reads as, so nothing moved and the only thing left to say is that the vocabulary did.
        recorded = baseline_of({**CONFIG, "sessionClock": "off"})
        reading = attest.attestation(artifact(CONFIG), recorded)
        assert reading["differences"] == []
        assert [(gap["field"], gap["kind"]) for gap in reading["predates"]] == [
            ("sessionClock", "condition")
        ]

    def test_the_reproduction_from_the_debt_note_yields_six_gaps_and_one_departure(self) -> None:
        """§236.152's reproduction, as a fixture: the six fields `44017278305` cannot spell.

        The debt entry said `--write` against the re-recorded baseline "会得到六行 `undeclared`". Those six
        are reproduced here, plus the seventh field that artifact also lacks -- `resolution` -- which is a
        real departure and stays declarable. Six gaps and one departure is the whole point: the split
        moved the six out of the list the writer is told to declare and left the one that belongs there.
        """
        recorded = baseline_of({
            **CONFIG,
            "censusKeys": ["admission", "goldAccount", "selfIndex"],
            "factTimeline": False,
            "goldAccount": "product-reported",
            "lexicalWeighting": "flat",
            "readerSearch": False,
            "sessionClock": "off",
            "resolution": "layered",
        })
        reading = attest.attestation(artifact(CONFIG), recorded)
        assert [gap["field"] for gap in reading["predates"]] == [
            "censusKeys",
            "factTimeline",
            "goldAccount",
            "lexicalWeighting",
            "readerSearch",
            "sessionClock",
        ]
        # And none of the six is offered to `--departs`, which is the repair that would be a lie.
        assert [line for line in reading["differences"] if line.startswith("resolution:")]
        assert not [line for line in reading["differences"] if line.split(":")[0] in {
            "censusKeys", "factTimeline", "goldAccount", "lexicalWeighting", "readerSearch",
            "sessionClock",
        }]

    def test_a_projected_field_the_artifact_cannot_spell_is_a_gap_not_a_difference(self) -> None:
        """A projected input disappears from `project()` exactly when its configuration field is absent.

        So the input name the projection would have used is not a name a `--departs` entry can reach --
        there is no input, there is a missing field. Reporting it at the field (`ask`) and not at the
        input (`cortex_memory_ask`) is what keeps the two vocabularies from disagreeing about one fact.
        """
        artifact_without_ask = {key: value for key, value in CONFIG.items() if key != "ask"}
        reading = attest.attestation(artifact(artifact_without_ask), baseline_of())
        assert reading["differences"] == []
        assert [(gap["field"], gap["kind"]) for gap in reading["predates"]] == [("ask", "projected")]

    def test_the_refusal_tells_the_two_directions_apart(self) -> None:
        # One instruction per direction, because they are two different actions: re-record from this
        # artifact, or read an artifact written after the record.
        artifact_behind = attest.refusal(
            attest.attestation(artifact(CONFIG), baseline_of({**CONFIG, "conflicts": False})),
            pathlib.Path("tools/arm-config-baseline.json"),
        )
        record_behind = attest.refusal(
            attest.attestation(artifact({**CONFIG, "conflicts": False}), baseline_of()),
            pathlib.Path("tools/arm-config-baseline.json"),
        )
        assert "this artifact predates the record" in artifact_behind
        assert "the record predates these fields" in record_behind
        assert "this artifact predates the record" not in record_behind

    def test_a_field_no_class_covers_is_reported_as_undecided(self) -> None:
        """The guard the partition's completeness check makes unreachable from a real artifact.

        `arm-config-classification.test.ts` requires every `MemoryArmConfig` field to name a class, so a
        gap whose kind is `undecided` cannot come from a shipped artifact -- but a baseline and an
        artifact from *different versions* of the code can still disagree about the vocabulary, and a
        gap dropped because nobody had classified the field is the silence this tool exists to prevent.
        """
        reading = attest.attestation(artifact({**CONFIG, "notYetClassified": 1}), baseline_of())
        assert [(gap["field"], gap["kind"]) for gap in reading["predates"]] == [
            ("notYetClassified", "undecided")
        ]

    def test_a_declaration_of_a_moved_value_alone_still_gets_the_departs_recipe(self) -> None:
        # The other side of the refusal: with no gap in the way, `--departs` is exactly the repair, and
        # the text has to say so rather than sending the reader to a re-record that is not needed.
        config = {**CONFIG, "embedding": {"provider": "openai-compatible", "model": "embedding-3"}}
        moved = {**CONFIG, "embedding": {"provider": "openai-compatible", "model": "embedding-2"}}
        reading = attest.declared_attestation(artifact(moved), baseline_of(config), [])
        text = attest.declaration_refusal(reading, pathlib.Path("tools/arm-config-baseline.json"))
        assert "undeclared: embedding:" in text
        assert "no `--departs` entry reaches a gap" not in text

    def test_an_artifact_that_spells_out_what_the_records_silence_means_is_a_gap(self) -> None:
        """The shape the first split still swallowed: two documents that agree on every value.

        `resolution` is the one field whose absence reads as a value, so an artifact printing the old way
        carries `raw` against a record that has no word for the field at all. `absence_is_a_value()` is
        True there -- silence and `raw` are the same claim -- and both loops `continue`d on it, so
        `predates` was empty, `differences` was empty, and the fingerprint still differed because it
        covers the **key set**. A refusal that names nothing is the output this tool exists to prevent.
        """
        reading = attest.attestation(artifact({**CONFIG, "resolution": "raw"}), baseline_of(CONFIG))
        assert reading["matched"] is False
        assert reading["differences"] == []
        assert [(gap["field"], gap["behind"]) for gap in reading["predates"]] == [
            ("resolution", "record")
        ]
        assert "spells out 'raw'" in reading["predates"][0]["line"]
        assert "did not move" in reading["predates"][0]["line"]

    def test_a_record_that_spells_out_what_the_artifacts_silence_means_is_a_gap(self) -> None:
        # The mirror: the record says `raw` in so many words and the artifact says nothing, which is the
        # same claim. The record is the document with the word, and `behind` names the artifact because
        # an artifact written today would spell it.
        reading = attest.attestation(
            artifact(CONFIG), baseline_of({**CONFIG, "resolution": "raw"})
        )
        assert reading["matched"] is False
        assert reading["differences"] == []
        assert [(gap["field"], gap["behind"]) for gap in reading["predates"]] == [
            ("resolution", "artifact")
        ]
        assert "silence already means" in reading["predates"][0]["line"]

    def test_a_spelling_gap_is_not_declarable_and_says_so(self) -> None:
        reading = attest.declared_attestation(
            artifact({**CONFIG, "resolution": "raw"}), baseline_of(CONFIG), ["resolution"]
        )
        assert reading["accepted"] is False
        assert reading["stale"] == ["resolution"]
        text = attest.declaration_refusal(reading, pathlib.Path("tools/arm-config-baseline.json"))
        assert "resolution" in text
        assert "spells out" in text

    def test_the_cli_names_a_spelling_gap_instead_of_printing_an_empty_refusal(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            artifact_path = pathlib.Path(directory) / "report.json"
            artifact_path.write_text(
                json.dumps(artifact({**CONFIG, "resolution": "raw"})), encoding="utf-8"
            )
            baseline_path = pathlib.Path(directory) / "baseline.json"
            baseline_path.write_text(json.dumps(baseline_of()), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(TOOL), str(artifact_path), "--baseline", str(baseline_path)],
                capture_output=True, text=True,
            )
        assert result.returncode == 1, result.stderr
        assert "resolution" in result.stdout
        assert "spells out" in result.stdout


class TestTheEdgesTheRefusalCannotSkip:
    """Every remaining branch, because a guard no test reaches is a claim that may stop being true.

    Six of these are `return []` on a block that is not a dict, which is what a synthetic fixture or a
    smoke artifact looks like. They are not the interesting cases -- the interesting case is that the
    **diagnosis** functions have to survive them, because `attestation()` calls all three on every
    artifact and a crash inside a refusal is a refusal nobody reads.
    """

    def test_canonical_is_the_record_modules_canonical(self) -> None:
        # The wrapper exists so two languages can be compared on one fixture; if it ever stopped
        # forwarding, the fingerprint tests would still pass and the cross-language test would be
        # comparing `canonical` against itself.
        record = attest._record_module()
        assert attest.canonical(CONFIG) == record.canonical(CONFIG)

    def test_an_artifact_with_no_arm_block_is_refused_by_name(self) -> None:
        assert attest.differences({}, baseline_of()) == [
            "memoryArmConfig: the artifact carries no arm configuration, so no input can be compared"
        ]

    def test_the_three_diagnoses_survive_a_baseline_with_no_arm_block(self) -> None:
        # `{}` is the shape a baseline written by an older tool has. The diagnosis is empty and the
        # fingerprint still decides `matched`, which is the division of labour this module documents.
        assert attest.condition_differences(artifact(CONFIG), {}) == []
        assert attest.unprojected_differences(artifact(CONFIG), {}) == []
        assert attest.presence_differences(artifact(CONFIG), {}) == []

    def test_the_three_diagnoses_survive_an_artifact_with_no_arm_block(self) -> None:
        assert attest.condition_differences({}, baseline_of()) == []
        assert attest.unprojected_differences({}, baseline_of()) == []
        assert attest.presence_differences({}, baseline_of()) == []

    def test_a_condition_the_artifact_moves_is_a_departure_and_not_a_gap(self) -> None:
        # The mirror of the spelling case: the artifact says `layered` where the record's silence says
        # `raw`, so something moved and `condition_differences()` is the list a declaration may name.
        reading = attest.attestation(artifact({**CONFIG, "resolution": "layered"}), baseline_of(CONFIG))
        assert reading["predates"] == []
        assert any(line.startswith("resolution:") for line in reading["differences"])

    def test_a_declaration_with_nothing_to_explain_prints_the_fallback(self) -> None:
        # Not an empty body: the reader has to know the file was refused for a reason the two lists do
        # not name, rather than because the text was truncated.
        reading = attest.declared_attestation(artifact(CONFIG), baseline_of(), [])
        text = attest.declaration_refusal(reading, pathlib.Path("tools/arm-config-baseline.json"))
        assert "no difference to explain, and nothing declared" in text
