# Audit: a verdict must refuse a measurement that never happened

## The failures this prevents

Three separate code paths accepted an invalid measurement as a valid result. All three were found by
an adversarial read of the verdict functions, reproduced locally with `node --import tsx`, and are
the same class of defect: a guard exists for the obvious bad shape, but a degenerate input slips
past it and is certified as a positive finding.

### 1. Empty mask becomes a perfect pass (P1)

`armVerdict` pairs two artifacts by `correctByRun` masks. A question with `correctByRun: ''` passed
every existing guard:

```ts
if (sides.some((side) => side.questions.some((q) => /[^01]/.test(q.correctByRun)))) {
  refusals.add('mask-not-binary'); // /[^01]/.test('') is false
}
// a length-0 set has size 1 -> no 'mask-length-mismatch'
```

With zero repetitions, `cells = 0`, `controlRate` and `armRate` are `NaN`, `controlPerfect = 0` makes
the falsifier vacuously false, and a bar with `conversions: 0` is vacuously met. The tool path
(`tools/arm-verdict.mjs`) also checked only `mask.length === questions.length`, so an empty mask
array projected zero rows and reached the verdict. Zero measurements were being reported as an
accepted, comparable result — a fabricated verdict, not a conservative reading.

### 2. Duplicate question ids are silently paired (P2)

The arm is indexed with `new Map(arm.questions.map((q) => [q.id, q]))`, which keeps the **last** row
of a repeated id. `shared` is filtered from the control side, so it still equals both sides'
lengths and `question-sets-differ` never fires. Two different questions with a colliding id were
paired as one, and the first arm row was discarded without a word.

### 3. A dead cache counter is named a reuse model (P2)

`fitCacheCreditModels` declares `repeat` (byte-identical prompt, sent second) as the probe's control:
a counter that does not credit ~100% there "is not a cache counter at all." But the verdict read only
the winner's mean residual. A counter crediting 35% on `repeat` and matching the position model on
the other four rows leaves a mean residual of ~0.13, under `CLOSE_ENOUGH = 0.15`, and was named
`position` — licensing a price the same probe had already disproved. Two wrong models agreeing on
four rows is not evidence of reuse; the control decides whether reuse exists at all.

## The fix

1. Add a `no-repetitions` refusal: any question whose mask length is 0 refuses the pair. Add a
   `duplicate-question-id` refusal when `new Set(ids).size !== ids.length` on either side. Both are
   structural refusals — `comparable: false`, empty result set, `bar: null` — in the same discipline
   as the six existing refusals, not warnings with a footnote.
2. Gate `fitCacheCreditModels` on the control row:

   ```ts
   const repeat = samples.find((sample) => sample.variant === 'repeat');
   const controlHolds = repeat !== undefined && creditedShare(repeat) >= 1 - CLOSE_ENOUGH;
   verdict: controlHolds && closest <= CLOSE_ENOUGH ? winner.model : 'neither',
   ```

   A missing control row, or one credited below the threshold, yields `neither` regardless of how
   well the other rows fit.

## Verification

Three red tests were written first and failed on the unmodified source (`comparable: true` where
`false` was required; verdict `position` where `neither` was required). After the fix, the two test
files are green (arm-verdict 27/27, cache-credit 36/36). Each fix was individually reverse-mutated —
removing only that guard made exactly its test fail again — proving the tests lock behavior rather
than asserting a happy path. The full gate stays green: 3,646 tool tests + all package tests,
208 files × 4 coverage dimensions with 0 ratcheted, prettier clean, `cortex-eval` build clean.

## Boundary

These are verdict-validity fixes, not changes to any published measurement. No archived reading is
altered; the change is that an inadmissible pair can no longer be laundered into a finding. This is a
precondition for every category-level ablation and price adjudication this repository publishes: a
score derived from zero measurements, a colliding id, or a dead counter must be refused, reported
as `comparable: false` / `neither`, never averaged into a headline.
