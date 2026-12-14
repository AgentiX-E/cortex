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
**+1.1** over six datasets, and the arm had been **discarding query term frequency**, which is worth
**+0.7** more over those six and **+3.8** on `ArguAna` alone. At the anchor's own configuration the
reading is now **0.3622** against the anchors' **0.3963** over the same six — **−3.4 points** — and
**four of the six land inside the ±0.02 band** (`SciFact` −1.83, `NFCorpus` −0.99, `FiQA` −0.81,
`SciDocs` −0.42), where last round none did. The two that do not are `ArguAna` (−9.38) and `TREC-COVID`
(−6.99), and those are now the named instrument gaps rather than a story about stemming.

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
numbers are printed rather than in a footnote: `Δ analysis` is +2.05 at production constants and +1.69
at the anchored ones, and `Δ constants` is −1.80 on the unanalysed arm and −2.16 on the analysed one.
The sign of the constants effect is the same under both analyses (the anchored pair is worse on these
three collections); the size of it is not. That is what an interaction looks like, and reporting the
four numbers is cheaper than pretending it is two.

## 3. Readings

Corpus: the `BEIR` test splits, downloaded from the host `BEIR`'s README names. Depth 10. Anchors:
Pyserini `2cr` at `d1b7731`, condition `BM25 flat`, `ndcg_cut.10`. Cost: **0**.

| dataset               | analysis | scored | blank | production (1.2 / 0.75) | anchored (0.9 / 0.4) | anchor | Δ constants | Δ anchored − anchor |
| --------------------- | -------- | ------ | ----- | ----------------------- | -------------------- | ------ | ----------- | ------------------- |
| SciFact               | none     | 300    | 0     | 0.6414                  | 0.6432               | 0.6789 | +0.0019     | −0.0357             |
| SciFact               | english  | 300    | 0     | 0.6681                  | **0.6606**           | 0.6789 | −0.0075     | **−0.0183**         |
| NFCorpus              | none     | 323    | 0     | 0.2964                  | 0.2935               | 0.3218 | −0.0030     | −0.0283             |
| NFCorpus              | english  | 323    | 0     | 0.3123                  | **0.3119**           | 0.3218 | −0.0005     | **−0.0099**         |
| FiQA                  | none     | 648    | 38    | 0.2311                  | 0.2237               | 0.2361 | −0.0074     | −0.0124             |
| FiQA                  | english  | 648    | 38    | 0.2427                  | **0.2280**           | 0.2361 | −0.0147     | **−0.0081**         |
| ArguAna               | none     | 1 406  | 0     | 0.3410                  | 0.2881               | 0.3970 | −0.0528     | −0.1089             |
| ArguAna               | english  | 1 406  | 0     | 0.3599                  | 0.3032               | 0.3970 | −0.0567     | −0.0938             |
| SciDocs               | none     | 1 000  | 0     | 0.1482                  | 0.1430               | 0.1490 | −0.0052     | −0.0060             |
| SciDocs               | english  | 1 000  | 0     | 0.1522                  | **0.1448**           | 0.1490 | −0.0074     | **−0.0042**         |
| TREC-COVID            | none     | 50     | 1     | 0.5125                  | 0.5141               | 0.5947 | +0.0017     | −0.0806             |
| TREC-COVID            | english  | 50     | 1     | 0.5332                  | 0.5248               | 0.5947 | −0.0084     | −0.0699             |
| **mean over the six** | none     | 3 727  |       | 0.3618                  | 0.3509               | 0.3963 | −0.0109     | −0.0454             |
| **mean over the six** | english  | 3 727  |       | **0.3781**              | **0.3622**           | 0.3963 | −0.0159     | **−0.0341**         |

Δ analysis, per dataset, at each constant pair:

| dataset      | at production constants | at anchored constants |
| ------------ | ----------------------- | --------------------- |
| SciFact      | +0.0267                 | +0.0173               |
| NFCorpus     | +0.0159                 | +0.0184               |
| FiQA         | +0.0117                 | +0.0043               |
| ArguAna      | +0.0189                 | +0.0151               |
| SciDocs      | +0.0040                 | +0.0019               |
| TREC-COVID   | +0.0207                 | +0.0107               |
| **mean (6)** | **+0.0163**             | **+0.0113**           |

Seven things in those two tables are worth stating rather than leaving to the reader:

1. **The anchors' mean is over the same six datasets, not over `BEIR`'s eighteen.** The published
   `0.429` is a mean over eighteen collections that include `Quora` (0.789) and `FEVER` (0.753); a
   six-dataset mean compared to it would be a comparison of two populations. This is the defect the
   capability row `O-90` used to carry and no longer does.
2. **Four of six datasets reproduce their anchor's configuration inside ±0.02**: `SciFact` −1.83,
   `NFCorpus` −0.99, `FiQA` −0.81, `SciDocs` −0.42. Last round the same arm was 3.4 and 2.8 points short
   on the two it scored and no dataset was inside the band. An instrument that cannot reproduce a harness
   it is calibrated against cannot attribute a difference to a cause; four of six is the first pass where
   it can, on most of the board.
3. **Two do not, and they are the named gaps.** `ArguAna` −9.38 and `TREC-COVID` −6.99. `ArguAna`'s
   queries are two-hundred-token arguments and its documents are long, so it is where a _weighting_
   difference shows up and a _vocabulary_ difference does not: the analyser moves it +1.5 while it moves
   `SciFact` +1.7. `TREC-COVID` is 50 queries over 171 332 documents with dozens of judgements each, so
   it is the other direction: the ideal gain is computed over the whole judgement list and the top ten
   holds a small share of it.
4. **The constants are not the lever, and under one analysis they are not even the same sign.** On
   `SciFact` they are worth +0.002; on `ArguAna` −0.053 against production, because `b = 0.75`
   normalises by length harder and `ArguAna`'s documents are long. On the analysed arm the production
   pair wins on five of six and loses on `TREC-COVID` by 0.008. There is no pair that wins six
   collections, which is why the production pair stays where it is and the arm reports both.
5. **A third of the queries are still missed, not merely mis-ordered.** On the analysed arm the top ten
   held **no** judged-relevant document for **55/300**, **101/323**, **336/648**, **348/1406**,
   **515/1000** and **3/50** queries. The `ArguAna` count was **492** on the arm this round started from:
   the query-frequency repair took 96 of those and the analyser 48 more, which is how a weighting defect
   and a vocabulary defect show up in one number rather than in two paragraphs.
6. **The analyser's value shrinks as the collections get harder.** +1.7, +1.8, +0.4, +1.5, +0.2, +1.1:
   `FiQA` and `SciDocs` are the two where stemming buys almost nothing, because their queries are already
   short and their gold documents already share the query's words. A single mean over six (+1.1) hides
   that, and the per-dataset column is why the arm reports six rows rather than one.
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

|                                                   | cortex              | published `BM25` on the same datasets | conclusion                                    |
| ------------------------------------------------- | ------------------- | ------------------------------------- | --------------------------------------------- |
| `BEIR` nDCG@10, production constants, no analysis | 0.3618 (6 datasets) | 0.3963 (same 6)                       | below the floor by 3.45 points                |
| `BEIR` nDCG@10, production constants, `english`   | **0.3781**          | 0.3963                                | below by 1.82 — but a different configuration |
| `BEIR` nDCG@10, anchor's configuration            | 0.3622              | 0.3963                                | **below by 3.41**, the comparable number      |
| datasets inside ±0.02 of their anchor             | 4 of 6              | —                                     | `ArguAna` and `TREC-COVID` are the outliers   |
| `BEIR` mean over eighteen, published              | —                   | 0.429                                 | not comparable to a six-dataset mean          |

The last row of the second column is the one to read twice: the published `BEIR` eighteen-dataset mean
(`0.429`) is _above_ every reading here, including the best one, and it is a mean over a population that
contains `Quora` (0.789) and `FEVER` (0.753). The only honest use of these numbers is per dataset; the
mean exists to keep a summary that names its own denominator.

**cortex is not `SOTA` on `BEIR`, and it is not ahead of a plain `BM25` either.** It is 3.41 points
behind that harness at that harness's own configuration, with four of six datasets inside two points and
two outside by seven and nine. The competitive question on this board is not "beat `BM25`", it is "beat
the dense and reranked systems above it" (`bge-small` 0.713 on `SciFact`, cross-encoder rerank above
that); a floor three points under `BM25` cannot be the starting line for that race. Naming it is the
point of the board.

## 10. Cost, and how to reproduce

**0 CNY.** No model, no embedding, no judge, no credential — the arm is deterministic arithmetic over a
public corpus, so it is the one measurement in this campaign that can be dispatched while the provider
account is empty. The only spend is runner minutes, bounded at 180 in `.github/workflows/beir-bm25.yml`
(dispatch-only, per constraint 15). Two dispatches produced the six rows above: 310 seconds for the three
datasets scored in the sandbox, and one runner job for the other three.

That second job is worth recording because its first attempt failed on memory rather than on arithmetic:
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
fact about the sandbox rather than about the arm, so those three rows come from the runner
(`evidence/beir/report-runner.json` in `cortex-docs`, run `49143242206`). The artifact prints a dataset
it did not score as `skipped` with the path it looked in, and each row carries its own `scored`,
`blankDocuments` and `missed` counts, so a partial run cannot be read as a complete one.

## 11. What this changes, and what it does not

**Changes.** The arm can be run under `Lucene`'s analysis, and the analysis is measured rather than
inferred: **+1.1** points over six datasets and positive on all six at both constant pairs, +1.7 and
+1.8 on the two where stemming has the most to do. `rankByBm25` weights query terms by frequency, which
is the model. A blank document is an indexable document with no terms rather than a corpus-wide refusal.
`O-90`'s acceptance is a paired comparison against the anchor for _that dataset_, with any mean taken
only over the datasets both sides cover — and four of six now meet it. The arm scales to a
171,332-document corpus once the process is given more than Node's default heap, and it prints a row as
it goes so the next failure is diagnosable. `docs/ONTOLOGY-KERNEL.md`'s capability table is regenerated
from the same declarations the gate reads.

**Does not change.** No product default moved. `BM25_DEFAULTS` stays at `1.2 / 0.75`, and the analysis
default stays `none`, because the analyser's other consumer is the memory arm's ranking and its reading
is 500 `LongMemEval` questions that cost money and have not been taken. The evidence that it would help
is the same table as above (+1.7 to +2.7 on every dataset); the evidence that it would not hurt the
memory arm does not exist yet, and a shared-code change with one of two arms measured is the shape of
change this campaign has reverted before. That run is the next one.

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
experiment that decides it is the 500-question run with `lexicalAnalysis=english` against the
registered arm; until that reading exists, `none` is the default and the artifact names whichever
value a run chose.
