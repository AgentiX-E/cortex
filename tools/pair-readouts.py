"""Pair two readout artifacts question by question and report McNemar.

The two arms were dispatched at the same commit, over the same sampler and the same
repetition count, so the only thing that differs between them is the option under test.
A comparison of two accuracy percentages would treat them as independent samples; they
are not, because both answered the same 200 questions with the same reader. The paired
table is the measurement, and the two percentages are a summary of it.
"""

import json
import math
import sys


def load(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def paired(control_path, treatment_path):
    control = load(control_path)
    treatment = load(treatment_path)
    left = {row["questionId"]: row for row in control["roster"]}
    right = {row["questionId"]: row for row in treatment["roster"]}

    only_left = sorted(set(left) - set(right))
    only_right = sorted(set(right) - set(left))
    if only_left or only_right:
        raise SystemExit(
            "the two rosters are not the same population: "
            f"{len(only_left)} only in control, {len(only_right)} only in treatment. "
            "A paired test on different questions is an unpaired test wearing a table."
        )

    both = 0
    only_control = 0
    only_treatment = 0
    gained, lost = [], []
    by_capability = {}
    for question_id in sorted(left):
        a = bool(left[question_id]["correct"])
        b = bool(right[question_id]["correct"])
        capability = left[question_id]["capability"]
        bucket = by_capability.setdefault(capability, {"n": 0, "control": 0, "treatment": 0, "gained": 0, "lost": 0})
        bucket["n"] += 1
        bucket["control"] += int(a)
        bucket["treatment"] += int(b)
        if a and b:
            both += 1
        elif a:
            only_control += 1
            lost.append(question_id)
        elif b:
            only_treatment += 1
            gained.append(question_id)
            bucket["gained"] += 1
        if a and not b:
            bucket["lost"] += 1

    # McNemar's exact test on the discordant pairs, because 200 questions over two
    # repetitions puts the discordant count well under the 25 where chi-square is safe.
    n = only_control + only_treatment
    if n == 0:
        p_value = 1.0
    else:
        tail = sum(math.comb(n, k) for k in range(min(only_control, only_treatment) + 1))
        p_value = min(1.0, 2 * tail / (2**n))

    return {
        "questions": len(left),
        "both_correct": both,
        "only_control": only_control,
        "only_treatment": only_treatment,
        "gained": gained,
        "lost": lost,
        "delta_questions": only_treatment - only_control,
        "control_accuracy": (both + only_control) / len(left),
        "treatment_accuracy": (both + only_treatment) / len(left),
        "mcnemar_exact_p": p_value,
        "by_capability": by_capability,
        "control_config": {
            key: control["config"].get(key)
            for key in ("indexEmbedding", "lexicalWeighting", "maxTurnChars", "relevanceTopK")
        },
        "treatment_config": {
            key: treatment["config"].get(key)
            for key in ("indexEmbedding", "lexicalWeighting", "maxTurnChars", "relevanceTopK")
        },
        "control_generated": control.get("generatedAt"),
        "treatment_generated": treatment.get("generatedAt"),
    }


def render(result):
    print(f"questions          {result['questions']}")
    print(f"both correct       {result['both_correct']}")
    print(f"control only       {result['only_control']}   {result['lost']}")
    print(f"treatment only     {result['only_treatment']}   {result['gained']}")
    print(
        f"delta              {result['delta_questions']:+d} questions "
        f"({result['control_accuracy']:.1%} -> {result['treatment_accuracy']:.1%})"
    )
    print(f"McNemar exact p    {result['mcnemar_exact_p']:.4g}")
    print()
    print(f"{'capability':11s} {'n':>4s} {'control':>8s} {'treatment':>10s} {'gained':>7s} {'lost':>5s}")
    for capability, row in sorted(result["by_capability"].items()):
        print(
            f"{capability:11s} {row['n']:4d} {row['control']:8d} {row['treatment']:10d} "
            f"{row['gained']:7d} {row['lost']:5d}"
        )
    print()
    print("control   config", json.dumps(result["control_config"]), result["control_generated"])
    print("treatment config", json.dumps(result["treatment_config"]), result["treatment_generated"])


if __name__ == "__main__":
    # `--json` is split off before the count check, because it used to be counted as a path: the flag
    # arrived as a fourth argument, the arity test rejected it, and the option could never be used. A
    # usage message that refuses its own documented flag is worse than no flag.
    arguments = [argument for argument in sys.argv[1:] if argument != "--json"]
    wants_json = len(arguments) != len(sys.argv) - 1
    if len(arguments) != 2:
        raise SystemExit("usage: pair-readouts.py control.json treatment.json [--json]")
    outcome = paired(arguments[0], arguments[1])
    render(outcome)
    if wants_json:
        print(json.dumps(outcome, indent=2))
