/**
 * The product's own retrieval: an index it builds, not a callback it is handed.
 *
 * These are the tests the audit in `docs/AUDIT-SEMANTIC-REACH.md` §8 asks for. Until this module existed,
 * `cortex-memory` could rank turns only through `relevanceFor`, a synchronous `(question, turn) => number`
 * supplied by the caller -- so "retrieval" was a thing the harness did and the product consumed, and the
 * product alone could not answer a question from sessions it had been handed without falling back to
 * arrival order. The four properties below are what make the difference real:
 *
 * 1. the lexical channel **is** `lexicalRelevance`, so the product has one definition of relevance and not
 *    two;
 * 2. the vector channel is reached through an injected batch embedder, so the module stays model-free and
 *    I/O-free by construction while still using a model when one is offered;
 * 3. fusion is by rank (RRF), so a channel cannot win an argument by reporting larger numbers;
 * 4. a stage that degrades says so in a census, because a reranker that silently returns the input order
 *    produces an accuracy indistinguishable from a reranker that agreed every time.
 */
import { describe, expect, it } from 'vitest';

import { lexicalRelevance } from '../relevance.js';
import { SearchIndex } from '../retrieval/search-index.js';

/**
 * A deterministic stand-in for an embedding model.
 *
 * Each text becomes a bag over a fixed concept vocabulary, with synonyms mapped to the same concept. That
 * is enough to test everything the module claims about the vector channel -- ranking, fusion, batching --
 * without a model, a key or a network, and it is the same discipline `relevance.test.ts` follows for the
 * lexical signal: the mechanism is what is under test, not the encoder.
 */
const CONCEPTS: readonly (readonly string[])[] = [
  ['car', 'automobile', 'vehicle'],
  ['train', 'railway', 'rail'],
  ['price', 'cost', 'fare'],
  ['when', 'date', 'year'],
];
const DIRECTIONS = CONCEPTS.length;

function embed(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
  return Promise.resolve(
    texts.map((text) => {
      const words = new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);
      const vector = new Array<number>(DIRECTIONS).fill(0);
      for (let axis = 0; axis < CONCEPTS.length; axis += 1) {
        for (const word of CONCEPTS[axis]!)
          if (words.has(word)) vector[axis] = (vector[axis] ?? 0) + 1;
      }
      return vector;
    }),
  );
}

/** A scorer that agrees with the input order, so a test can isolate what the reranker moved. */
const agree = (pairs: readonly { candidateId: string }[]) =>
  Promise.resolve(pairs.map((_, position) => 1 / (position + 1)));

describe('SearchIndex lexical channel', () => {
  it('ranks by the signal the product already ships, not by a second definition of relevance', async () => {
    // The index narrows the candidate set with postings; it must not change what a score means. If it did,
    // a run with the index and a run with `relevanceFor = lexicalRelevance` would differ in the ranking
    // while both called themselves lexical, and neither delta could be attributed.
    const turns = [
      'I bought a used car last spring for twelve thousand',
      'the car needed new tyres in the autumn',
      'we talked about the weather for a while',
    ];
    const index = new SearchIndex({ lexicalWeighting: 'flat' });
    index.add(turns);
    const hits = await index.search('how much did the car cost', 3);
    const expected = turns
      .map((turn, position) => ({
        position,
        score: lexicalRelevance('how much did the car cost', turn),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.position - b.position);
    expect(hits.map((hit) => hit.turn)).toEqual(expected.map((entry) => entry.position));
    expect(hits.map((hit) => hit.score)).toEqual(expected.map((entry) => entry.score));
  });

  it('does not offer a turn that shares no term with the question', async () => {
    // The postings list is a filter and the filter has to be exact: `lexicalRelevance` scores an unrelated
    // turn at 0, and a candidate at 0 can never be selected ahead of a positive one, so admitting it would
    // only make the sort larger.
    const index = new SearchIndex();
    index.add(['the car needed new tyres', 'we talked about the weather']);
    const hits = await index.search('car tyres', 5);
    expect(hits.map((hit) => hit.turn)).toEqual([0]);
    expect(hits[0]!.score).toBeGreaterThan(0);
  });
});

describe('SearchIndex vector channel', () => {
  it('recovers a paraphrase the lexical channel cannot see, and says which channel found it', async () => {
    // "automobile" and "car" share no term, so the lexical channel scores the second turn at 0 and never
    // offers it. The vector channel does, and the fused list has to carry it -- otherwise the injected
    // embedder is a configuration the product accepts and never uses.
    const index = new SearchIndex({ embed });
    index.add(['the automobile needed new tyres', 'we talked about the weather for a while']);
    await index.prime();
    const hits = await index.search('what did the car need', 2);
    expect(hits.map((hit) => hit.turn).sort()).toEqual([0]);
    const census = index.census();
    expect(census.vectors).toBe(2);
    expect(census.embedCalls).toBe(2); // one batch for the turns, one for the question
    expect(census.channels).toContain('vector');
  });

  it('fuses by rank, so a channel cannot win by reporting larger numbers', async () => {
    // RRF is the reason the fusion is not a weighted sum: cosine lives in [0, 1] and the lexical score in
    // [0, 1] as well, but any future channel (BM25, graph distance) does not, and adding them requires a
    // normaliser that has to be tuned per corpus. Scaling one channel's scores by six orders of magnitude
    // therefore must leave the order unchanged.
    const scaled = (texts: readonly string[]): Promise<readonly (readonly number[])[]> =>
      embed(texts).then((vectors) => vectors.map((vector) => vector.map((value) => value * 1e6)));
    const turns = ['the car cost twelve thousand', 'the automobile cost nine thousand'];
    const plain = new SearchIndex({ embed });
    plain.add(turns);
    await plain.prime();
    const loud = new SearchIndex({ embed: scaled });
    loud.add(turns);
    await loud.prime();
    const a = await plain.search('what did the car cost', 2);
    const b = await loud.search('what did the car cost', 2);
    expect(b.map((hit) => hit.turn)).toEqual(a.map((hit) => hit.turn));
  });

  it('refuses an embedder that returns the wrong number of vectors', async () => {
    // A short reply is an error rather than a silent truncation. `cortex-ai`'s reranker records the same
    // decision for the same reason: the dropped items would keep their input order, so a failed batch and
    // an agreeing batch would produce one accuracy.
    const short = (texts: readonly string[]) => embed(texts.slice(0, 1));
    const index = new SearchIndex({ embed: short });
    index.add(['the car cost twelve thousand', 'the automobile cost nine thousand']);
    await expect(index.prime()).rejects.toThrow(/2 texts.*1 vector/s);
  });

  it('refuses to grow after the vectors were computed', async () => {
    // An index primed over two turns and then given a third has a vector table that does not cover the
    // corpus. Nothing downstream can detect that, so the only honest moment to refuse is here.
    const index = new SearchIndex({ embed });
    index.add(['the car cost twelve thousand']);
    await index.prime();
    expect(() => index.add(['the automobile cost nine thousand'])).toThrow(/primed/);
  });
});

describe('SearchIndex rerank', () => {
  it('reorders the head and never drops a candidate', async () => {
    // Reranking is a permutation. `rerank.ts` states the rule -- "no candidate is ever lost" -- and this
    // asserts the product honours it through the injection point, because a reranker that filters would
    // silently shorten the pool the budget draws from.
    const index = new SearchIndex({
      rerank: (pairs) => Promise.resolve(pairs.map((_, at) => 1 / (at + 1))),
    });
    index.add(['the car cost twelve thousand', 'the car needed tyres', 'the car was red']);
    const hits = await index.search('car', 3);
    expect(hits).toHaveLength(3);
    expect(new Set(hits.map((hit) => hit.turn)).size).toBe(3);
    expect(index.census().rerankCalls).toBe(1);
  });

  it('counts a reranker that threw instead of reporting the fused order as its verdict', async () => {
    // `rerankHits` degrades to the input order on every failure, which is the right behaviour for the
    // prompt and the wrong thing to read as agreement. The census is what makes the difference visible:
    // `rerankCalls: 1, rerankDegraded: 1` says the stage ran and did nothing.
    const index = new SearchIndex({
      rerank: () => Promise.reject(new Error('401 from the endpoint')),
    });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    const hits = await index.search('car', 2);
    expect(hits).toHaveLength(2);
    const census = index.census();
    expect(census.rerankCalls).toBe(1);
    expect(census.rerankDegraded).toBe(1);
  });

  it('clips a passage the provider would reject, and counts it', async () => {
    // The wire limit is a property of the endpoint, not of the question. Zhipu's `/rerank` rejects the
    // whole call when any document exceeds 4,096 characters, and this corpus carries turns up to 15,369 --
    // so a stage that does not clip fails entire questions on a technicality and reports them as
    // `fallbacks`, where the registered reading calls that an assembly failure. The product must clip
    // where the boundary is, count how often it judged a prefix, and still deliver the whole turn.
    const seen: string[] = [];
    const index = new SearchIndex({
      rerankMaxDocumentChars: 10,
      rerank: (pairs) => {
        for (const pair of pairs) seen.push(pair.text);
        return Promise.resolve(pairs.map((_, at) => 1 / (at + 1)));
      },
    });
    const long = 'the car cost twelve thousand and that was the whole of it';
    index.add([long, 'the car needed tyres']);
    await index.search('car', 2);
    expect(seen.every((text) => text.length === 10)).toBe(true);
    expect(index.census().rerankClipped).toBeGreaterThanOrEqual(1);
  });

  it('counts the pairs it scored, because that is the quantity a rerank price multiplies', async () => {
    // `calls` is questions and `pairs` is `(question, passage)` pairs: the first says whether the stage
    // ran, the second is what the invoice is computed from. A census with one and not the other cannot
    // price the stage it is describing.
    const index = new SearchIndex({ rerank: agree });
    index.add(['the car cost twelve thousand', 'the car needed tyres', 'the car was red']);
    await index.search('car', 3);
    const census = index.census();
    expect(census.rerankCalls).toBe(1);
    expect(census.rerankPairs).toBe(3);
  });

  it('counts the characters it sent, because that is the payload the invoice is computed from', async () => {
    // `rerankPairs` counts the population and this counts what the population cost: 128 passages at 768
    // characters is 98,304 characters on the wire, and characters are the unit the endpoint's limit is
    // stated in (`128 x 768 = 98,304` accepted, `128 x 1,000 = 128,000` refused with `code 1214`). A census
    // that names the population and not the payload cannot be compared with the bound that decides whether
    // the call happens at all -- which is how a stage ran for a week at four times the cap unnoticed.
    //
    // Counted after clipping, because the clipped text is what was sent. Counting the source text would
    // overstate the bill on exactly the long turns whose prefix the stage judged.
    const seen: string[] = [];
    const index = new SearchIndex({
      rerankMaxDocumentChars: 25,
      rerank: (pairs) => {
        for (const pair of pairs) seen.push(pair.text);
        return Promise.resolve(pairs.map((_, at) => 1 / (at + 1)));
      },
    });
    const long = 'the car cost twelve thousand and that was the whole of it';
    index.add([long, 'the car needed tyres']);
    await index.search('car', 2);
    expect(index.census().rerankCalls).toBe(1);
    expect(index.census().rerankPairs).toBe(2);
    expect(index.census().rerankClipped).toBe(1);
    expect(index.census().rerankChars).toBe(25 + 'the car needed tyres'.length);
    expect(index.census().rerankChars).toBe(seen.reduce((total, text) => total + text.length, 0));
  });

  it('counts the characters a failed call was sent, because they were spent', async () => {
    // A thrown request and a short reply both degrade to the retrieved order, and both were charged for by
    // the vendor if the vendor saw them. A payload counted only on success would make the failed questions
    // -- the ones a reader is trying to explain -- look free.
    const index = new SearchIndex({
      rerank: () => Promise.reject(new Error('429 from the endpoint')),
    });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    await index.search('car', 2);
    expect(index.census().rerankDegraded).toBe(1);
    expect(index.census().rerankChars).toBe(
      'the car cost twelve thousand'.length + 'the car needed tyres'.length,
    );
  });

  it('counts a question whose order moved, and not one where the scorer agreed', async () => {
    // `changed` and `fallbacks` are the two halves of "did the stage do anything": 0 and 0 is a
    // cross-encoder that ran and confirmed the ranking, which is a result, while 500 and 0 is a stage that
    // never executed. A product that reports only `calls` cannot tell those apart.
    const reverse = (pairs: readonly { candidateId: string }[]) =>
      Promise.resolve(pairs.map((_, at) => at));
    const reverseIndex = new SearchIndex({ rerank: reverse });
    reverseIndex.add(['the car cost twelve thousand', 'the car needed tyres', 'the car was red']);
    await reverseIndex.search('car', 3);
    expect(reverseIndex.census().rerankChanged).toBe(1);

    const agreeIndex = new SearchIndex({ rerank: agree });
    agreeIndex.add(['the car cost twelve thousand', 'the car needed tyres', 'the car was red']);
    await agreeIndex.search('car', 3);
    expect(agreeIndex.census().rerankChanged).toBe(0);
  });

  it('refuses a pool wider than the endpoint accepts, before any retrieval', async () => {
    // Batching is not an option: `relevance_score` is normalised per call, so a batch-local winner can
    // outrank a true winner while every number still looks plausible. The harness refuses this at
    // construction and the product must refuse it at the same place -- otherwise the product path is the
    // one configuration in which an over-wide pool silently degrades every question.
    expect(() => new SearchIndex({ rerank: agree, k: 4, rerankMaxDocuments: 2 })).toThrow(
      /wider than the reranker accepts/,
    );
  });
});

describe('SearchIndex lookup', () => {
  it('turns a search into the synchronous scorer the prompt builder takes', async () => {
    // The prompt's selection is synchronous by construction (`PromptOptions.relevanceFor`), and the
    // retrieval is not. Resolving the question once and handing back a map lookup is what lets the product
    // own retrieval without turning the prompt builder into an async function.
    const index = new SearchIndex();
    index.add(['the car cost twelve thousand', 'we talked about the weather']);
    const score = await index.lookup('how much did the car cost');
    expect(score('how much did the car cost', 'the car cost twelve thousand')).toBeGreaterThan(0);
    expect(score('how much did the car cost', 'we talked about the weather')).toBe(0);
  });

  it('ignores the question it is handed, because the question was already resolved', async () => {
    // The scorer takes the prompt's signature, and the prompt passes its question on every call. If the
    // lookup used that argument, the map would be queried with the question text, miss on every turn and
    // score them all zero -- an index that reports a healthy census and changes nothing. Asserting the
    // values are equal across two different questions is what pins the parameter that is *not* read.
    const index = new SearchIndex();
    index.add(['the car cost twelve thousand']);
    const score = await index.lookup('how much did the car cost');
    expect(score('a completely different question', 'the car cost twelve thousand')).toBe(
      score('how much did the car cost', 'the car cost twelve thousand'),
    );
  });

  it('answers a corpus it was never given without throwing', async () => {
    // A question whose terms appear nowhere is the ordinary case for an abstention question, not an error.
    const index = new SearchIndex({ embed });
    index.add(['the car cost twelve thousand']);
    await index.prime();
    const hits = await index.search('which orchestra played', 5);
    expect(hits).toEqual([]);
    const score = await index.lookup('which orchestra played');
    expect(score('which orchestra played', 'the car cost twelve thousand')).toBe(0);
  });

  it('handles an empty corpus without calling the embedder', async () => {
    let calls = 0;
    const index = new SearchIndex({
      embed: (texts) => {
        calls += 1;
        return embed(texts);
      },
    });
    await index.prime();
    expect(await index.search('anything', 3)).toEqual([]);
    expect(calls).toBe(0);
    expect(index.census().turns).toBe(0);
  });
});

describe('SearchIndex without optional channels', () => {
  it('is deterministic across two identical builds', async () => {
    // Ties are broken by position, so the result is a function of the inputs alone. Without this, a paired
    // run would report a difference that came from the sort.
    const build = async () => {
      const index = new SearchIndex();
      index.add([
        'the car cost twelve thousand',
        'the car cost nine thousand',
        'the car cost nothing',
      ]);
      return (await index.search('the car cost', 3)).map((hit) => hit.turn);
    };
    expect(await build()).toEqual(await build());
  });

  it('keeps the reranker out of a search whose pool is already the whole corpus', async () => {
    // `agree` reproduces the input order exactly, so a run that used it can only have moved something if
    // the reranker was consulted and its answer differed. Asserting the permutation is identity is how the
    // test separates "the stage ran" from "the stage changed the order" -- the two states §13.151.5 keeps
    // apart on purpose.
    const index = new SearchIndex({ rerank: agree });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    const before = new SearchIndex();
    before.add(['the car cost twelve thousand', 'the car needed tyres']);
    expect((await index.search('car', 2)).map((hit) => hit.turn)).toEqual(
      (await before.search('car', 2)).map((hit) => hit.turn),
    );
  });
});

describe('SearchIndex degenerate inputs', () => {
  it('accepts an empty corpus and stays queryable', async () => {
    // `answerSessions` calls `add` with whatever the admission gate kept, and a gate that kept nothing still
    // reaches this line. The loop then runs zero times, which is a state the postings map has to survive.
    const index = new SearchIndex();
    expect(() => index.add([])).not.toThrow();
    expect(await index.search('anything at all', 4)).toEqual([]);
    expect(index.census()).toMatchObject({ turns: 0, terms: 0, vectors: 0 });
  });

  it('treats an embedder that returns nothing for the query as no vector channel', async () => {
    // A client that answers a one-text batch with an empty array has not returned a short batch of the
    // corpus -- the turns are embedded and the query is not, which is a different failure and has to be
    // survivable: the vector channel contributes nothing and the lexical channel is still a ranking. The
    // short *corpus* batch is the one refused, above, because there the missing vector is a turn.
    const question = 'car cost';
    const index = new SearchIndex({
      embed: (texts) =>
        texts.length === 1 && texts[0] === question ? Promise.resolve([]) : embed(texts),
    });
    index.add(['the car cost twelve thousand']);
    await index.prime();
    const hits = await index.search(question, 3);
    expect(hits.map((hit) => hit.turn)).toEqual([0]);
    expect(index.census().embedCalls).toBe(2);
  });

  it('counts a reranker that answers a short list, and keeps the fused order', async () => {
    // `rerankHits` refuses a short reply by degrading to its input, so the order a caller sees is still a
    // permutation. What it cannot say is *why*, and `rerankDegraded` is the field that says why.
    const index = new SearchIndex({
      rerank: (pairs) => Promise.resolve(pairs.slice(0, 1).map(() => 1)),
    });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    const hits = await index.search('car', 2);
    expect(hits).toHaveLength(2);
    expect(index.census().rerankCalls).toBe(1);
    expect(index.census().rerankDegraded).toBe(1);
  });

  it("keeps the failure in the endpoint's own words, because a count cannot be repaired", async () => {
    // `48951944700` degraded on 2,000 of 2,000 scoring calls and its artifact could not say why: every
    // counter in the census answered "how often", and none answered "what did it say". The sentence a
    // provider returns is the whole difference between `429` (wait it out) and `{"code":"1113"}` (the
    // account has no credit), and a two-hour dispatch whose only record of its failure is a count has to be
    // re-run to learn what one string would have said.
    const index = new SearchIndex({
      rerank: () => Promise.reject(new Error('429 Too Many Requests — {"code":"1113"}')),
    });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    await index.search('car', 2);
    expect(index.census().rerankFailure).toContain('1113');
  });

  it('does not let a later failure overwrite the first one', async () => {
    // The first failure rather than the most recent, which is where this deliberately differs from
    // `embedFailure`. A reranker is one call per retrieval, so the second failure can be a consequence of
    // the first -- a spent quota, a drained connection pool, a backoff that outlasts the deadline -- and the
    // only observation with no failure before it is the one that names the cause rather than the symptom.
    let call = 0;
    const index = new SearchIndex({
      rerank: () => {
        call += 1;
        return Promise.reject(
          new Error(call === 1 ? 'the endpoint said 401' : 'the socket closed'),
        );
      },
    });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    await index.search('car', 2);
    await index.search('car', 2);
    expect(index.census().rerankDegraded).toBe(2);
    expect(index.census().rerankFailure).toBe('the endpoint said 401');
  });

  it('names a short reply as a short reply, because that failure throws nothing', async () => {
    // A short list is not an exception: the scores arrive, they are simply fewer than the pairs. Nothing
    // upstream has a `catch` to read, so if the census does not write the sentence itself the one failure
    // mode that happens against a healthy endpoint is the one left unexplained.
    const index = new SearchIndex({
      rerank: (pairs) => Promise.resolve(pairs.slice(0, 1).map(() => 1)),
    });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    await index.search('car', 2);
    expect(index.census().rerankFailure).toBe('the scorer returned 1 score(s) for 2 pair(s)');
  });

  it('counts a non-finite score as a degradation instead of reading it as agreement', async () => {
    // `rerankHits` refuses a `NaN` and returns the input order. Before this wrapper validated the values,
    // that refusal left `rerankCalls: 1, rerankDegraded: 0, rerankChanged: 0` -- which is exactly the
    // reading of a cross-encoder that ran and confirmed the ranking. The two states are opposites and the
    // census had one spelling for both; the wrapper is where the distinction has to exist, because it is
    // the only frame that sees the numbers before the ordering logic discards them.
    const index = new SearchIndex({
      rerank: (pairs) => Promise.resolve(pairs.map(() => Number.NaN)),
    });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    await index.search('car', 2);
    expect(index.census().rerankDegraded).toBe(1);
    expect(index.census().rerankFailure).toBe('the scorer returned a non-finite score');
  });

  it('leaves the failure null when the stage scored every pair', async () => {
    // The field has to be absent on a working run, or every artifact carries a message that explains
    // nothing and the reader learns to skip the one field that matters when it is populated.
    const index = new SearchIndex({ rerank: agree });
    index.add(['the car cost twelve thousand', 'the car needed tyres']);
    await index.search('car', 2);
    expect(index.census().rerankDegraded).toBe(0);
    expect(index.census().rerankFailure).toBeNull();
  });
});

describe('SearchIndex refusals', () => {
  it('refuses a query embedded at a different width from the corpus', async () => {
    // A partial comparison (`min` of the widths) would produce a cosine over whichever components happen to
    // line up: plausible numbers, a wrong ranking, and nothing in the artifact to say so.
    // The query comes back at two dimensions while the corpus sits at three.
    const narrowed = new SearchIndex({
      embed: (texts) =>
        Promise.resolve(texts.map((text) => (text === 'car cost' ? [1, 0] : [1, 0, 0]))),
    });
    narrowed.add(['the car cost twelve thousand']);
    await narrowed.prime();
    await expect(narrowed.search('car cost', 3)).rejects.toThrow(/2 dimensions.*0 to 3/s);
  });

  it('answers a question with no content terms without scoring anything', async () => {
    // "who of the and" is a question the tokeniser empties. `lexicalRelevance` answers 0 for it by
    // construction, so a candidate set built from its postings would be empty anyway -- the guard states
    // that rather than running the loop to discover it.
    const index = new SearchIndex();
    index.add(['the car cost twelve thousand']);
    expect(await index.search('who of the and', 3)).toEqual([]);
  });
});

describe('SearchIndex on a corpus that repeats itself', () => {
  it('scores a verbatim duplicate once, at the best position it was found', async () => {
    // The lookup is keyed by turn text, and a corpus can repeat a turn -- LongMemEval's distractor
    // sessions do. `search` is best-first, so the first occurrence is the best one and the second must not
    // overwrite it with a worse score.
    const index = new SearchIndex();
    index.add(['the car cost twelve thousand', 'the car cost twelve thousand']);
    const score = await index.lookup('car cost');
    expect(score('car cost', 'the car cost twelve thousand')).toBeGreaterThan(0);
    expect(index.census().turns).toBe(2);
  });
});

describe('SearchIndex query plan', () => {
  it('ranks a question as the several queries the plan names, and recalls what one phrasing cannot', async () => {
    // The mechanism these four tests exist for: an abstract question and the wording its evidence uses are
    // different queries. "what did the automobile cost" shares no content term with "railway repairs were
    // expensive" and the vector channel scores the pair at zero -- the car axis against the train axis -- so
    // the turn is unreachable by the question and reachable by a phrase. That is the shape `cortex-eval`'s
    // `retrieveTopKByQueries` was written for (§33.4), and until this option existed the product could not
    // express it at all.
    const turns = ['railway repairs were expensive', 'the automobile cost twelve thousand'];
    const alone = new SearchIndex({ embed });
    alone.add(turns);
    await alone.prime();
    // Async on purpose: an expansion is a model call, and a synchronous-only signature would have made the
    // one caller this option exists for precompute a table keyed by question before the index was built.
    const planned = new SearchIndex({
      embed,
      queryPlan: async () => ['what did the automobile cost', 'railway repairs'],
    });
    planned.add(turns);
    await planned.prime();

    expect((await alone.search('what did the automobile cost', 2)).map((hit) => hit.turn)).toEqual([
      1,
    ]);
    expect(
      (await planned.search('what did the automobile cost', 2)).map((hit) => hit.turn),
    ).toEqual([1, 0]);
    expect(planned.census().queries).toBe(2);
    expect(alone.census().queries).toBe(1);
  });

  it('fuses by agreement, so a turn two phrasings both rank highly outranks either one’s best', async () => {
    // Reciprocal rank fusion over the per-query lists, with k = 60: the turn both phrasings reach scores
    // 1/62 + 1/62 = 0.03226, while each phrasing's own first choice scores 1/61 = 0.01639. The corpus is
    // one word per axis so the arithmetic is the whole expectation rather than an approximation of it.
    const index = new SearchIndex({
      embed,
      channels: ['vector'],
      queryPlan: () => ['car', 'train'],
    });
    index.add(['car', 'train', 'car train']);
    await index.prime();
    expect((await index.search('anything', 3)).map((hit) => hit.turn)).toEqual([2, 0, 1]);

    // The halves, so the assertion above is about agreement and not about the corpus having one order.
    const car = new SearchIndex({ embed, channels: ['vector'] });
    car.add(['car', 'train', 'car train']);
    await car.prime();
    const train = new SearchIndex({ embed, channels: ['vector'] });
    train.add(['car', 'train', 'car train']);
    await train.prime();
    expect((await car.search('car', 3)).map((hit) => hit.turn)).toEqual([0, 2]);
    expect((await train.search('train', 3)).map((hit) => hit.turn)).toEqual([1, 2]);
  });

  it('embeds the whole query set in one request, because the bill is per text and the cap is per text', async () => {
    // Four phrases are four texts in one batch. A loop of one-text requests would price the same work at four
    // calls, and `embedCalls` is the number a report prints beside the texts precisely so this cannot pass
    // unnoticed: the pair (2 calls, 6 texts) says "one batch for two turns, one for four queries".
    const index = new SearchIndex({
      embed,
      queryPlan: () => ['car cost', 'train fare', 'railway repairs', 'automobile price'],
    });
    index.add(['the car cost twelve thousand', 'the train fare was nine thousand']);
    await index.prime();
    await index.search('what did the car cost', 2);
    const census = index.census();
    expect(census.embedCalls).toBe(2);
    expect(census.embedTexts).toBe(6);
    expect(census.queries).toBe(4);
  });

  it('drops blanks and duplicates before spending a request, and says how many survived', async () => {
    // A duplicate query would vote twice for one ranking: the fusion would weight the phrasings the plan
    // repeated, and the census would report a query set the run never issued. Trimming is part of the same
    // statement -- a phrase with a trailing space embeds to the same text and would count twice.
    const index = new SearchIndex({
      embed,
      queryPlan: () => ['car cost', 'car cost ', '', '   ', 'automobile'],
    });
    index.add(['the car cost twelve thousand']);
    await index.prime();
    await index.search('what did the car cost', 1);
    const census = index.census();
    expect(census.queries).toBe(2);
    expect(census.embedTexts).toBe(3);
  });

  it('answers from the question when the plan names nothing, rather than from no query at all', async () => {
    // `[]` is a plan that spoke and said nothing -- an expansion that refused, a table with no entry. Ranking
    // on it would return no evidence for every such question, and the prompt would look assembled while the
    // retrieval had silently stopped. The fallback is the question, and the census says the run issued one
    // query so a reader cannot mistake it for a plan that acted.
    const turns = ['the car cost twelve thousand', 'the train fare was nine thousand'];
    const index = new SearchIndex({ embed, queryPlan: () => [] });
    index.add(turns);
    await index.prime();
    const plain = new SearchIndex({ embed });
    plain.add(turns);
    await plain.prime();
    const question = 'what did the car cost';
    expect(await index.search(question, 2)).toEqual(await plain.search(question, 2));
    expect(index.census().queries).toBe(1);

    const blank = new SearchIndex({ embed, queryPlan: () => ['  ', '\t'] });
    blank.add(turns);
    await blank.prime();
    expect(await blank.search(question, 2)).toEqual(await plain.search(question, 2));
  });

  it('treats a plan naming one query as the single-query run it is', async () => {
    // The registered path returns the lexical channel's own scores; a one-element fusion would re-base them
    // on rank -- the same order, different numbers, and a prompt that differs wherever two turns tie. An
    // expansion arm whose model returned nothing must cost what its control costs, or the arm has measured
    // two changes and reported one.
    const turns = [
      'the car cost twelve thousand',
      'the car cost nine thousand',
      'we talked about weather',
    ];
    const planned = new SearchIndex({ embed, queryPlan: (question) => [question] });
    planned.add(turns);
    await planned.prime();
    const plain = new SearchIndex({ embed });
    plain.add(turns);
    await plain.prime();
    const question = 'what did the car cost';
    expect(await planned.search(question, 3)).toEqual(await plain.search(question, 3));
    expect(planned.census().queries).toBe(1);
  });

  it('refuses a partial reply to the query batch, and treats an empty one as no vector channel', async () => {
    // Two answers to one request, and the two absences mean different things. An **empty** reply is a client
    // that produced nothing: the lexical channel is still a ranking, and the census counts the degradation the
    // way it counts one on the single-query path. A **partial** reply is worse than either -- the queries that
    // answered would carry the fusion alone, so the order would describe a query set the run never issued, and
    // nothing downstream could tell that from a plan with fewer phrases.
    const corpus = ['the car cost twelve thousand', 'the train fare was nine thousand'];
    const partial = new SearchIndex({
      embed: (texts) => (texts.includes('train fare') ? embed(texts.slice(0, 1)) : embed(texts)),
      queryPlan: () => ['car cost', 'train fare', 'railway repairs'],
    });
    partial.add(corpus);
    await partial.prime();
    await expect(partial.search('what did the car cost', 2)).rejects.toThrow(
      /3 queries.*1 vector/s,
    );

    const empty = new SearchIndex({
      embed: (texts) => (texts.includes('train fare') ? Promise.resolve([]) : embed(texts)),
      queryPlan: () => ['car cost', 'train fare'],
    });
    empty.add(corpus);
    await empty.prime();
    const hits = await empty.search('what did the car cost', 2);
    // The lexical ranking, unchanged: an empty reply is a channel that did not run this retrieval, not a
    // failure, so `embedDegraded` stays 0 and the census still reports the vector table the corpus built.
    // Both turns share a term with one of the two phrases, so the plan widened the lexical channel even though
    // the vector one produced nothing -- which is exactly the claim: the retrieval degraded, the queries did not.
    expect(hits.map((hit) => hit.turn)).toEqual([0, 1]);
    expect(empty.census()).toMatchObject({
      embedDegraded: 0,
      vectors: 2,
      embedTexts: 4,
      queries: 2,
    });
  });

  it('lets a plan’s failure escape instead of answering from the bare question', async () => {
    // A plan that throws is configuration, not weather: an endpoint answering 401 or a table that is not
    // there. Catching it would rank the question alone and publish the control's accuracy under the
    // treatment's name -- the one reading this repository cannot recover from, because the artifact has no
    // field that would disagree.
    const index = new SearchIndex({
      embed,
      queryPlan: () => Promise.reject(new Error('expansion endpoint answered 401')),
    });
    index.add(['the car cost twelve thousand']);
    await index.prime();
    await expect(index.search('what did the car cost', 1)).rejects.toThrow(/401/);
  });

  it('widens the lexical channel alone when no embedder is configured', async () => {
    // The manual says a plan works without an embedding provider, and this is the sentence behind it: the
    // phrases are ranked by postings, fused by the same RRF, and nothing is embedded because there is nothing
    // to embed with. A household with no quota gets the recall the phrases buy and pays nothing for it.
    const turns = ['the automobile cost twelve thousand', 'railway repairs were expensive'];
    const index = new SearchIndex({
      queryPlan: () => ['what did the car cost', 'railway repairs'],
    });
    index.add(turns);
    await index.prime();
    const hits = await index.search('what did the car cost', 2);
    expect(hits.map((hit) => hit.turn).sort()).toEqual([0, 1]);
    expect(index.census()).toMatchObject({ queries: 2, embedCalls: 0, embedTexts: 0 });
    expect(index.census().channels).toEqual(['lexical']);

    // The same ranking when the channel is withheld by name rather than by omission, so the two ways of saying
    // "no vectors here" cannot be two behaviours.
    const withheld = new SearchIndex({
      channels: ['lexical'],
      queryPlan: () => ['what did the car cost', 'railway repairs'],
    });
    withheld.add(turns);
    await withheld.prime();
    expect(await withheld.search('what did the car cost', 2)).toEqual(hits);
  });

  it('answers nothing for a plan over an empty corpus, without calling the embedder', async () => {
    // `answerSessions` calls `add` with whatever the admission gate kept, and a gate that kept nothing still
    // reaches the retrieval -- now with a plan in hand. A batch of zero corpus vectors is not a reason to embed
    // the phrases, and a fused list of nothing is not an error: it is the abstention question's ordinary case.
    let calls = 0;
    const index = new SearchIndex({
      embed: (texts) => {
        calls += 1;
        return embed(texts);
      },
      queryPlan: () => ['car cost', 'train fare'],
    });
    await index.prime();
    expect(await index.search('what did the car cost', 3)).toEqual([]);
    expect(calls).toBe(0);
    expect(index.census().queries).toBe(2);
  });

  it('reports the most recent search’s query count, not a run total', async () => {
    // The index lives for one question, so the count is the question's query set. Summing it would describe
    // a corpus, and the number a reader needs is "did the plan act on this question".
    let named: string[] = ['car', 'train'];
    const index = new SearchIndex({ embed, channels: ['vector'], queryPlan: () => named });
    index.add(['car', 'train']);
    await index.prime();
    await index.search('car', 1);
    named = ['car', 'train', 'car train'];
    await index.search('car', 1);
    expect(index.census().queries).toBe(3);
  });
});

describe('SearchIndex channel selection', () => {
  it('never embeds a corpus or a query when the vector channel is withheld', async () => {
    // `channels: ['lexical']` is a cost decision as well as a ranking one: a deployment that has decided
    // against vectors should not pay for a corpus it will not score, and the counter is the proof.
    let calls = 0;
    const counted = (texts: readonly string[]) => {
      calls += 1;
      return embed(texts);
    };
    const index = new SearchIndex({ embed: counted, channels: ['lexical'] });
    index.add(['the car cost twelve thousand', 'the train fare was nine thousand']);
    await index.prime();
    const hits = await index.search('what did the car cost', 2);
    const plain = new SearchIndex();
    plain.add(['the car cost twelve thousand', 'the train fare was nine thousand']);
    expect(hits).toEqual(await plain.search('what did the car cost', 2));
    expect(calls).toBe(0);
    expect(index.census()).toMatchObject({ embedCalls: 0, embedTexts: 0, vectors: 0 });
    expect(index.census().channels).toEqual(['lexical']);
  });

  it('ranks by vectors alone, and builds no postings to do it', async () => {
    // The other half of the same option: dense-only is the configuration `cortex-eval` dispatches as
    // `retrieval` beside `retrieval-hybrid`, so a deployment that wants it must be able to ask. With the
    // lexical channel withheld, a question sharing no term with the evidence still reaches it -- and a
    // lexically unrelated turn is still excluded, because zero cosine is not evidence.
    const index = new SearchIndex({ embed, channels: ['vector'] });
    index.add(['the automobile was expensive', 'railway repairs were expensive']);
    await index.prime();
    const hits = await index.search('what did the car cost', 2);
    expect(hits.map((hit) => hit.turn)).toEqual([0]);
    const lexical = new SearchIndex({ channels: ['lexical'] });
    lexical.add(['the automobile was expensive', 'railway repairs were expensive']);
    // The control: the same corpus and question through the lexical channel alone shares no term, so the
    // dense hit above is the vector channel's and not a lexical coincidence.
    expect(await lexical.search('what did the car cost', 2)).toEqual([]);
    expect(index.census()).toMatchObject({ terms: 0, vectors: 2 });
    expect(index.census().channels).toEqual(['vector']);
  });

  it('reads the same channel set in any order', async () => {
    // The list is a set. Two spellings of one configuration that ranked differently would be a second free
    // parameter, and the one a report printed would depend on how the caller typed it.
    const turns = ['the car cost twelve thousand', 'the train fare was nine thousand'];
    const forward = new SearchIndex({ embed, channels: ['lexical', 'vector'] });
    forward.add(turns);
    await forward.prime();
    const reversed = new SearchIndex({ embed, channels: ['vector', 'lexical'] });
    reversed.add(turns);
    await reversed.prime();
    const question = 'what did the car cost';
    expect(await reversed.search(question, 2)).toEqual(await forward.search(question, 2));
    expect(reversed.census().channels).toEqual(['lexical', 'vector']);
  });

  it('refuses a channel set that ranks on nothing', async () => {
    // An index with no channel answers every question with no evidence while its census reads healthy:
    // turns counted, no failures, no degradation. That is the one failure nothing downstream can detect.
    expect(() => new SearchIndex({ channels: [] })).toThrow(/at least one channel/);
  });

  it('refuses a vector-only index with no embedder', async () => {
    // Nothing to rank with, so every search would return no evidence -- and the refusal is on the explicit
    // claim only. `['lexical', 'vector']` without an embedder stays legal: that is the ordinary lexical
    // index, and the census says the vector channel did not run.
    expect(() => new SearchIndex({ channels: ['vector'] })).toThrow(/no embedder|embed/);
    expect(() => new SearchIndex({ channels: ['lexical', 'vector'] })).not.toThrow();
  });

  it('refuses a channel name it does not administer', async () => {
    // Names arrive from configuration. A name that ranked nothing would read as a treatment in whatever
    // block recorded it, which is the same defect class as a dispatch naming a signal the product ignores.
    expect(() => new SearchIndex({ channels: ['graph' as 'lexical'] })).toThrow(/may only name/);
  });

  it('reports the pool the last search actually produced, and null before one', async () => {
    // `k` is the width a search MAY fill; the pool is what it DID fill. The artifact could not tell the two
    // apart, and run `46416614554` is why that matters: `46a3abf7` delivered 204 turns with a
    // `windowComposition` of `{ offered: 0, unscoredChars: 56,883 }`, which reads identically for an index
    // that scored nothing and for one that scored turns nobody delivered. Root-causing a 48,000-character
    // window spent on arrival order needs `pool` and `k` side by side.
    const index = new SearchIndex({ embed });
    index.add(['the car cost twelve thousand', 'the train fare was nine thousand']);
    await index.prime();
    // Null rather than zero before a search: zero is a retrieval that ran and found nothing, which is the
    // reading this field exists to make distinguishable from "no retrieval happened yet".
    expect(index.census().pool).toBeNull();

    const hits = await index.search('what did the car cost', 10);
    expect(hits.length).toBe(2);
    expect(index.census()).toMatchObject({ pool: 2, k: 10 });

    // A question that shares no content term fills no pool, and the census must say `0` rather than keep the
    // previous search's number: a per-search field that survived its search would describe a corpus.
    const nothing = await index.search('zzzz qqqq', 10);
    expect(nothing).toEqual([]);
    expect(index.census().pool).toBe(0);

    // Narrower than the corpus: the pool is what the width admitted, not how many turns exist. A census that
    // reported `turns` here would make every budget look like it had been offered the whole corpus.
    await index.search('what did the car cost', 1);
    expect(index.census().pool).toBe(1);
  });
});

describe('SearchIndex channel weights', () => {
  const turns = ['car', 'automobile fare'];

  it('defaults to equal votes and reports the pair on the census', async () => {
    const index = new SearchIndex({ embed });
    index.add(turns);
    await index.prime();
    expect(index.census().channelWeights).toEqual({ lexical: 1, vector: 1 });
    // Equal votes tie on `[turn0]` vs `[turn1]`; first appearance (the lexical list) breaks it.
    const hits = await index.search('car price', 1);
    expect(hits.map((hit) => hit.turn)).toEqual([0]);
  });

  it('lets a denser vote move a decision the equal vote gave to the lexical channel', async () => {
    const index = new SearchIndex({ embed, channelWeights: { vector: 2 } });
    index.add(turns);
    await index.prime();
    expect(index.census().channelWeights).toEqual({ lexical: 1, vector: 2 });
    // The lexical channel ranks `car` first (the only turn sharing a query term); the vector channel ranks
    // `automobile fare` first (full concept overlap). At weight two its single vote outweighs the lexical one.
    const hits = await index.search('car price', 1);
    expect(hits.map((hit) => hit.turn)).toEqual([1]);
  });

  it('keeps relative scaling order-invariant and reads a partial pair', async () => {
    const doubled = new SearchIndex({ embed, channelWeights: { lexical: 2, vector: 4 } });
    const pair = new SearchIndex({ embed, channelWeights: { lexical: 1, vector: 2 } });
    for (const index of [doubled, pair]) {
      index.add(turns);
      await index.prime();
    }
    expect((await doubled.search('car price', 1)).map((hit) => hit.turn)).toEqual(
      (await pair.search('car price', 1)).map((hit) => hit.turn),
    );
    const partial = new SearchIndex({ channelWeights: { vector: 3 } });
    expect(partial.census().channelWeights).toEqual({ lexical: 1, vector: 3 });
    const lexicalOnly = new SearchIndex({ channels: ['lexical'], channelWeights: { lexical: 2 } });
    expect(lexicalOnly.census().channelWeights).toEqual({ lexical: 2, vector: 1 });
  });

  it('applies the same weights on the multi-query fusion path', async () => {
    // Two queries make the index fuse per-channel lists first and then fuse the channels; the channel pair
    // has to be the same on that path or an expansion plan would silently change the vote.
    const plan = ['car price', 'automobile fare'];
    const equal = new SearchIndex({ embed, queryPlan: () => plan, k: 1 });
    const dense = new SearchIndex({
      embed,
      queryPlan: () => plan,
      channelWeights: { vector: 2 },
    });
    for (const index of [equal, dense]) {
      index.add(turns);
      await index.prime();
    }
    const equalHits = await equal.search('car price', 1);
    const denseHits = await dense.search('car price', 1);
    expect(equalHits).not.toEqual(denseHits);
    expect(denseHits.map((hit) => hit.turn)).toEqual([1]);
  });

  it('refuses a weight that is not a positive finite number', () => {
    for (const lexical of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new SearchIndex({ channelWeights: { lexical } })).toThrow(
        /channelWeights\.lexical/,
      );
    }
    for (const vector of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new SearchIndex({ channelWeights: { vector } })).toThrow(
        /channelWeights\.vector/,
      );
    }
  });
});
