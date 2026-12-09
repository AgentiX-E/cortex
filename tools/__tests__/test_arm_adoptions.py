#!/usr/bin/env python3
"""An adoption is either ahead of the baseline or inside it, and one ledger says which.

## The defect this file exists for

`tools/arm-adoptions.json` was written on the rule "the baseline is the record of **one** dispatch and
is not edited to carry an adoption". That rule is right, and it left the next step undefined: a
baseline re-recorded from a run of the **shipped** arm carries the adopted value itself, and the row
that priced it then describes a difference no longer in the file.

§236.151 is that moment for `resolution`. `48098500569` ran 500 questions x 4 passes at `layered`, so
re-recording the baseline from it makes the row `resolution: absent -> layered` a claim about a
difference the baseline no longer has. Deleting the row would delete the evidence with it -- the four
criteria, the readings, the withdrawn objection -- and the next reader would have no way to learn why
the rendering is `layered`.

So a row **moves** rather than disappearing: `retired` holds the rows a baseline absorbed, with the
same evidence and one addition (`retiredBy`, the dispatch whose record absorbed it). The invariants
below are the whole vocabulary of that move:

  - a **live** row's field is not already the baseline's value -- if it is, the row is stale and the
    build says so instead of letting a difference that does not exist be counted as an adoption;
  - a **retired** row's value **is** the baseline's value, or it is a false record of an absorption;
  - a retired row keeps every field a live row has, because the point of moving it is that the
    evidence outlives the difference;
  - no field is live and retired at once;
  - the two dispatchers read the registered rendering from **one** place, and it is the baseline once
    the baseline carries one.

## Why this is a Python test and not a TypeScript one

`registered-arm.test.ts` holds the *product's* composition root to the same two files, and its
assertion is that the shipped arm equals the baseline plus the live rows. This file holds the ledger's
own arithmetic -- which rows are live, which were absorbed, and where the rendering is read from --
because the two failures are different: the product can assemble the right arm from a ledger that
miscounts itself.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ADOPTIONS = ROOT / "tools" / "arm-adoptions.json"
BASELINE = ROOT / "tools" / "arm-config-baseline.json"
DISPATCH = ROOT / "tools" / "dispatch-cortex-memory-ab.py"
READOUT = ROOT / "tools" / "readout-arm-run.py"

# Every field a row carries, live or retired. `retiredBy` is the one a retired row adds.
EVIDENCE = (
    "field",
    "to",
    "dispatch",
    "population",
    "criteria",
    "criterionSource",
    "readings",
    "withdrawnObjection",
    "caveat",
    "recordedIn",
)


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def ledger() -> dict:
    return json.loads(read(ADOPTIONS))


def baseline() -> dict:
    return json.loads(read(BASELINE))


def live() -> list[dict]:
    return ledger().get("adoptions") or []


def retired() -> list[dict]:
    return ledger().get("retired") or []


def test_a_live_adoption_is_a_difference_the_baseline_still_has() -> None:
    """The direction that finds a stale row: the baseline already carries what the row adopted.

    This is `resolution` on the day `48098500569` was recorded. The failure it prevents is not
    cosmetic -- `registered-arm.test.ts` composes the shipped arm from `baseline + live rows`, so a row
    applied twice is harmless *there* while every other reader of the ledger counts one adoption more
    than exists. The repair is to move the row, not to delete it: the evidence is the point.
    """
    config = baseline()["memoryArmConfig"]
    stale = [
        f"{row['field']}: the row adopts {row['to']!r} and the baseline already records "
        f"{config[row['field']]!r} -- move it to `retired` with `retiredBy` naming the dispatch that "
        "absorbed it"
        for row in live()
        if row["field"] in config and config[row["field"]] == row["to"]
    ]
    assert stale == []


def test_a_retired_adoption_is_exactly_what_the_baseline_records() -> None:
    """The other direction: a retirement claims the baseline absorbed this value, and it must have.

    A retired row is the only record of why the shipped arm runs this value, so it cannot also be
    wrong about it. If the baseline is later re-recorded from a run that moved the field again, the
    retired row becomes stale and this test says so rather than letting the history assert a value the
    arm no longer runs.
    """
    config = baseline()["memoryArmConfig"]
    wrong = [
        f"{row['field']}: retired as {row['to']!r} and the baseline records {config.get(row['field'])!r}"
        for row in retired()
        if config.get(row["field"]) != row["to"]
    ]
    assert wrong == []


def test_a_retirement_names_the_dispatch_whose_record_absorbed_it() -> None:
    """`retiredBy` is the one new field, and it is a date rather than a label.

    The baseline's own `run` is the dispatch whose artifact the file was recorded from; a retirement
    that names anything else claims an absorption that has not happened yet.
    """
    run = str(baseline().get("run") or "")
    assert run != "", "the baseline names no run, so no absorption can be dated"
    assert [row["field"] for row in retired() if str(row.get("retiredBy") or "") != run] == []


def test_a_retired_row_keeps_every_piece_of_its_evidence() -> None:
    """Moving a row must not be a quiet way to drop the argument it carried.

    Each field is asserted by name rather than by a count, because the failure mode is a fields
    subset that still looks like a record: the readings without the criteria is a number nobody can
    re-judge, and the criteria without `criterionSource` is a rule nobody can find.
    """
    for row in retired() + live():
        missing = [name for name in EVIDENCE if row.get(name) in (None, "", {}, [])]
        assert missing == [], f"{row.get('field')!r} carries no {missing}"
        assert isinstance(row.get("criteria"), dict), f"{row.get('field')!r}: criteria is not a mapping"
        assert isinstance(row.get("readings"), dict), f"{row.get('field')!r}: readings is not a mapping"


def test_no_field_is_live_and_retired_at_once() -> None:
    """A row in both lists is two answers to "is this difference still in the baseline"."""
    both = {row["field"] for row in live()} & {row["field"] for row in retired()}
    assert both == set()


def test_the_registered_rendering_falls_back_to_the_baseline_once_no_row_is_live(tmp_path) -> None:
    """§236.151's second state, tested on a ledger and a record rather than on today's files.

    Today's ledger still holds the `resolution` row **live**, because the re-record that absorbs it also
    invalidates the two evidence files the acceptance matrix reads (`route-room.json`, `categories.json`
    carry the old configuration's fingerprint), and regenerating those is a round of its own. What that
    round will depend on is the rule, and the rule is testable without it: with no live row, both tools
    read the baseline's own `resolution` -- and neither falls back to `raw`, which is exactly what would
    happen if the fallback were written as "no row means nothing was adopted". On the day the arm is
    recorded, that fallback would dispatch the **control** under the arm's name.
    """
    ledger = tmp_path / "arm-adoptions.json"
    ledger.write_text(json.dumps({"note": "fixture", "adoptions": []}), encoding="utf-8")
    record = tmp_path / "arm-config-baseline.json"
    record.write_text(
        json.dumps({"run": "999", "memoryArmConfig": {"resolution": "layered"}}), encoding="utf-8"
    )
    dispatch = load(DISPATCH, "dispatch_cortex-memory_ab")
    readout = load(READOUT, "readout_arm_run")
    assert dispatch.adopted_rendering(path=ledger, baseline=record) == "layered"
    assert readout.adopted_rendering(path=ledger, baseline=record) == "layered"


def test_a_record_with_no_rendering_and_no_row_is_the_control(tmp_path) -> None:
    """The dated claim, kept: before the field existed every run was `raw`.

    Absent both statements there is nothing to read, and `raw` is the value every artifact predating
    `45543010618` ran -- so the fallback answers the control rather than inventing an adoption.
    """
    ledger = tmp_path / "arm-adoptions.json"
    ledger.write_text(json.dumps({"note": "fixture", "adoptions": []}), encoding="utf-8")
    record = tmp_path / "arm-config-baseline.json"
    record.write_text(json.dumps({"run": "42467", "memoryArmConfig": {}}), encoding="utf-8")
    dispatch = load(DISPATCH, "dispatch_cortex-memory_ab")
    readout = load(READOUT, "readout_arm_run")
    assert dispatch.adopted_rendering(path=ledger, baseline=record) == "raw"
    assert readout.adopted_rendering(path=ledger, baseline=record) == "raw"


def test_a_live_row_still_wins_over_the_record(tmp_path) -> None:
    """While a row is live it is the newer statement: it exists because the baseline has **not** absorbed it.

    If both are present they disagree about whether the difference is in the record, and the ledger is
    the one that says it is not -- `test_a_live_adoption_is_a_difference_the_baseline_still_has` is what
    keeps that from becoming a contradiction in the real files.
    """
    ledger = tmp_path / "arm-adoptions.json"
    ledger.write_text(
        json.dumps({"note": "fixture", "adoptions": [{"field": "resolution", "to": "raw"}]}),
        encoding="utf-8",
    )
    record = tmp_path / "arm-config-baseline.json"
    record.write_text(
        json.dumps({"run": "999", "memoryArmConfig": {"resolution": "layered"}}), encoding="utf-8"
    )
    dispatch = load(DISPATCH, "dispatch_cortex-memory_ab")
    readout = load(READOUT, "readout_arm_run")
    assert dispatch.adopted_rendering(path=ledger, baseline=record) == "raw"
    assert readout.adopted_rendering(path=ledger, baseline=record) == "raw"
