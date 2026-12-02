# Two finite vectors the magnitude code turned into NaN and zero

**Found 2026-12-03, by auditing `packages/cortex-core/src/math/vector.ts` during the
product-side pure-logic audit.** All four magnitude primitives — `norm`, `normalize`,
`cosineSimilarity` and `l2Distance` — computed a sum of *squared raw components*. That is the wrong
order for a Float64 reduction: squaring before summing overflows at `1e200` and underflows at
`1e-200`. Both are finite, valid inputs, and both are real defects on the retrieval path, now fixed
with tests that fail when the fix is removed.

## Why these functions are product, not plumbing

`BruteForceVectorIndex.search` scores every entry with `cosineSimilarity`; `cortex-eval`'s
`session-relevance` ranks sessions with the same function. A NaN score makes `Array.sort`'s
comparator return NaN (treated as 0), so the ranking silently stops ordering. A zero score says two
identical vectors are orthogonal. The module docstring promises high-precision magnitude under
Kahan summation and its own test asserts "normalize produces unit norm" and "cosine of identical
vectors is 1" with no magnitude qualification. The contract was stated and not met.

## Bug A — overflow poisons the Kahan compensation

`norm` was `Math.sqrt(kahanSum(Array.from(v, x => x * x)))`. For `v = [1e200, 1e200]`, each
`x * x` is Infinity. Kahan then computes `c = Inf - Inf - Inf = NaN`, and Infinity squared plus a
NaN compensation gives NaN. `normalize(v)` returned `[NaN, NaN]`; `cosineSimilarity(v, v)` returned
NaN; `l2Distance([1e200,0], [0,1e200])` returned NaN.

`cosineSimilarity` had a second, independent overflow: it called `dot(a, b) / (na * nb)`, which
evaluates `na * nb` first. `1.414e200 * 1.414e200` overflows to Infinity, so even with correct
norms the quotient was `Infinity / Infinity = NaN`.

## Bug B — underflow collapsed every square to zero

For `v = [1e-200, 1e-200]`, each `x * x` underflows to 0. `norm` returned 0, so `normalize` hit its
`n === 0` branch and returned the input unchanged — a vector of norm `1e-200`, not 1 — and
`cosineSimilarity(v, v)` reported 0: two identical vectors judged orthogonal.

## The fix — divide by the peak before squaring

`peakAbsolute(v)` returns the largest absolute component. `norm` divides each component by the peak
before squaring, so every square is in `[0, 1]` and at least one term is exactly 1 — the sum can
neither overflow nor collapse to zero — then rescales once by the peak. `l2Distance` scales by the
larger peak of the two vectors, putting each normalized difference in `[-2, 2]`. `cosineSimilarity`
routes through a module-private `scaledDot(a, b, na, nb)` that divides each component by its norm
*before* multiplying, so products stay in `[-1, 1]`; `dot` is `scaledDot` with both scales 1, which
is exactly the old behaviour (`x / 1 === x`). The public `dot` export is unchanged.

## TDD evidence

Six regression tests were added: two per overflow symptom (unit norm, cosine = 1, finite l2) and
two for underflow, plus one for the both-zero l2 guard. Against the unfixed code six failed
(`expected NaN/0 to be close to 1`, l2 not finite). After the fix all 1162 package tests pass.

Three reverse mutations confirm the tests bite:

- Restoring `dot(a, b) / (na * nb)` fails only the two cosine tests (`expected NaN to be close to 1`).
- Restoring raw-square `norm` fails four tests (both normalize and both cosine cases).
- Restoring raw-difference `l2` fails only the large-magnitude finiteness test.

Coverage of `vector.ts`: statements 100%, branches 100%, functions 100%, lines 100%. The new
both-zero guard is covered by a real input, not suppressed. No mocks; the primitives are pure.

## Scope and non-claims

This is a correctness fix, not an accuracy result. No benchmark number, prompt, or published metric
changed; no LLM or embedding call was made. No export was added or removed, so the export census is
untouched. It does not claim any embedding actually has a `1e200` component — it claims the stated
contract (unit norm for any finite nonzero vector, self-similarity 1) now holds at the range ends.
