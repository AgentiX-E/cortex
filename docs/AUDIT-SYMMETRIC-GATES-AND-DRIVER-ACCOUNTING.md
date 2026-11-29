# Audit: gates must be symmetric and drivers must account for every item they drop

## The failures this prevents

Three defects were found by an adversarial read of the pairing statistics and the competitor drivers,
reproduced locally with no key and no network. All three are the same shape: a guard or a budget is
applied at the wrong point, so an invalid measurement is published as a valid one or an item is lost
without a line that could reveal the loss.

### 1. One-sided read gate launders an unmeasured arm into a regression (P1)

`compareRuns` paired providers present in both runs, but its read gate checked only the baseline side:

```ts
if (!score.records.some((record) => record.read)) continue;
out.push(compareRecords(score, other));
```

`compareArmsInRun` checks both sides for the same condition. A provider read in the baseline run but
**not read at all** in the treatment run scored `false` on every treatment question, so `compareRuns`
reported it as a total regression (`delta: -1`) — a system that was never measured became a finding
that it got worse. The reading is not conservative; it is fabricated.

### 2. A refused batch is swallowed when an earlier session was skipped (P2)

`letta_driver.ingest` recorded a failed passage batch only under `if not skipped`. An empty session
legitimately appends a skip first, so every later refused batch was dropped from both `turns` and
`skipped`. The parent's `kept + refused == offered` check could not see the lost turns, and a partial
ingest was reported as complete.

### 3. Mem0's budget is spent on envelope items that are not hits (P2)

`mem0_driver.normalise_hits` sliced `list(raw or [])[:limit]` **before** filtering out items without a
memory text. A wrapper envelope with a score-only metadata row ahead of the real memories let that row
consume the budget: with `limit = 2` over `[score-only, a, b]`, only `a` was returned. The reader's hit
budget was silently reduced by entries that were never hits.

## The fix

1. Guard both sides of a `compareRuns` pair, matching `compareArmsInRun`:

   ```ts
   if (
     !score.records.some((record) => record.read) ||
     !other.records.some((record) => record.read)
   ) continue;
   ```

2. De-duplicate Letta batch refusals with a dedicated `refusal_reported` flag, not with `skipped`. The
   first refused batch still names itself (5,000 identical lines would bury which call failed), but it
   is now reported even when an earlier session was skipped.

3. Filter Mem0 hits before truncating: iterate all envelope items, keep those with a memory text, and
   stop only once `limit` real hits have been collected.

## Verification

Three red tests were written first and failed on the unmodified sources: the unread treatment arm came
back as `[{ provider: 'arm', delta: -1 }]` instead of `[]`; the Letta report listed only the empty
session and no `refused` line; the Mem0 normaliser returned only `a`. After the fixes the owning files
are green (paired-test 21/21, letta driver 53/53, competitor-sut 27 passed / 1 skipped). Each fix was
individually reverse-mutated — restoring the old one-sided gate, the `if not skipped` guard, and the
early `[:limit]` slice made exactly its test fail again. The full gate stays green: 3,646 tool tests
and all package tests, 208 files × 4 coverage dimensions with 0 ratcheted.

## A fourth defect, recorded but deliberately not fixed this round

`tools/competitor-sut.mjs:554` does not call `noteUsage(response)` in the `answer()` `ok:false` branch,
while `memcog_driver.py:492` and `mastra_driver.mjs:284-288` attach a usage block even to refusals.
A failed question's real spend is therefore dropped and the cost column understates it. Fixing it
correctly needs a stub driver that refuses `answer` with usage so the parent-side accounting can be
asserted end to end; building that instrument is left as a scoped next-round item rather than rushed
here. Recording it with exact file:line and reproduction path is part of the discipline: a known
defect must be visible, not silently deferred.

## Boundary

These are measurement-validity and accounting fixes; no published accuracy figure is altered. A pair
whose treatment arm was never read, a partial ingest that lost turns, and a hit list whose budget was
eaten by metadata are all states that must be refused or reported, never averaged into a headline.
