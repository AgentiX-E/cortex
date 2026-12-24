# Design: the tokenizer contract

> Status: implemented (T0 of the TencentDB-Agent-Memory adoption plan, extended to non-CJK non-Latin
> scripts). Package: `@agentix-e/cortex-core` (`src/text/tokenizer.ts`), consumed by
> `@agentix-e/cortex-memory` (`src/relevance.ts`).
> Tests: `cortex-core/src/__tests__/text-tokenizer.test.ts`, `cortex-memory/src/__tests__/relevance-cjk.test.ts`.

## The problem this replaces

Every lexical consumer in the memory package — `contentTerms` and `contentTokens` in `relevance.ts`, the
postings and idf weights in `retrieval/search-index.ts`, the excerpt window in `excerpt.ts` and the evidence-room
planner in `width.ts` — asked the same question through one regex: `/[a-z0-9]+/gi`. On English that regex is a
good definition of a word. On Chinese it returns **nothing**:

```ts
contentTerms('用户五月去日本旅行，偏好TypeScript'); // before: ['typescript']
```

That was not a small recall loss. On a 120-question Chinese corpus, `SearchIndex`'s lexical channel scored
R@1 0.0083 with 120/120 queries at zero signal, and `planEvidenceRoom` answered `unsignalled` on 120/120
questions — the planner could not see a question it could not tokenize. English readings, meanwhile, were
produced under that regex and must not move.

## The contract

```ts
export type TokenizerToken = { readonly term: string; readonly at: number };

export interface Tokenizer {
  readonly id: string;          // 'cjk-icu' | 'cjk-bigram'
  readonly version: string;     // 'icu-<8 hex>' | 'v2'
  readonly degraded: boolean;   // true when the bigram fallback is active
  tokens(text: string): readonly TokenizerToken[];
  terms(text: string): readonly string[];
}

export function createTokenizer(options?: { readonly segmenter?: WordSegmenter | null }): Tokenizer;
```

A token is a lowercased surface term plus a **UTF-16 code-unit offset** (`at`), which is the unit
`String.prototype.slice` and the excerpt window use. Offsets are measured on the original string so a consumer
can cut the source text without a second tokenizer.

## Two halves, two rules

1. **Latin runs stay exactly the legacy rule.** ASCII `[a-z0-9]+`, case-insensitive, no `u` flag, scanned over
   the gaps between CJK runs. `alice's` → `alice`, `s`; `2024-05-01` → `2024`, `05`, `01`; `SARS-CoV-2` →
   `sars`, `cov`, `2`. Every archived reading of `lexicalRelevance`, `SearchIndex` and `planEvidenceRoom`
   reproduces term-for-term at the same offsets; the parity test recomputes the legacy regex and asserts
   equality on an English corpus that includes contractions, hyphenated compounds and dates.
2. **CJK ideograph runs are segmented into words.** Runs in `U+3400–4DBF`, `U+4E00–9FFF`, `U+F900–FAFF` and
   the supplementary extensions (`U+20000–2FA1F`) go through `Intl.Segmenter('zh', { granularity: 'word' })`,
   a pure-JavaScript API available in Node 22 and current browsers with no native dependency. Only segments
   with `isWordLike !== false` become terms. Segmentation is applied **inside** a maximal CJK run, so it never
   merges a Latin word into a Chinese one.

3. **Other scripts are tokenized too.** A gap between CJK runs is scanned for Unicode letter/mark/number
   runs (`[\p{L}\p{M}\p{N}]+`). A **spaced script** (Cyrillic, Greek, Arabic, Hebrew, Devanagari, Hangul, ...)
   keeps a word as one lowercased term at the run's UTF-16 offset. An **unspaced script** (kana, Thai, Lao,
   Khmer, Myanmar) is segmented like CJK — the runtime's segmenter when available, overlapping code-point
   bigrams otherwise — so a Japanese kana or Thai query is not one useless term. ASCII sub-runs inside a
   mixed run are left to the Latin rule, so the legacy term-for-term parity is unchanged.

This is additive: the English path is the old path, the Chinese path is word segmentation, and the other
scripts are word runs or segmented runs on the same contract.

## Deterministic fallback and identity

`Intl.Segmenter` depends on the runtime's ICU data, so two machines can segment differently under the same
source. Rather than pretend the tokenizer is a constant, every instance reports identity:

- `id: 'cjk-icu'`, `version: 'icu-<fingerprint>'`, `degraded: false` — the fingerprint is a 32-bit FNV-1a hash
  of a fixed probe sentence's segmentation, so an artifact recording the identity can tell whether two runs
  tokenized alike;
- `id: 'cjk-bigram'`, `version: 'v2'`, `degraded: true` — used when the runtime has no `Intl.Segmenter` or
  constructing one throws. Segmentation is deterministic overlapping code-point bigrams (a single code point
  stays a unigram), never a silent return to zero terms. `v2` marks the extension to unspaced non-CJK scripts.

The `id` names stay `cjk-icu` / `cjk-bigram` so an artifact recorded before the extension still compares;
the probe sentence the fingerprint hashes now includes Cyrillic, Thai and katakana, so a runtime whose
segmentation of those differs reports a different `version`.

`options.segmenter` injects a segmenter (or `null` to force the fallback) so both paths are testable.

## What the tokenizer refuses to know

No stopword list and no stemmer. Those are language judgements that belong to the consumer that can explain
them: `cortex-memory/src/relevance.ts` owns both lists.

- Latin terms are filtered by the existing `STOPWORDS` set and the `length >= 2` rule, then keyed through the
  existing English analyzer when `analysis: 'english'`.
- CJK terms are filtered by a small literal `CJK_STOPWORDS` list (particles, pronouns, copulas, prepositions,
  conjunctions, classifiers, and the common merged forms a segmenter produces such as `我的`). A
  single-character CJK term is **kept** unless it is in that list, because a single Chinese character can be a
  whole word (`猫`) where a single Latin letter is usually a contraction tail. CJK terms are never stemmed.

## Consumers

Because `contentTerms` and `contentTokens` are the single definition of "the question mentions this word", the
contract reaches every lexical consumer without a second implementation:

| Consumer | How it uses the contract |
| --- | --- |
| `cortex-memory/src/relevance.ts` | `contentTokens` iterates `TOKENIZER.tokens(text)`; `contentTerms` maps it |
| `cortex-memory/src/retrieval/search-index.ts` | postings and idf weights are built over `contentTerms` |
| `cortex-memory/src/excerpt.ts` | window anchors come from `contentTokens(text).at` |
| `cortex-memory/src/width.ts` (`planEvidenceRoom`) | scores turns with `lexicalRelevance` |
| `cortex-memory/src/resolution.ts` | resolves matches through `contentTokens` |

## Verification

Deterministic corpus, no model calls, real built functions (`cortex-memory/dist`). Before/after on the same
120 Chinese + 156 bilingual questions:

| Reading | Before | After |
| --- | --- | --- |
| `contentTerms('用户五月去日本旅行，偏好TypeScript')` | `['typescript']` | `['用户','五月','日本','旅行','偏好','typescript']` |
| Chinese lexical R@1 / zero-signal | 0.0083 / 120 | 1.000 / 0 |
| Chinese `SearchIndex` R@1 / zero-signal | 0.0083 / 120 | 1.000 / 0 |
| Bilingual (156) lexical R@1 / MRR | 0.6154 / 0.6185 | 1.000 / 1.000 |
| `planEvidenceRoom` Chinese (8 candidates) | `unsignalled` 120/120 | `capped` 120/120 |
| English token sequence (parity corpus) | legacy | identical |

The bilingual gain is exactly the 60 Chinese questions; the 96 English questions are unchanged (96/96 before
and after). The corpus is synthetic and measures mechanism reach, not benchmark SOTA.

## Limits

- Non-CJK, non-ASCII scripts (Cyrillic, Greek, Arabic, Hebrew, Indic) are still not tokenized; they are the
  natural next extension of the same contract.
- ICU version drift changes segmentation; record `Tokenizer.id` and `Tokenizer.version` in artifacts that
  index or score with this tokenizer.
- Existing 500-question LongMemEval readings are English and were not re-measured: the parity gate is the
  evidence that they do not move.
