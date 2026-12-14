import { describe, expect, it } from 'vitest';

import { type AnalyzerName } from '@agentix-e/cortex-core';

import {
  BEIR_DEPTH,
  PYSERINI_BM25,
  PYSERINI_BM25_ANCHORS,
  anchorVerdict,
  buildBeirDataset,
  calibrateBeirDataset,
  meanNdcg10,
  type BeirCalibration,
  type BeirSources,
} from '../beir.js';

/**
 * A corpus built so that one number can be worked out by hand.
 *
 * `zebra` is in two documents of equal length, so their scores are equal and the identifier breaks the
 * tie: the ranking is `d1` then `d2`. The judgements make `d2` the document that mattered, so the
 * reading is below `1` and its value is a statement about the discount rather than about the scorer.
 */
const CORPUS = [
  '{"_id":"d1","text":"zebra"}',
  '{"_id":"d2","text":"zebra"}',
  '{"_id":"d3","text":"horse"}',
].join('\n');

const QUERIES = [
  '{"_id":"q1","text":"zebra"}',
  '{"_id":"q2","text":"horse"}',
  '{"_id":"q3","text":"nothing-in-the-corpus"}',
].join('\n');

const QRELS = ['query-id\tcorpus-id\tscore', 'q1\td1\t1', 'q1\td2\t3', 'q2\td3\t0'].join('\n');

const FIXTURE: BeirSources = { name: 'scifact', corpus: CORPUS, queries: QUERIES, qrels: QRELS };

function sources(over: Partial<BeirSources>): BeirSources {
  return { ...FIXTURE, ...over };
}

/** The calibration of the fixture, or a failure that names why it could not be built. */
function read(
  over: Partial<BeirSources> = {},
  depth?: number,
  analyzer: AnalyzerName = 'none',
): BeirCalibration {
  const built = buildBeirDataset(sources(over), analyzer);
  if (!built.ok) throw new Error(`fixture refused: ${built.reason} ${built.detail}`);
  const calibrated =
    depth === undefined
      ? calibrateBeirDataset(built.value)
      : calibrateBeirDataset(built.value, { depth });
  if (!calibrated.ok) throw new Error(`fixture unscoreable: ${calibrated.reason}`);
  return calibrated.value;
}

/** Why a source set was refused, which is the only part of a refusal a gate can assert. */
function refusal(over: Partial<BeirSources>): { reason: string; detail: string } {
  const built = buildBeirDataset(sources(over));
  if (built.ok) throw new Error('expected a refusal and got a dataset');
  return { reason: built.reason, detail: built.detail };
}

describe('the analysis arm', () => {
  // One document, one judgement, and a query in the other inflection. Without the analyzer the two are
  // different terms and the query retrieves nothing; with it they are one term and the query is answered.
  const INFLECTED = {
    corpus: '{"_id":"d1","text":"zebras"}',
    queries: '{"_id":"q1","text":"zebra"}',
    qrels: 'q1\td1\t1',
    name: 'custom',
  };

  it('records the analysis the row was scored with, so two rows of a dataset are distinguishable', () => {
    expect(read().analyzer).toBe('none');
    expect(read({}, undefined, 'english').analyzer).toBe('english');
  });

  it('answers a query in another inflection, which the unanalysed arm cannot', () => {
    // `0` against `1` on a single query is the whole mechanism in one number: the unanalysed arm does
    // not rank the document lower, it does not rank it at all.
    expect(read(INFLECTED).production).toBe(0);
    expect(read(INFLECTED, undefined, 'english').production).toBe(1);
  });

  it('changes the outcome and not the population', () => {
    // Same query scored, and the two counts that say what went wrong say it differently: the plain arm
    // retrieved nothing for the one query it was asked, the analysed arm missed nothing.
    const plain = read(INFLECTED);
    const analysed = read(INFLECTED, undefined, 'english');
    expect(analysed.scored).toBe(plain.scored);
    expect([plain.empty, plain.missed]).toEqual([1, 1]);
    expect([analysed.empty, analysed.missed]).toEqual([0, 0]);
  });
});

describe('a document with no text at all', () => {
  it('is declared and counted instead of refusing the whole dataset', () => {
    // `FiQA` holds 38 of these and `TREC-COVID` one. Refusing the dataset over them deleted a reading
    // that 99.93% of the corpus could still support; the document enters with no term — which is what it
    // is to a term index — and the count says how much of the `idf` denominator carries nothing.
    const calibration = read({
      corpus: '{"_id":"a","title":"","text":""}\n{"_id":"b","text":"zebra"}',
      queries: '{"_id":"q","text":"zebra"}',
      qrels: 'q\tb\t1',
      name: 'custom',
    });
    expect(calibration.blankDocuments).toBe(1);
    expect(calibration.production).toBe(1);
  });

  it('is never retrieved, because it holds no term to match', () => {
    const calibration = read({
      corpus: '{"_id":"a","text":""}\n{"_id":"b","text":"zebra"}',
      queries: '{"_id":"q","text":"zebra"}',
      qrels: 'q\ta\t1',
      name: 'custom',
    });
    // The judgement names the blank document and the query does not retrieve it: the reading is `0` with
    // `missed: 1`, which is the difference between "answered wrongly" and "no answer at all".
    expect(calibration.production).toBe(0);
    expect(calibration.missed).toBe(1);
  });
});

describe('reading the three BEIR files', () => {
  it('runs a corpus with a title, a missing title and a blank line', () => {
    const calibration = read({
      corpus: `{"_id":"a","title":"T","text":"body"}\n\n{"_id":"b","text":"x"}`,
      queries: '{"_id":"q","text":"body"}',
      qrels: 'q\ta\t1',
      name: 'custom',
    });
    expect(calibration.scored).toBe(1);
    expect(calibration.missed).toBe(0);
  });

  it('names the line that is not JSON, because a corpus one document short is another corpus', () => {
    const refused = refusal({ corpus: '{"_id":"a","text":"x"}\nnot json\n' });
    expect(refused.reason).toBe('malformed-line');
    expect(refused.detail).toContain('corpus.jsonl:2');
    expect(refused.detail).toContain('not JSON');
  });

  it('refuses a record that is not an object, one whose text is not a string, and one with no id', () => {
    expect(refusal({ corpus: '["a"]' }).detail).toContain('not a JSON object');
    expect(refusal({ corpus: '{"_id":"a","text":7}' }).detail).toContain('"text" is not a string');
    expect(refusal({ corpus: '{"text":"x"}' }).detail).toContain('missing "_id"');
  });

  it('refuses two documents behind one identifier instead of merging them', () => {
    const refused = refusal({ corpus: '{"_id":"a","text":"x"}\n{"_id":"a","text":"y"}' });
    expect(refused.reason).toBe('malformed-line');
    expect(refused.detail).toContain('duplicate document id "a"');
  });

  it('refuses an empty corpus, an empty query file and a query with no text', () => {
    expect(refusal({ corpus: '\n\n' }).reason).toBe('empty-corpus');
    expect(refusal({ queries: '' }).reason).toBe('empty-queries');
    expect(refusal({ queries: '{"_id":"q"}' }).detail).toContain('missing "text"');
  });

  it('keeps a judged-and-not-relevant document at zero rather than dropping the judgement', () => {
    // `q2` is `horse` and the only document judged for it is `d3` at `0`. If the zero were dropped the
    // query would have no judgement at all, and "judged irrelevant" would become "not judged" — a
    // change to the population the mean is over rather than to the ranking.
    const calibration = read();
    expect(calibration.scored).toBe(1);
    expect(calibration.missed).toBe(0);
  });

  it('reads the four-column TREC layout and refuses a width it cannot attribute', () => {
    const trec = read({
      queries: '{"_id":"q1","text":"zebra"}',
      qrels: 'q1\tQ0\td1\t3\nq1\tQ0\td2\t1',
      name: 'custom',
    });
    expect(trec.production).toBeCloseTo(1, 10);
    expect(refusal({ qrels: 'q1\td1' }).detail).toContain('2 columns, expected 3 or 4');
  });

  it('skips one header and no more, so a header after a judgement is a defect', () => {
    const late = refusal({ qrels: 'q1\td1\t1\nquery-id\tcorpus-id\tscore' });
    expect(late.reason).toBe('malformed-line');
    expect(late.detail).toContain('qrels/test.tsv:2');
    const none = refusal({ qrels: 'q1\td1\t1\nq1\td1\tx' });
    expect(none.detail).toContain('"x" is not a number');
  });

  it('refuses judgements that hold no row at all', () => {
    expect(refusal({ qrels: 'query-id\tcorpus-id\tscore\n' }).reason).toBe('empty-qrels');
  });
});

describe('building a dataset', () => {
  it('indexes the title as part of the document, which is what the anchored harness does', () => {
    const calibration = read({
      corpus: '{"_id":"a","title":"Zebra","text":"body"}\n{"_id":"b","title":"","text":"body"}',
      queries: '{"_id":"q","text":"zebra"}',
      qrels: 'q\ta\t1',
      name: 'custom',
    });
    // Only `a` holds the term, and only in its title: the ranking is one document long and it is the
    // judged one, so the reading is complete. A corpus whose title was not indexed scored zero here,
    // and that is the defect this assertion was written against.
    expect(calibration.production).toBe(1);
    expect(calibration.missed).toBe(0);
  });

  it('refuses a corpus the core declaration refuses rather than dropping a document quietly', () => {
    // An empty identifier: the corpus reader accepts a string, and the core declaration is what refuses
    // one, so the refusal reaches the caller as this arm's rather than as the reader's. `empty-text` used
    // to be the case here and is not any more: a blank document is a document with no terms, which a
    // retrieval arm can index, so it is counted instead (see the block after this one).
    const refused = refusal({ corpus: '{"_id":"","text":"x"}\n{"_id":"b","text":"y"}' });
    expect(refused.reason).toBe('document-refused');
    expect(refused.detail).toContain('empty-id');
  });

  it('propagates the first refusal of the three files', () => {
    expect(refusal({ corpus: '' }).reason).toBe('empty-corpus');
    expect(refusal({ queries: '' }).reason).toBe('empty-queries');
    expect(refusal({ qrels: '' }).reason).toBe('empty-qrels');
  });
});

describe('scoring', () => {
  it('returns the nDCG the definition gives for the ranking the arm produced', () => {
    // Ranking is `d1` then `d2` (equal scores, identifier breaks the tie), judged `1` and `3`.
    // `trec_eval`'s `ndcg_cut` uses the relevance value itself as the gain (`m_ndcg_cut.c`):
    //   DCG  = 1/log2(2) + 3/log2(3) = 1 + 1.89279 = 2.89279
    //   best = 3/log2(2) + 1/log2(3) = 3 + 0.63093 = 3.63093
    //   nDCG = 0.79671
    expect(read().production).toBeCloseTo(0.7967, 4);
  });

  it('normalises by every judgement the query has, not by the ones the ranking retrieved', () => {
    // Five documents hold the term and twenty are judged relevant. A perfect top five is not a perfect
    // top ten: the ideal gain is the ten best judgements that exist, not the five that were reachable.
    // Normalising by the retrieved list scored this `1`, and that defect is what put NFCorpus twenty
    // points above its own anchor before the anchor named it.
    const five = Array.from({ length: 5 }, (_, at) => `{"_id":"d${String(at)}","text":"zebra"}`);
    const phantom = Array.from({ length: 15 }, (_, at) => `phantom${String(at)}\t3`);
    const calibration = read({
      corpus: five.join('\n'),
      queries: '{"_id":"q","text":"zebra"}',
      qrels: [
        'query-id\tcorpus-id\tscore',
        ...five.map((_, at) => `q\td${String(at)}\t3`),
        ...phantom.map((row) => `q\t${row}`),
      ].join('\n'),
      name: 'custom',
    });
    expect(calibration.production).toBeLessThan(1);
    expect(calibration.production).toBeCloseTo(0.6489, 3);
  });

  it('excludes a query whose every judgement is zero, and says how many it scored', () => {
    // `q2` has one judgement at `0` and no positive gain, so it has no ideal ordering; `q3` is not
    // judged at all. Both are excluded rather than averaged in at zero.
    expect(read().scored).toBe(1);
  });

  it('counts a query that retrieved documents and hit none of the judged ones', () => {
    const calibration = read({
      corpus: CORPUS,
      queries: '{"_id":"q1","text":"horse"}',
      qrels: 'q1\td1\t1',
    });
    expect(calibration.scored).toBe(1);
    expect(calibration.missed).toBe(1);
    expect(calibration.empty).toBe(0);
    expect(calibration.production).toBe(0);
  });

  it('reports an empty answer as an empty answer and not as a zero score', () => {
    const calibration = read({
      corpus: CORPUS,
      queries: '{"_id":"qa","text":"giraffe"}',
      qrels: 'qa\td1\t1',
    });
    expect(calibration.empty).toBe(1);
    expect(calibration.missed).toBe(1);
    expect(calibration.production).toBe(0);
  });

  it('drops the query own document, which is what the anchored command --remove-query does', () => {
    // The query's identifier names a corpus document holding its own text. Without the exclusion that
    // document takes the only slot at depth 1 and the relevant one is never reached.
    const calibration = read(
      {
        corpus: ['{"_id":"q1","text":"zebra alpha"}', '{"_id":"d1","text":"zebra beta"}'].join(
          '\n',
        ),
        queries: '{"_id":"q1","text":"zebra alpha"}',
        qrels: 'q1\td1\t1',
      },
      1,
    );
    expect(calibration.production).toBe(1);
    expect(calibration.missed).toBe(0);
  });

  it('reports an empty answer when the query own document was the only match', () => {
    const calibration = read({
      corpus: '{"_id":"q1","text":"zebra alpha"}',
      queries: '{"_id":"q1","text":"zebra alpha"}',
      qrels: 'q1\tq1\t1',
    });
    expect(calibration.empty).toBe(1);
    expect(calibration.missed).toBe(1);
    expect(calibration.production).toBe(0);
  });

  it('treats a negative relevance grade as unjudged, as trec_eval does', () => {
    const corpus = ['{"_id":"d1","text":"zebra"}', '{"_id":"d2","text":"zebra zebra"}'].join('\n');
    const withNegative = read({
      corpus,
      queries: '{"_id":"q1","text":"zebra"}',
      qrels: 'q1\td1\t1\nq1\td2\t-1',
    });
    const without = read({ corpus, queries: '{"_id":"q1","text":"zebra"}', qrels: 'q1\td1\t1' });
    expect(withNegative.production).toBeCloseTo(without.production, 12);
    expect(withNegative.missed).toBe(without.missed);
  });

  it('reports zero over zero when no query has a positive judgement', () => {
    const calibration = read({ queries: '{"_id":"q1","text":"zebra"}', qrels: 'q1\td1\t0' });
    expect(calibration.scored).toBe(0);
    expect(calibration.production).toBe(0);
  });

  it('refuses a depth that is not a positive integer', () => {
    const built = buildBeirDataset(FIXTURE);
    if (!built.ok) throw new Error('fixture refused');
    for (const depth of [0, -1, 1.5]) {
      expect(calibrateBeirDataset(built.value, { depth })).toMatchObject({
        ok: false,
        reason: 'invalid-options',
      });
    }
  });

  it('is a function of the constants, so one index can be read twice', () => {
    const calibration = read();
    expect(calibration.constantsEffect).toBeCloseTo(
      calibration.anchored - calibration.production,
      10,
    );
    expect(BEIR_DEPTH).toBe(10);
    expect(PYSERINI_BM25).toEqual({ k1: 0.9, b: 0.4 });
  });
});

describe('the anchor table', () => {
  it('names six datasets, each once, each with the harness that produced its value', () => {
    expect(PYSERINI_BM25_ANCHORS).toHaveLength(6);
    expect(new Set(PYSERINI_BM25_ANCHORS.map((one) => one.dataset)).size).toBe(6);
    for (const anchor of PYSERINI_BM25_ANCHORS) {
      expect(anchor.ndcg10).toBeGreaterThan(0);
      expect(anchor.ndcg10).toBeLessThan(1);
      // One page, one commit, one condition: a row with its own provenance would be a row whose
      // comparison nobody can reproduce.
      expect(anchor.source).toBe(PYSERINI_BM25_ANCHORS[0]?.source);
      expect(anchor.source).toContain('ndcg_cut.10');
    }
  });

  it('computes the delta with its sign, and holds at the stated tolerance', () => {
    const scifact = PYSERINI_BM25_ANCHORS.find((one) => one.dataset === 'scifact');
    expect(scifact?.ndcg10).toBe(0.6789);
    if (scifact === undefined) return;
    const exact = anchorVerdict({ dataset: 'scifact', ndcg10: 0.6789 }, scifact, 0.002);
    expect(exact.delta).toBe(0);
    expect(exact.withinTolerance).toBe(true);
    const worse = anchorVerdict({ dataset: 'scifact', ndcg10: 0.6 }, scifact, 0.002);
    expect(worse.delta).toBeCloseTo(-0.0789, 4);
    expect(worse.withinTolerance).toBe(false);
  });

  it('holds at equality, which is a claim about the comparison rather than about a decimal', () => {
    const anchor = { dataset: 'x', ndcg10: 0.5, source: 'test' };
    expect(anchorVerdict({ dataset: 'x', ndcg10: 0.625 }, anchor, 0.125).withinTolerance).toBe(
      true,
    );
    expect(anchorVerdict({ dataset: 'x', ndcg10: 0.626 }, anchor, 0.125).withinTolerance).toBe(
      false,
    );
  });
});

describe('calibration', () => {
  it('attributes the gap to the constants and leaves the rest to the analyser', () => {
    const calibration = read();
    expect(calibration.reference).toBe(0.6789);
    expect(calibration.anchoredResidual).toBeCloseTo(calibration.anchored - 0.6789, 10);
    expect(calibration.scored).toBe(1);
  });

  it('reports no reference for a dataset without an anchor, and no residual with it', () => {
    const calibration = read({ name: 'custom' });
    expect(calibration.reference).toBeNull();
    expect(calibration.anchoredResidual).toBeNull();
  });
});

describe('the macro mean', () => {
  it('averages datasets rather than queries, and says how many it averaged', () => {
    expect(meanNdcg10([0.5, 1])).toEqual({ mean: 0.75, over: 2 });
  });

  it('answers zero over zero rather than NaN when nothing was scored', () => {
    expect(meanNdcg10([])).toEqual({ mean: 0, over: 0 });
  });
});
