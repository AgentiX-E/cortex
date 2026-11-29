# Design: a LoCoMo question's identity must not depend on which categories were selected

## The defect this prevents

`sampleToInstances` built each row's `question_id` from the index of the question **after** the category
filter was applied:

```ts
const selectedQa =
  categories === undefined ? sample.qa : sample.qa.filter((qa) => categories.includes(qa.category));
return selectedQa.map((qa, ordinal) => {
  const questionId = `${sample.sample_id}#${ordinal}`;
  // ...
});
```

`question_id` is the join key used by `paired-test.ts` (`new Map(after.map((r) => [r.id, r]))`) and by
`sampling.ts` (coverage computed over the id set). Building it from the filtered ordinal made one and the
same question change identity with the selection: a `cat1` row was `s#1` when all categories were read but
`s#0` under `categories=[1]`. Two runs with different category selections then failed to pair, and the
paired `n` silently shrank. This is the same class of failure as a report naming the wrong corpus — an
identity that looks fine in one instrument and is wrong in another.

A second, coupled defect lived in the other public entry point. `loadLoCoMo` converted **every** `qa` first
and filtered the emitted rows afterwards:

```ts
const rows = sampleToInstances(sample).filter(
  (row) =>
    options.categories === undefined ||
    options.categories.includes(Number(row.question_type.replace('locomo-cat', ''))),
);
```

Because conversion runs `categoryToCapability(qa.category)` on each row, a corpus that also carried an
unmapped `cat3` aborted with `LoCoMoCategoryError` even when the dispatch asked only for `cat4`.
`selectDatasetInstances` already passed `categories` into the converter and filtered before conversion, so
the two public entry points disagreed on the same input. `loadLoCoMo` also never threaded the `onUnresolved`
hook, so it dropped the published corpus's 9 unresolvable gold ids with no log while the other entry point
reported them.

The two defects are coupled. Passing `categories` into the converter to fix the second one would otherwise
reindex `question_id` and *mask* the first one — both entry points would agree on a wrong, selection-dependent
id. The identity must be fixed first.

## The fix

1. Anchor `question_id` to the ordinal in the **original** `qa` array, captured before filtering:

   ```ts
   const indexedQa = sample.qa.map((qa, ordinal) => ({ qa, ordinal }));
   const selectedQa =
     categories === undefined
       ? indexedQa
       : indexedQa.filter(({ qa }) => categories.includes(qa.category));
   return selectedQa.map(({ qa, ordinal }) => {
     const questionId = `${sample.sample_id}#${ordinal}`;
     // ...
   });
   ```

   The id is now invariant to the category selection, so paired runs can join on it.

2. Make `loadLoCoMo` use the same seam as `selectDatasetInstances` — filter inside the converter and thread
   the unresolved-gold reporter:

   ```ts
   const rows = sampleToInstances(sample, options.categories, (id, qid) => {
     unresolved.push(`${qid}:${id}`);
   });
   // ...after the loop, report every skipped id, never silently
   ```

   An unselected `cat3/5` now never reaches `categoryToCapability`, and this entry point logs the same
   `unresolvable evidence id(s) skipped from gold` line as the other one.

## Verification

Three red tests were written first, each describing the observable contract:

- the same question keeps the same `question_id` with and without a category filter;
- `loadLoCoMo([sampleWithCat3], { categories: [4] })` returns only the `IE` row instead of throwing;
- `loadLoCoMo` prints the skipped unresolvable gold id instead of dropping it silently.

All three failed on the unmodified source (`s#0` vs `s#1`, `LoCoMoCategoryError`, no log line), passed after
the fix (18/18 in `locomo-loader.test.ts`), and each failed again under a **reverse mutation** that removed
only its corresponding fix. The full gate stays green: 2,084 line/branch/function/statement cells across
208 files, 0 ratcheted; `cortex-eval` branch coverage 98.68%, line coverage 99.79%. No new exports, so the
export census baseline is unchanged.

## Boundary

This is a corpus-identity and entry-point-parity fix. It does not change any published accuracy reading —
`question_id` is a label, not a grading input — but it makes future paired runs on filtered category
selections joinable, which is a precondition for any credible category-level ablation.
