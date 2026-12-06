"""Tests for tools/learning-reachability.mjs -- the zero-cost gate-2 feasibility probe.

Issue #1's effect experiment (PREREG-LEARNING-LOOP-EFFECT.md) requires three
gates. Gate 2 wants `abstentionReasons.threshold > 0`: the calibrated retrieval
gate must actually decline at least one question. §236.117 wired the loop into
the report but never proved a threshold can move a decision on clean data.

This probe answers that with the product's own `adoptionOf` /
`fitAbstentionCalibrator` / `confidenceFromLength` -- no runner, model, or
network. These tests build a deterministic, in-repo artifact whose structure
mirrors the real archived finding (adoption independent of turn length; high
base rate; a correct-but-not-adopted minority), so the probe's algorithm is
verified in CI without depending on a gitignored 31 MB runner artifact. The
concrete numbers from the real 121-question artifact are recorded in
docs/AUDIT-LEARNING-GATE2-UNREACHABLE.md and PREREG §2.5.
"""

import json
import pathlib
import random
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "learning-reachability.mjs"


def _artifact(seed: int = 42, count: int = 121) -> dict:
    """Deterministic artifact: adoption is planted independent of turn length."""
    rng = random.Random(seed)
    questions, contexts = [], []
    for i in range(count):
        turns = []
        for j in range(6):
            pad = "x" * rng.choice([50, 200, 600, 1500, 2500])
            turns.append(f"[2023/05/20 (Sat) 03:5{j}] user: topic {j} {pad}")
        answer = rng.choice(["alpha", "beta", "gamma", "delta"])
        if rng.random() < 0.83:  # plant adoption independent of length
            k = rng.randrange(6)
            turns[k] = turns[k].replace(f"topic {k}", f"topic {k} answer {answer}")
        questions.append(
            {
                "questionId": f"synthetic-{i:04d}",
                "answer": answer,
                "correct": rng.random() < 0.86,
                "question": f"what is the answer about {answer}",
            }
        )
        contexts.append(turns)
    return {
        "dataset": "synthetic",
        "questions": questions,
        "ablation": {"featureRetrievedContexts": contexts},
    }


def _run(*extra: str, artifact: dict | None = None) -> dict:
    payload = artifact if artifact is not None else _artifact()
    proc = subprocess.run(
        ["node", str(TOOL), "/dev/stdin", "--json", *extra],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


@pytest.fixture(scope="module")
def result() -> dict:
    return _run()


class TestRealFunctionProvenance:
    def test_uses_real_product_functions(self, result):
        # The verdict must come from the product's own adoption/calibration
        # math, not a reimplementation that could drift from what ships.
        assert result["functions"] == {
            "adoption": "cortex-core/adoptionOf",
            "calibrator": "cortex-core/fitAbstentionCalibrator",
            "confidence": "cortex-memory/confidenceFromLength",
        }


class TestCleanDataVerdict:
    def test_clean_data_gate2_is_unreachable(self, result):
        # Length-based confidence is uncorrelated with adoption, so no threshold
        # in (0, 0.5] can decline only non-adopted questions.
        assert result["verdict"] == "unreachable"

    def test_verdict_carries_a_structural_reason(self, result):
        reason = result["reason"]
        assert reason in {"calibrator-constant", "no-separating-signal", "no-valid-threshold"}
        assert result["calibrator"]["measureDistinct"] >= 1

    def test_structural_reason_is_calibrator_constant(self, result):
        # The root cause is a degenerate calibrator (slope -> 0, base rate out),
        # not a threshold-scan artifact.
        assert result["reason"] == "calibrator-constant"
        assert result["calibrator"]["measureDistinct"] == 1

    def test_signal_is_at_chance_level(self, result):
        # No zero-cost read-time signal can predict adoption; AUC near 0.5.
        assert 0.35 <= result["calibrator"]["signalAucOnAdoption"] <= 0.65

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
        assert result["calibrator"]["fitSamples"] == result["halves"]["fit"]["count"]


class TestCounterfactualDiscrimination:
    def test_perfect_signal_separates_calibrator(self, result):
        # If the probe always reported a constant calibrator, it would prove
        # nothing. A signal equal to adoption MUST separate perfectly.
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
        # E3 unsatisfiable, because low-adoption questions include correct ones
        # that must not be declined. Gate 2 and E3 are jointly unreachable.
        flipped = _run("--signal", "perfect")
        assert flipped["thresholdScan"]["validCut"] is None
        assert flipped["verdict"] == "unreachable"


class TestDeterminism:
    def test_same_artifact_same_verdict(self):
        a = _run(artifact=_artifact(seed=7))
        b = _run(artifact=_artifact(seed=7))
        assert a == b

    def test_a_different_seed_still_reaches_same_structural_class(self):
        # The structural finding is not an artifact of one seed: adoption
        # independence of length keeps the verdict unreachable for any
        # deterministic planting (the reason may be constant calibrator or a
        # non-separating signal, both structural).
        other = _run(artifact=_artifact(seed=123))
        assert other["verdict"] == "unreachable"
        assert other["reason"] in {"calibrator-constant", "no-separating-signal"}
        assert other["thresholdScan"]["validCut"] is None
