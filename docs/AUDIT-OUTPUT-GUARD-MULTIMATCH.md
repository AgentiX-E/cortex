# A private fact rode into a shared answer behind a cited one

**Found 2026-12-03, by auditing `packages/cortex-core/src/triage/output-guard.ts` during the
product-side pure-logic audit.** `OutputGuard.scan` — the last check before a draft answer is shown
to a reader — inspected only the *first* match of each private rule. A shared answer that quoted a
citable budget and then added a private mortgage was reported `clear`, because the budget match was
excused by a window row and the mortgage match was never examined. This is a real, reproducing leak
in the disclosure layer, now fixed with a test that fails when the fix is removed.

## Why this guard is load-bearing

Everything before this layer protects the stores; this layer protects the sentence a model writes.
O1 runs the write-path rule table over the draft in a shared task, and a finding is *excused* only
when a shared row in the window already says the same span. The whole design rests on the guard
being louder than the model: a leak that slips through here is already on its way to a reader, with
no later boundary.

## The bug — one match per rule, not one per sentence

The scan loop called `firstMatch(rule, draft)`, a single `RegExp.exec`, and pushed at most one
finding per rule. The excuse decision was then attached to that one finding. Reproducing draft:

```
The approved budget is 50,000 dollars for the quarter. Your mortgage payment went up by 200 dollars this month.
```

with a window containing one shared row whose text is the budget sentence. The `money` rule fired
on "budget" first; that span was contained in the shared row, so the finding was excused. The
`mortgage` match in the second sentence was never scanned. `verdict` was `clear`, and the private
amount went out. The same mortgage sentence scanned alone returned `blocked` — proof the rule was
competent and the *loop* was the defect.

## The fix — every match, judged on its own sentence

`firstMatch` became `allMatches`, which uses `matchAll` on a `g`-flag copy of the rule pattern, so
the table's stateless patterns stay stateless. The scan now widens every match to its own sentence
and calls `excuse(span, ...)` independently for each. A `Set` of span keys collapses matches that
widen to the *same* sentence back to one finding, preserving the documented "one finding per
sentence" contract — "budget is 50,000 dollars" fires the rule twice but is still one claim. An
excused first sentence can no longer hide an unexcused second one.

## TDD evidence

One regression test was added with the exact reproducing draft and window. Against the unfixed
code it fails with `expected 'clear' to be 'blocked'`. After the fix the whole file is green 40/40,
and the earlier "excuses a shared fact that mentions money" test (which expects one finding) still
passes — the span dedup keeps that contract. One reverse mutation confirms the test bites:
restoring the single-`exec` `firstMatch` fails only the new test (`clear` vs `blocked`).

Coverage of `output-guard.ts`: 100/100/100/100. Removing the two branches of the old
single-`exec` guard dropped the file's branch ratio below the recorded ratchet, so a real O3 test
was added for a draft with leading and doubled whitespace — a shape wrapping leaves — which covers
the previously unexercised `normalise` whitespace-collapse branch. The ratchet was not loosened.
No mocks; the guard is pure.

## Scope and non-claims

This is a correctness fix, not an accuracy result. No benchmark number, prompt, or published metric
changed; no LLM call was made. No export was added or removed, so the export census is untouched.
The module's own non-claim stands: O1 matches rules, so a private sentence no rule recognises is
still caught only by the O3 echo check when a private corpus is supplied. What this fix claims is
narrow and checkable: every match of a rule is examined, and an excused match no longer suppresses
an unexcused one later in the draft.
