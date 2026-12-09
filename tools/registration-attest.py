#!/usr/bin/env python3
"""Does this artifact describe the configuration the project registers?

## The defect this file exists for

Section 13.336 adopted a six-route character-room allocation. It moved `docs/PREREGISTRATION` §10.3,
`tools/dispatch-cortex-memory-ab.py`'s `INPUTS`, and `tools/arm-config-baseline.json`, which
`--record` had just rewritten from the run that carried the allocation (`42533236864`). Three files
agreeing is what the project calls a registration.

Nothing else moved. `cortex-docs/evidence/longmemeval/cost.json`, `evidence-budget.json`,
`categories.json` and `frontier.json#shipping` still named `42355323615` -- the *pre-adoption* room
map -- and four acceptance rows read them. Two consequences, of different sizes:

| row | what it printed | what the registered configuration reads | size |
| --- | ---: | ---: | ---: |
| `C1` prompt tokens per question | 12,137 | **9,201** | **24.2% of the bill** |
| `S1` overall, four-repetition mean | 91.95% | 91.05% | 0.90 points |

The accuracy difference is smaller than the span three draws of the *predecessor* configuration
produced (§13.336.1: 91.95 / 91.65 / 91.05), so it is not an effect and no capability changed. The
bill difference is not noise in any frame: it is the axis the adoption was for, and the matrix was
overstating it by a quarter.

This is §2.2's defect class one axis further. There the rows read a configuration that no longer
ships; there the attestation named how the number was computed (`accuracySource`, `runs`) and which
arm *label* it came from. A label is not a configuration. `S1`'s own note says the label "cannot
silently resolve to an older file", and it resolved to one anyway, because the label `route-room`
was still present and still pointed at the room map §13.336 had replaced.

## What an attestation has to compare

The value both sides can compute without a fourth copy of the numbers: `memoryArmConfig`, which every
artifact carries and which the baseline records verbatim. `fingerprint()` hashes it canonically, so
the comparison is one string, and `differences()` projects it through `arm-config-record.py`'s
`PROJECTED` table, so a failure names the dispatch inputs rather than a hash.

Two consumers:

- `cost-ledger.py`, `evidence-budget.py` and `capability-ledger.py` refuse `--write` from an artifact
  whose fingerprint is not the baseline's. An evidence file that describes a configuration nobody
  registers is the file the acceptance matrix reads, so that is the boundary that has to be closed.
- `acceptance.ts` compares a row's `configurationFingerprint` against the baseline's with an
  `equalsFrom` clause, so a row goes `stale` the moment the two disagree -- which is a state the
  build reports, rather than a number it publishes.

## What this does not claim

It does not say the registered configuration is the best one, or that a matching artifact is a *good*
measurement. It says the artifact is a measurement of the configuration the project registers, which
is the only thing an acceptance row is entitled to assume.

Usage:

    python3 tools/registration-attest.py path/to/report.json
    python3 tools/registration-attest.py path/to/report.json --json
    python3 tools/registration-attest.py path/to/report.json --baseline other.json
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASELINE = ROOT / "tools" / "arm-config-baseline.json"
RECORD = ROOT / "tools" / "arm-config-record.py"


def _record_module():
    """`arm-config-record.py`, loaded by path.

    The projection is defined in exactly one place and this file does not restate it: a second
    `PROJECTED` table would be a second answer to "which fields are configuration", and the class of
    defect this tool exists for is two documents that agree with each other and disagree with the run.
    """
    spec = importlib.util.spec_from_file_location("arm_config_record", RECORD)
    if spec is None or spec.loader is None:  # pragma: no cover - a missing file is a broken checkout
        raise SystemExit(f"cannot load {RECORD}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def canonical(config: object) -> str:
    """The artifact's configuration as one string, with no formatting left to disagree about.

    Defined in `arm-config-record.py` and delegated here, because that file already owns the
    artifact-to-configuration knowledge and a second definition would be the class of defect this tool
    exists for. `efficiency-frontier.mjs` reimplements it in nine lines, and
    `tools/__tests__/test_registration_attest.py` pins the two to the same output on a shared fixture:
    a fingerprint two languages compute differently is worse than no fingerprint.
    """
    return _record_module().canonical(config)


def fingerprint(config: object) -> str:
    """`sha256:<hex>` over `canonical(config)`.

    The prefix is not decoration. The baseline carries `datasetFingerprint` in the same spelling, so a
    reader who sees one without the other can tell that the algorithm is stated rather than implied.
    """
    return _record_module().fingerprint(config)


VALUE = "value"
"""A field both documents carry, spelled differently: the dispatch moved it, and a declaration may name it."""

VOCABULARY = "vocabulary"
"""A field one document carries and the other does not: the arm did not move, the words did.

The distinction is not cosmetic. `attestation()['differences']` is the list `declared_attestation()`
offers a writer as declarable, and a declaration is a claim about a run that happened -- "this dispatch
sent a different value for this input". A field one document cannot spell supports no such claim: the
dispatch sent nothing, because the record had no name for it yet. `§236.152` left this as debt item one,
with a reproduction: `44017278305` against the re-recorded baseline yields six lines, all vocabulary, all
offered as declarable, and "declaring them is writing a false departure record".
"""


def differences(report: dict, baseline: dict) -> list[str]:
    """Every dispatch input whose recorded value and applied value disagree, in either direction.

    Values only. The key sets are compared as **values wherever both sides can speak**, and where one
    side cannot, the field is a vocabulary gap rather than a departure -- `presence_differences()` names
    those, at the level of the configuration field, because that is the level a reader re-records.
    `unprojected_differences()` catches a class the projection cannot express, so `differences()` plus
    `presence_differences()` plus `unprojected_differences()` leaves no field in `memoryArmConfig`
    unexamined -- the property that makes a non-empty fingerprint impossible to refuse silently.

    `TABLE_ONLY` is not consulted: those keys are dispatch-only by construction and neither side of this
    comparison can carry them.
    """
    if not isinstance(report.get("memoryArmConfig"), dict):
        return [
            "memoryArmConfig: the artifact carries no arm configuration, so no input can be compared"
        ]
    record = _record_module()
    recorded = baseline.get("dispatch")
    if not isinstance(recorded, dict):
        # A record with no projection cannot diagnose anything, and it is not a match either -- `matched`
        # is decided by the fingerprint, so this returns the one thing it can say truthfully rather than
        # an empty list a caller would read as agreement.
        return ["dispatch: the registration record carries no projected dispatch block, so no input can be compared"]
    ran = record.project(report)
    found: list[str] = []
    for name in sorted(set(recorded) | set(ran)):
        if name in record.FIXED:
            # Projected out of the artifact and fixed outside the dispatch, so neither side of *this*
            # comparison can carry it. `arm-config-record.py --check` owns the direction that has to
            # still hold -- the table must not have started sending it -- and asserts it there.
            continue
        if name not in ran:
            # The artifact's projection has no entry, which happens exactly when its configuration field
            # is absent (`project()` skips absent fields). That is a gap in the configuration's
            # vocabulary, and `presence_differences()` names it on the field that caused it -- which is
            # the key a reader re-records. Reporting it here as well would give the same fact two names
            # and offer the input name as something `--departs` could reach.
            continue
        if name not in recorded:
            # Different from the branch above: the artifact's configuration carries the field, and the
            # *record's dispatch block* has no entry for it, because that block is a projection written
            # by the `PROJECTED` table as it stood then. The configuration agrees (this branch does not
            # move the fingerprint) and the diagnosis is about the record's completeness, so it stays a
            # line here rather than a gap: nothing is missing from either document's vocabulary.
            found.append(
                f"{name}: the artifact applied {ran[name]!r} and the baseline records no value for "
                "it, which means the baseline predates the input"
            )
            continue
        if recorded[name] != ran[name]:
            found.append(
                f"{name}: the baseline records {recorded[name]!r} and this artifact applied "
                f"{ran[name]!r}"
            )
    found.extend(condition_differences(report, baseline))
    return found


def condition_differences(report: dict, baseline: dict) -> list[str]:
    """The conditions whose value moved, compared the way the run-level instrument compares them.

    `arm-config-record.py`'s `conditions()` is `readout-arm-run.py`'s `REGISTERED_CONDITIONS`, which
    says three things this comparison needs and `PROJECTED` cannot express: the artifact's field name,
    the **registered value**, and the rule that a side omitting the field reads as that value. The rule
    is what makes a control run comparable with a record written before the field existed -- the
    writer spells `conflicts: false` on every run from §13.352 onwards and nothing on the runs before
    it, so treating absence as "different" would report a departure on every artifact older than the
    field, and treating it as "the same as whatever this artifact says" would report none.
    """
    record = _record_module()
    config = report.get("memoryArmConfig")
    if not isinstance(config, dict):
        return []
    registered_config = baseline.get("memoryArmConfig")
    if not isinstance(registered_config, dict):
        return []
    found: list[str] = []
    for field, registered in sorted(record.conditions().items()):
        # The artifact's side of the comparison reads absence as the value the run actually applied, which
        # is the registered value for eight of the nine conditions and `raw` for `resolution` (§236.152):
        # reading that one as the registered rendering is what published a control as the arm.
        # Both sides read absence the same way, and they have to: absence in *either* document means the
        # value that preceded the field, so a record written before `resolution` existed describes a run
        # that rendered `raw` -- not one that rendered whatever the field is registered at today.
        applied = config.get(field, record.condition_absence(field, registered))
        was = registered_config.get(field, record.condition_absence(field, registered))
        if applied != was:
            found.append(
                f"{field}: the baseline reads {was!r} and this artifact applied {applied!r} -- a "
                f"condition, whose registered value is {registered!r}"
            )
    return found


def unprojected_differences(report: dict, baseline: dict) -> list[str]:
    """What moved outside the projection, when the projection found nothing -- never an empty diagnosis.

    A false `matched` with an empty `differences()` is the one output this tool must not produce: the
    refusal's whole purpose is to name the section that moved, and the fingerprint is computed over a
    block whose **key set grows by design**. So when the projected inputs and the conditions all agree
    and the hash still differs, the cause is a value in the part of the block neither covers.

    A **presence** difference is not that cause and is no longer reported here. The three shapes this
    function used to enumerate were "artifact carries, record does not", "record carries, artifact does
    not", and "both carry, values differ"; the first two are `presence_differences()`, because they are
    not values that moved and a caller reading this list as declarable would file a departure for an
    input no dispatch sent (§236.152's debt item one, and the class `VocabularyGap` in the tests).
    `census` stays excluded for the reason it always was: two runs of one configuration disagree there
    by design.
    """
    config = report.get("memoryArmConfig")
    registered_config = baseline.get("memoryArmConfig")
    if not isinstance(config, dict) or not isinstance(registered_config, dict):
        return []
    record = _record_module()
    found: list[str] = []
    for field in sorted(set(config) & set(registered_config)):
        # `census` joins the two: a field counted after the run is a measurement of that run, so two
        # artifacts of one configuration differ there by design. Reporting it as a departure would make
        # every re-run a departure and the declaration mechanism unusable.
        if record.classification(field) in ("projected", "condition", "census"):
            continue
        if config[field] != registered_config[field]:
            found.append(
                f"{field}: the record carries {registered_config[field]!r} and this artifact applied "
                f"{config[field]!r} -- outside the projection and not a condition, so only the "
                "fingerprint sees it"
            )
    return found


def presence_differences(report: dict, baseline: dict) -> list[dict]:
    """The fields one document carries and the other does not, and which document is behind.

    `behind` is the whole point. The two directions have two repairs and neither is `--departs`:

    | `behind` | what it means | repair |
    | --- | --- | --- |
    | `record` | the artifact carries a field the record cannot spell | `arm-config-record.py --record` in the change that adopts it |
    | `artifact` | the record carries a field this artifact cannot spell | read an artifact written after the record, or re-record from one |

    `census` fields are skipped in both directions, on the rule that predates this function: a field
    counted after the run says nothing about either document's age. A field no class covers is reported
    as `undecided` rather than dropped -- `--record` refuses such a field, and a gap reported with a
    class of `undecided` sends the reader to `UNPROJECTED`, which is where the repair is.

    A **condition** needs one more decision, because its absence carries a value (`resolution`: silence
    reads as `raw`). Two cases, and the second is why this function reports rather than skips:

    - the value one document spells disagrees with what the other's silence reads as: that is a
      departure, and `condition_differences()` owns it. Listing it here as well would put one fact in
      both lists -- the declarable one and the one no declaration reaches.
    - the value one document spells **is** what the other's silence reads as: the two agree on every
      input and differ only in whether they have a word for it. Skipping it left the refusal naming
      nothing at all -- silently, because `matched` is decided by the fingerprint and the fingerprint
      covers the key set. `46205814373` is that shape: a `raw` artifact read against the record written
      before `resolution` existed. The gap is still a gap, with the repair the vocabulary has.
    """
    config = report.get("memoryArmConfig")
    registered_config = baseline.get("memoryArmConfig")
    if not isinstance(config, dict) or not isinstance(registered_config, dict):
        return []
    record = _record_module()
    found: list[dict] = []
    for field in sorted(set(config) - set(registered_config)):
        kind = record.classification(field) or "undecided"
        # A census the record predates is an instrument added after the record, not a configuration the
        # run moved: `selfIndex` and `admission` were both added that way, and reporting them would put
        # two lines about counting on every refusal that is actually about a dispatch input.
        if kind == "census":
            continue
        # A condition whose value disagrees with what the record's silence reads as is a departure, and
        # `condition_differences()` owns it: listing it here as well would put one fact in both lists --
        # the declarable one and the one no declaration reaches. A condition that **agrees** with what
        # silence reads as is a gap in spelling, and dropping it left the fingerprint difference with no
        # line at all.
        if record.absence_is_a_value(field, config[field]):
            continue
        found.append({
            "field": field,
            "origin": VOCABULARY,
            "behind": "record",
            "kind": kind,
            "line": (
                f"{field}: this artifact spells out {config[field]!r}, which is what the record's silence "
                "already means -- the fingerprint covers the key set as well as the values, so the two "
                "differ while agreeing on every input, and no declaration can name a field that did not "
                "move"
                if kind == "condition" else
                f"{field}: this artifact carries {config[field]!r} and the record does not -- classified "
                f"`{kind}`, so the record predates the field and no declaration can name it"
            ),
        })
    for field in sorted(set(registered_config) - set(config)):
        kind = record.classification(field) or "undecided"
        if kind == "census":
            continue
        # The mirror of the first loop: a condition whose registered value disagrees with what this
        # artifact's silence reads as is a departure, and the departure is the line worth printing.
        if record.absence_is_a_value(field, registered_config[field]):
            continue
        found.append({
            "field": field,
            "origin": VOCABULARY,
            "behind": "artifact",
            "kind": kind,
            "line": (
                f"{field}: the record spells out {registered_config[field]!r}, which is what this "
                "artifact's silence already means -- the key set is part of the fingerprint, so the two "
                "differ while agreeing on every input, and no declaration can name a field that did not "
                "move"
                if kind == "condition" else
                f"{field}: the record carries {registered_config[field]!r} and this artifact does not -- "
                f"classified `{kind}`, so the artifact predates the field; nothing moved to declare"
            ),
        })
    return found


def attestation(report: dict, baseline: dict) -> dict:
    """The one object every caller needs: matched or not, why not, and the fingerprint either way.

    `matched` is decided by the fingerprint and **not** by `differences()`. The two can disagree in one
    direction only -- a field outside the projection -- and when they do, the fingerprint is the
    authority because it covers the whole configuration. Reporting the difference list beside it keeps
    the failure diagnosable without making the diagnosis the decision.

    Two diagnoses, because they have two repairs and only one of them is a declaration:

    - `differences` -- a value the dispatch moved. `declared_attestation()` may accept a declaration
      naming exactly these.
    - `predates` -- a field one document cannot spell, tagged with which document is behind. No
      declaration reaches these, so a writer that reads only the first list would file a departure for
      an input no dispatch sent.

    Between them the two lists leave no field of `memoryArmConfig` unnamed when the hash differs, which
    is the invariant that makes a refusal readable.
    """
    # `.get`, not `[...]`: this tool is also called on partial reports (a synthetic fixture, a smoke
    # artifact), and a `KeyError` there would be a crash where the honest answer is "this is not the
    # registered configuration". A missing block hashes as `null`, which no recorded baseline carries.
    applied = fingerprint(report.get("memoryArmConfig"))
    registered = baseline.get("memoryArmConfigFingerprint")
    found = differences(report, baseline)
    # Computed unconditionally, unlike `unprojected_differences()`: a gap can sit beside a moved value
    # (an artifact from just after a field landed, on an arm that also departed), and a refusal that
    # named only the departure would send the reader to a declaration that leaves the gap unexplained.
    predates = presence_differences(report, baseline)
    if not found and applied != registered:
        # A refusal that names nothing is what this branch exists to make impossible. It fires when
        # the projected inputs and the conditions all agree and the block still hashes differently,
        # which is the shape a field addition takes: the arm did not move, the vocabulary did.
        found = unprojected_differences(report, baseline)
    return {
        "matched": applied == registered,
        "applied": applied,
        "registered": registered,
        "run": baseline.get("run"),
        "adoptedBy": baseline.get("adoptedBy"),
        "differences": found,
        "predates": predates,
    }


def field_of(line: str) -> str:
    """The dispatch input a difference line names.

    Every line `differences()` and `condition_differences()` build starts with the input's name and a
    colon -- that format is this module's own, and it is the reason a declaration can be checked against a
    reading without a second projection: the reader that has to be convinced is the same one that wrote
    the line.
    """
    return line.split(':', 1)[0].strip()


def declared_attestation(report: dict, baseline: dict, declared) -> dict:
    """The attestation read the way a **departure** arm needs it read.

    ## Why this is a second function and not a flag on `attestation`

    `attestation()['matched']` is fingerprint equality, and it has to stay that way: the strict readers
    (`readout-arm-run.py --registration`, and the workflow step that gates on it) must keep refusing an
    artifact whose configuration moved. A row whose arm **is** a departure -- `S11` is `relevanceSignal:
    none` against a registration that records `retrieval-anchored` -- can never be byte-equal to the
    registration, so widening `matched` would trade one row's ability to write evidence for every row's
    ability to catch a drift.

    ## The three states, and why the third one is a refusal rather than a tolerance

    1. Every difference declared and every declared field moved -> `accepted`.
    2. A difference nobody named -> refused. This is the case the strict path already catches; the
       difference here is that the message can say which declaration was missing.
    3. A declared field that did **not** move -> refused. A declaration is a claim about a run that
       happened. Evidence that the input did not move makes the claim false, and a file carrying it would
       let a later reader believe a control was a treatment -- which no number in the file would
       contradict.
    """
    reading = attestation(report, baseline)
    moved = {field_of(line) for line in reading['differences']}
    names = list(declared)
    undeclared = [line for line in reading['differences'] if field_of(line) not in names]
    stale = [name for name in names if name not in moved]
    return {
        **reading,
        'declared': names,
        'undeclared': undeclared,
        'stale': stale,
        # A gap is a field that was not there to move, so any declaration naming one lands in `stale`
        # above -- which is why this flag is the near side of that rule and not a second rule. It is
        # carried separately because the *refusal* needs to say "no declaration covers this", and a
        # writer reading `stale` alone would try removing the entry and re-running, which leaves the
        # artifact exactly as unpublishable as it was.
        'accepted': bool(names) and not undeclared and not stale and not reading['predates'],
    }


def vocabulary_gap_lines(gaps: list[dict]) -> list[str]:
    """The half of a refusal that no declaration can answer, printed with the repair it does have.

    One block rather than a sentence per line, because the two repairs belong to the **direction** and
    not to the field: a reader with six of them from one direction needs one instruction, not six. The
    instruction is the whole value of the split -- before it, this list arrived under `differences` and
    the reader was told to add six `--departs` entries, which is a file that says a control was a
    treatment.
    """
    if not gaps:
        return []
    lines = ['  the vocabulary moved, and a declaration does not reach this:']
    lines.extend(f"    {gap['line']}" for gap in gaps)
    behind = {gap["behind"] for gap in gaps}
    if "record" in behind:
        lines.append(
            "    the record predates these fields -- `arm-config-record.py --record` in the change that "
            "adopts the artifact is the only thing that makes them comparable"
        )
    if "artifact" in behind:
        lines.append(
            "    this artifact predates the record -- read one written after it, or record the baseline "
            "from one"
        )
    return lines


def declaration_refusal(reading: dict, baseline_path: Path) -> str:
    """The sentence a writer prints instead of writing, naming the declaration problem.

    Three problems, printed as three lists, because they have three repairs: an undeclared difference
    needs a `--departs` entry, a stale declaration needs the entry removed, and a vocabulary gap needs a
    different artifact or a re-record. A single "the declaration does not match" would send the reader to
    diff the two JSON files this function just diffed.
    """
    lines = [f'this artifact does not carry a declaration that matches it ({baseline_path}).']
    for line in reading['undeclared']:
        lines.append(f'  undeclared: {line}')
    for name in reading['stale']:
        lines.append(
            f'  {name}: declared, and this artifact did not move it -- a declaration names a field the '
            'run moved, and an input that did not move did not move'
        )
    lines.extend(vocabulary_gap_lines(reading['predates']))
    if not lines[1:]:
        lines.append('  (no difference to explain, and nothing declared)')
    if reading['predates']:
        lines.append(
            'Refusing to write an evidence file from it. A `--departs` entry names an input the run '
            'moved, and a field one of these two documents cannot spell is not one -- no `--departs` '
            'entry reaches a gap. Regenerate from an artifact of the registered configuration, or record '
            'a new baseline from one.'
        )
    else:
        lines.append(
            'Refusing to write an evidence file from it. Add a `--departs` entry for exactly the inputs '
            'the artifact moved, or regenerate the artifact from the registered configuration.'
        )
    return '\n'.join(lines)


def refusal(reading: dict, baseline_path: Path) -> str:
    """The sentence a writer prints instead of writing, naming every field that moved.

    A refusal that says only "the configuration differs" sends the reader to diff two JSON files; one
    that names the inputs sends them to the section that moved them. A refusal that names a **gap** as a
    moved input sends them one step further, to a `--departs` line that is not true.
    """
    lines = [
        f"this artifact is not a measurement of the registered configuration ({baseline_path}).",
        f"  applied    {reading['applied']}",
        f"  registered {reading['registered']}  (run {reading['run']}, adopted by §{reading['adoptedBy']})",
    ]
    lines.extend(f"  {line}" for line in reading["differences"])
    lines.extend(vocabulary_gap_lines(reading["predates"]))
    if reading["predates"]:
        lines.append(
            "Refusing to write an evidence file from it. A declaration names an input the run moved, and "
            "a field one of these two documents cannot spell is not one -- regenerate from an artifact of "
            "the registered configuration, or record a new baseline from one."
        )
    else:
        lines.append(
            "Refusing to write an evidence file from it. Regenerate from an artifact of the registered "
            "configuration, or record a new baseline with `arm-config-record.py --record` in the change "
            "that adopts the new one -- in that order, because the second is what makes the first true."
        )
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("artifact", type=Path, help="a benchmark-cortex-memory-ablation-report.json")
    parser.add_argument("--baseline", type=Path, default=BASELINE, help="the registration record")
    parser.add_argument("--json", action="store_true", help="print the reading as JSON")
    args = parser.parse_args(argv)

    report = json.loads(args.artifact.read_text(encoding="utf-8"))
    baseline = json.loads(args.baseline.read_text(encoding="utf-8"))
    reading = attestation(report, baseline)
    if args.json:
        print(json.dumps(reading, indent=2))
    elif reading["matched"]:
        print(f"registered: {reading['applied']} (run {reading['run']}, §{reading['adoptedBy']})")
    else:
        print(refusal(reading, args.baseline))
    return 0 if reading["matched"] else 1


if __name__ == "__main__":
    sys.exit(main())
