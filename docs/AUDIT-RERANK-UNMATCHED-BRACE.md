# A reasoning model's JSON explanation silently cancelled a correct rerank

**Found 2026-12-02, by auditing `packages/cortex-ai/src/rerank/llm-reranker.ts` during the
product-side LLM-call correctness pass.** `parseListwiseScores` — the parser that turns the
LLM-as-reranker's listwise reply into a positional score vector — discarded a perfectly valid
conclusion vector whenever the model mentioned a JSON object anywhere after it. It is a real,
reproducing defect, now fixed with a test that fails when the fix is removed.

## Why this parser is product, not plumbing

`LLMReranker` is the provider-agnostic rerank path: it routes reranking through the same `LLM`
abstraction the judge and answerer use, so a provider with only a chat endpoint (DeepSeek publishes
no `/rerank`) can still rerank, reusing the configured credential and retry policy. It is the
adapter the strong/reasoning-model requirement leans on: a reasoning model is exactly the kind that
states its answer and then explains it.

The parser's contract is deliberately strict — a padded or truncated score vector cannot be told
apart from a real ranking, so length and finiteness are enforced exactly. Its *locating* step is
deliberately tolerant: it scans bracket-balanced arrays from the end, because "last parseable array
wins" matches how a reasoning model thinks before it concludes. Two guards decide whether a located
array is a keyed payload (`{"scores": [...]}`) rather than the ordered vector the prompt asked for:
an unclosed `{` before the array, and a `}` after it.

## The bug — the trailing guard asked the wrong question

The trailing guard was:

```ts
if (reply.slice(candidate.end + 1).includes('}')) {
  continue; // "the array was an object member"
}
```

Its own neighbouring comment said the guard should detect an **unmatched `}`** — the signature of a
keyed payload whose opening brace was lost to truncation (`{"scores": [...]}` arriving as
`[...]}`). But `includes('}')` detects *any* closing brace, matched or not. The implementation was
strictly broader than the stated intent.

Sequence that reproduced it, with a reply a reasoning model plausibly emits:

```
Final scores: [0.9, 0.1]. I discarded the {"draft": 1} guess.
```

The array `[0.9, 0.1]` has no unclosed `{` before it (the prefix guard correctly passes). But the
prose after it contains `{"draft": 1}` — a *complete, balanced* object whose `}` closes its own
opening brace. `includes('}')` sees that `}` and skips the only valid array in the reply.
`parseListwiseScores` returns `null`.

## Why it mattered more than a parse miss

A failed bucket is not padded: `LLMReranker.score` leaves it out, so the returned array is short, and
`rerankHits` in cortex-core reads a short array as a failure and returns the input order. The
fallback counter records it, but an A/B arm that does not read that counter sees the same accuracy
as its baseline — `0.00pp`, which reads as "reranking does not help" when in fact reranking never
ran. The module's own docstring names this exact failure mode as the reason fallback accounting
exists. This bug made a *correct* ranking land in that trap, and did so more often for precisely the
strong/reasoning models that explain their answers — the configuration expected to score best.

## The fix — scan the balance, not the presence

`hasUnmatchedClosingBrace(text)` walks the trailing text tracking object depth and returns `true`
only for a `}` that closes no `{` opened in that same text. The guard now uses it:

```ts
if (hasUnmatchedClosingBrace(reply.slice(candidate.end + 1))) {
  continue;
}
```

A matched brace in prose (`{"draft": 1}`) is decoration and the conclusion vector is kept. An
unmatched brace (`[0.9, 0.1]}` — the opening fence lost to truncation) still marks a suspected
keyed payload and is rejected, preserving the original contract. The distinction is the one the
neighbouring comment always claimed; the code now makes it true.

## TDD evidence

One regression test was added, pinning the exact reproduced reply. Against the unfixed guard it
fails with `expected null to deeply equal [0.9, 0.1]` (RED). After the fix, the whole file is green
31/31. Two reverse mutations confirm the tests bite on both sides of the boundary:

- Restoring plain `includes('}')` fails the new test (`expected null ...`) — the over-rejection is caught.
- Removing the closing guard entirely fails the existing truncation test
  (`[0.9, 0.1]}` → expected null, got `[0.9, 0.1]`) — the under-rejection is caught.

Coverage of the edited module: statements 97/97, branches 47/47, functions 15/15 — every branch of
the new balance scanner is exercised by a real test. No mocks; the injected `LLM` double is the
documented seam, and the parser is pure.

## Scope and non-claims

This is a correctness fix, not an accuracy result. No benchmark number, prompt, or published metric
changed. It does not wire reranking into a new path, does not add an export, and does not touch the
export census (the helper is module-private). It does not claim a reasoning model was run here — no
LLM call was made; the reply shape is pinned by a string in a test. What it claims is narrow and
checkable: a valid positional vector followed by prose containing a balanced JSON object is no
longer discarded, and a truncated keyed payload still is.
