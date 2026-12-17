/**
 * The `BEIR` arm: the lexical floor scored on the corpus that published its price.
 *
 * ## Why this arm is the first one to run
 *
 * `docs/ANALYSIS-LEXICAL-ZERO-RECALL.md` priced the vector channel at 5.60 points, and the price of a
 * repair is only meaningful against a floor. That floor is `BM25`, and `BEIR` is the only public
 * collection in this campaign where the floor has a **published number per dataset** computed by a
 * harness anyone can re-run: Pyserini's `2cr` page scores `beir-v1.0.0-<dataset>.flat` with
 * `--bm25` (`k1 = 0.9`, `b = 0.4`) and `ndcg_cut.10`. So this module does not ask "is 0.42 good"; it
 * asks whether `cortex-core`'s own lexical arm, run over the same corpus and the same judgements,
 * lands where an anchored `BM25` lands — and reports the causes of any gap **separately**.
 *
 * ## The three causes, and why they are separated
 *
 * A `BM25` reading is a function of the corpus, the judgements, the scorer's two constants, and the
 * analysis. A single "ours versus theirs" delta would mix all three and leave a reader unable to act on
 * any of them, so every dataset is scored at two pairs of constants (`1.2`/`0.75` and `0.9`/`0.4`) and
 * under two analyses (`none`, and the Porter plus stop-list analysis the anchors were read with).
 *
 * That was not the first design. The analyser term used to be a **residual** — `anchored - published` —
 * and was attributed to stemming by elimination, with a comment saying that isolating it properly would
 * need its own paired measurement. When that measurement was finally taken it disagreed by four points
 * on `ArguAna`, and the residual turned out to be mostly a *third* cause the arm had not noticed: it was
 * deduplicating query terms, and `BM25` weights them by frequency. The lesson is in the numbers, not the
 * prose: a residual is a hypothesis until the arm it names exists.
 *
 * ## What this module refuses to do
 *
 * It does not read files, fetch a dataset, or know what a runner is. Parsing takes text, scoring takes
 * a built dataset, and the anchor table is data with a source field per row. That is what makes the
 * arithmetic testable at zero cost and the artifact re-derivable from the corpus: a report that cannot
 * be recomputed from its own inputs is an assertion, not a reading.
 *
 * It also does not invent an anchor. Every row of {@link PYSERINI_BM25_ANCHORS} names the command that
 * produced it, because a table of six decimal numbers with no provenance is exactly the kind of
 * "published value" this campaign has already had to retract once.
 */
import { type AnalyzerName } from '@agentix-e/cortex-core';
import {
  BM25_DEFAULTS,
  declareDocuments,
  dcgAtK,
  indexDocuments,
  rankByBm25,
  type LexicalIndex,
} from '@agentix-e/cortex-core/ontology';

/** The depth `BEIR` scores at. A reading at any other depth is a different metric. */
export const BEIR_DEPTH = 10;

/** One corpus record, as `BEIR`'s `corpus.jsonl` declares it. */
type BeirRecord = {
  readonly id: string;
  /** The title, which `BEIR`'s own harness prepends to the body. Empty when the file has none. */
  readonly title: string;
  readonly text: string;
};

/** One query, as `BEIR`'s `queries.jsonl` declares it. */
export type BeirQuery = {
  readonly id: string;
  readonly text: string;
};

/** Judgements per query and per document, graded. `0` is a judged non-match, not an absence. */
export type BeirJudgements = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** Why a file could not be read as the format its name promises. */
export type BeirRefusal =
  /** A line that is not `JSON` or not a row of the width the file requires. */
  | 'malformed-line'
  /** The corpus parsed and holds no document. */
  | 'empty-corpus'
  /** The query file holds no query. */
  | 'empty-queries'
  /** No judgement survived parsing, so no query can be scored. */
  | 'empty-qrels'
  /** A `BM25` constant outside its admissible range, which makes every score incomparable. */
  | 'invalid-options'
  /** A document the core's own declaration refused, reported rather than silently dropped. */
  | 'document-refused'
  /** The embedding model returned a vector count or width that contradicts its own declaration. */
  | 'embedding-refused'
  /** The estimated embedding cost would cross the caller's ceiling before any call was made. */
  | 'budget-exceeded'
  /** The cross-encoder reranker failed to score a pool, so its order cannot be published as a reading. */
  | 'rerank-refused';

/** One sentence per refusal, so a caller never renders free text. */
export const BEIR_REFUSAL_MEANING: Readonly<Record<BeirRefusal, string>> = Object.freeze({
  'malformed-line':
    'a line of the file is not a record of the expected shape, so the corpus or the judgements would be a partial one',
  'empty-corpus': 'the corpus parsed and holds no document, so no ranking can be produced',
  'empty-queries': 'the query file parsed and holds no query, so there is nothing to score',
  'empty-qrels':
    'no judgement survived parsing, so every query would be unscored and the mean would be over nothing',
  'invalid-options': 'a BM25 constant is outside its admissible range',
  'document-refused':
    "the core's document declaration refused a record, and dropping it would change the corpus this reading names",
  'embedding-refused':
    'the embedding model returned vectors that contradict its declared dimension or the input count, so no cosine can be trusted',
  'budget-exceeded':
    'the estimated embedding cost crosses the ceiling, so the run is refused before any provider call',
  'rerank-refused':
    'the reranker failed to score a candidate pool, so the degraded input order is refused rather than published as a reranked reading',
});

/** A parsed value, or the refusal that stopped it. */
export type BeirParse<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: BeirRefusal; readonly detail: string };

function malformed(file: string, line: number, detail: string): BeirParse<never> {
  return {
    ok: false,
    reason: 'malformed-line',
    detail: `${file}:${line}: ${detail}. ${BEIR_REFUSAL_MEANING['malformed-line']}`,
  };
}

/**
 * Read a `JSON` Lines file into records of the fields it requires.
 *
 * Blank lines are skipped rather than refused: a trailing newline is not a record, and a file whose
 * last line is empty is a file every editor produces. Everything else is refused at the first defect
 * **with its line number**, because a corpus that is quietly one document short is a different corpus
 * with the same name, and every number computed from it would be attributed to the wrong one.
 */
function readJsonl(
  file: string,
  text: string,
  fields: readonly string[],
): BeirParse<readonly Readonly<Record<string, string>>[]> {
  const rows: Readonly<Record<string, string>>[] = [];
  const lines = text.split('\n');
  for (const [at, raw] of lines.entries()) {
    if (raw.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return malformed(file, at + 1, `not JSON (${String(error)})`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return malformed(file, at + 1, 'not a JSON object');
    }
    const record = parsed as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const field of fields) {
      const value = record[field];
      if (value === undefined) {
        // `title` is the one field `BEIR` is allowed to omit, and an omitted title is an empty one.
        if (field === 'title') {
          out['title'] = '';
          continue;
        }
        return malformed(file, at + 1, `missing "${field}"`);
      }
      if (typeof value !== 'string') return malformed(file, at + 1, `"${field}" is not a string`);
      out[field] = value;
    }
    rows.push(Object.freeze(out));
  }
  return { ok: true, value: Object.freeze(rows) };
}

/** The corpus of a `BEIR` dataset directory. */
function parseBeirCorpus(text: string): BeirParse<readonly BeirRecord[]> {
  // `title` is requested rather than read off the record: the reader is what enforces "a string or
  // absent", and a field the reader was not asked for is a field nothing validated. That omission was
  // the first defect this arm's own tests caught — the title was silently dropped, so a corpus whose
  // title carries the only match for a query scored zero.
  const read = readJsonl('corpus.jsonl', text, ['_id', 'text', 'title']);
  if (!read.ok) return read;
  const seen = new Set<string>();
  const records: BeirRecord[] = [];
  for (const row of read.value) {
    const id = row['_id'] as string;
    // A duplicate identifier is refused rather than merged: two documents behind one id would make the
    // ranking return a document the judgements cannot name, and the nDCG would be arithmetic over a
    // document that is two.
    if (seen.has(id)) {
      return {
        ok: false,
        reason: 'malformed-line',
        detail: `corpus.jsonl: duplicate document id "${id}", which would make one ranking entry stand for two documents. ${BEIR_REFUSAL_MEANING['malformed-line']}`,
      };
    }
    seen.add(id);
    // No fallback on the title: the reader sets it for every record, absent or not, so a `?? ''`
    // here would be a branch no corpus can enter.
    records.push(Object.freeze({ id, title: row['title'] as string, text: row['text'] as string }));
  }
  if (records.length === 0) {
    return { ok: false, reason: 'empty-corpus', detail: BEIR_REFUSAL_MEANING['empty-corpus'] };
  }
  return { ok: true, value: Object.freeze(records) };
}

/** The queries of a `BEIR` dataset directory. */
function parseBeirQueries(text: string): BeirParse<readonly BeirQuery[]> {
  const read = readJsonl('queries.jsonl', text, ['_id', 'text']);
  if (!read.ok) return read;
  const queries: BeirQuery[] = [];
  for (const row of read.value) {
    queries.push(Object.freeze({ id: row['_id'] as string, text: row['text'] as string }));
  }
  if (queries.length === 0) {
    return { ok: false, reason: 'empty-queries', detail: BEIR_REFUSAL_MEANING['empty-queries'] };
  }
  return { ok: true, value: Object.freeze(queries) };
}

/**
 * Read `qrels/test.tsv`: tab-separated judgements with a header line.
 *
 * Two widths are accepted because `BEIR`'s zips contain both: `query-id corpus-id score` and the
 * four-column TREC layout `qid Q0 docid rel`. The header is detected rather than skipped by position
 * — a file whose first line is a judgement (some derived splits have none) would otherwise lose one —
 * and a width that is neither is refused, because guessing which column is the document id is how a
 * judgement ends up attached to the wrong document and every number silently becomes a little worse.
 *
 * A judgement is kept at its graded value, `0` included: `BEIR` qrels use `0` for "judged and not
 * relevant", and dropping those would let a ranking be scored as if the only documents that exist are
 * the relevant ones.
 */
function parseBeirQrels(text: string): BeirParse<BeirJudgements> {
  const judgements = new Map<string, Map<string, number>>();
  let rows = 0;
  let headerPending = true;
  for (const [at, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (line === '') continue;
    const fields = line.split('\t').map((field) => field.trim());
    if (fields.length !== 3 && fields.length !== 4) {
      return malformed('qrels/test.tsv', at + 1, `${fields.length} columns, expected 3 or 4`);
    }
    const queryAt = 0;
    const docAt = fields.length === 4 ? 2 : 1;
    const scoreAt = fields.length === 4 ? 3 : 2;
    const score = Number(fields[scoreAt]);
    if (!Number.isFinite(score)) {
      // The header is the first non-blank line and only that one: a header after a judgement is a
      // defect, and a file whose first line is a judgement keeps it.
      if (headerPending) {
        headerPending = false;
        continue;
      }
      return malformed('qrels/test.tsv', at + 1, `relevance "${fields[scoreAt]}" is not a number`);
    }
    headerPending = false;
    // A negative grade is unjudged in `trec_eval`: its `ndcg_cut` adds a document to the gain only
    // when `gain > 0` (`m_ndcg_cut.c`), and `BEIR`'s own TREC-COVID qrels carry two rows at `-1`
    // (queries 38 and 50). Keeping them would subtract from the ranking's gain and place a negative
    // level in the ideal ordering.
    if (score < 0) continue;
    const query = fields[queryAt] as string;
    const doc = fields[docAt] as string;
    const byDoc = judgements.get(query) ?? new Map<string, number>();
    byDoc.set(doc, score);
    judgements.set(query, byDoc);
    rows += 1;
  }
  if (rows === 0) {
    return { ok: false, reason: 'empty-qrels', detail: BEIR_REFUSAL_MEANING['empty-qrels'] };
  }
  return { ok: true, value: judgements };
}

/** A corpus, its queries, its judgements and the index over it — everything a score needs. */
type BeirDataset = {
  readonly name: string;
  readonly index: LexicalIndex;
  /** The analysis the index was built with, which is also the analysis every query is read through. */
  readonly analyzer: AnalyzerName;
  readonly queries: readonly BeirQuery[];
  readonly judgements: BeirJudgements;
  /**
   * Documents whose title and body were both empty, declared under {@link NO_TERMS}.
   *
   * They carry no term and can therefore never be retrieved, but they are still counted in the `idf`
   * denominator, so they are part of the arithmetic and are reported rather than dropped.
   */
  readonly blankDocuments: number;
  /** Queries the judgements never name. Reported, never scored: a mean over them is a mean over nothing. */
  readonly unjudged: number;
};

/** The three files of one dataset, as text. */
export type BeirSources = {
  readonly name: string;
  readonly corpus: string;
  readonly queries: string;
  readonly qrels: string;
};

/**
 * What a document with no text anywhere is declared as.
 *
 * `BEIR` ships documents whose title and body are both empty — 38 of `FiQA`'s 57,638 and one of
 * `TREC-COVID`'s 171,332 — and `declareDocuments` refuses an empty text, correctly: a span into a
 * document with no characters can only be a fabrication, and that rule is what keeps a learned term
 * locatable. A retrieval arm reads no spans, so the rule is protecting something it does not use, and
 * refusing 99.93% of a corpus over 0.07% of it is the wrong trade: it deletes a reading that is
 * otherwise measurable and reports the deletion as a failure of the arm.
 *
 * The substitution is a single em dash: the tokeniser cannot turn it into a term, so the document enters
 * the index with no tokens — which is exactly what an empty document *is* to a term index. A no-break
 * space would be tidier and does not work: `trim()` removes `U+00A0` along with the rest of the Unicode
 * white space, so the declaration refuses the sentinel exactly as it refused the empty string. That is
 * how this was found, and it is why the character is a punctuation mark rather than a space. The count is
 * not invisible either: `blankDocuments` is on every row, because an empty document still enters the
 * `idf` denominator and a reader has to be able to see how much of that denominator is air.
 */
const NO_TERMS = '\u2014';

/** One document of a parsed corpus, with the title and body already joined. */
export type BeirTextDocument = {
  readonly id: string;
  readonly text: string;
};

/** The three parsed files of one dataset, before an index or a vector exists. */
export type BeirTextCorpus = {
  readonly name: string;
  readonly documents: readonly BeirTextDocument[];
  readonly queries: readonly BeirQuery[];
  readonly judgements: BeirJudgements;
};

/**
 * Parse the three `BEIR` files into documents, queries and judgements.
 *
 * Shared by the lexical and the dense arm so one corpus cannot be read two ways: both arms score
 * the same documents, the same queries and the same qrels, and the title joins the body with one
 * space exactly as `BEIR`'s own harness indexes it. A blank document is declared under a single
 * em dash because a provider refuses an empty input and an empty document is a document with no
 * characters, not an absent one.
 */
export function buildBeirTextCorpus(sources: BeirSources): BeirParse<BeirTextCorpus> {
  const corpus = parseBeirCorpus(sources.corpus);
  if (!corpus.ok) return corpus;
  const queries = parseBeirQueries(sources.queries);
  if (!queries.ok) return queries;
  const judgements = parseBeirQrels(sources.qrels);
  if (!judgements.ok) return judgements;
  const documents = corpus.value.map((record) => {
    const text = `${record.title} ${record.text}`.trim();
    return Object.freeze({ id: record.id, text: text === '' ? NO_TERMS : text });
  });
  return {
    ok: true,
    value: Object.freeze({
      name: sources.name,
      documents: Object.freeze(documents),
      queries: queries.value,
      judgements: judgements.value,
    }),
  };
}

/**
 * Build a dataset: parse, declare through the core, index once.
 *
 * The document text is the title followed by the body, which is what `BEIR`'s own harness indexes. The
 * join is a single space rather than a newline so the tokeniser's segmenter cannot treat a title as a
 * sentence of its own — the terms are the same either way, and a corpus whose text shape differs from
 * the anchored one for no reason is a difference a reader would have to explain.
 *
 * Indexing happens here, once, because the two constant readings this arm compares differ only in `k1`
 * and `b` and those are applied at query time. Re-indexing for the second reading would double the cost
 * of a run and, worse, would make "the same corpus" a claim about two indexes.
 *
 * `analyzer` is the exception, and it is why the parameter exists: an analysis is a property of the
 * index, so the two arms *cannot* share one. A run that wants both builds two datasets from the same
 * sources — the same parsed corpus, the same judgements, the same digest — which is what makes the
 * difference between their scores the analysis and nothing else.
 */
export function buildBeirDataset(
  sources: BeirSources,
  analyzer: AnalyzerName = 'none',
): BeirParse<BeirDataset> {
  const parsed = buildBeirTextCorpus(sources);
  if (!parsed.ok) return parsed;
  const { queries, judgements } = parsed.value;
  const declaredInput = parsed.value.documents;
  const blankDocuments = declaredInput.filter((one) => one.text === NO_TERMS).length;
  const declared = declareDocuments(declaredInput);
  if (!declared.ok) {
    return {
      ok: false,
      reason: 'document-refused',
      detail: `${sources.name}: ${declared.problems
        .map((problem) => `${problem.path}: ${problem.problem}`)
        .join('; ')}. ${BEIR_REFUSAL_MEANING['document-refused']}`,
    };
  }
  // `indexDocuments` rather than `bm25Index`: the checked entry point exists to refuse an inadmissible
  // `k1`/`b`, and neither is passed here because the index does not hold them. Validating them at build
  // time would put a branch in this function that no caller can enter, and the check that matters runs
  // where the constants are actually applied — in `scoreBeirDataset`. The analyzer needs no check: it is
  // a union type, and the string that arrives from a command line is narrowed before it gets here.
  const index = indexDocuments(declared.documents, analyzer);
  const judged = new Set(judgements.keys());
  let unjudged = 0;
  for (const query of queries) if (!judged.has(query.id)) unjudged += 1;
  return {
    ok: true,
    value: Object.freeze({
      name: sources.name,
      index,
      analyzer,
      queries,
      judgements,
      blankDocuments,
      unjudged,
    }),
  };
}

/** One query's contribution, kept so a report can be re-derived rather than trusted. */
type BeirQueryScore = {
  readonly query: string;
  readonly ndcg10: number;
  /** Judged-relevant documents the ranking placed in the top ten. */
  readonly hits: number;
  /** Judged-relevant documents the query has at all. */
  readonly gold: number;
  /** Hits returned for this query. Zero means the arm answered nothing, which is not a zero score. */
  readonly retrieved: number;
};

/** How one dataset scored, and what the counts say about why. */
type BeirScore = {
  readonly dataset: string;
  readonly depth: number;
  readonly k1: number;
  readonly b: number;
  /** Queries the judgements name and this arm scored. */
  readonly scored: number;
  /** Queries that got no document at all, which is the arm's zero and not the corpus's. */
  readonly empty: number;
  /** Queries whose top ten held no judged-relevant document, including the ones with room to spare. */
  readonly missed: number;
  /** Mean `nDCG@10` over `scored` queries. `0` when nothing was scored. */
  readonly ndcg10: number;
  readonly perQuery: readonly BeirQueryScore[];
};

/**
 * Score one dataset at one pair of constants.
 *
 * Only queries with at least one **positive** judgement are scored. A query whose every judgement is
 * `0` has no ideal gain, and `ndcgAtK` returns `0` for it; averaging those in would drag the mean down
 * by an amount that measures the qrels' coverage rather than the ranking, so they are counted and
 * excluded instead. `BEIR`'s own harness scores every query in the file, which is why this exclusion
 * has to be visible in the artifact: `scored` beside `queries` is the difference, and a reader who
 * wants the anchored convention can see exactly which population the reported mean is over.
 */
function scoreBeirDataset(
  dataset: BeirDataset,
  options: { readonly k1?: number; readonly b?: number; readonly depth?: number } = {},
): BeirParse<BeirScore> {
  const depth = options.depth ?? BEIR_DEPTH;
  if (!Number.isSafeInteger(depth) || depth <= 0) {
    return {
      ok: false,
      reason: 'invalid-options',
      detail: `depth: expected a positive integer, found ${depth}. ${BEIR_REFUSAL_MEANING['invalid-options']}`,
    };
  }
  return {
    ok: true,
    value: scoreAt(dataset, depth, options.k1 ?? BM25_DEFAULTS.k1, options.b ?? BM25_DEFAULTS.b),
  };
}

/**
 * The scoring itself, over a depth and a pair of constants that have already been checked.
 *
 * Split from {@link scoreBeirDataset} for the reason every checked/executing pair in this repository is
 * split: a calibration scores the same dataset twice, and a second entry point that also validated
 * would either duplicate the refusal (two places to keep in step) or need a cast to say "this cannot
 * fail" — which is the compiler being told to stop checking rather than the code being unable to fail.
 */
function scoreAt(dataset: BeirDataset, depth: number, k1: number, b: number): BeirScore {
  const perQuery: BeirQueryScore[] = [];
  let total = 0;
  let empty = 0;
  let missed = 0;
  for (const query of dataset.queries) {
    const judged = dataset.judgements.get(query.id);
    if (judged === undefined) continue;
    let gold = 0;
    for (const score of judged.values()) if (score > 0) gold += 1;
    if (gold === 0) continue;
    // `Pyserini`'s 2cr command for this condition ends `--bm25 --remove-query`, which drops the
    // query's own document from the ranking when its identifier names one. That is not a detail of
    // the corpus: `ArguAna`'s 1,406 queries are 1,298 documents of its corpus verbatim, so without
    // the flag the query ranks itself first (left in, the arm read `0.3032` on `ArguAna` against the
    // anchor's `0.3970`; excluded, it reads `0.4057`, §236.220). Asking for one extra hit and slicing
    // after the filter is the same ranking `--remove-query` builds, because at most one document can
    // carry the query's identifier.
    const hits = rankByBm25(dataset.index, query.text, depth + 1, { k1, b })
      .filter((hit) => hit.docId !== query.id)
      .slice(0, depth);
    const relevances = hits.map((hit) => judged.get(hit.docId) ?? 0);
    let found = 0;
    for (const relevance of relevances) if (relevance > 0) found += 1;
    // The ideal is over **every** judgement the query has, not over the ones this ranking happened to
    // retrieve. The distinction is the whole metric: `ndcgAtK` normalises by the best ordering of the
    // list it is given, so feeding it the top ten makes the ideal a top-ten ideal and a corpus with
    // many judgements per query scores far above its own anchor. That is not hypothetical — it is the
    // first reading this arm produced, `NFCorpus 0.5328` against a published `0.3218`, and the anchor
    // is what named the defect: a lexical arm twenty points above a tuned `BM25` harness is not a
    // better arm, it is a different denominator.
    const ideal = dcgAtK(
      [...judged.values()].sort((left, right) => right - left),
      depth,
    );
    // No guard on a zero ideal: every query reaching this line has at least one positive judgement
    // (`gold === 0` is skipped above), so the sorted list starts with a positive gain and the ideal is
    // strictly positive. A `?? 0` here would be a branch no qrels file can enter.
    const ndcg = dcgAtK(relevances, depth) / ideal;
    if (hits.length === 0) empty += 1;
    if (found === 0) missed += 1;
    total += ndcg;
    perQuery.push(
      Object.freeze({ query: query.id, ndcg10: ndcg, hits: found, gold, retrieved: hits.length }),
    );
  }
  const scored = perQuery.length;
  return Object.freeze({
    dataset: dataset.name,
    depth,
    k1,
    b,
    scored,
    empty,
    missed,
    ndcg10: scored === 0 ? 0 : total / scored,
    perQuery: Object.freeze(perQuery),
  });
}

/**
 * One anchor: a published `nDCG@10` for `BM25` on this dataset, and the command that produced it.
 *
 * Every row is from Pyserini's `2cr` page at the commit recorded in {@link PYSERINI_SOURCE}, condition
 * `BM25 flat`, scored with `trec_eval -m ndcg_cut.10` over `--hits 1000`. They are stored as data with
 * their provenance because a comparison against a number whose harness is unknown is not a
 * comparison: the `k1`/`b` pair and the analyser are what make two `BM25` readings the same model.
 */
type BeirAnchor = {
  readonly dataset: string;
  readonly ndcg10: number;
  /** The commit of `pyserini/2cr` this row was read at. */
  readonly source: string;
};

/** Where every anchor below comes from: one page, one commit, one condition. */
const PYSERINI_SOURCE =
  'pyserini/2cr@d1b77315499a601c1bf9c2d88a2baa72019244ee, BM25 flat, ndcg_cut.10';

/** The `k1`/`b` the anchored runs use. Not defaults here: a named pair, so a reading says its own. */
export const PYSERINI_BM25 = Object.freeze({ k1: 0.9, b: 0.4 });

/**
 * The six datasets this arm ships anchors for.
 *
 * These are the six `BEIR` datasets whose corpus is small enough to score in one runner step at zero
 * tokens and whose anchor was published by a harness that states its constants. `TREC-COVID` is the
 * largest of them at 171k documents; the rest are between 3.6k and 58k. The datasets this arm does
 * **not** cover — `MS MARCO`, `NQ`, `Quora`, `HotpotQA` — are the ones where a single pass is either
 * millions of documents or not a `BEIR` test split, and covering them is a sharding decision rather
 * than a missing row.
 */
export const PYSERINI_BM25_ANCHORS: readonly BeirAnchor[] = Object.freeze([
  { dataset: 'scifact', ndcg10: 0.6789, source: PYSERINI_SOURCE },
  { dataset: 'nfcorpus', ndcg10: 0.3218, source: PYSERINI_SOURCE },
  { dataset: 'fiqa', ndcg10: 0.2361, source: PYSERINI_SOURCE },
  { dataset: 'arguana', ndcg10: 0.397, source: PYSERINI_SOURCE },
  { dataset: 'scidocs', ndcg10: 0.149, source: PYSERINI_SOURCE },
  { dataset: 'trec-covid', ndcg10: 0.5947, source: PYSERINI_SOURCE },
]);

/** The anchor for one dataset, or nothing when this arm ships none. */
function anchorOf(dataset: string): BeirAnchor | undefined {
  return PYSERINI_BM25_ANCHORS.find((one) => one.dataset === dataset);
}

/** Whether two readings of one dataset land where a reader would call them the same number. */
export type AnchorVerdict = {
  readonly dataset: string;
  readonly ours: number;
  readonly anchor: number;
  /** Ours minus the anchor, in `nDCG@10`. Negative means we rank worse. */
  readonly delta: number;
  readonly tolerance: number;
  readonly withinTolerance: boolean;
};

/**
 * Compare a reading against its anchor at a stated tolerance.
 *
 * The tolerance is an argument rather than a constant because it encodes a judgement about what the
 * comparison is for: at `0.005` this is a reproduction check, and at `0.05` it is a sanity check. A
 * module that shipped one number would be answering a question nobody asked. What it is **not** is a
 * pass mark — `withinTolerance: false` is the normal, informative case here, because this arm's
 * tokeniser does not stem and the anchored one does.
 *
 * The reading is narrowed to the two fields the arithmetic needs rather than typed as {@link BeirScore}:
 * a calibration reports the anchored figure under a different name, and rebuilding a whole score to
 * borrow one number is how a caller ends up inventing the fields it did not have.
 */
export function anchorVerdict(
  reading: { readonly dataset: string; readonly ndcg10: number },
  anchor: BeirAnchor,
  tolerance: number,
): AnchorVerdict {
  const delta = reading.ndcg10 - anchor.ndcg10;
  return Object.freeze({
    dataset: reading.dataset,
    ours: reading.ndcg10,
    anchor: anchor.ndcg10,
    delta,
    tolerance,
    withinTolerance: Math.abs(delta) <= tolerance,
  });
}

/** The decomposition of one dataset's gap into the part a constant explains and the part it does not. */
export type BeirCalibration = {
  readonly dataset: string;
  /** The analysis this row was scored with. Two rows of one dataset differ only in this. */
  readonly analyzer: AnalyzerName;
  /** `nDCG@10` at this repository's production constants. */
  readonly production: number;
  /** `nDCG@10` at the anchored constants, on the same index. */
  readonly anchored: number;
  /** The published `nDCG@10`, or nothing when this arm ships no anchor for the dataset. */
  readonly reference: number | null;
  /** `anchored - production`: what changing the two defaults would buy, on this corpus. */
  readonly constantsEffect: number;
  /**
   * `anchored - reference`: what the armed harness has that this one still does not.
   *
   * Named for where it is measured rather than for its cause. Before the analyzer arm existed, every
   * point here was attributed to stemming and stopwords by elimination, which was a plausible story and
   * not a measurement. With a second row at `analyzer: 'english'` the subtraction has an actual
   * decomposition, and what remains after it is the difference between two `Porter` implementations.
   */
  readonly anchoredResidual: number | null;
  /** Documents that carried no text at all, indexed with no term and counted in the `idf` denominator. */
  readonly blankDocuments: number;
  readonly scored: number;
  readonly empty: number;
  readonly missed: number;
};

/**
 * Score one dataset at both constant pairs and attribute the gap.
 *
 * The subtraction is only sound because the two readings share an index, a corpus and a set of
 * judgements — the only thing that differs is two numbers applied at query time. That is also why
 * `buildBeirDataset` indexes once: a second index would make this a comparison between two systems
 * whose equality is assumed rather than held.
 */
export function calibrateBeirDataset(
  dataset: BeirDataset,
  options: { readonly depth?: number } = {},
): BeirParse<BeirCalibration> {
  const production = scoreBeirDataset(dataset, options);
  if (!production.ok) return production;
  const depth = options.depth ?? BEIR_DEPTH;
  // No refusal check on the anchored reading: it reuses the depth the production call already
  // validated, and depth is the only thing this arm can refuse. A branch here would be a second check
  // on one value, which is the shape `applyPublishDecision` carried until it was deleted.
  const anchored = scoreAt(dataset, depth, PYSERINI_BM25.k1, PYSERINI_BM25.b);
  const anchor = anchorOf(dataset.name);
  return {
    ok: true,
    value: Object.freeze({
      dataset: dataset.name,
      analyzer: dataset.analyzer,
      production: production.value.ndcg10,
      anchored: anchored.ndcg10,
      reference: anchor === undefined ? null : anchor.ndcg10,
      constantsEffect: anchored.ndcg10 - production.value.ndcg10,
      anchoredResidual: anchor === undefined ? null : anchored.ndcg10 - anchor.ndcg10,
      blankDocuments: dataset.blankDocuments,
      scored: production.value.scored,
      empty: production.value.empty,
      missed: production.value.missed,
    }),
  };
}

/**
 * The macro mean over datasets, which is `BEIR`'s own aggregation.
 *
 * Datasets, not queries: a collection with 323 queries would otherwise outvote one with 50, and
 * `BEIR`'s headline is explicitly a mean over collections. The count is returned with it so a mean over
 * two of six datasets cannot be read as a mean over six — the campaign has already had one reading
 * whose denominator was not the one it named.
 */
export function meanNdcg10(values: readonly number[]): {
  readonly mean: number;
  readonly over: number;
} {
  if (values.length === 0) return Object.freeze({ mean: 0, over: 0 });
  let total = 0;
  for (const value of values) total += value;
  return Object.freeze({ mean: total / values.length, over: values.length });
}
