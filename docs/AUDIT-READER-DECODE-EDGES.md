# Three ways decoding a reader's reply turned a decision into the wrong stop

**Found 2026-12-02, by auditing `packages/cortex-ai/src/agent/parse.ts` in the product-side
LLM-call correctness pass.** All three are real, reproducing on the current tree with no mocks, and
all three are now fixed with tests that fail when each fix is removed. They share a theme: the
reader's reply is the one input the loop turns into a control decision, so a decode slip is not a
lost answer — it is the wrong control flow, and the wrong control flow decides whether an expensive
retrieval dispatch happens at all.

## Why this parser is the highest-stakes decode in the repository

`parseDecision` converts a model reply into `answer | search | session | unparsed`. Everything
downstream — the stop rule, dispatch, evidence selection — trusts that decision. The module is
deliberately tolerant because it parses a *model's* reply, not an artifact this repository wrote:
fences, preambles, trailing commas, typographic quotes, and truncated objects all occur. The policy
is "recover what is unambiguous, record what is not, never throw." These three bugs are cases where
"recover" overreached and manufactured a decision the reader never made, or corrupted the one it did.

## Bug A — a truncated final decision was mistaken for an echoed example

A reasoning model restates the three example objects while it thinks, then emits its decision. The
parser correctly takes the last *closed* decision object, so an earlier echo does not win. But a
model that runs out of `max_tokens` mid-object leaves its real decision unclosed:

```
Thinking: {"action":"search","query":"x"} is only an example. Final: {"action":"sea
```

`objectSlices` drops the unclosed object (it cannot be parsed), leaving the echoed `search` as the
last closed decision. The loop then dispatched — or stopped — on an example the reader explicitly
labelled as "only an example." Worse, an echoed `{"action":"answer"}` in the same shape would tell
the loop "evidence is sufficient," ending the turn without the search the reader was about to ask
for. A contract failure was disguised as a stop.

The fix adds `endsWithTruncatedDecision`: a brace/string/depth scan that reports whether `raw` ends
inside an unclosed object naming `action`. When it does, `parseDecision` returns
`{ action: 'unparsed', reason: 'not-json' }` — the failure is recorded, not hidden. A tail like
`{"note":` that does not name `action` is excluded, so prose cannot erase a complete decision.

## Bug B — an empty session id opened session zero

`{"action":"session","turn":""}` produced `{ action: 'session', turn: 0 }` because
`Number("") === 0` and `Number("   ") === 0` pass `Number.isInteger`. The loop opened session 0 and
absorbed evidence the reader never named; the stop reason was `corpus-exhausted` instead of a
reader refusal. The fix trims a string turn and refuses the empty case before calling `Number`,
so an absent id stays `session-without-turn` in every spelling.

## Bug C — the repair rewrote bytes inside string values

`parseObject` repaired two defects — a trailing comma and typographic quotes — with two global
replacements: `replace(/,\s*([}\]])/g, '$1')` and `replace(/[“”]/g, '"')`. Both are string-blind:

- `{"action":"search","query":"a,} b",}` — the `,}` inside the query value was "repaired" to `}`,
  silently changing the search term to `a} b`.
- `{"action":"search","query":"say “hi”",}` — the typographic quotes inside the value were
  rewritten to straight quotes, producing unbalanced JSON; the whole decision was lost as
  `not-json`.

The repair meant to rescue a reply corrupted the one field that carried the reader's intent. The
fix replaces both replacements with a character-level scanner that tracks which quote opened the
current string (straight or typographic) and copies string bytes verbatim. A comma is dropped only
when the next significant character *outside a string* is `}` or `]`; a curly quote is normalised
only when it opens or closes a string. Escaped quotes and whitespace after a trailing comma are
handled explicitly.

## TDD evidence

Three regression groups were added to `parse.test.ts`, each a concrete reply string: the truncated
final decision, the empty/whitespace turn, and the two string-content corruptions. Against the
unfixed code all three fail with the wrong decisions above (RED); after the fixes the file is green
13/13. Three reverse mutations — removing the truncation guard, reverting the turn trim, and
restoring the string-blind replacements — each fail exactly one group and no others, confirming
each test pins exactly one bug. Coverage of the edited module: statements 114/114, branches 92/92,
functions 6/6 — the scanner's escape and whitespace paths are reached by real replies. No mocks.

## Scope and non-claims

Correctness fixes, not accuracy results. No benchmark number, prompt, or published metric changed;
no new export or path was added. No LLM was called — every reply shape is pinned by a string in a
test. The claim is narrow and checkable: a reader that names an empty session id, embeds a comma or
curly quote in a query, or is cut off mid-decision now yields the decision the contract promises
rather than a plausible but wrong one.
