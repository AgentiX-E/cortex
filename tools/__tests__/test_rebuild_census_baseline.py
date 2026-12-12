#!/usr/bin/env python3
"""The rebuild tool must not edit the record it is supposed to preserve.

## The defect this file is written against

`tools/rebuild-export-census-baseline.py` regenerates every group's `rationale` from its own `RATIONALE`
dictionary. The ledger's prose is not the generator's prose: steps 13.x append a sentence each time an
entry joins or leaves, and those sentences are the only statement of *why* the number is what it is.

On 2026-10-30 that cost a paragraph. §13.149 had hand-appended an explanation of the
`cortex-memory: asksForCount` retirement; a rebuild run to record two new entries deleted it, and the only
evidence is a length: 9,982 characters to 9,472. It was restored from a pre-run copy. Nothing warned,
nothing failed, and `--check` passed both before and after — because the tool's own output was consistent
with itself.

## The rule this file holds

Three cases, and only the third is a refusal:

1. **No existing ledger** — write the generator's text.
2. **The ledger starts with the generator's text** — write the ledger's, unchanged, so every hand-added
   sentence survives. This is the case that failed.
3. **The two disagree some other way** — refuse, naming the group. That means the generator's own text was
   edited, so the hand-added sentences may now be duplicated, superseded or contradicted, and a human has
   to merge them. A tool that guesses here is a tool that quietly picks one.

No `--force`. The escape hatch would be used on the first inconvenient Tuesday and the defect would be back
with a flag in front of it. The manual merge is: edit `RATIONALE`, run the tool, read the diff.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "tools" / "rebuild-export-census-baseline.py"
LEDGER = ROOT / "tools" / "export-census-baseline.json"


def load():
    """Import the tool by path: the file name has dashes, so it is not an importable module name."""
    spec = importlib.util.spec_from_file_location("rebuild_census", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)  # type: ignore[union-attr]
    return module


GENERATED = "Evaluation harness internals. This bucket holds the orphans the census cannot resolve."


def test_a_first_rebuild_writes_the_generators_text() -> None:
    """No ledger yet: there is no record to protect."""
    assert load().merge_rationale("eval-harness-surface", GENERATED, None) == GENERATED


def test_an_unchanged_rationale_is_written_unchanged() -> None:
    """The ordinary rebuild: nothing to preserve, nothing to lose."""
    assert load().merge_rationale("eval-harness-surface", GENERATED, GENERATED) == GENERATED


def test_a_hand_appended_sentence_survives_a_rebuild() -> None:
    """The case that failed. A step wrote a paragraph; the next rebuild must not be able to delete it."""
    recorded = GENERATED + " `cortex-memory: asksForCount` LEFT this ledger when a tool imported it (13.149)."
    merged = load().merge_rationale("eval-harness-surface", GENERATED, recorded)
    assert merged == recorded
    assert "13.149" in merged


def test_a_rewritten_generator_text_is_refused_rather_than_merged() -> None:
    """The generator says something new, so the recorded sentences may now contradict it.

    A tool cannot decide which of two accounts of the same group is current, and picking one silently is
    how the paragraph was lost in the first place. The refusal names the group so the operator knows which
    of five paragraphs to read.
    """
    module = load()
    recorded = "An older account of this group, written before the generator's text changed."
    with pytest.raises(module.RationaleConflict) as raised:
        module.merge_rationale("eval-harness-surface", GENERATED, recorded)
    message = str(raised.value)
    assert "eval-harness-surface" in message
    assert str(len(GENERATED)) in message and str(len(recorded)) in message


def test_the_refusal_is_a_distinct_error_and_not_a_bare_exception() -> None:
    """It is caught and reported by `main`, so it has to be catchable by name."""
    module = load()
    assert issubclass(module.RationaleConflict, Exception)
    assert module.RationaleConflict is not Exception


def test_the_ledger_is_built_through_the_merge() -> None:
    """A wiring assertion, because the failure mode is `main` regenerating directly and passing every test.

    The three cases above hold for any caller. What failed was that `main` did not call one: it wrote
    `RATIONALE[name]` straight into the document. The check is on the source, the way
    `test_push_blobs.py` checks the order of verify-then-publish -- the property is about a call site this
    test cannot reach without running a census over the whole repository.
    """
    import re

    source = SCRIPT.read_text(encoding="utf-8")
    body = source.split("def main()", 1)[1]
    assert re.search(r"merged\[name\]\s*=\s*merge_rationale\(", body), (
        "main() must build every group's rationale through merge_rationale"
    )
    assert re.search(r'"rationale":\s*merged\[name\]', body), (
        "the ledger entry must take the merged value, not the generator's"
    )
    assert not re.search(r'"rationale":\s*RATIONALE\[', body), (
        "main() still reads RATIONALE directly, which is the defect this file is written against"
    )


GENERATED_NOTE = "Debt ledger for the census gate. Records the exports with no non-test caller."


def test_the_note_survives_a_rebuild() -> None:
    """The same defect as the rationale, one field over, measured rather than predicted.

    On 2026-10-30 the ledger's `note` carried 1,171 characters recording two instrument
    corrections -- `stripStringContent` and the line grid -- and the paragraph named the six
    entries those corrections restored. `note` was written from a literal on every rebuild, so a
    run would have deleted the only account of why the population moved. Nothing would have
    warned: `--check` passes against whatever the tool writes.
    """
    module = load()
    recorded = GENERATED_NOTE + " A rebuild deleted this paragraph once; the six entries it names are gone."
    assert module.merge_note(GENERATED_NOTE, recorded) == recorded


def test_an_absent_note_is_written_from_the_generator() -> None:
    """First run: there is no record to protect."""
    assert load().merge_note(GENERATED_NOTE, None) == GENERATED_NOTE


def test_a_note_that_does_not_start_with_the_generators_text_is_refused() -> None:
    """The generator's own text changed, so the two accounts cannot both be current."""
    module = load()
    with pytest.raises(module.RationaleConflict) as raised:
        module.merge_note(GENERATED_NOTE, "An older accounting of this ledger.")
    assert "note" in str(raised.value)


def test_main_builds_the_note_through_the_merge() -> None:
    """Wiring, because the failure mode is `main` writing the literal again and passing every test above."""
    import re

    source = SCRIPT.read_text(encoding="utf-8")
    body = source.split("def main()", 1)[1]
    assert re.search(r"merged_note\s*=\s*merge_note\(", body), "main() must merge the note"
    assert re.search(r'"note":\s*merged_note', body), "the document must take the merged note"
    assert not re.search(r'"note":\s*\(', body), "main() still carries the literal inline"


def test_the_serialiser_reproduces_the_committed_ledger_byte_for_byte() -> None:
    """A generator that cannot rewrite its own file makes "review the diff" unexecutable.

    The script used `indent=2` while the committed ledger was written at `indent=1`, so the first rebuild
    in a year produced a 3,022-line diff in which three added orphans were invisible: the whole file
    changed and nothing changed. The instruction at the top of the tool is *review the diff*, and that
    instruction is only obeyable if the serialiser is the one the file was written with. This is the same
    defect class as `§19.3`'s committed reading that prettier rewrote, and the same repair: a file a tool
    owns has to be a file the tool can rewrite identically.
    """
    import json

    ledger = json.loads(LEDGER.read_text(encoding="utf-8"))
    canonical = json.dumps(ledger, indent=1, ensure_ascii=False) + "\n"
    assert LEDGER.read_text(encoding="utf-8") == canonical, (
        'tools/export-census-baseline.json is not in the form its generator writes: a rebuild would '
        'rewrite the whole file and hide the entries that actually moved'
    )


def test_the_generator_writes_that_same_form() -> None:
    """And the writer, not only the file: pinning the file alone would pass after a `--write` by hand."""
    import re

    source = SCRIPT.read_text(encoding="utf-8")
    assert re.search(r"json\.dump\(document, handle, indent=1, ensure_ascii=False\)", source), (
        'the generator serialises at another indent, so every rebuild is an unreviewable diff'
    )


def test_every_group_in_the_ledger_is_one_the_classifier_can_produce() -> None:
    """The defect this is written against: a group the generator cannot reproduce.

    `ontology-public-surface` was added to the ledger by hand on 2026-12-12 and never to `GROUP_ORDER` or
    `category()`. A rebuild would therefore have moved all 23 of its identities into `core-llm-node-surface`,
    where the paragraph is about LLM node helpers -- and it would have printed a file that passes `--check`,
    because the tool's output is consistent with itself and not with the ledger it replaces.

    The same edit left `totals.orphaned` at 573 while the groups summed to 572, which is what a hand-maintained
    count does eventually. That one was caught by the TypeScript gate, one hundred seconds into `pnpm check`;
    this file is the fast copy of the invariant, and the classifier check is the one nothing else had.
    """
    import json

    module = load()
    ledger = json.loads(LEDGER.read_text(encoding="utf-8"))
    misfiled = []
    for group in ledger["groups"]:
        for site in group["declarationSites"]:
            produced = module.category(site)
            if produced != group["category"]:
                misfiled.append(f"{site} -> {produced} (ledger says {group['category']})")
    assert not misfiled, "the generator would refile these identities:\n  " + "\n  ".join(misfiled)


def test_the_generator_names_every_group_it_wrote() -> None:
    """A group absent from `GROUP_ORDER` is a group a rebuild silently drops, whichever way it is reached."""
    import json

    module = load()
    ledger = json.loads(LEDGER.read_text(encoding="utf-8"))
    unknown = [group["category"] for group in ledger["groups"] if group["category"] not in module.GROUP_ORDER]
    assert not unknown, f"GROUP_ORDER does not list {unknown}: a rebuild would delete those groups"


def test_every_known_orphan_is_claimed_by_exactly_one_group() -> None:
    """`knownOrphans` and `declarationSites` are two statements of one set, so they have to agree.

    They disagreed by one on 2026-12-12 in both directions: two identities were in `knownOrphans` and in no
    group, and one was in a group after the census had stopped reporting it. Each is a different mistake --
    a count that was incremented without a home, and a home that was not vacated -- and both are invisible to
    a reader who reads one field.
    """
    import json

    module = load()
    ledger = json.loads(LEDGER.read_text(encoding="utf-8"))
    claimed: dict[str, list[str]] = {}
    for group in ledger["groups"]:
        for site in group["declarationSites"]:
            claimed.setdefault(module.key(site), []).append(group["category"])
    known = set(ledger["knownOrphans"])
    unclaimed = sorted(known - set(claimed))
    unknown = sorted(set(claimed) - known)
    doubled = {name: groups for name, groups in claimed.items() if len(groups) > 1}
    assert not unclaimed, f"in knownOrphans and in no group: {unclaimed}"
    assert not unknown, f"in a group and not in knownOrphans: {unknown}"
    assert not doubled, f"claimed by more than one group: {doubled}"


def test_the_group_counts_are_the_group_sizes() -> None:
    """The arithmetic the TypeScript gate checks after a full build, at the speed of a unit test.

    `573 to be 572` cost a hundred-second suite to report; the same assertion here costs milliseconds, and the
    number it protects is the one every later ratio in this repository divides by.
    """
    import json

    ledger = json.loads(LEDGER.read_text(encoding="utf-8"))
    sizes = {group["category"]: len(group["declarationSites"]) for group in ledger["groups"]}
    recorded = {group["category"]: group["count"] for group in ledger["groups"]}
    assert sizes == recorded, f"a count disagrees with its own sites: {sizes} vs {recorded}"
    assert sum(recorded.values()) == ledger["totals"]["orphaned"], (
        f"the groups sum to {sum(recorded.values())}, totals.orphaned says {ledger['totals']['orphaned']}"
    )
    assert len(ledger["knownOrphans"]) == ledger["totals"]["orphaned"]
