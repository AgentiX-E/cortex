"""A projection prices the rendering the dispatch will run, not another one's cache mix.

## The defect this file is written against

`spend-baseline.json` is the record of **one** billed dispatch: `42467`, four passes, rendered at
`raw`. The file-scaled branch of `spend-projection.mjs` scales that shape by question and repetition
counts, which is exact on both axes and says nothing about the third one -- the rendering.

The third axis is not proportional, and §236.150 measured it rather than argued it:

| per question per pass | `42467` (**raw**) | `48098500569` (**layered**) |
| --------------------- | ----------------: | --------------------------: |
| prompt tokens         |            13,617 |                    **8,821** |
| prefix-cache hit rate |            96.0 % |                  **76.9 %** |
| completion tokens     |             1,146 |                       1,049 |

Prompt tokens fell 35 % and the **bill rose 20 %** (projected 14.26, paid 17.97), because a cached
input token costs 0.2 CNY/M and an uncached one costs 2 -- the quantity that decides the bill is the
*uncached* share, and `layered` prints each question's room by form, which cuts the common prefix
between questions into pieces. A projection that scales one rendering's token totals by question
count therefore prints a confident number for a dispatch it never measured, in the direction that
matters: it understates the run.

## The rule these tests assert

**A rendering is priced only from a bill rendered at that rendering.** The baseline carries one
shape per rendering the product can run (`renderings.shapes`), a projection that does not say which
one it prices is refused rather than defaulted, and a capability-scoped bill prices only its own
rendering -- the same rule §236.147 applied to models, one axis over.

## Why `raw` is not allowed to be the absent default

The instrument's unnamed state *was* `raw` for months, and that is exactly how `48098500569`'s
predecessor -- a control run -- was priced and then published as if it were the arm. An unnamed
rendering is not evidence about any rendering, so absence answers `null` for a scoped bill and a
refusal for a file-scaled one. The floor and its `LOWER BOUND` label are the honest fallbacks, and
the dispatch gate already knows what to do with them.
"""

import json
import pathlib
import re
import subprocess

import pytest

REPO = pathlib.Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "spend-projection.mjs"
BASELINE = REPO / "tools" / "spend-baseline.json"


def _baseline() -> dict:
    return json.loads(BASELINE.read_text(encoding="utf-8"))


def _shapes() -> dict:
    return (_baseline().get("renderings") or {}).get("shapes") or {}


def _cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["node", str(TOOL), *args], capture_output=True, text=True)


def _run_js(body: str) -> subprocess.CompletedProcess:
    script = f"import * as mod from {json.dumps(TOOL.as_uri())};\n{body}"
    return subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)


def _rendering_modes() -> list[str]:
    """The renderings the product can run, read from the type rather than from this file's list.

    A fourth rendering cannot be added to the renderer and escape the bill: the union is where it
    appears first, and the completeness test below fails in the change that adds it.
    """
    source = (REPO / "packages/cortex-memory/src/resolution.ts").read_text(encoding="utf-8")
    match = re.search(r"export type ResolutionMode =([^;]+);", source)
    assert match is not None, "`ResolutionMode` is not where this test reads it"
    return re.findall(r"'(\w+)'", match.group(1))


class TestTheBaselineBillsEveryRendering:
    def test_the_shapes_cover_exactly_the_renderings_the_product_can_run(self):
        shapes = _shapes()
        assert sorted(shapes) == sorted(_rendering_modes()), (
            'a rendering with no billed shape would be projected from another rendering\'s cache '
            'mix, which is the 20.6% understatement section 236.150 measured'
        )

    def test_each_shape_is_internally_consistent(self):
        for name, shape in _shapes().items():
            assert isinstance(shape["questions"], int) and shape["questions"] > 0, name
            assert isinstance(shape["runs"], int) and shape["runs"] > 0, name
            for key in ("promptTokens", "cacheHitPromptTokens", "completionTokens"):
                assert isinstance(shape[key], int) and shape[key] > 0, f"{name}.{key}"
            assert shape["cacheHitPromptTokens"] <= shape["promptTokens"], (
                f'{name}: a cache hit cannot be larger than the prompt it is a hit on'
            )
            assert isinstance(shape["source"], str) and shape["source"] != "", (
                f'{name}: a shape without its dispatch is a number nobody can check'
            )

    def test_the_raw_shape_is_the_files_own_bill_and_not_a_second_copy_of_it(self):
        """`raw` is `42467`, which is what the top-level block already records.

        Two copies of one bill that can disagree is the defect `arm-adoptions.json` exists to avoid
        one layer over; here the copy is asserted rather than trusted, so a refresh that moved one
        and not the other is a red build.
        """
        raw = _shapes()["raw"]
        baseline = _baseline()
        assert raw["promptTokens"] == baseline["llmUsage"]["promptTokens"]
        assert raw["cacheHitPromptTokens"] == baseline["llmUsage"]["cacheHitPromptTokens"]
        assert raw["completionTokens"] == baseline["llmUsage"]["completionTokens"]
        assert raw["questions"] == baseline["questionCount"]
        assert raw["runs"] == baseline["runs"]
        assert raw["source"] == baseline["runId"]

    def test_the_layered_shape_is_the_four_pass_arm_that_billed_it(self):
        """The five numbers of the compact contract's first full pass, pinned so a refresh is a decision.

        They are not a sample: 500 questions x 4 passes, both arms and the judge, which is what the
        dispatch priced. The shape was `48098500569` (17,642,247 / 13,566,241 / 2,097,265) until the
        `evidence-blocks-compact` adoption superseded the contract it billed. It was first refreshed
        to the same contract's *repeat* pass `51794300574` (16,336,356 / 15,265,957 / 1,600,328,
        9.99 CNY, 93.4% hit); that warm shape let the round-164 room-trim dispatch through and it
        died 402 at call 4018, because a changed prompt pays the cold fill. The shape is now that
        contract's **first** pass, `51767211533` (13.23 CNY, 82.2% hit), whose arithmetic the pair
        evidence already carries. Section 21 of `COST-AND-ACCURACY.md` is the record.
        """
        layered = _shapes()["layered"]
        assert layered["source"] == "51767211533"
        assert layered["questions"] == 500
        assert layered["runs"] == 4
        assert layered["promptTokens"] == 16_382_777
        assert layered["cacheHitPromptTokens"] == 13_459_180
        assert layered["completionTokens"] == 1_562_964

    def test_the_two_shapes_are_not_proportional(self):
        """The reason the shape is not derived from the file average.

        Under the pre-compact contract `layered` spent **less** prompt and was billed **more**
        (17.16 against 14.26): the uncached share costs 2 CNY/M and it went from 1.08M to 4.08M
        while the total fell. Under the compact contract at its first pass the totals fell in every
        column -- 13.23 against 14.26 -- and the ratios still do not agree: `layered` is 0.60x of
        `raw`'s prompt, 0.68x of its completion, and its uncached **share** (17.8%) is 4.5x `raw`'s
        (4.0%). No single factor converts one shape into the other, which is what a test comparing
        prompt totals alone would have certified.
        """
        raw, layered = _shapes()["raw"], _shapes()["layered"]
        assert layered["promptTokens"] < raw["promptTokens"]
        prompt_ratio = layered["promptTokens"] / raw["promptTokens"]
        completion_ratio = layered["completionTokens"] / raw["completionTokens"]
        assert abs(prompt_ratio - completion_ratio) > 0.05, (prompt_ratio, completion_ratio)
        raw_miss_share = (raw["promptTokens"] - raw["cacheHitPromptTokens"]) / raw["promptTokens"]
        layered_miss_share = (
            layered["promptTokens"] - layered["cacheHitPromptTokens"]
        ) / layered["promptTokens"]
        assert layered_miss_share > raw_miss_share * 1.4, (layered_miss_share, raw_miss_share)


class TestTheProjectionUsesTheShapeItWasAskedFor:
    def test_a_layered_cli_dispatch_is_priced_from_the_layered_shape(self):
        result = _cli("--report", str(BASELINE), "--rendering", "layered", "--limit", "500", "--runs", "4")
        assert result.returncode == 0, result.stderr
        assert "13.23" in result.stdout, result.stdout
        assert "51767211533" in result.stdout, 'the log has to name the bill it priced'
        assert "14.26" not in result.stdout

    def test_a_raw_cli_dispatch_is_priced_from_the_raw_shape(self):
        result = _cli("--report", str(BASELINE), "--rendering", "raw", "--limit", "500", "--runs", "4")
        assert result.returncode == 0, result.stderr
        assert "14.26" in result.stdout, result.stdout
        assert "42467" in result.stdout

    def test_the_two_renderings_differ_by_more_than_rounding(self):
        raw = _cli("--report", str(BASELINE), "--rendering", "raw", "--limit", "500", "--runs", "4")
        layered = _cli("--report", str(BASELINE), "--rendering", "layered", "--limit", "500", "--runs", "4")
        assert raw.returncode == 0 and layered.returncode == 0
        raw_total = float(re.search(r"TOTAL\s+([\d.]+) CNY", raw.stdout).group(1))
        layered_total = float(re.search(r"TOTAL\s+([\d.]+) CNY", layered.stdout).group(1))
        # The compact contract's first pass is 1.03 CNY under the raw shape (13.23 against 14.26):
        # the gap narrowed and changed sign, and the property this holds is that the two prices are
        # not the same number read twice.
        assert abs(layered_total - raw_total) > 1.0

    def test_a_projection_that_does_not_say_which_rendering_is_refused(self):
        """Not defaulted to `raw`, and not defaulted to the registered rendering either.

        The default is the defect: `raw` was the instrument's unnamed state while the registered arm
        was `layered`, and every control run in that window priced itself as the arm.
        """
        result = _cli("--report", str(BASELINE), "--limit", "500", "--runs", "4")
        assert result.returncode != 0
        assert "REFUSED" in result.stdout, result.stdout
        assert "raw" in result.stdout and "layered" in result.stdout

    def test_a_rendering_the_baseline_does_not_bill_is_refused_by_name(self):
        result = _cli("--report", str(BASELINE), "--rendering", "form", "--limit", "500", "--runs", "4")
        assert result.returncode != 0
        assert "form" in result.stdout
        assert "raw" in result.stdout and "layered" in result.stdout

    def test_an_artifact_that_names_its_own_rendering_needs_no_flag_and_accepts_it(self):
        """The artifact path: `llmUsage` **is** that run's shape, so the flag is redundant.

        A flag that disagreed with the artifact would be a claim the file cannot support, so the two
        are compared when both are present rather than one silently winning.
        """
        artifact = REPO / "tools" / "__tests__" / "fixtures" / "spend-projection-42467.json"
        assert artifact.exists(), "the archived 42467 projection fixture is missing"
        bare = _cli("--report", str(artifact), "--limit", "500", "--runs", "4")
        assert bare.returncode == 0, bare.stderr
        assert "14.26" in bare.stdout
        agreed = _cli("--report", str(artifact), "--rendering", "raw", "--limit", "500", "--runs", "4")
        assert agreed.returncode == 0, agreed.stderr
        assert agreed.stdout.splitlines()[0] == bare.stdout.splitlines()[0]
        disagreed = _cli("--report", str(artifact), "--rendering", "layered", "--limit", "500", "--runs", "4")
        assert disagreed.returncode != 0, (
            'an artifact records the rendering it ran; a flag that contradicts it is a dispatch '
            'priced from two different claims'
        )
        assert "REFUSED" in disagreed.stdout


class TestAScopedBillPricesOnlyItsOwnRendering:
    BASELINE = BASELINE

    def _run(self, *args):
        return _cli("--report", str(self.BASELINE), "--limit", "0", *args)

    def test_the_bill_still_prices_the_rendering_it_was_rendered_at(self):
        result = self._run("--capability", "MR", "--runs", "2", "--rendering", "raw")
        assert result.returncode == 0, result.stderr
        assert "Measured spend for capability MR" in result.stdout
        assert "5.87" in result.stdout

    def test_a_layered_request_is_a_floor_because_the_bill_is_raw(self):
        """`MR`'s 5.87 was billed before `45543010618` adopted the form list (§13.348.2).

        The rate is 0.0243 at **raw**'s cache mix. `layered` pays for 3.7x the uncached input, so
        printing 5.87 under `Measured spend` for a layered dispatch would be §236.147's defect one
        axis over -- a bill that prices a run it never measured.
        """
        result = self._run("--capability", "MR", "--runs", "2", "--rendering", "layered")
        assert result.returncode == 0, result.stderr
        assert "Measured spend" not in result.stdout
        assert "LOWER BOUND" in result.stdout

    def test_a_bill_that_does_not_name_its_rendering_prices_nothing(self):
        body = (
            "const out = mod.measuredScopedCost({"
            "capability: ['MR'],"
            "census: {MR: 121},"
            "runs: 2,"
            "capabilityRates: {measured: {MR: {billedCny: 5.87, billedQuestions: 121, billedRuns: 2,"
            " source: 'a bill from before the field', model: 'deepseek-chat'}}},"
            "model: 'deepseek-chat',"
            "rendering: 'raw'"
            "});\nprocess.stdout.write(JSON.stringify(out));"
        )
        result = _run_js(body)
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout) is None, (
            'absence is a dated claim about `raw` everywhere else, but a bill is not a condition '
            'table: a bill that does not say which rendering it covers is evidence of neither'
        )

    def test_a_named_rendering_and_a_bill_that_names_another_answers_null(self):
        body = (
            "const out = mod.measuredScopedCost({"
            "capability: ['MR'],"
            "census: {MR: 121},"
            "runs: 2,"
            "capabilityRates: {measured: {MR: {billedCny: 5.87, billedQuestions: 121, billedRuns: 2,"
            " source: 'a bill', model: 'deepseek-chat', rendering: 'layered'}}},"
            "model: 'deepseek-chat',"
            "rendering: 'raw'"
            "});\nprocess.stdout.write(JSON.stringify(out));"
        )
        result = _run_js(body)
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout) is None


class TestTheLogNamesTheShape:
    def test_the_describe_line_names_the_rendering_and_the_bill(self):
        result = _cli("--report", str(BASELINE), "--rendering", "layered", "--limit", "500", "--runs", "4")
        assert result.returncode == 0, result.stderr
        assert "rendering: layered" in result.stdout
        assert "51767211533" in result.stdout

    def test_an_artifact_projection_says_which_rendering_it_read(self):
        artifact = REPO / "tools" / "__tests__" / "fixtures" / "spend-projection-42467.json"
        result = _cli("--report", str(artifact), "--limit", "500", "--runs", "4")
        assert result.returncode == 0, result.stderr
        assert "rendering: raw" in result.stdout
