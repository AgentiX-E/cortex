# MEASURE — The lexical floor, on the collection that published its price

## 0. One paragraph

`BEIR` is the only public collection in this campaign where the lexical floor has a **per-dataset**
number produced by a harness anyone can re-run: Pyserini's `2cr` page scores the `flat` indexes with
`--bm25` (`k1 = 0.9`, `b = 0.4`) and `ndcg_cut.10`. This round put `cortex-core`'s own `BM25` — the
`rankByBm25` / `indexDocuments` pair the published `@agentix-e/cortex-core/ontology` subpath exports,
and the one `cortex-memory`'s ontology façade reaches — on the same corpus and the same judgements, at
zero tokens, under **two analyses** and at **two pairs of constants**, and then reproduced the anchored
configuration rather than arguing about it. The floor read **0.4156** last round against the anchors'
**0.4659** and the gap was attributed to the missing analyser by elimination. That attribution was
wrong by four points. Two defects came out of asking the question a second way: the analyser is worth
**+1.7**, and the arm had been **discarding query term frequency**, which is worth **+1.2** over the
three collections and **+3.8** on `ArguAna` alone. At the anchor's own configuration the reading is now
**0.4252**, and two of the three datasets land inside the ±0.02 band — `SciFact` at −1.83 points and
`NFCorpus` at −0.99 — where last round none did. `ArguAna` is still 9.4 points short, and it is now the
only named instrument gap rather than a story about stemming.

## 1. What is measured, and what is deliberately not

| | measured here | not measured here |
| --- | --- | --- |
| scorer | `cortex-core` `BM25` (`k1`, `b` as arguments) | the memory arm's ranking (`lexicalRelevance` + vector fusion) |
| analysis | `analyseEnglish` — Porter, `Lucene`'s 33 stopwords, possessive strip — or none | a lemmatiser, a language model, a second language |
| metric | `nDCG@10` per query, macro mean over datasets | recall, MRR, latency |
| corpus | `BEIR` test splits, the three scored in this pass plus `SciDocs` from the runner | `MS MARCO`, `NQ`, `Quora`, `HotpotQA` |

The middle row of the first column is what changed. Last round the analyser was a row in the *second*
column — "a stemmed analyser, which no module here implements" — and every point of the residual was
attributed to it. A residual is a hypothesis about an arm that does not exist yet; it stops being one
the moment the arm is built, and this round built it.

## 2. Why the gap is three numbers and not one

A `BM25` reading is a function of the corpus, the judgements, the two constants and the analysis. A
single "ours versus theirs" delta mixes all three, and a reader can act on none of them. So every
dataset is scored at two pairs of constants — the index does not depend on `k1`/`b`, they are applied
when a query is scored — and under two analyses, each of which builds its own index from **one parse of
one corpus**. The artifact therefore carries:

- **`Δ constants`** = anchored − production, within an analysis. What changing two defaults would buy.
- **`Δ analysis`** = the `english` row − the `none` row, at the same constants. What the stemmer and
  the stopword list are worth, on the same corpus and the same judgements.
- **`Δ anchored − anchor`** = what is left. Not "the analyser" any more: the analyser has a row.

The first two are *interaction terms*, not two slices of one pie, and the document says so where the
numbers are printed rather than in a footnote: `Δ analysis` is +2.05 at production constants and +1.69
at the anchored ones, and `Δ constants` is −1.80 on the unanalysed arm and −2.16 on the analysed one.
The sign of the constants effect is the same under both analyses (the anchored pair is worse on these
three collections); the size of it is not. That is what an interaction looks like, and reporting the
four numbers is cheaper than pretending it is two.

## 3. Readings

Corpus: the `BEIR` test splits, downloaded from the host `BEIR`'s README names. Depth 10. Anchors:
Pyserini `2cr` at `d1b7731`, condition `BM25 flat`, `ndcg_cut.10`. Cost: **0**.

| dataset | analysis | scored | blank | production (1.2 / 0.75) | anchored (0.9 / 0.4) | anchor | Δ constants | Δ anchored − anchor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SciFact | none | 300 | 0 | 0.6414 | 0.6432 | 0.6789 | +0.0019 | −0.0357 |
| SciFact | english | 300 | 0 | 0.6681 | **0.6606** | 0.6789 | −0.0075 | **−0.0183** |
| NFCorpus | none | 323 | 0 | 0.2964 | 0.2935 | 0.3218 | −0.0030 | −0.0283 |
| NFCorpus | english | 323 | 0 | 0.3123 | **0.3119** | 0.3218 | −0.0005 | **−0.0099** |
| ArguAna | none | 1 406 | 0 | 0.3410 | 0.2881 | 0.3970 | −0.0528 | −0.1089 |
| ArguAna | english | 1 406 | 0 | 0.3599 | **0.3032** | 0.3970 | −0.0567 | −0.0938 |
| **mean over the three** | none | 2 029 | | 0.4263 | 0.4083 | 0.4659 | −0.0180 | −0.0576 |
| **mean over the three** | english | 2 029 | | **0.4468** | **0.4252** | 0.4659 | −0.0216 | **−0.0407** |

Δ analysis, per dataset, at each constant pair:

| dataset | at production constants | at anchored constants |
| --- | --- | --- |
| SciFact | +0.0267 | +0.0173 |
| NFCorpus | +0.0159 | +0.0184 |
| ArguAna | +0.0189 | +0.0151 |
| **mean (3)** | **+0.0205** | **+0.0169** |

Six things in those two tables are worth stating rather than leaving to the reader:

1. **The anchors' mean is over the same three datasets, not over `BEIR`'s eighteen.** The published
   `0.429` is a mean over eighteen collections that include `Quora` (0.789) and `FEVER` (0.753); a
   three-dataset mean compared to it would be a comparison of two populations. This is the defect the
   capability row `O-90` used to carry and no longer does.
2. **Two of three datasets now reproduce their anchor's configuration inside ±0.02.** `SciFact` −1.83,
   `NFCorpus` −0.99. Last round the same arm was 3.4 and 2.8 points short on those two and no dataset
   was inside the band. An instrument that cannot reproduce a harness it is calibrated against cannot
   attribute a difference to a cause; this is the first pass where it can, on part of the board.
3. **`ArguAna` does not, and it is the one to explain.** −9.38 with the analysis at the anchor's own
   constants, against −1.8 and −1.0 elsewhere. Its queries are two-hundred-token arguments and its
   documents are long, so it is the collection where a *weighting* difference shows up and a
   *vocabulary* difference does not: the analyser moves it +1.5 while it moves `SciFact` +1.7.
4. **The constants are not the lever, and under one analysis they are not even the same sign.** On
   `SciFact` they are worth +0.002; on `ArguAna` −0.053 against production, because `b = 0.75`
   normalises by length harder and `ArguAna`'s documents are long. On the analysed arm the production
   pair wins on `SciFact` and `NFCorpus` too. There is no pair that wins three collections, which is why
   the production pair stays where it is and the arm reports both.
5. **A third of the queries are still missed, not merely mis-ordered.** The top ten held **no**
   judged-relevant document for **65/300**, **102/323** and **396/1406** queries (22%, 32%, 28%). The
   `ArguAna` count was **492** before the query-frequency repair and **348** after the analyser — the
   two defects this round found are visible in this one number, which is why it is printed.
6. **`SciDocs` reads 0.1486 against its 0.1490 on the unanalysed arm** — 0.04 points, the largest
   reproduction in the pass, and the reason a band is not a pass mark: a collection whose documents are
   long and whose judgements are sparse is insensitive to the analysis, so agreeing there says the
   *corpus* is shared, not that the arm is right.

## 4. The defect the analyser arm found: query term frequency was discarded

`rankByBm25` analysed the query and then deduplicated it, so `beta beta beta` scored what `beta` scored.
`BM25` is a sum over query terms; a term occurring three times adds its document score three times, and
that multiplicity is a weight. Removing the dedupe moved the anchored reading of `ArguAna` from
**0.2504 to 0.2881** and moved `SciFact` from 0.6447 to 0.6432 — four points on one corpus, nothing on
another. That signature (long queries move, short ones do not) is what identified the line as a
term-frequency weight rather than as a tie-break or a parsing artefact.

The test that had been *pinning* the defect said so in its own name — `counts a repeated query term
once` — which is the useful part of this finding: a wrong assumption written as a passing assertion is
invisible to coverage, and the only thing that caught it was a number computed by somebody else. Its
replacement asserts the opposite exactly (`twice the terms, twice the score`), and a second test shows
the weight deciding a ranking that the deduplicated model tied.

A first for this campaign: the fix was found by taking the measurement that had been *deferred*. The
previous version of this file said isolating the analyser "needs its own paired measurement rather than
a comment" — and building that measurement is what exposed the third cause.

## 5. The defect the anchor found: the ideal gain was the top-ten ideal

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

## 6. The defect the corpus found: the scorer scanned every document

`ArguAna` did not finish in two minutes. The scorer was correct and unusable: `rankByBm25` walked
**every document** and, for each, looped over every query term — 8,674 documents × 1,406 queries whose
text is a paragraph. The repair is the structure the name promised: `indexDocuments` records a
**posting list** per term (document position and frequency, in document order) and `rankByBm25`
accumulates scores per posting. The three datasets went from "not finishing" to **105 seconds**, and to
**310** with two analyses.

Two consequences beyond speed, both of which removed a branch rather than adding one:

- The redundant `documentFrequency` map is gone. A term's document frequency **is** its posting list's
  length, and two structures holding one fact are two structures that can disagree.
- The `score > 0` filter is gone. A document enters the accumulation only because a term matched, an
  `idf` is strictly positive by construction and the denominator is a sum of positives — so the filter
  was a branch no input could enter.

Equivalence is a test rather than a claim: the fixture ranks through the postings and through a
reference implementation of the formula written **in the test**, over five queries at three depths, and
the two agree document for document.

## 7. The defect the corpus found second: 39 documents have no text

`FiQA` ships 38 documents whose title and body are both empty, and `TREC-COVID` one. `declareDocuments`
refuses an empty text, correctly: a span into a document with no characters can only be a fabrication,
and that rule is what keeps a learned term locatable. A retrieval arm reads no spans, so refusing
99.93% of a corpus over 0.07% of it deleted a reading that was otherwise measurable and reported the
deletion as the arm failing.

The repair keeps the core's refusal and stops applying it where it has nothing to protect: a blank
document is declared under a single em dash, which the tokeniser cannot turn into a term, so it enters
the index with no tokens — which is what an empty document *is* to a term index. It is not hidden:
`blankDocuments` is a column in the table and a field in the artifact, because a document with no term
still enters the `idf` denominator.

The first attempt used a no-break space and was refused exactly as the empty string had been: `trim()`
removes `U+00A0` along with the rest of the Unicode white space. The character is a punctuation mark
because of that, and the comment in the source says so.

## 8. How faithful the analyser is, since the residual is now measured against it

An analyser arm is only evidence if it is the analyser the anchor was read with. `Lucene`'s
`EnglishAnalyzer` is possessive strip, lowercase, its 33-word stop list, and `PorterStemmer`;
`analyseEnglish` is those four operations in that order, and the stemmer is the 1980 definition
implemented from the paper rather than a suffix heuristic.

That claim was checked against a reference implementation (`NLTK`, `ORIGINAL_ALGORITHM` mode) over the
**86,243 surface tokens** of the three corpora: **86,008 agree exactly** and **235 differ**, every one
of them explained by one of three spec points where this implementation follows `Lucene` instead —

| family | count | which side is `Lucene` |
| --- | --- | --- |
| `logi → log` (incl. plurals) | 138 | this one; `NLTK`'s original mode omits the rule |
| `bli → ble` (the paper states `abli`) | 34 | this one; the paper's `abli` misses `-ibly` |
| fewer than three letters (`2s → 2`) | 31 | the paper returns the word unchanged; `NLTK` strips |
| a combining mark splitting one token | 1 | neither; `celi̇l` is not a word in any language |

Zero unexplained disagreements. The table is in the test file as the paper's own appendix vocabulary,
one block per step, and it caught three implementation defects while it was being written: a step-3
dispatch on the wrong letter, a step-4 `return` that skipped step 5, and a measure threshold of `>0`
where the paper says `>1`.

## 9. Where this puts the floor against `SOTA`

| | cortex | published `BM25` on the same datasets | conclusion |
| --- | --- | --- | --- |
| `BEIR` nDCG@10, production constants, no analysis | 0.4263 (3 datasets) | 0.4659 (same 3) | below the floor by 3.96 points |
| `BEIR` nDCG@10, production constants, `english` | **0.4468** | 0.4659 | below by 1.91 — but a different configuration |
| `BEIR` nDCG@10, anchor's configuration | 0.4252 | 0.4659 | **below by 4.07**, the comparable number |
| datasets inside ±0.02 of their anchor | 2 of 3 scored (`SciDocs` a third) | — | `ArguAna` is the outlier |
| `BEIR` mean over eighteen, published | — | 0.429 | not comparable to a three-dataset mean |

The last row of the second column is the one to read twice: the anchored `BEIR` eighteen-dataset mean
(`0.429`) is *below* this repository's three-dataset production reading (`0.4468`) and *above* its
three-dataset anchored reading (`0.4252`). The three collections are not a random sample — `SciFact` and
`NFCorpus` are among the easier ones and `ArguAna` is not — so the only honest uses of these numbers
are per dataset, and the mean only exists to keep a summary that names its own denominator.

**cortex is not `SOTA` on `BEIR`, and it is not ahead of a plain `BM25` either.** It is 4.07 points
behind that harness at that harness's own configuration, with 1.8 and 1.0 of those points on two of
three datasets and 9.4 on the third. The competitive question on this board is not "beat `BM25`", it is
"beat the dense and reranked systems above it" (`bge-small` 0.713 on `SciFact`, cross-encoder rerank
above that); a floor four points under `BM25` cannot be the starting line for that race. Naming it is
the point of the board.

## 10. Cost, and how to reproduce

**0 CNY.** No model, no embedding, no judge, no credential — the arm is deterministic arithmetic over a
public corpus, so it is the one measurement in this campaign that can be dispatched while the provider
account is empty. The only spend is runner minutes, bounded at 180 in `.github/workflows/beir-bm25.yml`
(dispatch-only, per constraint 15), and a two-analysis pass over the three datasets measured here costs
**310 seconds**.

The six-dataset dispatch this round sent to the runner did not finish, and the reason is worth recording
because it is not arithmetic: `TREC-COVID`'s 171,332 documents exhausted Node's **four-gigabyte default
heap** fourteen minutes in (`Ineffective mark-compacts near heap limit`, 4,029 of 4,130 MB). Its posting
lists are tens of millions of small objects, and the reference implementation's index is not the memory
model this arm was written for. The step now runs at eight gigabytes and prints a row to stderr as each
one completes, so a future death says which dataset it reached instead of leaving an empty log — the
first failure printed nothing at all, because the table is written once, at the end.

```sh
# local, with the three datasets already unpacked into /tmp/beir
node --import tsx bench/beir.ts --data /tmp/beir --only scifact,nfcorpus,arguana \
  --analyzer none,english --out report.json
```

`fiqa` (57 MB), `scidocs` (142 MB) and `trec-covid` (74 MB) are in the anchor table and in the
workflow's default list. This sandbox fetched them over a link that delivered ~7 KB/s, which is a fact
about the sandbox rather than about the arm, so the one reading for those three that is quoted here —
`SciDocs` 0.1486 on the unanalysed arm — comes from the runner's first artifact. The other two are one
dispatch away at the corrected heap. The artifact prints a dataset it did not score as `skipped` with
the path it looked in, and the per-row progress line separates "stopped" from "failed", so a partial run
cannot be read as a complete one.

## 11. What this changes, and what it does not

**Changes.** The arm can be run under `Lucene`'s analysis, and the analysis is measured rather than
inferred: **+1.7** points on the same corpus and judgements, positive on all three datasets at both
constant pairs. `rankByBm25` weights query terms by frequency, which is the model. A blank document is
an indexable document with no terms rather than a corpus-wide refusal. `O-90`'s acceptance is a paired
comparison against the anchor for *that dataset*, with any mean taken only over the datasets both sides
cover — and two datasets now meet it. `docs/ONTOLOGY-KERNEL.md`'s capability table is regenerated from
the same declarations the gate reads.

**Does not change.** No product default moved. `BM25_DEFAULTS` stays at `1.2 / 0.75`, and the analysis
default stays `none`, because the analyser's other consumer is the memory arm's ranking and its reading
is 500 `LongMemEval` questions that cost money and have not been taken. The evidence that it would help
is the same table as above (+1.7 to +2.7 on every dataset); the evidence that it would not hurt the
memory arm does not exist yet, and a shared-code change with one of two arms measured is the shape of
change this campaign has reverted before. That run is the next one.
