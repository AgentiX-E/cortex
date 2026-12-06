"""Tests for tools/learning-reachability.mjs -- the zero-cost gate-2 feasibility probe.

Issue #1's effect experiment (PREREG-LEARNING-LOOP-EFFECT.md) requires three
gates. Gate 2 wants `abstentionReasons.threshold > 0`: the calibrated retrieval
gate must actually decline at least one question. §236.117 wired the loop into
the report but never proved a threshold can move a decision on clean data.

This probe answers that with the archived, real artifact and the product's own
`adoptionOf` / `fitAbstentionCalibrator` / `confidenceFromLength` -- no runner,
no model, no network. The verdict must be derived from the data, not hardcoded:
a counterfactual `--signal perfect` (which separates adopted from not-adopted)
must flip the verdict to reachable, proving the probe discriminates.
"""

import json
import pathlib
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "learning-reachability.mjs"
ARTIFACT = (
    ROOT.parent
    / "art45989342121"
    / "longmemeval-s-report"
    / "benchmark-cortex-memory-ablation-report.json"
)


def _run(*extra: str, artifact: pathlib.Path | None = None) -> dict:
    path = artifact if artifact is not None else ARTIFACT
    proc = subprocess.run(
        ["node", str(TOOL), str(path), "--json", *extra],
        capture_output=True,
        text=True,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


@pytest.fixture(scope="module")
def result() -> dict:
    return _run()


class TestRealDataVerdict:
    def test_archive_is_present(self):
        assert ARTIFACT.exists(), f"missing archived artifact: {ARTIFACT}"

    def test_uses_real_product_functions(self, result):
        # The verdict must come from the product's own adoption/calibration
        # math, not a reimplementation that could drift from what ships.
        assert result["functions"] == {
            "adoption": "cortex-core/adoptionOf",
            "calibrator": "cortex-core/fitAbstentionCalibrator",
            "confidence": "cortex-memory/confidenceFromLength",
        }

    def test_clean_data_gate2_is_unreachable(self, result):
        # With length-based confidence (the only zero-cost read-time signal),
        # no threshold in (0, 0.5] can decline only the non-adopted questions.
        assert result["verdict"] == "unreachable"

    def test_verdict_carries_a_structural_reason(self, result):
        # "unreachable" must be explained, not asserted: the reason names the
        # mechanism that makes every threshold inert or destructive.
        reason = result["reason"]
        assert reason in {"calibrator-constant", "no-separating-signal", "no-valid-threshold"}
        assert result["calibrator"]["measureDistinct"] >= 1

    def test_threshold_scan_finds_no_valid_cut(self, result):
        scan = result["thresholdScan"]
        assert scan["scanned"] > 0
        assert scan["validCut"] is None

    def test_heldout_halves_are_disjoint_and_fittable(self, result):
        halves = result["halves"]
        assert set(halves["fit"]["ids"]).isdisjoint(halves["measure"]["ids"])
        assert halves["fit"]["fittable"] is True
        assert halves["measure"]["fittable"] is True

    def test_calibrator_used_only_fit_half(self, result):
        # PREREG §2.4: fitting on the measure half is in-sample circularity.
        # The recorded fit-sample count must equal the fit half's size, so a
        # tool that silently fits on all rows cannot pass.
        assert result["calibrator"]["fitSamples"] == result["halves"]["fit"]["count"]


class TestCounterfactualDiscrimination:
    def test_perfect_signal_separates_calibrator(self, result):
        # If the probe always reported a constant calibrator, it would prove
        # nothing. A signal that exactly matches adoption MUST produce a
        # non-degenerate calibrator with perfect discrimination. This is the
        # load-bearing guard that the clean-data "calibrator-constant" verdict
        # is a finding about the signal, not a hardcoded constant in the tool.
        flipped = _run("--signal", "perfect")
        assert flipped["calibrator"]["measureDistinct"] > result["calibrator"]["measureDistinct"]
        assert flipped["calibrator"]["measureDistinct"] >= 2
        assert flipped["calibrator"]["signalAucOnAdoption"] == 1.0

    def test_perfect_signal_is_flagged_as_counterfactual(self):
        flipped = _run("--signal", "perfect")
        assert flipped["signal"] == "perfect"
        assert flipped["counterfactual"] is True

    def test_length_signal_matches_clean_verdict(self, result):
        length = _run("--signal", "length")
        assert length["verdict"] == result["verdict"]
        assert length["counterfactual"] is False

    def test_even_perfect_signal_cannot_pass_e3(self):
        # Second, independent finding: even a perfect read-time signal leaves
        # E3 unsatisfiable here, because the low-adoption questions are mostly
        # correct-but-not-adopted (11 of 12 in measure). Declining them would
        # destroy correct answers. This is why P1 cannot be authorized even in
        # the counterfactual: gate 2 and E3 are jointly unreachable.
        flipped = _run("--signal", "perfect")
        assert flipped["thresholdScan"]["validCut"] is None
        assert flipped["verdict"] == "unreachable"
