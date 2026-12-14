# MEASURE — The lexical floor, on the collection that published its price

## 0. One paragraph

`BEIR` is the only public collection in this campaign where the lexical floor has a **per-dataset**
number produced by a harness anyone can re-run: Pyserini's `2cr` page scores the `flat` indexes with
`--bm25` (`k1 = 0.9`, `b = 0.4`) and `ndcg_cut.10`. This round put `cortex-core`'s own `BM25` — the
`rankByBm25` / `indexDocuments` pair the published `@agentix-e/cortex-core/ontology` subpath exports,
and the one `cortex-memory`'s ontology façade reaches — on the same corpus and the same judgements, at
zero tokens, under **two analyses** and at **two pairs of constants**, and then reproduced the anchored
configuration rather than arguing about it. The floor read **0.4156** a round earlier against the anchors'
**0.4659** and the gap was attributed to the missing analyser by elimination. That attribution was
wrong by four points. Two defects came out of asking the question a second way: the analyser is worth
**+1.8** at production constants (**+1.2** at the anchored pair) over six datasets, and the arm had
been **discarding query term frequency**, which is worth **+0.7** more over those six and **+3.8** on
`ArguAna` alone. A third pass against the anchored command's own flags found three further
instrument defects — the query's own document was never excluded (`--remove-query`), the gain was
exponential rather than `trec_eval`'s linear relevance, and a negative qrels grade was counted
(§13). With those repaired the reading at the anchor's own configuration is **0.3829** against the
anchors' **0.3963** over the same six — **−1.3 points** — and **five of the six land inside the ±0.02
band** (`SciFact` −1.83, `NFCorpus` −1.15, `FiQA` −0.81, `ArguAna` **+0.87**, `SciDocs` −0.42). The
one that does not is `TREC-COVID` (−4.70), and that is now the single named instrument gap rather
than a story about stemming. At production constants with the English analysis the arm reads
**0.4030**, 0.67 above the anchor harness — a different configuration, reported beside it rather
than in place of it.

## 1. What is measured, and what is deliberately not

|          | measured here                                                                  | not measured here                                             |
| -------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| scorer   | `cortex-core` `BM25` (`k1`, `b` as arguments)                                  | the memory arm's ranking (`lexicalRelevance` + vector fusion) |
| analysis | `analyseEnglish` — Porter, `Lucene`'s 33 stopwords, possessive strip — or none | a lemmatiser, a language model, a second language             |
| metric   | `nDCG@10` per query, macro mean over datasets                                  | recall, MRR, latency                                          |
| corpus   | `BEIR` test splits, all six this arm ships anchors for                         | `MS MARCO`, `NQ`, `Quora`, `HotpotQA`                         |

The middle row of the first column is what changed. Last round the analyser was a row in the _second_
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

The first two are _interaction terms_, not two slices of one pie, and the document says so where the
numbers are printed rather than in a footnote: `Δ analysis` is +1.82 at production constants and +1.19
at the anchored ones, and `Δ constants` is −1.39 on the unanalysed arm and −2.02 on the analysed one.
The anchored pair is worse on five of six under the analysed arm and on four of six unanalysed
(`SciFact` unanalysed is +0.002 the other way, and `TREC-COVID` +0.005); the size of the constants
effect is not the same under both analyses. That is what an interaction looks like, and reporting the
four numbers is cheaper than pretending it is two.

## 3. Readings

Corpus: the `BEIR` test splits, downloaded from the host `BEIR`'s README names. Depth 10. Anchors:
Pyserini `2cr` at `d1b7731`, condition `BM25 flat`, `ndcg_cut.10`. Cost: **0**.

| dataset               | analysis | scored | blank | production (1.2 / 0.75) | anchored (0.9 / 0.4) | anchor | Δ constants | Δ anchored − anchor |
| --------------------- | -------- | ------ | ----- | ----------------------- | -------------------- | ------ | ----------- | ------------------- |
| SciFact               | none     | 300    | 0     | 0.6414                  | 0.6432               | 0.6789 | +0.0019     | −0.0357             |
| SciFact               | english  | 300    | 0     | 0.6681                  | **0.6606**           | 0.6789 | −0.0075     | **−0.0183**         |
| NFCorpus              | none     | 323    | 0     | 0.2952                  | 0.2922               | 0.3218 | −0.0030     | −0.0296             |
| NFCorpus              | english  | 323    | 0     | 0.3106                  | **0.3103**           | 0.3218 | −0.0003     | **−0.0115**         |
| FiQA                  | none     | 648    | 38    | 0.2311                  | 0.2237               | 0.2361 | −0.0074     | −0.0124             |
| FiQA                  | english  | 648    | 38    | 0.2427                  | **0.2280**           | 0.2361 | −0.0147     | **−0.0081**         |
| ArguAna               | none     | 1 406  | 0     | 0.4595                  | 0.3848               | 0.3970 | −0.0747     | −0.0122             |
| ArguAna               | english  | 1 406  | 0     | 0.4878                  | **0.4057**           | 0.3970 | −0.0820     | **+0.0087**         |
| SciDocs               | none     | 1 000  | 0     | 0.1482                  | 0.1430               | 0.1490 | −0.0052     | −0.0060             |
| SciDocs               | english  | 1 000  | 0     | 0.1522                  | **0.1448**           | 0.1490 | −0.0073     | **−0.0042**         |
| TREC-COVID            | none     | 50     | 1     | 0.5335                  | 0.5386               | 0.5947 | +0.0051     | −0.0561             |
| TREC-COVID            | english  | 50     | 1     | 0.5568                  | **0.5477**           | 0.5947 | −0.0092     | **−0.0470**         |
| **mean over the six** | none     | 3 727  |       | 0.3848                  | 0.3709               | 0.3963 | −0.0139     | −0.0253             |
| **mean over the six** | english  | 3 727  |       | **0.4030**              | **0.3829**           | 0.3963 | −0.0202     | **−0.0134**         |

Δ analysis, per dataset, at each constant pair:

| dataset      | at production constants | at anchored constants |
| ------------ | ----------------------- | --------------------- |
| SciFact      | +0.0267                 | +0.0173               |
| NFCorpus     | +0.0154                 | +0.0181               |
| FiQA         | +0.0117                 | +0.0043               |
| ArguAna      | +0.0282                 | +0.0209               |
| SciDocs      | +0.0040                 | +0.0019               |
| TREC-COVID   | +0.0233                 | +0.0091               |
| **mean (6)** | **+0.0182**             | **+0.0119**           |

Seven things in those two tables are worth stating rather than leaving to the reader:

1. **The anchors' mean is over the same six datasets, not over `BEIR`'s eighteen.** The published
   `0.429` is a mean over eighteen collections that include `Quora` (0.789) and `FEVER` (0.753); a
   six-dataset mean compared to it would be a comparison of two populations. This is the defect the
   capability row `O-90` used to carry and no longer does.
2. **Five of six datasets reproduce their anchor's configuration inside ±0.02**: `SciFact` −1.83,
   `NFCorpus` −1.15, `FiQA` −0.81, `ArguAna` +0.87, `SciDocs` −0.42. Earlier the same arm was 3.4 and
   2.8 points short on the two it scored and no dataset was inside the band; the previous round got
   four of six, and the self-hit and gain repairs in §13 moved the fifth (`ArguAna`) above its anchor.
   An instrument that cannot reproduce a harness it is calibrated against cannot attribute a
   difference to a cause; five of six is the first pass where it can, on almost the whole board.
3. **One does not, and it is the named gap.** `TREC-COVID` −4.70 at the anchored pair (and −5.61
   unanalysed). Its 50 queries carry dozens of judgements each, so the ideal gain is computed over
   the whole judgement list while the top ten holds a small share of it. The arm's earlier −6.99 was
   inflated by the exponential-gain defect (`2^rel − 1` against `trec_eval`'s linear `rel`); the
   repair moved the row 2.3 points without closing it. `ArguAna`'s former −9.38 was not a weighting
   difference: 1,298 of its 1,406 queries are corpus documents verbatim, the anchor's
   `--bm25 --remove-query` drops the query itself, and the arm was scoring the query as its own first
   hit. Excluding it moved `english` from 0.3032 to **0.4057**, +0.87 above the anchor.
4. **The constants are not the lever, and under one analysis they are not even the same sign.** On
   `SciFact` they are worth +0.002 on the unanalysed arm and −0.008 analysed; on `ArguAna` −0.075 to
   −0.082 against production, because `b = 0.75` normalises by length harder and `ArguAna`'s
   documents are long. On the analysed arm the production pair wins on five of six and loses on
   `TREC-COVID` by 0.009. There is no pair that wins six collections, which is why the production
   pair stays where it is and the arm reports both.
5. **A third of the queries are still missed, not merely mis-ordered.** On the analysed arm the top ten
   held **no** judged-relevant document for **55/300**, **101/323**, **336/648**, **315/1406**,
   **515/1000** and **3/50** queries. The `ArguAna` count was **492** on the arm this round started
   from: the query-frequency repair took 96 of those, the analyser 48 more, and the self-hit
   exclusion 33 more — which is how a weighting defect, a vocabulary defect and an instrument defect
   show up in one number rather than in three paragraphs.
6. **The analyser's value shrinks as the collections get harder.** At the anchored pair +1.7, +1.8,
   +0.4, +2.1, +0.2, +0.9 (mean +1.2; at production constants +2.7, +1.5, +1.2, +2.8, +0.4, +2.3,
   mean +1.8): `FiQA` and `SciDocs` are the two where stemming buys almost nothing, because their
   queries are already short and their gold documents already share the query's words. A single mean
   over six hides that, and the per-dataset column is why the arm reports six rows rather than one.
7. **`SciDocs` reads 0.1482 on the unanalysed arm, against 0.1486 in the first pass.** The difference is
   query term frequency on queries of two or three words — small, and in the direction that says the
   dedupe was not the reason that collection reproduced its anchor in the first place.

## 4. The defect the analyser arm found: query term frequency was discarded

`rankByBm25` analysed the query and then deduplicated it, so `beta beta beta` scored what `beta` scored.
`BM25` is a sum over query terms; a term occurring three times adds its document score three times, and
that multiplicity is a weight. Removing the dedupe moved the anchored reading of `ArguAna` from
**0.2504 to 0.2881** and moved `SciFact` from 0.6447 to 0.6432 — four points on one corpus, nothing on
another. That signature (long queries move, short ones do not) is what identified the line as a
term-frequency weight rather than as a tie-break or a parsing artefact.

The test that had been _pinning_ the defect said so in its own name — `counts a repeated query term
once` — which is the useful part of this finding: a wrong assumption written as a passing assertion is
invisible to coverage, and the only thing that caught it was a number computed by somebody else. Its
replacement asserts the opposite exactly (`twice the terms, twice the score`), and a second test shows
the weight deciding a ranking that the deduplicated model tied.

A first for this campaign: the fix was found by taking the measurement that had been _deferred_. The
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
const ideal = dcgAtK(
  [...judged.values()].sort((left, right) => right - left),
  depth,
);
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
the index with no tokens — which is what an empty document _is_ to a term index. It is not hidden:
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

| family                                | count | which side is `Lucene`                              |
| ------------------------------------- | ----- | --------------------------------------------------- |
| `logi → log` (incl. plurals)          | 138   | this one; `NLTK`'s original mode omits the rule     |
| `bli → ble` (the paper states `abli`) | 34    | this one; the paper's `abli` misses `-ibly`         |
| fewer than three letters (`2s → 2`)   | 31    | the paper returns the word unchanged; `NLTK` strips |
| a combining mark splitting one token  | 1     | neither; `celi̇l` is not a word in any language      |

Zero unexplained disagreements. The table is in the test file as the paper's own appendix vocabulary,
one block per step, and it caught three implementation defects while it was being written: a step-3
dispatch on the wrong letter, a step-4 `return` that skipped step 5, and a measure threshold of `>0`
where the paper says `>1`.

## 9. Where this puts the floor against `SOTA`

|                                                   | cortex              | published `BM25` on the same datasets | conclusion                                          |
| ------------------------------------------------- | ------------------- | ------------------------------------- | --------------------------------------------------- |
| `BEIR` nDCG@10, production constants, no analysis | 0.3848 (6 datasets) | 0.3963 (same 6)                       | below the floor by 1.14 points                      |
| `BEIR` nDCG@10, production constants, `english`   | **0.4030**          | 0.3963                                | above by 0.67 — but a different configuration       |
| `BEIR` nDCG@10, anchor's configuration            | 0.3829              | 0.3963                                | **below by 1.34**, the comparable number            |
| datasets inside ±0.02 of their anchor             | 5 of 6              | —                                     | `TREC-COVID` alone is the outlier                   |
| `BEIR` mean over eighteen, published              | —                   | 0.429                                 | not comparable to a six-dataset mean                |

The last row of the second column is the one to read twice: the published `BEIR` eighteen-dataset mean
(`0.429`) is _above_ every reading here, including the best one, and it is a mean over a population that
contains `Quora` (0.789) and `FEVER` (0.753). The only honest use of these numbers is per dataset; the
mean exists to keep a summary that names its own denominator.

**cortex is not `SOTA` on `BEIR`.** At the anchor harness's own configuration it is 1.34 points behind
(and 3 of 6 unanalysed rows inside two points, 5 of 6 analysed); at production constants with the
English analysis it is 0.67 above that harness, which is a different configuration and does not make
the comparable row disappear. The competitive question on this board is not "beat `BM25`", it is "beat
the dense and reranked systems above it" (`bge-small` 0.713 on `SciFact`, cross-encoder rerank above
that); a floor 1.3 points under `BM25` cannot be the starting line for that race. Naming it is the
point of the board.

## 10. Cost, and how to reproduce

**0 CNY.** No model, no embedding, no judge, no credential — the arm is deterministic arithmetic over a
public corpus, so it is the one measurement in this campaign that can be dispatched while the provider
account is empty. The only spend is runner minutes, bounded at 180 in `.github/workflows/beir-bm25.yml`
(dispatch-only, per constraint 15). The six rows above are run `49414562764`, one runner job over the
six-dataset default after the three instrument repairs in §13; the sandbox re-scored its three local
datasets with the same code (`evidence/beir/report.json`) and agrees row for row.

The runner job is worth recording because its first attempt failed on memory rather than on arithmetic:
`TREC-COVID`'s 171,332 documents exhausted Node's **four-gigabyte default heap** fourteen minutes in
(`Ineffective mark-compacts near heap limit`, 4,029 of 4,130 MB), and the log held **no progress at all**
because the table is written once, at the end. The step now runs at eight gigabytes and the bench prints
a row to stderr as each completes; the re-dispatch scored all three in one pass, which is how the heap
diagnosis was confirmed rather than assumed. Its posting lists are tens of millions of small objects: the
reference implementation's index does not fit in two gigabytes at that corpus size, and a sharded run
would be the next step if a third analysis were added.

```sh
# local, with the datasets unpacked into /tmp/beir
node --import tsx bench/beir.ts --data /tmp/beir --only scifact,nfcorpus,arguana \
  --analyzer none,english --out report.json
```

This sandbox fetched `fiqa`, `scidocs` and `trec-covid` over a link that delivered ~7 KB/s, which is a
fact about the sandbox rather than about the arm; the sandbox therefore cannot rebuild the runner
artifact in place, so the complete six-dataset job is kept as
`evidence/beir/report-runner.json` in `cortex-docs` (run `49414562764`) and the local three-dataset
re-score as `evidence/beir/report.json`. The artifact prints a dataset it did not score as `skipped`
with the path it looked in, and each row carries its own `scored`, `blankDocuments` and `missed`
counts, so a partial run cannot be read as a complete one.

## 11. What this changes, and what it does not

**Changes.** The arm can be run under `Lucene`'s analysis, and the analysis is measured rather than
inferred: **+1.8** points over six datasets at production constants (**+1.2** at the anchored pair) and
positive on all six at both constant pairs, +2.7 and +2.1 on the two where stemming has the most to do.
`rankByBm25` weights query terms by frequency, which is the model. The scorer excludes the query's own
document as `--remove-query` does, sums linear gain as `trec_eval`'s `ndcg_cut` does, and treats a
negative grade as unjudged (§13). A blank document is an indexable document with no terms rather than a
corpus-wide refusal. `O-90`'s acceptance is a paired comparison against the anchor for _that dataset_,
with any mean taken only over the datasets both sides cover — and **five of six** now meet it. The arm
scales to a 171,332-document corpus once the process is given more than Node's default heap, and it
prints a row as it goes so the next failure is diagnosable. `docs/ONTOLOGY-KERNEL.md`'s capability
table is regenerated from the same declarations the gate reads.

**Does not change.** No product default moved. `BM25_DEFAULTS` stays at `1.2 / 0.75`, and the analysis
default stays `none`. The 500-question `LongMemEval` run that decides the memory arm's default was
taken (`PREREG-LEXICAL-ANALYSIS.md`, run `49407995240`): `english` read 94.10% against the registered
arm's 93.05%, +1.05 points, but the paired exact McNemar is b = 15, c = 7, p = 0.134 — the pre-registered
adoption bar was not met, so `none` stays the default with a null result on record rather than an
unmeasured hope.

## 12. The option on the product side

A measured difference that no configuration can reach is a reading, not a capability. The analysis
module (`analyseEnglish`, with the shared tokeniser it reads) lives in `cortex-core`'s `text/` module
and is exported from `@agentix-e/cortex-core`; the ontology lexical arm reads the same module through
the guard's pinned edge, and the memory arm's lexical channel reads it through one option rather
than a second tokeniser:

```ts
const memory = new CortexMemory({
  llm,
  now: Date.now(),
  index: { channels: ['lexical'], lexicalAnalysis: 'english' },
});
```

| where                                | what it does                                                                                                                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SearchIndexOptions.lexicalAnalysis` | `'none'` (default) compares surface words; `'english'` compares Porter stems from the same module the BEIR arm uses                                                                                                                                                 |
| `assertLexicalAnalysis`              | refuses any other string at construction, for the shape of defect a type cannot reach: the value arrives from an environment variable in the arm and as plain JavaScript everywhere else                                                                            |
| `contentTokens`                      | keeps `at` as an offset into the **original** string (excerpt windows and the resolution form slice original characters), and carries the stem as `term`; the length and stop-word tests read the surface word, because the 33-word list is a list of surface words |
| `CORTEX_MEMORY_LEXICAL_ANALYSIS`     | the arm's dispatch variable; `readLexicalAnalysis` accepts only `none`, `english`, or unset and rejects near misses by name                                                                                                                                         |
| `memoryArmConfig.lexicalAnalysis`    | always recorded, `none` included, so "matched surface words" and "the field was not recorded" cannot be read as the same row                                                                                                                                        |
| `tools/lexical-recall-calibrate.py`  | normalises an absent value in a reference produced before the field existed to `none`, rather than reporting it as a change                                                                                                                                         |

**Why the whole channel moves and only the channel moves.** The postings, the candidate set, the score
and the reported score all read one `contentTerms` call with the index's own `analysis`. An index that
stems postings while a query matches surfaces is not a different weighting, it is a zero for every
query; keeping the analysis on the index is the same property `lexicalWeighting` buys one level up.

**Why the default did not move.** The evidence on this table is about ranking documents against
queries, scored by summed term frequencies. The memory arm scores coverage of a question's distinct
terms over a turn, then fuses by rank with a vector channel. Every matched key earns full credit in
that score, so a stem that merges two unrelated words manufactures a match, not merely a tie. The
500-question run with `lexicalAnalysis=english` against the registered arm has now been taken
(`docs/PREREG-LEXICAL-ANALYSIS.md`, run `49407995240`): +1.05 points on the four-run mean, exact paired
McNemar p = 0.134 — not significant — with `IE` +3.50 and `KU` −1.04, so the pre-registered adoption
criterion failed and `none` remains the default. The artifact still names whichever value a run chose.

## 13. The three defects the anchored command found: self-hit, gain convention, negative grade

The anchor is `Pyserini`'s `--bm25 --remove-query` scored by `ndcg_cut.10`. Re-reading our scoring path
against the flags rather than only the constants found three discrepancies:

1. **The query's own document was ranked.** `ArguAna`'s 1,406 queries are 1,298 corpus documents
   verbatim; the anchor's `--remove-query` drops the query document from the results, while
   `rankByBm25` ranked the query's own text first. The fix asks for `depth + 1` hits, removes
   `hit.docId === query.id` and slices to `depth` (asking for `depth` and filtering afterwards would
   return nine results whenever the query appeared in the top ten). Measured at the anchored
   constants: `english` 0.3032 → **0.4057**, `none` 0.2881 → 0.3848; production `english` 0.3599 →
   0.4878. This single fix turned `ArguAna` from the board's largest residual (−9.38) into +0.87.
2. **The gain was exponential.** `trec_eval`'s `m_ndcg_cut.c` accumulates
   `res_rels.results_rel_list[i]` — the relevance value as written in the qrels — discounted by
   `log2(rank + 1)`, and `dcgAtK` summed `2**rel - 1`. On the 0/1 collections (`SciFact`, `ArguAna`,
   `SciDocs`, `FiQA`) the two coincide; on graded qrels (`NFCorpus` 1/2, `TREC-COVID` 1/2) they do not.
   `dcgAtK` now sums `relevance / log2(at + 2)` for `relevance > 0`; the hand-worked test in
   `beir.test.ts` moved from 0.7098 to 0.7967, and the `dcgAtK` tests pin `[1] -> 1`, `[2] -> 2`,
   `[3, 2] -> 3 + 2 / log2(3)`.
3. **A negative grade was counted as relevance.** `m_ndcg_cut.c` accumulates only `gain > 0`, and
   `BEIR`'s `TREC-COVID` qrels carry two rows graded `-1`. `parseBeirQrels` kept them; it now skips
   `score < 0`, and a test asserts a `-1` row scores identically to an absent row.

All three are evaluation-side only: no product default moved, and each has a regression test that
fails on the old code (`beir.test.ts` carries 35 tests). The runner re-scored all six datasets after
the repairs (run `49414562764`), and that run is the table in §3.
