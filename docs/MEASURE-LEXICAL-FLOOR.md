# MEASURE — The lexical floor, on the collection that published its price

## 0. One paragraph

`BEIR` is the only public collection in this campaign where the lexical floor has a **per-dataset**
number produced by a harness anyone can re-run: Pyserini's `2cr` page scores the `flat` indexes with
`--bm25` (`k1 = 0.9`, `b = 0.4`) and `ndcg_cut.10`. This round put `cortex-core`'s own `BM25` — the
`rankByBm25` / `indexDocuments` pair the published `@agentix-e/cortex-core/ontology` subpath exports,
and the one `cortex-memory`'s ontology façade reaches — on the same corpus and the same judgements, at
zero tokens, and read it twice: at this repository's production constants and at the anchored ones. On
the three datasets that finished in this pass the floor reads **0.4156** against the anchors' **0.4659**
over the same three — a **5.0-point** gap. The decomposition is not two slices of one pie: the analyser
costs **6.9 points** (anchored against the anchor) and the constants **recover 1.9** of them (production
against anchored, because `b = 0.75` is the better normalisation on two of the three collections), which
leaves the 5.0. The number is not a pass: it is the first time the floor has had a denominator that is not
this repository's own fixture.

## 1. What is measured, and what is deliberately not

| | measured here | not measured here |
| --- | --- | --- |
| scorer | `cortex-core` `BM25` (`k1`, `b` as arguments) | the memory arm's ranking (`lexicalRelevance` + vector fusion) |
| tokeniser | `tokenise` from `learning/documents.ts` — lowercase, no stemming, no stopword list | a stemmed analyser, which no module here implements |
| metric | `nDCG@10` per query, macro mean over datasets | recall, MRR, latency |
| corpus | `BEIR` test splits, the three that finished in this pass | `MS MARCO`, `NQ`, `Quora`, `HotpotQA` |

The middle row of the first column is the honest limit of the claim: the memory arm's ranking is a
term-overlap channel fused with a vector channel, and it is scored on `LongMemEval-S` (93.05). `BM25`
is the floor that channel is *supposed* to be measured against, and until this round it was a fixture
with a hand-computed number on it. A reader who wants to know how the memory arm ranks should read
`§236.213` and the `LongMemEval` figures; a reader who wants to know whether the lexical primitive is
worth its place should read this file.

## 2. Why the gap is two numbers and not one

A `BM25` reading is a function of the corpus, the judgements, the two constants and the tokeniser. A
single "ours versus theirs" delta mixes a constant with an analyser, and a reader can act on neither.
So every dataset is scored twice **against one index** — the index does not depend on `k1`/`b`, they
are applied when a query is scored — and the artifact carries:

- **`Δ constants`** = anchored − production. What changing two defaults would buy on this corpus.
- **`Δ analyser`** = anchored − published. What the missing stemmer and stopword list cost, bounded
  rather than isolated: isolating it means implementing stemming and re-running, which is a change to a
  production tokeniser and needs its own paired measurement rather than a comment.

## 3. Readings

Corpus: the `BEIR` test splits, downloaded from the host `BEIR`'s README names. Depth 10. Anchors:
Pyserini `2cr` at `d1b7731`, condition `BM25 flat`, `ndcg_cut.10`.

| dataset | queries scored | production (1.2 / 0.75) | anchored (0.9 / 0.4) | anchor | Δ constants | Δ analyser |
| --- | --- | --- | --- | --- | --- | --- |
| SciFact | 300 | 0.6426 | 0.6447 | 0.6789 | +0.0022 | −0.0342 |
| NFCorpus | 323 | 0.2972 | 0.2940 | 0.3218 | −0.0033 | −0.0278 |
| ArguAna | 1 406 | 0.3071 | 0.2504 | 0.3970 | −0.0568 | −0.1466 |
| **mean over the three** | 2 029 | **0.4156** | **0.3964** | **0.4659** | −0.0192 | −0.0695 |

Five things in that table are worth stating rather than leaving to the reader:

1. **The anchors' mean is over the same three datasets, not over `BEIR`'s eighteen.** The published
   `0.429` is a mean over eighteen collections that include `Quora` (0.789) and `FEVER` (0.753); a
   three-dataset mean compared to it would be a comparison of two populations. This is the defect the
   capability row `O-90` used to carry and no longer does.
2. **The constants are not the lever.** On `SciFact` and `NFCorpus` they are worth ±0.003; on `ArguAna`
   they are worth −0.057 *against* production, because `b = 0.75` normalises by length harder and
   `ArguAna`'s documents are long. There is no single pair that wins three collections, which is why
   the production pair stays where it is and the arm reports both.
3. **The gap is a chain, not two slices of one pie.** The analyser takes **6.9 points** (anchored against
   its anchor) and the constants **recover 1.9** of them (production against anchored), which leaves the
   **5.0**. Reading the two mean columns as "how much each cause owns" produces a decomposition that does
   not add up.
4. **A third of the queries are missed, not merely mis-ordered.** The top ten held **no** judged-relevant
   document for **64/300**, **101/323** and **492/1406** queries (21%, 31%, 35%). That is an answer that
   never entered the pool — the same shape as the twenty-one zero-recall questions in
   `docs/ANALYSIS-LEXICAL-ZERO-RECALL.md`, except that it happens on a public corpus a third party can
   recompute.
5. **The analyser's cost is a function of the text.** −0.028, −0.034, −0.147: the
   ordering follows the corpora's average query and document length. A stopword that occurs in every
   document carries almost no idf here and a great deal in a stemmed analyser's arithmetic, and
   `ArguAna`'s queries are two-hundred-token arguments.

## 4. The defect the anchor found

The first run of this arm read **`NFCorpus 0.5328`** against a published **0.3218**. A lexical arm
twenty-one points above a tuned `BM25` harness is not a better arm; it is a different metric. The cause
was the ideal gain:

```ts
// before: the ideal was the best ordering of the ten documents that came back
const ndcg = ndcgAtK(relevances, 10);
```

`ndcgAtK` normalises by the best ordering of **the list it is given**. Handing it the top ten makes the
ideal a top-ten ideal, and a collection whose queries carry dozens of judgements (`NFCorpus` averages
tens of relevant documents per query) then scores against a target that does not exist. For `SciFact`,
where a query has one or two judged documents, the two definitions coincide — which is exactly why one
dataset is not a test of the instrument. The repair computes the ideal over **every** judgement the
query has, capped at the depth:

```ts
const ideal = dcgAtK([...judged.values()].sort((left, right) => right - left), depth);
const ndcg = dcgAtK(relevances, depth) / ideal;
```

The regression test is a query with five reachable relevant documents and twenty judged ones: a perfect
top five is not a perfect top ten, and the reading is `0.6489` rather than `1`.

## 5. The defect the corpus found

`ArguAna` did not finish in two minutes. The scorer was correct and unusable: `rankByBm25` walked
**every document** and, for each, looped over every query term — 8,674 documents × 1,406 queries whose
text is a paragraph. An index whose own docblock explains that its point is to avoid scanning a
subject's neighbourhood was scanning the whole corpus per query.

The repair is the structure the name promised: `indexDocuments` now records a **posting list** per term
(document position and frequency, in document order) and `rankByBm25` accumulates scores per posting.
The three datasets above went from "not finishing" to **105 seconds**. Two consequences beyond speed:

- The redundant `documentFrequency` map is gone. A term's document frequency **is** its posting list's
  length, and two structures holding one fact are two structures that can disagree.
- The `score > 0` filter is gone. A document enters the accumulation only because a term matched, an
  `idf` is strictly positive by construction and the denominator is a sum of positives — so the filter
  was a branch no input could enter, and it is now a property of the data structure instead of a check.

Equivalence is a test rather than a claim: the fixture ranks through the postings and through a
reference implementation of the formula written **in the test**, over five queries at three depths, and
the two agree document for document.

## 6. Where this puts the floor against `SOTA`

| | cortex | published `BM25` on the same datasets | conclusion |
| --- | --- | --- | --- |
| `BEIR` nDCG@10, production constants | 0.4156 (3 datasets) | 0.4659 (same 3) | **below the floor by 5.0 points** |
| `BEIR` nDCG@10, anchored constants | 0.3964 | 0.4659 | below by 7.0 points |
| `BEIR` mean over eighteen, published | — | 0.429 | not comparable to a three-dataset mean |

The same six rows on one axis, with the two this repository measured in the cortex colour, are
`cortex-docs/docs/figures/fig-beir-ndcg10.png`. The two published `BM25` rows differ by **1.4 points**
on the same split, which is the size of the harness difference a reader has to allow before
attributing anything to a tokeniser — and it is larger than the whole effect of this repository's two
constants.

So: **cortex is not `SOTA` on `BEIR`, and it is not ahead of a plain `BM25` either** — it is behind it by
five points, for one identified reason (no stemming, no stopword list) that is a change to a shared
tokeniser rather than to this arm. The competitive question on this board is not "beat `BM25`", it is
"beat the dense and reranked systems above it" (`bge-small` 0.713 on `SciFact`, cross-encoder rerank
above that); a floor five points under `BM25` cannot be the starting line for that race. Naming it is
the point of the board.

## 7. Cost, and how to reproduce

**0 CNY.** No model, no embedding, no judge, no credential — the arm is deterministic arithmetic over a
public corpus, so it is the one measurement in this campaign that can be dispatched while the provider
account is empty. The only spend is runner minutes, bounded at 120 in
`.github/workflows/beir-bm25.yml` (dispatch-only, per constraint 15).

```sh
# local, with the three datasets already unpacked into /tmp/beir
node --import tsx bench/beir.ts --data /tmp/beir --only scifact,nfcorpus,arguana --out report.json
```

`scidocs` (142 MB) and `trec-covid` (74 MB) are in the anchor table and in the workflow's default list;
they are not in the table above because this pass fetched them over a link that delivered ~7 KB/s, which
is a fact about the sandbox rather than about the arm. The artifact prints a dataset it did not score as
`skipped` with the path it looked in, so a partial run cannot be read as a complete one.

## 8. What this changes, and what it does not

**Changes.** `O-90`'s acceptance is now a paired comparison against the anchor for *that dataset*, with
any mean taken only over the datasets both sides cover; `rankByBm25` is an index rather than a scan; and
`NFCorpus`, `SciFact` and `ArguAna` have readings where they had none. The capability ledger also named
this arm's first cost: `BM25_DEFAULTS` became an export whose only caller is the instrument, so it is
recorded in the boundary as `the-lexical-floor-s-own-constants` — what is instrument-only is the *named
pair*, not the scorer, which `cortex-memory`'s ontology façade reaches.

**Does not change.** No product default moved. `BM25_DEFAULTS` stays at `1.2 / 0.75` because the
constants are worth ±0.003 on two of three collections and −0.057 on the third — a change that helps one
collection and hurts another is a change with no evidence behind it. The tokeniser stays as it is for
the same reason a fix needs a measurement: adding stemming moves every lexical reading in this
repository, including the memory arm's, so it is a paired experiment (this arm on five collections, the
memory arm on 500 questions) and not a one-line change.
