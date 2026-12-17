/**
 * The dense arm on `BEIR`: same corpus, same judgements, same `nDCG@10` arithmetic as the lexical
 * floor, scored with an injected `EmbeddingModel`.
 *
 * The fake model maps exact strings to vectors so every expected ordering is written down by hand
 * rather than produced by the model under test. Every fixture uses unique texts because the
 * shared embedding cache is keyed by text alone: a text a previous test embedded would be served
 * from cache and the provider-facing assertions would observe a request that never happened.
 */
import { describe, expect, it } from 'vitest';

import type { EmbeddingModel, EmbeddingIdentity } from '@agentix-e/cortex-core';

import { DENSE_MAX_CHARS, EMBEDDING3_PRICING, scoreBeirDense } from '../beir-dense.js';
import type { BeirSources } from '../beir.js';

type FakeOptions = {
  readonly table: Readonly<Record<string, readonly number[]>>;
  readonly dimension?: number;
  readonly wrongDimension?: number;
  readonly dropOne?: boolean;
  readonly id?: EmbeddingIdentity;
};

function fakeModel(options: FakeOptions): EmbeddingModel & { readonly seen: string[] } {
  const dimension =
    options.wrongDimension ??
    options.dimension ??
    Math.max(...Object.values(options.table).map((v) => v.length));
  const seen: string[] = [];
  return {
    seen,
    dimension: () => dimension,
    ...(options.id === undefined ? {} : { identity: () => options.id! }),
    async embed(texts: string[]): Promise<Float64Array[]> {
      for (const text of texts) seen.push(text);
      const vectors = texts.map((text) => {
        const vector = options.table[text] ?? new Array(dimension).fill(0);
        const out = new Float64Array(dimension);
        for (let index = 0; index < Math.min(vector.length, dimension); index += 1) {
          out[index] = vector[index]!;
        }
        return out;
      });
      return options.dropOne ? vectors.slice(0, -1) : vectors;
    },
  };
}

function sources(
  tag: string,
  lines: {
    corpus: readonly { id: string; title?: string; text: string }[];
    queries: readonly { id: string; text: string }[];
    qrels: readonly [string, string, number][];
  },
): BeirSources {
  return {
    name: `fixture-${tag}`,
    corpus: lines.corpus
      .map((row) =>
        JSON.stringify({ _id: `${row.id}-${tag}`, title: row.title ?? '', text: row.text }),
      )
      .join('\n'),
    queries: lines.queries
      .map((row) => JSON.stringify({ _id: `${row.id}-${tag}`, text: row.text }))
      .join('\n'),
    qrels: [
      'query-id\tcorpus-id\tscore',
      ...lines.qrels.map(([query, doc, score]) => `${query}-${tag}\t${doc}-${tag}\t${score}`),
    ].join('\n'),
  };
}

describe('dense ranking', () => {
  it('scores a perfect ranking at 1.0 and reports its counts', async () => {
    const tag = 'perfect';
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: `alpha-${tag}` },
        { id: 'd2', text: `beta-${tag}` },
      ],
      queries: [{ id: 'q1', text: `q-alpha-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({
      table: {
        [`alpha-${tag}`]: [1, 0],
        [`beta-${tag}`]: [0, 1],
        [`q-alpha-${tag}`]: [1, 0],
      },
      id: { provider: 'fake', model: 'fake-dense', endpoint: null, dimensions: 2 },
    });
    const result = await scoreBeirDense(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.dataset).toBe(`fixture-${tag}`);
    expect(result.value.model).toBe('fake-dense');
    expect(result.value.dimensions).toBe(2);
    expect(result.value.ndcg10).toBeCloseTo(1, 12);
    expect(result.value.scored).toBe(1);
    expect(result.value.empty).toBe(0);
    expect(result.value.missed).toBe(0);
    expect(result.value.perQuery[0]).toEqual({
      query: `q1-${tag}`,
      ndcg10: expect.closeTo(1, 12),
      hits: 1,
      gold: 1,
      retrieved: 2,
    });
  });

  it('normalises the ideal over every judgement, not only the retrieved ones', async () => {
    const tag = 'ideal';
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: `weak-${tag}` },
        { id: 'd2', text: `strong-${tag}` },
      ],
      queries: [{ id: 'q1', text: `q-${tag}` }],
      qrels: [
        ['q1', 'd1', 1],
        ['q1', 'd2', 3],
      ],
    });
    // The query matches the weak document only; the strong one is orthogonal and never retrieved at
    // depth 1. The ideal is 3 (the sorted judgement list), so the score is 1 / 3.
    const model = fakeModel({
      table: {
        [`weak-${tag}`]: [1, 0],
        [`strong-${tag}`]: [0, 1],
        [`q-${tag}`]: [1, 0],
      },
      dimension: 2,
    });
    const result = await scoreBeirDense(data, model, { depth: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.ndcg10).toBeCloseTo(1 / 3, 12);
    expect(result.value.perQuery[0]?.retrieved).toBe(1);
    expect(result.value.perQuery[0]?.hits).toBe(1);
    expect(result.value.perQuery[0]?.gold).toBe(2);
  });

  it('excludes the query document that its own identifier names', async () => {
    const tag = 'removequery';
    const data = sources(tag, {
      corpus: [
        { id: 'q1', text: `self-${tag}` },
        { id: 'd2', text: `other-${tag}` },
      ],
      queries: [{ id: 'q1', text: `self-${tag}` }],
      qrels: [['q1', 'd2', 1]],
    });
    // The query is the first document verbatim; without the exclusion it ranks itself first and at
    // depth 1 the relevant document is never seen.
    const model = fakeModel({
      table: { [`self-${tag}`]: [1, 0], [`other-${tag}`]: [0.5, 0.5] },
      dimension: 2,
    });
    const result = await scoreBeirDense(data, model, { depth: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.ndcg10).toBeCloseTo(1, 12);
    expect(result.value.perQuery[0]?.retrieved).toBe(1);
    expect(result.value.perQuery[0]?.hits).toBe(1);
  });

  it('skips queries with no positive judgement and leaves unjudged queries alone', async () => {
    const tag = 'skip';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `alpha-${tag}` }],
      queries: [
        { id: 'q1', text: `q-alpha-${tag}` },
        { id: 'q2', text: `q-other-${tag}` },
      ],
      qrels: [
        ['q1', 'd1', 1],
        ['q2', 'd1', 0],
      ],
    });
    const model = fakeModel({
      table: {
        [`alpha-${tag}`]: [1, 0],
        [`q-alpha-${tag}`]: [1, 0],
        [`q-other-${tag}`]: [1, 0],
      },
      dimension: 2,
    });
    const result = await scoreBeirDense(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.scored).toBe(1);
    expect(result.value.perQuery.map((row) => row.query)).toEqual([`q1-${tag}`]);
    expect(result.value.ndcg10).toBeCloseTo(1, 12);
  });

  it('scores nothing when no query has a positive judgement, and skips unjudged queries', async () => {
    const tag = 'none';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `doc-${tag}` }],
      queries: [
        { id: 'q1', text: `q-${tag}` },
        { id: 'q2', text: `q2-${tag}` },
      ],
      qrels: [['q1', 'd1', 0]],
    });
    const model = fakeModel({
      table: { [`doc-${tag}`]: [1, 0], [`q-${tag}`]: [1, 0], [`q2-${tag}`]: [1, 0] },
      dimension: 2,
    });
    const result = await scoreBeirDense(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.scored).toBe(0);
    expect(result.value.ndcg10).toBe(0);
    expect(result.value.perQuery).toEqual([]);
  });

  it('reports a query that retrieves nothing as empty and missed', async () => {
    const tag = 'empty';
    const shared = {
      corpus: [{ id: 'd1', text: `doc-${tag}` }],
      queries: [{ id: 'q1', text: `q-${tag}` }],
      qrels: [['q1', 'd1', 1]] as [string, string, number][],
    };
    // Removing the only document through its identifier leaves an empty ranking for the query.
    const selfData = sources(tag, {
      corpus: [{ id: 'q1', text: `doc-${tag}` }],
      queries: shared.queries,
      qrels: shared.qrels,
    });
    const model = fakeModel({
      table: { [`doc-${tag}`]: [1, 0], [`q-${tag}`]: [1, 0] },
      dimension: 2,
    });
    const result = await scoreBeirDense(selfData, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.empty).toBe(1);
    expect(result.value.missed).toBe(1);
    expect(result.value.ndcg10).toBe(0);
  });

  it('is deterministic across repeated calls and records the cosine tie by document order', async () => {
    const tag = 'determinism';
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: `tie-a-${tag}` },
        { id: 'd2', text: `tie-b-${tag}` },
      ],
      queries: [{ id: 'q1', text: `q-tie-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({
      table: {
        [`tie-a-${tag}`]: [1, 0],
        [`tie-b-${tag}`]: [1, 0],
        [`q-tie-${tag}`]: [1, 0],
      },
      dimension: 2,
    });
    const first = await scoreBeirDense(data, model, { depth: 1, batchIntervalMs: 0 });
    const second = await scoreBeirDense(data, model, { depth: 1 });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.perQuery).toEqual(first.value.perQuery);
    // Equal cosines keep document order, so d1 is the hit at depth 1.
    expect(first.value.ndcg10).toBeCloseTo(1, 12);
  });
});

describe('text handling', () => {
  it('joins title and body, substitutes a blank document and handles a zero vector', async () => {
    const tag = 'blank';
    const data = sources(tag, {
      corpus: [
        { id: 'd1', title: `Title-${tag}`, text: `body-${tag}` },
        { id: 'd2', title: '', text: '' },
      ],
      queries: [{ id: 'q1', text: `q-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({
      table: {
        [`Title-${tag} body-${tag}`]: [1, 0],
        [`q-${tag}`]: [1, 0],
      },
      dimension: 2,
    });
    const result = await scoreBeirDense(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(model.seen).toContain('\u2014');
    expect(result.value.ndcg10).toBeCloseTo(1, 12);
    const blankRow = result.value.perQuery[0];
    expect(Number.isNaN(blankRow?.ndcg10)).toBe(false);
  });

  it('truncates long documents and counts them', async () => {
    const tag = 'truncate';
    const long = `${'x'.repeat(30)}-${tag}`;
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: long },
        { id: 'd2', text: `s-${tag}` },
      ],
      queries: [{ id: 'q1', text: `q-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const truncated = long.slice(0, 12);
    const model = fakeModel({
      table: {
        [truncated]: [1, 0],
        [`s-${tag}`]: [0, 1],
        [`q-${tag}`]: [1, 0],
      },
      dimension: 2,
    });
    const result = await scoreBeirDense(data, model, { maxChars: 12 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.truncatedDocuments).toBe(1);
    expect(model.seen).toContain(truncated);
    expect(model.seen).not.toContain(long);
    expect(result.value.ndcg10).toBeCloseTo(1, 12);
  });

  it('keeps the default truncation ceiling under the provider input cap', () => {
    // 3,072 tokens at ceil(chars / 4) is 12,288 characters; the default sits below it.
    expect(Math.ceil(DENSE_MAX_CHARS / 4)).toBeLessThanOrEqual(3072);
  });
});

describe('cost and provenance', () => {
  it('prices the estimate over the sent texts at the published embedding-3 rate', async () => {
    const tag = 'cost';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `doc-${tag}` }],
      queries: [{ id: 'q1', text: `q-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({
      table: { [`doc-${tag}`]: [1, 0], [`q-${tag}`]: [1, 0] },
      dimension: 2,
    });
    const result = await scoreBeirDense(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const expectedTokens = Math.ceil(`doc-${tag}`.length / 4) + Math.ceil(`q-${tag}`.length / 4);
    expect(result.value.embedding.tokensEstimate).toBe(expectedTokens);
    expect(result.value.embedding.estimatedCostCny).toBeCloseTo(
      (expectedTokens / 1_000_000) * EMBEDDING3_PRICING.cnyPerMillionTokens,
      15,
    );
    expect(result.value.embedding.cnyPerMillionTokens).toBe(0.5);
    expect(result.value.embedding.texts).toBe(2);
    expect(result.value.embedding.requests).toBe(1);
    expect(EMBEDDING3_PRICING.source).toContain('bigmodel.cn');
  });

  it('reports no model when the embedding carries no identity', async () => {
    const tag = 'noidentity';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `doc-${tag}` }],
      queries: [{ id: 'q1', text: `q-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({
      table: { [`doc-${tag}`]: [1, 0], [`q-${tag}`]: [1, 0] },
      dimension: 2,
    });
    const result = await scoreBeirDense(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.model).toBeNull();
  });
});

describe('refusals', () => {
  const tag = 'refusals';
  const data = sources(tag, {
    corpus: [{ id: 'd1', text: `doc-${tag}` }],
    queries: [{ id: 'q1', text: `q-${tag}` }],
    qrels: [['q1', 'd1', 1]],
  });

  it('refuses a non-positive or fractional depth and maxChars', async () => {
    const model = fakeModel({
      table: { [`doc-${tag}`]: [1, 0], [`q-${tag}`]: [1, 0] },
      dimension: 2,
    });
    for (const depth of [0, -1, 1.5, Number.NaN]) {
      const result = await scoreBeirDense(data, model, { depth });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const maxChars of [0, -5, 2.5]) {
      const result = await scoreBeirDense(data, model, { maxChars });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
  });

  it('propagates a malformed corpus as the lexical arm does', async () => {
    const model = fakeModel({ table: {}, dimension: 2 });
    const result = await scoreBeirDense(
      { name: 'broken', corpus: 'not json', queries: '', qrels: '' },
      model,
    );
    expect(result).toEqual({
      ok: false,
      reason: 'malformed-line',
      detail: expect.stringContaining('corpus.jsonl'),
    });
  });

  it('refuses over-budget work before any provider call, and never calls the model', async () => {
    const unique = 'budget';
    const local = sources(unique, {
      corpus: [{ id: 'd1', text: `doc-${unique}` }],
      queries: [{ id: 'q1', text: `q-${unique}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({ table: {}, dimension: 2 });
    const refused = await scoreBeirDense(local, model, { budgetCny: 0 });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toBe('budget-exceeded');
      expect(refused.detail).toContain('estimated');
    }
    expect(model.seen).toEqual([]);
    const generous = await scoreBeirDense(local, model, { budgetCny: 1 });
    expect(generous.ok).toBe(true);
  });

  it('refuses a negative or non-finite budget as invalid options', async () => {
    const model = fakeModel({ table: {}, dimension: 2 });
    for (const budgetCny of [-0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await scoreBeirDense(data, model, { budgetCny });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
  });

  it('refuses a vector width that contradicts the declared dimension', async () => {
    const unique = 'wrongwidth';
    const local = sources(unique, {
      corpus: [{ id: 'd1', text: `doc-${unique}` }],
      queries: [{ id: 'q1', text: `q-${unique}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({ table: {}, dimension: 2, wrongDimension: 3 });
    // The fake returns 3-wide vectors (its declared dimension is 3), so declare 2 by a second model.
    const declaredTwo: EmbeddingModel = {
      dimension: () => 2,
      embed: model.embed,
    };
    const result = await scoreBeirDense(local, declaredTwo);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('embedding-refused');
      expect(result.detail).toContain('3-dimension');
    }
  });

  it('refuses a short provider answer, which the batch layer pads as an empty vector', async () => {
    const unique = 'wrongcount';
    const local = sources(unique, {
      corpus: [{ id: 'd1', text: `doc-${unique}` }],
      queries: [{ id: 'q1', text: `q-${unique}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({ table: {}, dimension: 2, dropOne: true });
    const result = await scoreBeirDense(local, model);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('embedding-refused');
      expect(result.detail).toContain('0-dimension');
    }
  });

  it('prices a self-hosted backend at the injected zero rate instead of the remote rate', async () => {
    const unique = 'freepricing';
    const local = sources(unique, {
      corpus: [{ id: 'd1', text: `doc-${unique}` }],
      queries: [{ id: 'q1', text: `q-${unique}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({ table: {}, dimension: 2 });
    const pricing = {
      model: 'BAAI/bge-small-en-v1.5',
      cnyPerMillionTokens: 0,
      source: 'self-hosted',
    };
    // A zero ceiling passes only because the injected rate prices the tokens at zero.
    const result = await scoreBeirDense(local, model, { budgetCny: 0, pricing });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.embedding.estimatedCostCny).toBe(0);
      expect(result.value.embedding.cnyPerMillionTokens).toBe(0);
      expect(result.value.embedding.tokensEstimate).toBeGreaterThan(0);
    }
  });

  it('refuses a negative or non-finite pricing rate as invalid options before any call', async () => {
    const model = fakeModel({ table: {}, dimension: 2 });
    for (const cnyPerMillionTokens of [-0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await scoreBeirDense(data, model, {
        pricing: { model: 'm', cnyPerMillionTokens, source: 'test' },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    expect(model.seen).toEqual([]);
  });
});
