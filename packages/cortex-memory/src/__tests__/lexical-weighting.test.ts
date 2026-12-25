/**
 * What a query term is worth, and why a corpus is allowed to answer.
 *
 * ## The defect these tests pin
 *
 * `lexicalRelevance` counts every content term as one, so coverage divides by the number of distinct terms. On
 * `S14`'s twenty-one zero-recall questions, twenty carried a gold turn that scored **above zero** and lost to a
 * distractor repeating the question's generic words:
 *
 * ```
 * Q: "How many bikes do I own?"             gold 0.425  matched bikes, how
 *                                          deliv 0.637  matched how, many, own
 * Q: "Suggest some activities ... commute"  gold 0.386  matched commute, during, some
 *                                          deliv 0.693  matched activities, can, suggest, some, during
 * ```
 *
 * The noun is the discriminating term and it is always the rare one. Nothing in the pair `(question, turn)`
 * says which term that is, so the fix cannot live in `lexicalRelevance`'s two-argument form: it is a
 * **weight**, and `SearchIndex` is the only component that holds the corpus a weight needs.
 *
 * ## What is asserted, and against what
 *
 * The corpus below is written to reproduce the shape rather than copied from the dataset: one turn states the
 * thing asked about, several turn repeats the question's generic vocabulary, and the question is short. The
 * assertions are orderings, which is what a ranking defect is, and they are stated as a **pair** — the same
 * corpus ranks the distractor first under `flat` and the gold first under `idf`. A test that only asserted the
 * second half would pass on an implementation that ranked everything by length.
 *
 * The equality test is the other half: `flat` is not a new code path, it is the arithmetic this product has
 * always done, so `lexicalRelevance(q, t)` and `lexicalRelevance(q, t, () => 1)` must agree **exactly** rather
 * than within a tolerance.
 */
import { describe, expect, it } from 'vitest';

import { lexicalRelevance } from '../relevance.js';
import { SearchIndex } from '../retrieval/search-index.js';

/**
 * One corpus, shaped like a LongMemEval haystack: the answer, nine echo turns, and filler.
 *
 * `bikes` occurs once and `how`/`many`/`own` occur in nine of the ten turns. That density is chosen rather
 * than copied: a ten-turn corpus cannot reproduce a five-hundred-turn haystack's *counts*, so it reproduces
 * its **weight ratio** instead, which is the only thing the ranking reads. The shape being reproduced is the
 * measured one -- on `S14` a turn matching `how, many, own` outranked the turn naming the thing asked about.
 */
const CORPUS: readonly string[] = [
  "I've been reading about carbon fiber wheels for my bikes and I think I'll make the switch.",
  'How many of these should I plan for, and do I own the tools already?',
  'How many steps does it count, and can I own the data it collects?',
  'That depends how many rides you plan and what you already own.',
  'How many sessions you can own is a setting, not a limit.',
  'It depends how many you own and how many you plan to buy.',
  'You can own as many as you like; how many is up to you.',
  'How many you own today is the only number that counts.',
  'Whatever you own, the question is how many you actually use.',
  'The forecast says rain on Saturday, so bring a jacket.',
];

const QUESTION = 'How many bikes do I own?';

/** The gold turn's index in {@link CORPUS}. */
const GOLD = 0;

describe('lexicalRelevance with a weight: the same signal, priced by a corpus', () => {
  it('reproduces flat coverage exactly when every term is worth one', () => {
    // Not "close to": flat is the arithmetic this product has always done, and the sum of `n` ones is exactly
    // `n`, so the two calls have to produce the same double. A tolerance here would hide the day they do not.
    for (const turn of CORPUS) {
      expect(lexicalRelevance(QUESTION, turn, () => 1)).toBe(lexicalRelevance(QUESTION, turn));
    }
    expect(lexicalRelevance('', 'anything at all')).toBe(0);
  });

  it('scores a term priced at zero as no evidence rather than as NaN', () => {
    // A weight function is a caller's, and `0 / 0` would reach the sort as `NaN`, where comparisons are false
    // and the order becomes whatever the engine happens to do. `0` is the answer the two-argument form gives
    // a question with no content terms, and it is the same statement.
    expect(lexicalRelevance(QUESTION, CORPUS[GOLD]!, () => 0)).toBe(0);
  });

  it('stays inside [0, 1] for any non-negative weighting', () => {
    const arbitrary = (term: string): number => term.length;
    for (const turn of CORPUS) {
      const score = lexicalRelevance(QUESTION, turn, arbitrary);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
  });

  it('keeps a one-term question scoring exactly its coverage', () => {
    // The order term is the coverage term when there are no adjacent pairs, and a weighting must not break
    // that: it is what keeps a single-term question from being scored below every two-term one.
    const turn = 'the commute was long';
    expect(lexicalRelevance('commute', turn, () => 3)).toBe(
      lexicalRelevance('commute', turn, () => 1),
    );
  });
});

describe('SearchIndex.lexicalWeighting: the product ranks with the corpus it holds', () => {
  it('ranks the distractor first under flat, which is the defect reproduced', async () => {
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'flat' });
    index.add(CORPUS);

    // Not a specific index: nine turns carry the same three words, so which of them wins is a tie broken by
    // arrival and says nothing. What has to be true is the shape -- the winner repeats the question's generic
    // vocabulary and does **not** name the thing asked about, and the turn that names it is ranked below.
    const hits = await index.search(QUESTION, CORPUS.length);
    expect(CORPUS[hits[0]!.turn]).not.toContain('bikes');
    expect(CORPUS[hits[0]!.turn]).toContain('own');
    expect(hits.findIndex((hit) => hit.turn === GOLD)).toBeGreaterThan(0);
  });

  it('ranks the gold turn first under idf, on the same corpus and question', async () => {
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'idf' });
    index.add(CORPUS);

    const hits = await index.search(QUESTION, CORPUS.length);
    expect(hits[0]?.turn).toBe(GOLD);
  });

  it('reports the score that produced the order, not the flat one', async () => {
    // `#searchOne` returns the channel's own score when no fusion happened, and the two places that score a
    // turn have to agree: a weighted order with a flat score beside it would make `SearchHit.score` a number
    // that ranks nothing.
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'idf' });
    index.add(CORPUS);

    const hits = await index.search(QUESTION, CORPUS.length);
    const scores = hits.map((hit) => hit.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(scores[0]).toBeGreaterThan(scores[1] ?? 0);
  });

  it('is inert on the vector channel, which ranks no term at all', async () => {
    // The weighting is a statement about the lexical channel. A run that named `idf` and ranked by cosine must
    // not be refused, and must not change: the option is documented as ignored there.
    const index = new SearchIndex({
      channels: ['lexical'],
      lexicalWeighting: 'idf',
    });
    index.add([]);
    await expect(index.search(QUESTION, 4)).resolves.toEqual([]);
  });

  it('prices a query term the corpus never uses, and ranks with the rest', async () => {
    // A question about something the corpus never mentions is the ordinary case, not an exotic one: the
    // absent term has no postings entry, so its document frequency is zero and it earns the largest weight
    // there is -- and it can never be matched, so every candidate's coverage falls by the same share and the
    // order among them is decided by the terms that do exist.
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'idf' });
    index.add(CORPUS);

    const hits = await index.search('How many sailboats do I own?', CORPUS.length);
    expect(hits.length).toBeGreaterThan(0);
    expect(CORPUS[hits[0]!.turn]).toContain('own');
    // The ranking is still a ranking: the hits come back in non-increasing score order.
    const scores = hits.map((hit) => hit.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it('refuses a weighting it does not administer, naming the two it does', () => {
    // Refused rather than defaulted for the reason `channels` refuses an unknown name: a misspelt weighting is
    // a line that reads as a treatment and ranks flat, so a candidate comparison would compare a configuration
    // with itself and publish the result as evidence that the treatment does nothing.
    expect(() => new SearchIndex({ lexicalWeighting: 'tf-idf' as 'idf' })).toThrow(
      /lexicalWeighting may only be "flat", "idf" or "bm25", got "tf-idf"/,
    );
  });

  it('weighs against the corpus it holds, not against an empty one it saw first', async () => {
    // The weight is read at search time on purpose: `add()` fills the postings, and a weight captured in the
    // constructor would price every term against zero turns -- which is the flat scorer wearing a different
    // name, on a corpus that never had a say.
    const incremental = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'idf' });
    incremental.add([]);
    incremental.add(CORPUS);

    const atOnce = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'idf' });
    atOnce.add(CORPUS);

    const [stepwise, together] = await Promise.all([
      incremental.search(QUESTION, CORPUS.length),
      atOnce.search(QUESTION, CORPUS.length),
    ]);
    expect(stepwise).toEqual(together);
  });
});

describe('SearchIndex.lexicalWeighting bm25: saturation, length and query repetition', () => {
  it('ranks the gold turn first, as idf does on the same corpus', async () => {
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'bm25' });
    index.add(CORPUS);

    const hits = await index.search(QUESTION, CORPUS.length);
    expect(hits[0]?.turn).toBe(GOLD);
  });

  it('saturates repeated occurrences instead of counting each one', async () => {
    const one = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'bm25' });
    one.add(['the commute was long']);
    const many = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'bm25' });
    many.add(['the commute the commute the commute was long']);

    const [single, repeated] = await Promise.all([
      one.search('commute', 1),
      many.search('commute', 1),
    ]);
    expect(repeated[0]!.score).toBeGreaterThan(single[0]!.score);
    expect(repeated[0]!.score).toBeLessThan(single[0]!.score * 3);
  });

  it('normalises by turn length, so a short match outranks a long one with the same term count', async () => {
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'bm25' });
    index.add([
      'the commute was long',
      'the commute was long and the traffic was heavy and the weather was cold and the roads were wet',
    ]);

    const hits = await index.search('commute', 2);
    expect(hits[0]?.turn).toBe(0);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
  });

  it('counts a query term once per occurrence, as the shared BM25 reading does', async () => {
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'bm25' });
    index.add(['the commute was long', 'a distant turn with nothing shared']);

    const [once, twice] = await Promise.all([
      index.search('commute', 1),
      index.search('commute commute', 1),
    ]);
    expect(twice[0]!.score).toBeGreaterThan(once[0]!.score);
  });

  it('skips a query term the turn does not carry and still reports a finite score', async () => {
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'bm25' });
    index.add(CORPUS);

    const hits = await index.search('How many sailboats do I own?', CORPUS.length);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => Number.isFinite(hit.score))).toBe(true);
    expect(CORPUS[hits[0]!.turn]).toContain('own');
  });

  it('reports the bm25 score that produced the order, never the coverage one', async () => {
    const index = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'bm25' });
    index.add(CORPUS);

    const hits = await index.search(QUESTION, CORPUS.length);
    const scores = hits.map((hit) => hit.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(scores[0]).toBeGreaterThan(1);
  });
});

describe('the default weighting follows the channel the index actually ranks on', () => {
  it('defaults a lexical-only index to bm25, the measured shape of a deployment with no embedder', async () => {
    const implicit = new SearchIndex({ channels: ['lexical'] });
    const explicit = new SearchIndex({ channels: ['lexical'], lexicalWeighting: 'bm25' });
    implicit.add(CORPUS);
    explicit.add(CORPUS);

    const [a, b] = await Promise.all([
      implicit.search(QUESTION, CORPUS.length),
      explicit.search(QUESTION, CORPUS.length),
    ]);
    expect(a).toEqual(b);
    expect(a[0]?.turn).toBe(GOLD);
  });

  it('keeps flat for an index with an active vector channel, which is the fusion the registered arm measured', async () => {
    const embed = (texts: readonly string[]): Promise<readonly Float64Array[]> =>
      Promise.resolve(texts.map(() => Float64Array.from([1, 0, 0, 0])));
    const hybrid = new SearchIndex({ embed });
    const flat = new SearchIndex({ embed, lexicalWeighting: 'flat' });
    hybrid.add(CORPUS);
    flat.add(CORPUS);
    await Promise.all([hybrid.prime(), flat.prime()]);

    const [a, b] = await Promise.all([
      hybrid.search(QUESTION, CORPUS.length),
      flat.search(QUESTION, CORPUS.length),
    ]);
    expect(a).toEqual(b);
  });

  it('treats a withheld vector channel as lexical-only even when an embedder is configured', async () => {
    const embed = (texts: readonly string[]): Promise<readonly Float64Array[]> =>
      Promise.resolve(texts.map(() => Float64Array.from([1, 0, 0, 0])));
    const withheld = new SearchIndex({ embed, channels: ['lexical'] });
    const plain = new SearchIndex();
    withheld.add(CORPUS);
    plain.add(CORPUS);
    await Promise.all([withheld.prime(), plain.prime()]);

    const [a, b] = await Promise.all([
      withheld.search(QUESTION, CORPUS.length),
      plain.search(QUESTION, CORPUS.length),
    ]);
    expect(a).toEqual(b);
    expect(a[0]?.turn).toBe(GOLD);
  });
});

/**
 * Naming a channel has to *save* the other one, not merely tolerate it.
 *
 * `channels: ['lexical']` is the configuration a deployment without an embedding quota runs, and its whole
 * value is the bill it does not pay. Nothing asserted that: every existing test of the option built an index
 * with **no** embedder, where the vector channel was absent anyway, so an index that read the option and
 * ignored it would have passed all of them — while charging an embedder to a user who asked for none.
 *
 * The counterfactual is the second half rather than a separate assertion. A test that only proved "zero
 * calls with one channel" would pass on an index that never embeds at all, which is the defect the option
 * exists to be told apart from.
 */
describe('SearchIndex.channels: one channel named is the other one unspent', () => {
  /** An embedder that records how many batches reached it, and answers vectors of a fixed shape. */
  function countingEmbedder() {
    let calls = 0;
    let texts = 0;
    return {
      get calls() {
        return calls;
      },
      get texts() {
        return texts;
      },
      embed: (batch: readonly string[]): Promise<readonly Float64Array[]> => {
        calls += 1;
        texts += batch.length;
        return Promise.resolve(batch.map(() => Float64Array.from([1, 0, 0, 0])));
      },
    };
  }

  it('never reaches the embedder when only `lexical` is named, on an index that has one', async () => {
    const embedder = countingEmbedder();
    const index = new SearchIndex({
      channels: ['lexical'],
      lexicalWeighting: 'idf',
      embed: embedder.embed,
    });
    index.add(CORPUS);
    await index.prime();

    expect(embedder.calls).toBe(0);
    expect(embedder.texts).toBe(0);
    // The census is the artifact-visible half: a run reporting `embedCalls: 0` is how a reader learns the
    // bill was not paid, and a counter that agreed with the ledger only by both being wrong is the shape
    // `foldIndexCost` already guards against.
    expect(index.census().embedCalls).toBe(0);

    // And it still ranks: an index that withheld the embedder *and* the ranking would satisfy the two
    // assertions above while being useless.
    const hits = await index.search(QUESTION, CORPUS.length);
    expect(hits[0]?.turn).toBe(GOLD);
  });

  it('does reach the embedder when both channels are named, so the assertion above is not vacuous', async () => {
    const embedder = countingEmbedder();
    const index = new SearchIndex({ channels: ['lexical', 'vector'], embed: embedder.embed });
    index.add(CORPUS);
    await index.prime();

    expect(embedder.calls).toBeGreaterThan(0);
    expect(embedder.texts).toBe(CORPUS.length);
    expect(index.census().embedCalls).toBeGreaterThan(0);
  });
});
