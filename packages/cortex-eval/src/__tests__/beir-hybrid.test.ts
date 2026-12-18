/**
 * The hybrid arm on `BEIR`: the product's lexical channel and dense channel fused by the product's
 * own reciprocal rank fusion over the same corpus, queries and judgements.
 *
 * Every fixture uses unique texts because the shared embedding cache is keyed by text alone: a text
 * a previous test embedded would be served from cache and the provider-facing assertions would
 * observe a request that never happened.
 */
import { describe, expect, it } from 'vitest';

import type { EmbeddingModel, EmbeddingIdentity } from '@agentix-e/cortex-core';

import { buildBeirDataset, calibrateBeirDataset, type BeirSources } from '../beir.js';
import { scoreBeirDense } from '../beir-dense.js';
import { BEIR_FUSION_DESIGNS } from '../beir-fusion.js';
import {
  HYBRID_CANDIDATES,
  mergeBeirHybridQueryShards,
  scoreBeirHybrid,
  scoreBeirHybridFromShards,
  scoreBeirHybridShard,
  type BeirHybridOptions,
  type BeirHybridQueryShard,
  type BeirHybridShard,
} from '../beir-hybrid.js';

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

/**
 * A complement fixture: the lexical channel answers `d1` first and `d3` second while the dense
 * channel answers `d2` first, `d3` second and `d1` last. With `d1` and `d2` relevant, each single
 * channel places one of them outside the top two and the fusion places both in the top three.
 */
function complement(tag: string): BeirSources {
  return sources(tag, {
    corpus: [
      { id: 'd1', text: `alpha${tag} iota${tag}` },
      { id: 'd2', text: `beta${tag}` },
      // Long enough that `d1`'s shorter document outranks it on BM25 for the shared term.
      {
        id: 'd3',
        text: `alpha${tag} gamma${tag} delta${tag} epsilon${tag} zeta${tag} eta${tag} theta${tag}`,
      },
    ],
    queries: [{ id: 'q1', text: `alpha${tag}` }],
    qrels: [
      ['q1', 'd1', 3],
      ['q1', 'd2', 1],
    ],
  });
}

function complementModel(tag: string): EmbeddingModel {
  return fakeModel({
    table: {
      [`alpha${tag} iota${tag}`]: [0, 1],
      [`beta${tag}`]: [1, 0],
      [`alpha${tag} gamma${tag} delta${tag} epsilon${tag} zeta${tag} eta${tag} theta${tag}`]: [
        0.5, 0.5,
      ],
      [`alpha${tag}`]: [1, 0],
    },
    id: { provider: 'fake', model: 'fake-hybrid', endpoint: null, dimensions: 2 },
  });
}

describe('hybrid ranking', () => {
  it('fuses the two channels above both single channels on a complementary fixture', async () => {
    const tag = 'complement';
    const model = complementModel(tag);
    const result = await scoreBeirHybrid(complement(tag), model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.dataset).toBe(`fixture-${tag}`);
    expect(result.value.model).toBe('fake-hybrid');
    expect(result.value.dimensions).toBe(2);
    expect(result.value.analyzer).toBe('english');
    // Lexical: d1 (shorter) then d3, with d2 absent. Dense: d2, d3, d1. RRF places d1 first
    // (1/61 + 1/63), d3 second (2/62), d2 third (1/61). Ideal is 3 + 1/log2(3).
    const ideal = 3 + 1 / Math.log2(3);
    expect(result.value.arms.lexical).toBeCloseTo(3 / ideal, 12);
    expect(result.value.arms.dense).toBeCloseTo((1 + 3 / Math.log2(4)) / ideal, 12);
    expect(result.value.arms.hybrid).toBeCloseTo((3 + 1 / Math.log2(4)) / ideal, 12);
    expect(result.value.ndcg10).toBeGreaterThan(result.value.arms.lexical);
    expect(result.value.ndcg10).toBeGreaterThan(result.value.arms.dense);
    expect(result.value.arms.hybrid).toBe(result.value.ndcg10);
    expect(result.value.scored).toBe(1);
    expect(result.value.missed).toBe(0);
    expect(result.value.perQuery[0]).toEqual({
      query: `q1-${tag}`,
      ndcg10: expect.closeTo(result.value.ndcg10, 12),
      lexical: expect.closeTo(3 / ideal, 12),
      dense: expect.closeTo((1 + 3 / Math.log2(4)) / ideal, 12),
      hits: 2,
      gold: 2,
      retrieved: 3,
    });
    expect(result.value.embedding.texts).toBe(4);
  });

  it('agrees exactly with the lexical and dense arms on the same fixture', async () => {
    const tag = 'agreement';
    const data = complement(tag);
    const model = complementModel(tag);
    const hybrid = await scoreBeirHybrid(data, model);
    const dense = await scoreBeirDense(data, model);
    const built = buildBeirDataset(data, 'english');
    expect(hybrid.ok).toBe(true);
    expect(dense.ok).toBe(true);
    expect(built.ok).toBe(true);
    if (!hybrid.ok || !dense.ok || !built.ok) return;
    const calibrated = calibrateBeirDataset(built.value);
    expect(calibrated.ok).toBe(true);
    if (!calibrated.ok) return;
    expect(hybrid.value.arms.lexical).toBeCloseTo(calibrated.value.production, 12);
    expect(hybrid.value.arms.dense).toBeCloseTo(dense.value.ndcg10, 12);
  });

  it('excludes the query own document from both channels', async () => {
    const tag = 'selfdoc';
    const data = sources(tag, {
      corpus: [
        { id: 'q1', text: `alpha-${tag}` },
        { id: 'd1', text: `alpha-${tag} beta-${tag}` },
        { id: 'd2', text: `gamma-${tag}` },
      ],
      queries: [{ id: 'q1', text: `alpha-${tag}` }],
      qrels: [
        ['q1', 'q1', 1],
        ['q1', 'd1', 1],
      ],
    });
    const model = fakeModel({
      table: {
        [`alpha-${tag}`]: [1, 0],
        [`alpha-${tag} beta-${tag}`]: [0.6, 0.8],
        [`gamma-${tag}`]: [0, 1],
        [`q1-${tag}`]: [1, 0],
      },
      dimension: 2,
    });
    const result = await scoreBeirHybrid(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The query's own document is the best possible answer on both channels; it is removed from both
    // rankings, so the fused top one is the other relevant document instead of the query itself.
    expect(result.value.perQuery[0]!.hits).toBe(1);
  });

  it('keeps lexical rank order when a document is absent from the dense candidates', async () => {
    const tag = 'absent';
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: `alpha-${tag}` },
        { id: 'd2', text: `beta-${tag}` },
      ],
      queries: [{ id: 'q1', text: `alpha-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({
      table: {
        [`alpha-${tag}`]: [0, 1],
        [`beta-${tag}`]: [1, 0],
        [`q1-${tag}`]: [1, 0],
      },
      dimension: 2,
    });
    // `candidates: 1` puts the only lexical hit (`d1`) against the only dense hit (`d2`); the fused
    // list holds both, each scored from the one channel it appeared in.
    const result = await scoreBeirHybrid(data, model, {
      candidates: 1,
      depth: 1,
      analyzer: 'none',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidates).toBe(1);
    expect(result.value.perQuery[0]!.hits).toBe(1);
    expect(result.value.perQuery[0]!.retrieved).toBe(1);
    expect(result.value.ndcg10).toBe(1);
  });

  it('truncates each channel at the candidate depth before fusion', async () => {
    const tag = 'candidates';
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: `alpha${tag} gamma${tag}` },
        { id: 'd2', text: `alpha${tag} alpha${tag}` },
        { id: 'd3', text: `beta${tag}` },
      ],
      queries: [{ id: 'q1', text: `alpha${tag} omega${tag}` }],
      qrels: [
        ['q1', 'd1', 1],
        ['q1', 'd3', 1],
      ],
    });
    const model = fakeModel({
      table: {
        [`alpha${tag} gamma${tag}`]: [0, 1],
        [`alpha${tag} alpha${tag}`]: [0, 1],
        [`beta${tag}`]: [1, 0],
        [`alpha${tag} omega${tag}`]: [1, 0],
      },
      dimension: 2,
    });
    const result = await scoreBeirHybrid(data, model, { candidates: 2, depth: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Each channel contributes two candidates and the fused list holds exactly those, deduplicated.
    expect(result.value.perQuery[0]!.retrieved).toBe(2);
    expect(result.value.candidates).toBe(2);
  });

  it('reports zero for a model without an identity and excludes queries with no positive qrels', async () => {
    const tag = 'noid';
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: `doc-${tag}` },
        { id: 'd2', text: `other-${tag}` },
      ],
      queries: [
        { id: 'q1', text: `doc-${tag}` },
        { id: 'q2', text: `nothing-${tag}` },
        { id: 'q3', text: `unjudged-${tag}` },
      ],
      qrels: [
        ['q1', 'd1', 1],
        ['q2', 'd2', 0],
      ],
    });
    const model = fakeModel({
      table: {
        [`doc-${tag}`]: [1, 0],
        [`other-${tag}`]: [0, 1],
        [`nothing-${tag}`]: [0, 1],
        [`unjudged-${tag}`]: [0, 1],
      },
      dimension: 2,
    });
    const result = await scoreBeirHybrid(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.model).toBeNull();
    expect(result.value.scored).toBe(1);
    expect(result.value.ndcg10).toBeCloseTo(1, 12);
  });

  it('defaults candidates to one hundred and uses the product RRF constant', async () => {
    const tag = 'defaults';
    const result = await scoreBeirHybrid(complement(tag), complementModel(tag));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidates).toBe(HYBRID_CANDIDATES);
    expect(result.value.rrfK).toBe(60);
    expect(result.value.k1).toBe(1.2);
    expect(result.value.b).toBe(0.75);
    expect(result.value.truncatedDocuments).toBe(0);
  });

  it('truncates documents above maxChars for the vector only and counts them', async () => {
    const tag = 'longdoc';
    const long = `alpha${tag} ${'tail '.repeat(40)}`;
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: long },
        { id: 'd2', text: `beta${tag}` },
      ],
      queries: [{ id: 'q1', text: `alpha${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({
      table: {
        [`alpha${tag}`]: [1, 0],
        [`beta${tag}`]: [0, 1],
      },
      dimension: 2,
    });
    const result = await scoreBeirHybrid(data, model, { maxChars: 30 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.truncatedDocuments).toBe(1);
    expect(result.value.embedding.tokensEstimate).toBeGreaterThan(0);
  });

  it('reports zero scored when every judgement is zero', async () => {
    const tag = 'zerogold';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `doc${tag}` }],
      queries: [{ id: 'q1', text: `doc${tag} extra${tag}` }],
      qrels: [['q1', 'd1', 0]],
    });
    const model = fakeModel({
      table: { [`doc${tag}`]: [1, 0], [`doc${tag} extra${tag}`]: [1, 0] },
      dimension: 2,
    });
    const result = await scoreBeirHybrid(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.scored).toBe(0);
    expect(result.value.ndcg10).toBe(0);
    expect(result.value.arms).toEqual({ lexical: 0, dense: 0, hybrid: 0 });
  });

  it('counts an empty fused list as empty and missed', async () => {
    const tag = 'emptyfused';
    const data = sources(tag, {
      corpus: [{ id: 'q1', text: `self${tag}` }],
      queries: [{ id: 'q1', text: `self${tag}` }],
      qrels: [['q1', 'q1', 1]],
    });
    const model = fakeModel({
      table: { [`self${tag}`]: [1, 0] },
      dimension: 2,
    });
    const result = await scoreBeirHybrid(data, model);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.empty).toBe(1);
    expect(result.value.missed).toBe(1);
    expect(result.value.perQuery[0]!.retrieved).toBe(0);
    expect(result.value.ndcg10).toBe(0);
  });

  it('honours explicit analyzer, BM25 constants, rrfK and batch interval', async () => {
    const tag = 'custom';
    const result = await scoreBeirHybrid(complement(tag), complementModel(tag), {
      analyzer: 'none',
      k1: 0.9,
      b: 0.4,
      rrfK: 30,
      batchIntervalMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.analyzer).toBe('none');
    expect(result.value.k1).toBe(0.9);
    expect(result.value.b).toBe(0.4);
    expect(result.value.rrfK).toBe(30);
    // The graded fixture is insensitive to the analysis here: `d1` still outranks `d3` on length.
    expect(result.value.arms.lexical).toBeCloseTo(3 / (3 + 1 / Math.log2(3)), 12);
  });

  it('refuses a corpus the core declaration refuses', async () => {
    const data: BeirSources = {
      name: 'badid',
      corpus: '{"_id":"","title":"","text":"x"}\n{"_id":"d2","title":"","text":"y"}',
      queries: '{"_id":"q1","text":"x"}',
      qrels: 'query-id\tcorpus-id\tscore\nq1\td2\t1',
    };
    const result = await scoreBeirHybrid(data, fakeModel({ table: {}, dimension: 2 }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('document-refused');
      expect(result.detail).toContain('empty-id');
    }
  });
});

describe('hybrid refusals', () => {
  const tag = 'refusals';
  const data = sources(tag, {
    corpus: [{ id: 'd1', text: `doc-${tag}` }],
    queries: [{ id: 'q1', text: `q-${tag}` }],
    qrels: [['q1', 'd1', 1]],
  });
  const model = () =>
    fakeModel({ table: { [`doc-${tag}`]: [1, 0], [`q-${tag}`]: [1, 0] }, dimension: 2 });

  it('refuses an invalid depth, maxChars, candidates or rrfK', async () => {
    for (const depth of [0, -1, 1.5, Number.NaN]) {
      const result = await scoreBeirHybrid(data, model(), { depth });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const maxChars of [0, -5, 2.5]) {
      const result = await scoreBeirHybrid(data, model(), { maxChars });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const candidates of [0, -1, 2, 2.5]) {
      const result = await scoreBeirHybrid(data, model(), { candidates, depth: 10 });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const rrfK of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await scoreBeirHybrid(data, model(), { rrfK });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
  });

  it('refuses invalid BM25 constants', async () => {
    for (const k1 of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await scoreBeirHybrid(data, model(), { k1 });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const b of [-0.1, 1.1, Number.NaN]) {
      const result = await scoreBeirHybrid(data, model(), { b });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
  });

  it('propagates a malformed corpus', async () => {
    const result = await scoreBeirHybrid(
      { name: 'broken', corpus: 'not json', queries: '', qrels: '' },
      model(),
    );
    expect(result).toEqual({
      ok: false,
      reason: 'malformed-line',
      detail: expect.stringContaining('corpus.jsonl'),
    });
  });

  it('refuses over-budget work before any provider call', async () => {
    const seen = model();
    const refused = await scoreBeirHybrid(data, seen, { budgetCny: 0 });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe('budget-exceeded');
    expect(seen.seen).toEqual([]);
    for (const budgetCny of [-0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await scoreBeirHybrid(data, model(), { budgetCny });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
  });

  it('refuses an invalid pricing rate before any call', async () => {
    const seen = model();
    for (const cnyPerMillionTokens of [-0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await scoreBeirHybrid(data, seen, {
        pricing: { model: 'm', cnyPerMillionTokens, source: 'test' },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    expect(seen.seen).toEqual([]);
  });

  it('prices a self-hosted backend at the injected zero rate', async () => {
    const result = await scoreBeirHybrid(data, model(), {
      budgetCny: 0,
      pricing: { model: 'BAAI/bge-small-en-v1.5', cnyPerMillionTokens: 0, source: 'self-hosted' },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.embedding.estimatedCostCny).toBe(0);
      expect(result.value.embedding.cnyPerMillionTokens).toBe(0);
      expect(result.value.embedding.tokensEstimate).toBeGreaterThan(0);
    }
  });

  it('refuses a vector width that contradicts the declared dimension', async () => {
    const unique = 'wrongwidth';
    const local = sources(unique, {
      corpus: [{ id: 'd1', text: `doc${unique}` }],
      queries: [{ id: 'q1', text: `query${unique}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const wrong = fakeModel({ table: {}, dimension: 3 });
    const declaredTwo: EmbeddingModel = { dimension: () => 2, embed: wrong.embed };
    const result = await scoreBeirHybrid(local, declaredTwo);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('embedding-refused');
      expect(result.detail).toContain('3-dimension');
    }
  });

  it('refuses a short provider answer', async () => {
    const unique = 'wrongcount';
    const local = sources(unique, {
      corpus: [{ id: 'd1', text: `doc${unique}` }],
      queries: [{ id: 'q1', text: `query${unique}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const result = await scoreBeirHybrid(
      local,
      fakeModel({ table: {}, dimension: 2, dropOne: true }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('embedding-refused');
  });

  it('refuses malformed fusion designs before any provider call', async () => {
    const seen = model();
    const empty = await scoreBeirHybrid(data, seen, { fusionDesigns: [] });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.reason).toBe('invalid-options');
    const negative = await scoreBeirHybrid(data, seen, {
      fusionDesigns: [{ name: 'bad', weights: [1, -2] }],
    });
    expect(negative.ok).toBe(false);
    if (!negative.ok) expect(negative.reason).toBe('invalid-options');
    expect(seen.seen).toEqual([]);
  });
});

describe('hybrid fusion designs', () => {
  it('evaluates every design on the same candidate lists and reproduces the anchors', async () => {
    const tag = 'designs';
    const result = await scoreBeirHybrid(complement(tag), complementModel(tag), {
      fusionDesigns: BEIR_FUSION_DESIGNS,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const fusion = result.value.fusion;
    expect(fusion).toBeDefined();
    if (fusion === undefined) return;
    expect(fusion.designs.map((entry) => entry.name)).toEqual(
      BEIR_FUSION_DESIGNS.map((entry) => entry.name),
    );
    const byName = new Map(fusion.designs.map((entry) => [entry.name, entry]));
    const baseline = byName.get('rrf-1:1')!;
    expect(baseline.ndcg10).toBeCloseTo(result.value.ndcg10, 12);
    expect(baseline.perQuery).toHaveLength(result.value.scored);
    expect(baseline.perQuery[0]!.query).toBe(`q1-${tag}`);
    expect(baseline.perQuery[0]!.ndcg10).toBeCloseTo(result.value.ndcg10, 12);
    // A silenced channel reproduces its single-channel arm exactly: the candidate lists and the
    // scoring are shared, and the weights move only the relative vote.
    expect(byName.get('rrf-1:0')!.ndcg10).toBeCloseTo(result.value.arms.lexical, 12);
    expect(byName.get('rrf-0:1')!.ndcg10).toBeCloseTo(result.value.arms.dense, 12);
    // On the complement fixture the dense-prior weight places `d3` first and lowers the gain; the
    // design is not a no-op.
    expect(byName.get('rrf-1:2')!.ndcg10).toBeLessThan(baseline.ndcg10);
  });

  it('leaves the fusion field absent when no designs are requested', async () => {
    const result = await scoreBeirHybrid(complement('nodesign'), complementModel('nodesign'));
    expect(result.ok).toBe(true);
    if (result.ok) expect('fusion' in result.value).toBe(false);
  });

  it('reports zero for every design when no query has positive qrels', async () => {
    const tag = 'desigzerogold';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `doc${tag}` }],
      queries: [{ id: 'q1', text: `query${tag}` }],
      qrels: [['q1', 'd1', 0]],
    });
    const model = fakeModel({
      table: { [`doc${tag}`]: [1, 0], [`query${tag}`]: [1, 0] },
      dimension: 2,
    });
    const result = await scoreBeirHybrid(data, model, {
      fusionDesigns: [{ name: 'rrf-1:1', weights: [1, 1] }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.fusion?.designs[0]?.ndcg10).toBe(0);
    expect(result.value.fusion?.designs[0]?.perQuery).toEqual([]);
  });
});

describe('hybrid rerank stage', () => {
  function rerankFixture(tag: string): BeirSources {
    return sources(tag, {
      corpus: [
        { id: 'd1', text: `gold${tag}` },
        { id: 'd2', text: `alpha${tag}` },
      ],
      queries: [{ id: 'q1', text: `alpha${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
  }

  function rerankModel(tag: string): EmbeddingModel {
    return fakeModel({
      table: {
        [`gold${tag}`]: [0, 1],
        [`alpha${tag}`]: [1, 0],
      },
      dimension: 2,
      id: { provider: 'fake', model: 'fake-rerank', endpoint: null, dimensions: 2 },
    });
  }

  it('reorders the product RRF pool with the product rerankHits and reports pairs and moves', async () => {
    const tag = 'rerank';
    const pairsSeen: string[] = [];
    const result = await scoreBeirHybrid(rerankFixture(tag), rerankModel(tag), {
      depth: 1,
      candidates: 2,
      rerank: {
        model: 'fake-cross-encoder',
        pool: 2,
        score: async (pairs) => {
          for (const pair of pairs) pairsSeen.push(pair.candidateId);
          return pairs.map((pair) => (pair.candidateId === `d1-${tag}` ? 10 : 0));
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The hybrid order puts the lexical-and-dense `d2` first and misses the gold `d1`; the reranker
    // promotes the gold to the head, so the gain is measurable on the same candidate list.
    expect(result.value.ndcg10).toBe(0);
    const rerank = result.value.rerank;
    expect(rerank).toBeDefined();
    if (rerank === undefined) return;
    expect(rerank.model).toBe('fake-cross-encoder');
    expect(rerank.pool).toBe(2);
    expect(rerank.ndcg10).toBeCloseTo(1, 12);
    expect(rerank.perQuery).toHaveLength(1);
    expect(rerank.perQuery[0]!.query).toBe(`q1-${tag}`);
    expect(rerank.perQuery[0]!.ndcg10).toBeCloseTo(1, 12);
    expect(rerank.pairs).toBe(2);
    expect(rerank.moved).toBe(1);
    expect(pairsSeen).toEqual([`d2-${tag}`, `d1-${tag}`]);
  });

  it('reports no move when the reranker preserves the fused order', async () => {
    const tag = 'rerankflat';
    const result = await scoreBeirHybrid(rerankFixture(tag), rerankModel(tag), {
      depth: 1,
      candidates: 2,
      rerank: {
        model: 'flat-score',
        score: async (pairs) => pairs.map(() => 1),
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rerank?.moved).toBe(0);
    expect(result.value.rerank?.ndcg10).toBeCloseTo(result.value.ndcg10, 12);
    expect(result.value.rerank?.pairs).toBe(2);
    expect(result.value.rerank?.pool).toBe(2);
  });

  it('leaves the rerank field absent when no reranker is requested', async () => {
    const tag = 'norerank';
    const result = await scoreBeirHybrid(complement(tag), complementModel(tag));
    expect(result.ok).toBe(true);
    if (result.ok) expect('rerank' in result.value).toBe(false);
  });

  it('refuses invalid rerank options before any provider call', async () => {
    const tag = 'rerankbad';
    const data = complement(tag);
    const scorer = async (pairs: readonly unknown[]): Promise<number[]> =>
      pairs.map(() => 0) as number[];
    const blank = await scoreBeirHybrid(data, fakeModel({ table: { x: [1, 0] }, dimension: 2 }), {
      rerank: { model: '  ', score: scorer },
    });
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.reason).toBe('invalid-options');
    const deep = await scoreBeirHybrid(data, fakeModel({ table: { x: [1, 0] }, dimension: 2 }), {
      depth: 5,
      rerank: { model: 'm', pool: 2, score: scorer },
    });
    expect(deep.ok).toBe(false);
    if (!deep.ok) expect(deep.reason).toBe('invalid-options');
    const wide = await scoreBeirHybrid(data, fakeModel({ table: { x: [1, 0] }, dimension: 2 }), {
      depth: 1,
      candidates: 2,
      rerank: { model: 'm', pool: 3, score: scorer },
    });
    expect(wide.ok).toBe(false);
    if (!wide.ok) expect(wide.reason).toBe('invalid-options');
  });

  it('refuses a reranker that throws, returns a non-list, a short list or a non-finite score', async () => {
    const cases: {
      readonly tag: string;
      readonly score: (pairs: readonly unknown[]) => Promise<unknown>;
      readonly detail: string;
    }[] = [
      {
        tag: 'throwerr',
        score: async () => {
          throw new Error('endpoint down');
        },
        detail: 'endpoint down',
      },
      {
        tag: 'throwstr',
        score: async () => {
          throw 'string failure';
        },
        detail: 'string failure',
      },
      {
        tag: 'nonlist',
        score: async () => 'not-a-list',
        detail: 'not a list of scores',
      },
      {
        tag: 'short',
        score: async () => [1],
        detail: 'returned 1 score(s) for 3 pair(s)',
      },
      {
        tag: 'nan',
        score: async (pairs) => pairs.map(() => Number.NaN),
        detail: 'non-finite score',
      },
    ];
    for (const entry of cases) {
      const result = await scoreBeirHybrid(complement(entry.tag), complementModel(entry.tag), {
        rerank: { model: 'broken', score: entry.score as never },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe('rerank-refused');
        expect(result.detail).toContain(entry.detail);
      }
    }
  });

  it('reports zero for the rerank arm when no query has positive qrels', async () => {
    const tag = 'rerankzerogold';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `doc${tag}` }],
      queries: [{ id: 'q1', text: `query${tag}` }],
      qrels: [['q1', 'd1', 0]],
    });
    const model = fakeModel({
      table: { [`doc${tag}`]: [1, 0], [`query${tag}`]: [1, 0] },
      dimension: 2,
    });
    const result = await scoreBeirHybrid(data, model, {
      rerank: { model: 'zero', score: async (pairs) => pairs.map(() => 0) },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rerank?.ndcg10).toBe(0);
    expect(result.value.rerank?.perQuery).toEqual([]);
  });
});

function shardedFixture(tag: string): BeirSources {
  return sources(tag, {
    corpus: [
      { id: 'd1', text: `alpha${tag} alpha${tag}` },
      { id: 'd2', text: `alpha${tag} beta${tag}` },
      { id: 'd3', text: `alpha${tag} gamma${tag}` },
      { id: 'd4', text: `beta${tag}` },
      { id: 'd5', text: `gamma${tag} delta${tag}` },
    ],
    queries: [
      { id: 'q1', text: `alpha${tag}` },
      { id: 'q2', text: `beta${tag}` },
    ],
    qrels: [
      ['q1', 'd1', 3],
      ['q1', 'd2', 1],
      ['q1', 'd3', 2],
      ['q2', 'd4', 2],
      ['q2', 'd5', 1],
    ],
  });
}

function shardedModel(tag: string): EmbeddingModel {
  return fakeModel({
    table: {
      [`alpha${tag} alpha${tag}`]: [1, 0, 0, 0],
      [`alpha${tag} beta${tag}`]: [0.5, 0.5, 0, 0],
      [`alpha${tag} gamma${tag}`]: [0.5, 0.5, 0, 0],
      [`beta${tag}`]: [0, 1, 0, 0],
      [`gamma${tag} delta${tag}`]: [0, 0, 0.5, 0.5],
      [`alpha${tag}`]: [1, 0, 0, 0],
      [`beta${tag}`]: [0, 1, 0, 0],
    },
    dimension: 4,
    id: { provider: 'fake', model: 'fake-hybrid', endpoint: null, dimensions: 4 },
  });
}

async function shardOf(
  data: BeirSources,
  model: EmbeddingModel,
  shard: number,
  shards: number,
  candidates = HYBRID_CANDIDATES,
): Promise<BeirHybridShard> {
  const result = await scoreBeirHybridShard(data, model, {
    shard,
    shards,
    candidates,
    batchIntervalMs: 0,
  });
  if (!result.ok) throw new Error(`shard refused (${result.reason}): ${result.detail}`);
  return result.value;
}

describe('sharded dense channel', () => {
  it('scores identically to the unsharded arm for every shard count', async () => {
    for (const [tag, shards] of [
      ['shardone', 1],
      ['shardtwo', 2],
      ['shardthree', 3],
      ['shardfive', 5],
    ] as const) {
      const data = shardedFixture(tag);
      const model = shardedModel(tag);
      const options = {
        depth: 2,
        candidates: 3,
        fusionDesigns: BEIR_FUSION_DESIGNS,
        analyzer: 'english' as const,
      };
      const pieces: BeirHybridShard[] = [];
      for (let index = 0; index < shards; index += 1) {
        pieces.push(await shardOf(data, model, index, shards, 3));
      }
      expect(pieces.reduce((total, piece) => total + piece.slice, 0)).toBe(5);
      const merged = await scoreBeirHybridFromShards(data, pieces, options);
      const full = await scoreBeirHybrid(data, model, options);
      expect(merged.ok).toBe(true);
      expect(full.ok).toBe(true);
      if (!merged.ok || !full.ok) return;
      expect({ ...merged.value, embedding: null }).toEqual({
        ...full.value,
        embedding: null,
      });
      expect(merged.value.embedding.requests).toBe(
        pieces.reduce((total, piece) => total + piece.embedding.requests, 0),
      );
      expect(merged.value.embedding.texts).toBe(
        pieces.reduce((total, piece) => total + piece.embedding.texts, 0),
      );
    }
  });

  it('truncates candidates inside each shard without losing the global order', async () => {
    const tag = 'shardtrunc';
    const data = shardedFixture(tag);
    const model = shardedModel(tag);
    const pieces = [await shardOf(data, model, 0, 2, 1), await shardOf(data, model, 1, 2, 1)];
    for (const piece of pieces) {
      for (const entry of piece.queries) expect(entry.hits.length).toBeLessThanOrEqual(1);
    }
    const merged = await scoreBeirHybridFromShards(data, pieces, { depth: 1, candidates: 1 });
    const full = await scoreBeirHybrid(data, model, { depth: 1, candidates: 1 });
    expect(merged.ok).toBe(true);
    expect(full.ok).toBe(true);
    if (!merged.ok || !full.ok) return;
    expect(merged.value.arms.dense).toBeCloseTo(full.value.arms.dense, 12);
    expect(merged.value.ndcg10).toBeCloseTo(full.value.ndcg10, 12);
  });

  it('emits sorted candidates with global indices and its own embedding counts', async () => {
    const tag = 'shardshape';
    const data = shardedFixture(tag);
    const model = shardedModel(tag);
    const result = await scoreBeirHybridShard(data, model, { shard: 0, shards: 2, candidates: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.dataset).toBe(`fixture-${tag}`);
    expect(result.value.documents).toBe(5);
    expect(result.value.slice).toBe(2);
    expect(result.value.shard).toBe(0);
    expect(result.value.shards).toBe(2);
    expect(result.value.model).toBe('fake-hybrid');
    expect(result.value.dimensions).toBe(4);
    expect(result.value.queries.map((entry) => entry.query)).toEqual([`q1-${tag}`, `q2-${tag}`]);
    expect(result.value.queries[0]!.hits).toHaveLength(1);
    expect(result.value.queries[0]!.hits[0]!.index).toBe(0);
    expect(result.value.queries[0]!.hits[0]!.id).toBe(`d1-${tag}`);
    // The slice holds two documents and both queries: four live texts in one request.
    expect(result.value.embedding.texts).toBe(4);
    expect(result.value.embedding.requests).toBe(1);
  });

  it('excludes the query own document and lets an empty hit list merge cleanly', async () => {
    const tag = 'shardself';
    const data = sources(tag, {
      corpus: [
        { id: 'q1', text: `alpha-${tag}` },
        { id: 'd1', text: `alpha-${tag} beta-${tag}` },
      ],
      queries: [{ id: 'q1', text: `alpha-${tag}` }],
      qrels: [
        ['q1', 'q1', 1],
        ['q1', 'd1', 1],
      ],
    });
    const model = fakeModel({
      table: {
        [`alpha-${tag}`]: [1, 0],
        [`alpha-${tag} beta-${tag}`]: [0.6, 0.8],
      },
      dimension: 2,
    });
    const first = await shardOf(data, model, 0, 2);
    const second = await shardOf(data, model, 1, 2);
    expect(first.queries[0]!.hits).toEqual([]);
    expect(second.queries[0]!.hits).toHaveLength(1);
    expect(second.queries[0]!.hits[0]!.index).toBe(1);
    const merged = await scoreBeirHybridFromShards(data, [first, second]);
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      // The query's own document is both a gold judgement and excluded from both channels, so the
      // ideal gain is `1 + 1/log2(3)` while only `d1` can be retrieved.
      expect(merged.value.ndcg10).toBeCloseTo(1 / (1 + 1 / Math.log2(3)), 12);
    }
  });

  it('emits empty candidate lists for an empty slice and merges it without error', async () => {
    const tag = 'shardempty';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `alpha-${tag}` }],
      queries: [{ id: 'q1', text: `alpha-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({ table: { [`alpha-${tag}`]: [1, 0] }, dimension: 2 });
    const empty = await scoreBeirHybridShard(data, model, { shard: 0, shards: 2 });
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.value.slice).toBe(0);
    expect(empty.value.queries[0]!.hits).toEqual([]);
    const first = await shardOf(data, model, 1, 2);
    const merged = await scoreBeirHybridFromShards(data, [empty.value, first]);
    expect(merged.ok).toBe(true);
    if (merged.ok) expect(merged.value.ndcg10).toBeCloseTo(1, 12);
  });

  it('falls back to an empty dense list when every shard has no candidate for a query', async () => {
    const tag = 'shardnohits';
    const data = sources(tag, {
      corpus: [{ id: 'q1', text: `alpha-${tag}` }],
      queries: [{ id: 'q1', text: `alpha-${tag}` }],
      qrels: [['q1', 'q1', 1]],
    });
    const model = fakeModel({ table: { [`alpha-${tag}`]: [1, 0] }, dimension: 2 });
    const first = await shardOf(data, model, 0, 2);
    const second = await shardOf(data, model, 1, 2);
    expect(first.queries[0]!.hits).toEqual([]);
    expect(second.queries[0]!.hits).toEqual([]);
    const merged = await scoreBeirHybridFromShards(data, [first, second]);
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(merged.value.empty).toBe(1);
      expect(merged.value.missed).toBe(1);
    }
  });

  it('reports a null model when the embedding carries no identity', async () => {
    const tag = 'shardnoid';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `alpha-${tag}` }],
      queries: [{ id: 'q1', text: `alpha-${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({ table: { [`alpha-${tag}`]: [1, 0] }, dimension: 2 });
    const first = await shardOf(data, model, 0, 2);
    const second = await shardOf(data, model, 1, 2);
    expect(first.model).toBeNull();
    const merged = await scoreBeirHybridFromShards(data, [first, second]);
    expect(merged.ok).toBe(true);
    if (merged.ok) expect(merged.value.model).toBeNull();
  });

  it('refuses invalid shard options', async () => {
    const data: BeirSources = {
      name: 'tiny',
      corpus: '{"_id":"d1","title":"","text":"x"}',
      queries: '{"_id":"q1","text":"x"}',
      qrels: 'query-id\tcorpus-id\tscore\nq1\td1\t1',
    };
    const model = (): EmbeddingModel => fakeModel({ table: {}, dimension: 2 });
    for (const shards of [0, -1, 1.5, Number.NaN]) {
      const result = await scoreBeirHybridShard(data, model(), { shard: 0, shards });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const shard of [-1, 2, 0.5, Number.NaN]) {
      const result = await scoreBeirHybridShard(data, model(), { shard, shards: 2 });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const maxChars of [0, -5, 2.5]) {
      const result = await scoreBeirHybridShard(data, model(), { shard: 0, shards: 1, maxChars });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const candidates of [0, -1, 2.5]) {
      const result = await scoreBeirHybridShard(data, model(), { shard: 0, shards: 1, candidates });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const budgetCny of [-0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await scoreBeirHybridShard(data, model(), { shard: 0, shards: 1, budgetCny });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
    for (const cnyPerMillionTokens of [-0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await scoreBeirHybridShard(data, model(), {
        shard: 0,
        shards: 1,
        pricing: { model: 'm', cnyPerMillionTokens, source: 'test' },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid-options');
    }
  });

  it('refuses an over-budget shard before any provider call', async () => {
    const tag = 'shardbudget';
    const seen = fakeModel({ table: { [`alpha${tag}`]: [1, 0] }, dimension: 2 });
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `alpha${tag}` }],
      queries: [{ id: 'q1', text: `alpha${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const refused = await scoreBeirHybridShard(data, seen, { shard: 0, shards: 1, budgetCny: 0 });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe('budget-exceeded');
    expect(seen.seen).toEqual([]);
  });

  it('propagates corpus and embedding refusals from a shard', async () => {
    const model = (): EmbeddingModel => fakeModel({ table: {}, dimension: 2 });
    const malformed = await scoreBeirHybridShard(
      { name: 'broken', corpus: 'not json', queries: '', qrels: '' },
      model(),
      { shard: 0, shards: 1 },
    );
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.reason).toBe('malformed-line');
      expect(malformed.detail).toContain('corpus.jsonl');
    }
    const noid = await scoreBeirHybridShard(
      {
        name: 'badid',
        corpus: '{"_id":"","title":"","text":"x"}\n{"_id":"d2","title":"","text":"y"}',
        queries: '{"_id":"q1","text":"x"}',
        qrels: 'query-id\tcorpus-id\tscore\nq1\td2\t1',
      },
      model(),
      { shard: 0, shards: 1 },
    );
    expect(noid.ok).toBe(false);
    if (!noid.ok) expect(noid.reason).toBe('document-refused');
    const tag = 'shardwidth';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `doc${tag}` }],
      queries: [{ id: 'q1', text: `query${tag}` }],
      qrels: [['q1', 'd1', 1]],
    });
    const wrong = fakeModel({ table: {}, dimension: 3 });
    const declaredTwo: EmbeddingModel = { dimension: () => 2, embed: wrong.embed };
    const width = await scoreBeirHybridShard(data, declaredTwo, { shard: 0, shards: 1 });
    expect(width.ok).toBe(false);
    if (!width.ok) {
      expect(width.reason).toBe('embedding-refused');
      expect(width.detail).toContain('3-dimension');
    }
  });
});

describe('sharded hybrid merge', () => {
  it('refuses malformed, incomplete or inconsistent shard sets', async () => {
    const tag = 'mergebad';
    const data = shardedFixture(tag);
    const model = shardedModel(tag);
    const valid = [await shardOf(data, model, 0, 2), await shardOf(data, model, 1, 2)];
    const clone = (base: readonly BeirHybridShard[]): Record<string, unknown>[] =>
      JSON.parse(JSON.stringify(base)) as Record<string, unknown>[];
    const queryOf = (shard: Record<string, unknown>): Record<string, unknown> =>
      (shard['queries'] as Record<string, unknown>[])[0]!;
    const hitOf = (shard: Record<string, unknown>): Record<string, unknown> =>
      (queryOf(shard)['hits'] as Record<string, unknown>[])[0]!;
    const cases: {
      readonly name: string;
      readonly mutate: (base: readonly BeirHybridShard[]) => unknown;
      readonly detail: string;
    }[] = [
      { name: 'not-a-list', mutate: () => 'nope', detail: 'non-empty' },
      { name: 'empty', mutate: () => [], detail: 'non-empty' },
      {
        name: 'entry-string',
        mutate: (base) => ['x', base[1]],
        detail: 'every shard to be an object',
      },
      {
        name: 'entry-array',
        mutate: (base) => [[1], base[1]],
        detail: 'every shard to be an object',
      },
      {
        name: 'entry-null',
        mutate: (base) => [null, base[1]],
        detail: 'every shard to be an object',
      },
      {
        name: 'shard-string',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shard'] = '0';
          return copy;
        },
        detail: 'expected an integer in [0, 1]',
      },
      {
        name: 'shard-range',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shard'] = 2;
          return copy;
        },
        detail: 'expected an integer in [0, 1]',
      },
      {
        name: 'shard-negative',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shard'] = -1;
          return copy;
        },
        detail: 'expected an integer in [0, 1]',
      },
      {
        name: 'shard-duplicate',
        mutate: (base) => {
          const copy = clone(base);
          copy[1]!['shard'] = 0;
          return copy;
        },
        detail: 'appears twice',
      },
      {
        name: 'shard-total',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shards'] = 3;
          return copy;
        },
        detail: 'expected shards=2',
      },
      {
        name: 'dataset',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['dataset'] = 'other';
          return copy;
        },
        detail: 'does not match',
      },
      {
        name: 'model-type',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['model'] = 5;
          return copy;
        },
        detail: 'model must be a string or null',
      },
      {
        name: 'dimensions-range',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['dimensions'] = 0;
          return copy;
        },
        detail: 'dimensions expected a positive integer',
      },
      {
        name: 'dimensions-type',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['dimensions'] = '4';
          return copy;
        },
        detail: 'dimensions expected a positive integer',
      },
      {
        name: 'dimensions-disagree',
        mutate: (base) => {
          const copy = clone(base);
          copy[1]!['dimensions'] = (copy[0]!['dimensions'] as number) + 1;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'model-disagree',
        mutate: (base) => {
          const copy = clone(base);
          copy[1]!['model'] = 'other-model';
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'embedding-type',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['embedding'] = null;
          return copy;
        },
        detail: 'embedding stats must be an object',
      },
      {
        name: 'embedding-texts-negative',
        mutate: (base) => {
          const copy = clone(base);
          (copy[0]!['embedding'] as Record<string, unknown>)['texts'] = -1;
          return copy;
        },
        detail: 'non-negative integers',
      },
      {
        name: 'embedding-requests-fraction',
        mutate: (base) => {
          const copy = clone(base);
          (copy[0]!['embedding'] as Record<string, unknown>)['requests'] = 0.5;
          return copy;
        },
        detail: 'non-negative integers',
      },
      {
        name: 'embedding-texts-type',
        mutate: (base) => {
          const copy = clone(base);
          (copy[0]!['embedding'] as Record<string, unknown>)['texts'] = '4';
          return copy;
        },
        detail: 'non-negative integers',
      },
      {
        name: 'queries-type',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['queries'] = 'x';
          return copy;
        },
        detail: 'queries expected a list',
      },
      {
        name: 'query-entry-type',
        mutate: (base) => {
          const copy = clone(base);
          (copy[0]!['queries'] as unknown[])[0] = 3;
          return copy;
        },
        detail: 'a query entry is not an object',
      },
      {
        name: 'query-unknown',
        mutate: (base) => {
          const copy = clone(base);
          queryOf(copy[0]!)['query'] = 'missing';
          return copy;
        },
        detail: 'is not a query of',
      },
      {
        name: 'query-type',
        mutate: (base) => {
          const copy = clone(base);
          queryOf(copy[0]!)['query'] = 7;
          return copy;
        },
        detail: 'is not a query of',
      },
      {
        name: 'query-duplicate',
        mutate: (base) => {
          const copy = clone(base);
          const queries = copy[0]!['queries'] as Record<string, unknown>[];
          queries.push(queryOf(copy[0]!));
          return copy;
        },
        detail: 'appears twice',
      },
      {
        name: 'hits-type',
        mutate: (base) => {
          const copy = clone(base);
          queryOf(copy[0]!)['hits'] = 'x';
          return copy;
        },
        detail: 'hits expected a list',
      },
      {
        name: 'hit-type',
        mutate: (base) => {
          const copy = clone(base);
          (queryOf(copy[0]!)['hits'] as unknown[])[0] = 'x';
          return copy;
        },
        detail: 'a hit is not an object',
      },
      {
        name: 'hit-index-type',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['index'] = '0';
          return copy;
        },
        detail: 'outside the 5-document corpus',
      },
      {
        name: 'hit-index-negative',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['index'] = -1;
          return copy;
        },
        detail: 'outside the 5-document corpus',
      },
      {
        name: 'hit-index-range',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['index'] = 5;
          return copy;
        },
        detail: 'outside the 5-document corpus',
      },
      {
        name: 'hit-index-fraction',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['index'] = 1.5;
          return copy;
        },
        detail: 'outside the 5-document corpus',
      },
      {
        name: 'hit-id-mismatch',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['id'] = 'wrong';
          return copy;
        },
        detail: 'does not name document',
      },
      {
        name: 'hit-id-type',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['id'] = 5;
          return copy;
        },
        detail: 'does not name document',
      },
      {
        name: 'hit-score-type',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['score'] = 'x';
          return copy;
        },
        detail: 'non-finite score',
      },
      {
        name: 'hit-score-infinite',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['score'] = Number.POSITIVE_INFINITY;
          return copy;
        },
        detail: 'non-finite score',
      },
      {
        name: 'hit-score-nan',
        mutate: (base) => {
          const copy = clone(base);
          hitOf(copy[0]!)['score'] = Number.NaN;
          return copy;
        },
        detail: 'non-finite score',
      },
      {
        name: 'query-coverage',
        mutate: (base) => {
          const copy = clone(base);
          (copy[0]!['queries'] as unknown[]).pop();
          return copy;
        },
        detail: 'expected 2 query entries, found 1',
      },
    ];
    for (const entry of cases) {
      const mutated = entry.mutate(valid);
      const result = await scoreBeirHybridFromShards(data, mutated as readonly BeirHybridShard[]);
      expect(result.ok, entry.name).toBe(false);
      if (!result.ok) {
        expect(result.reason, entry.name).toBe('invalid-options');
        expect(result.detail, entry.name).toContain(entry.detail);
      }
    }
  });

  it('refuses a merged reading over budget and propagates corpus refusals', async () => {
    const tag = 'mergebudget';
    const data = shardedFixture(tag);
    const model = shardedModel(tag);
    const pieces = [await shardOf(data, model, 0, 2), await shardOf(data, model, 1, 2)];
    const invalidShard = await scoreBeirHybridFromShards(data, pieces, { budgetCny: -1 });
    expect(invalidShard.ok).toBe(false);
    if (!invalidShard.ok) expect(invalidShard.reason).toBe('invalid-options');
    const refused = await scoreBeirHybridFromShards(data, pieces, {
      budgetCny: 0,
      pricing: { model: 'm', cnyPerMillionTokens: 1, source: 'test' },
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe('budget-exceeded');
    const malformed = await scoreBeirHybridFromShards(
      { name: 'broken', corpus: 'not json', queries: '', qrels: '' },
      [],
    );
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.reason).toBe('malformed-line');
    const noid = await scoreBeirHybridFromShards(
      {
        name: 'badid',
        corpus: '{"_id":"","title":"","text":"x"}\n{"_id":"d2","title":"","text":"y"}',
        queries: '{"_id":"q1","text":"x"}',
        qrels: 'query-id\tcorpus-id\tscore\nq1\td2\t1',
      },
      [],
    );
    expect(noid.ok).toBe(false);
    if (!noid.ok) expect(noid.reason).toBe('document-refused');
  });

  it('carries the rerank stage through the merge', async () => {
    const tag = 'mergererank';
    const data = shardedFixture(tag);
    const model = shardedModel(tag);
    const pieces = [await shardOf(data, model, 0, 2, 3), await shardOf(data, model, 1, 2, 3)];
    const result = await scoreBeirHybridFromShards(data, pieces, {
      depth: 2,
      candidates: 3,
      fusionDesigns: BEIR_FUSION_DESIGNS,
      rerank: {
        model: 'merged-rerank',
        pool: 2,
        score: async (pairs) => pairs.map((_, index) => index),
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rerank?.model).toBe('merged-rerank');
    expect(result.value.rerank?.pool).toBe(2);
    expect(result.value.rerank?.perQuery).toHaveLength(2);
  });
});

function queryShardedFixture(tag: string): BeirSources {
  return sources(tag, {
    corpus: [
      { id: 'd1', text: `alpha${tag} alpha${tag}` },
      { id: 'd2', text: `alpha${tag} beta${tag}` },
      { id: 'd3', text: `alpha${tag} gamma${tag}` },
      { id: 'd4', text: `beta${tag} beta${tag}` },
      { id: 'd5', text: `gamma${tag} delta${tag}` },
    ],
    queries: [
      { id: 'q1', text: `alpha${tag}` },
      { id: 'q2', text: `beta${tag}` },
      { id: 'q3', text: `gamma${tag}` },
      { id: 'q4', text: `delta${tag}` },
      { id: 'q5', text: `beta${tag} alpha${tag}` },
      // Unjudged: it owns a position in the partition and no line in any shard's scored set.
      { id: 'q6', text: `zeta${tag}` },
    ],
    qrels: [
      ['q1', 'd1', 3],
      ['q1', 'd2', 1],
      ['q1', 'd3', 2],
      ['q2', 'd4', 2],
      ['q2', 'd5', 1],
      ['q2', 'd2', 1],
      ['q3', 'd5', 2],
      ['q3', 'd3', 1],
      ['q4', 'd5', 2],
      ['q5', 'd2', 2],
      ['q5', 'd4', 1],
    ],
  });
}

function queryShardedModel(tag: string): EmbeddingModel & { readonly seen: string[] } {
  return fakeModel({
    table: {
      [`alpha${tag} alpha${tag}`]: [1, 0, 0, 0],
      [`alpha${tag} beta${tag}`]: [0.5, 0.5, 0, 0],
      [`alpha${tag} gamma${tag}`]: [0.5, 0.5, 0, 0],
      [`beta${tag} beta${tag}`]: [0, 1, 0, 0],
      [`gamma${tag} delta${tag}`]: [0, 0, 0.5, 0.5],
      [`alpha${tag}`]: [1, 0, 0, 0],
      [`beta${tag}`]: [0, 1, 0, 0],
      [`gamma${tag}`]: [0, 0, 1, 0],
      [`delta${tag}`]: [0, 0, 0, 1],
      [`beta${tag} alpha${tag}`]: [0.5, 0.5, 0, 0],
      [`zeta${tag}`]: [0, 0, 1, 0],
    },
    dimension: 4,
    id: { provider: 'fake', model: 'fake-hybrid', endpoint: null, dimensions: 4 },
  });
}

async function queryShardOf(
  data: BeirSources,
  model: EmbeddingModel,
  shard: number,
  shards: number,
  options: BeirHybridOptions = {},
): Promise<BeirHybridQueryShard> {
  const result = await scoreBeirHybrid(data, model, {
    batchIntervalMs: 0,
    ...options,
    queryShard: { shard, shards },
  });
  if (!result.ok) throw new Error(`query shard refused (${result.reason}): ${result.detail}`);
  return { shard, shards, score: result.value };
}

describe('query-sharded hybrid', () => {
  it('scores identically to the unsharded arm for every query shard count', async () => {
    for (const [tag, shards] of [
      ['qshardtwo', 2],
      ['qshardthree', 3],
      ['qshardsix', 6],
    ] as const) {
      const data = queryShardedFixture(tag);
      const model = queryShardedModel(tag);
      const options: BeirHybridOptions = {
        depth: 2,
        candidates: 3,
        analyzer: 'english',
        fusionDesigns: BEIR_FUSION_DESIGNS,
        rerank: {
          model: 'fake-query-rerank',
          pool: 2,
          score: async (pairs) => pairs.map((pair) => pair.candidateId.length),
        },
      };
      const full = await scoreBeirHybrid(data, model, { ...options, batchIntervalMs: 0 });
      expect(full.ok, tag).toBe(true);
      if (!full.ok) return;
      const pieces: BeirHybridQueryShard[] = [];
      for (let index = 0; index < shards; index += 1) {
        pieces.push(await queryShardOf(data, model, index, shards, options));
      }
      expect(
        pieces.reduce((total, piece) => total + piece.score.scored, 0),
        tag,
      ).toBe(full.value.scored);
      expect(
        pieces.every((piece) => piece.score.documents === full.value.documents),
        tag,
      ).toBe(true);
      const merged = mergeBeirHybridQueryShards(data, pieces);
      expect(merged.ok, tag).toBe(true);
      if (!merged.ok) return;
      expect({ ...merged.value, embedding: null }, tag).toEqual({
        ...full.value,
        embedding: null,
      });
      expect(merged.value.embedding.texts, tag).toBe(
        pieces.reduce((total, piece) => total + piece.score.embedding.texts, 0),
      );
      expect(merged.value.embedding.requests, tag).toBe(
        pieces.reduce((total, piece) => total + piece.score.embedding.requests, 0),
      );
      expect(merged.value.embedding.tokensEstimate, tag).toBe(
        pieces.reduce((total, piece) => total + piece.score.embedding.tokensEstimate, 0),
      );
      const cost = pieces.reduce(
        (total, piece) => total + piece.score.embedding.estimatedCostCny,
        0,
      );
      expect(merged.value.embedding.estimatedCostCny, tag).toBeCloseTo(cost, 12);
      // The merge orders the rows by the dataset, so neither the input order nor the JSON hop of
      // an artifact can change a reading.
      const reversed = mergeBeirHybridQueryShards(data, [...pieces].reverse());
      expect(reversed.ok, tag).toBe(true);
      if (reversed.ok) {
        expect({ ...reversed.value, embedding: null }, tag).toEqual({
          ...merged.value,
          embedding: null,
        });
      }
      const roundTripped = mergeBeirHybridQueryShards(
        data,
        JSON.parse(JSON.stringify(pieces)) as readonly BeirHybridQueryShard[],
      );
      expect(roundTripped.ok, tag).toBe(true);
      if (roundTripped.ok) {
        expect({ ...roundTripped.value, embedding: null }, tag).toEqual({
          ...merged.value,
          embedding: null,
        });
      }
    }
  });

  it('counts the whole corpus and only its own queries in the budget preflight', async () => {
    const tag = 'qshardbudget';
    const data = queryShardedFixture(tag);
    const seen = queryShardedModel(tag);
    const texts = [
      `alpha${tag} alpha${tag}`,
      `alpha${tag} beta${tag}`,
      `alpha${tag} gamma${tag}`,
      `beta${tag} beta${tag}`,
      `gamma${tag} delta${tag}`,
      `alpha${tag}`,
      `gamma${tag}`,
      `beta${tag} alpha${tag}`,
    ];
    const expected = texts.reduce((total, text) => total + Math.ceil(text.length / 4), 0);
    const refused = await scoreBeirHybrid(data, seen, {
      batchIntervalMs: 0,
      queryShard: { shard: 0, shards: 2 },
      budgetCny: 0,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toBe('budget-exceeded');
      expect(refused.detail).toContain(`estimated ${expected} embedding tokens`);
    }
    expect(seen.seen).toEqual([]);
  });

  it('scores a shard whose queries are all unjudged as zero and merges it cleanly', async () => {
    const tag = 'qshardunjudged';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `alpha-${tag}` }],
      queries: [
        { id: 'q1', text: `alpha-${tag}` },
        { id: 'q2', text: `beta-${tag}` },
      ],
      qrels: [['q1', 'd1', 1]],
    });
    const model = fakeModel({
      table: {
        [`alpha-${tag}`]: [1, 0],
        [`beta-${tag}`]: [0, 1],
      },
      dimension: 2,
    });
    const options: BeirHybridOptions = { batchIntervalMs: 0 };
    const first = await queryShardOf(data, model, 0, 2, options);
    const second = await queryShardOf(data, model, 1, 2, options);
    expect(first.score.scored).toBe(1);
    expect(second.score.scored).toBe(0);
    expect(second.score.perQuery).toEqual([]);
    expect(second.score.arms).toEqual({ lexical: 0, dense: 0, hybrid: 0 });
    const merged = mergeBeirHybridQueryShards(data, [second, first]);
    const full = await scoreBeirHybrid(data, model, options);
    expect(merged.ok).toBe(true);
    expect(full.ok).toBe(true);
    if (!merged.ok || !full.ok) return;
    expect({ ...merged.value, embedding: null }).toEqual({ ...full.value, embedding: null });
  });

  it('refuses invalid query shard options before any provider call', async () => {
    const tag = 'qshardbad';
    const data = queryShardedFixture(tag);
    const seen = queryShardedModel(tag);
    const cases: readonly [string, unknown][] = [
      ['shards-zero', { shard: 0, shards: 0 }],
      ['shards-fraction', { shard: 0, shards: 1.5 }],
      ['shards-string', { shard: 0, shards: '2' }],
      ['shard-negative', { shard: -1, shards: 2 }],
      ['shard-at-total', { shard: 2, shards: 2 }],
      ['shard-fraction', { shard: 0.5, shards: 2 }],
      ['shard-string', { shard: '0', shards: 2 }],
    ];
    for (const [name, queryShard] of cases) {
      const result = await scoreBeirHybrid(data, seen, {
        batchIntervalMs: 0,
        queryShard: queryShard as { shard: number; shards: number },
      });
      expect(result.ok, name).toBe(false);
      if (!result.ok) {
        expect(result.reason, name).toBe('invalid-options');
        expect(result.detail, name).toContain('queryShard');
      }
    }
    expect(seen.seen).toEqual([]);
  });

  it('refuses a shard that owns none of the queries', async () => {
    const tag = 'qshardnone';
    const data = queryShardedFixture(tag);
    const result = await scoreBeirHybrid(data, queryShardedModel(tag), {
      batchIntervalMs: 0,
      queryShard: { shard: 6, shards: 7 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('invalid-options');
      expect(result.detail).toContain(`queryShard 6 of 7 owns none of 6 queries`);
    }
  });

  it('propagates corpus and embedding refusals from a query shard', async () => {
    const tag = 'qshardrefuse';
    const data = queryShardedFixture(tag);
    const broken = await scoreBeirHybrid(
      { name: 'broken', corpus: 'not json', queries: '', qrels: '' },
      queryShardedModel(tag),
      { queryShard: { shard: 0, shards: 2 } },
    );
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.reason).toBe('malformed-line');
    const wrong = fakeModel({ table: {}, dimension: 3 });
    const declaredTwo: EmbeddingModel = { dimension: () => 2, embed: wrong.embed };
    const refused = await scoreBeirHybrid(data, declaredTwo, {
      batchIntervalMs: 0,
      queryShard: { shard: 0, shards: 2 },
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe('embedding-refused');
  });
});

describe('query-sharded hybrid merge', () => {
  const mergeTag = 'qmergebad';
  const mergeOptions = (): BeirHybridOptions => ({
    batchIntervalMs: 0,
    depth: 2,
    candidates: 3,
    analyzer: 'english',
    fusionDesigns: BEIR_FUSION_DESIGNS,
    rerank: {
      model: 'fake-query-rerank',
      pool: 2,
      score: async (pairs) => pairs.map((pair) => pair.candidateId.length),
    },
  });

  it('refuses malformed, incomplete or inconsistent query shard sets', async () => {
    const data = queryShardedFixture(mergeTag);
    const model = queryShardedModel(mergeTag);
    const options = mergeOptions();
    const valid = [
      await queryShardOf(data, model, 0, 2, options),
      await queryShardOf(data, model, 1, 2, options),
    ];
    const clone = (base: readonly BeirHybridQueryShard[]): Record<string, unknown>[] =>
      JSON.parse(JSON.stringify(base)) as Record<string, unknown>[];
    const scoreOf = (piece: Record<string, unknown>): Record<string, unknown> =>
      piece['score'] as Record<string, unknown>;
    const rowsOf = (piece: Record<string, unknown>): Record<string, unknown>[] =>
      scoreOf(piece)['perQuery'] as Record<string, unknown>[];
    const alignQuery = (piece: Record<string, unknown>, position: number, query: string): void => {
      const score = scoreOf(piece);
      rowsOf(piece)[position]!['query'] = query;
      const fusion = score['fusion'] as { designs: { perQuery: Record<string, unknown>[] }[] };
      for (const design of fusion.designs) design.perQuery[position]!['query'] = query;
      const rerank = score['rerank'] as { perQuery: Record<string, unknown>[] };
      rerank.perQuery[position]!['query'] = query;
    };
    const cases: {
      readonly name: string;
      readonly mutate: (base: readonly BeirHybridQueryShard[]) => unknown;
      readonly detail: string;
    }[] = [
      { name: 'not-a-list', mutate: () => 'nope', detail: 'non-empty' },
      { name: 'empty', mutate: () => [], detail: 'non-empty' },
      {
        name: 'entry-string',
        mutate: (base) => ['x', base[1]],
        detail: 'every piece to be an object',
      },
      {
        name: 'entry-null',
        mutate: (base) => [null, base[1]],
        detail: 'every piece to be an object',
      },
      {
        name: 'shard-string',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shard'] = '0';
          return copy;
        },
        detail: 'expected an integer in [0, 1]',
      },
      {
        name: 'shard-range',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shard'] = 2;
          return copy;
        },
        detail: 'expected an integer in [0, 1]',
      },
      {
        name: 'shard-negative',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shard'] = -1;
          return copy;
        },
        detail: 'expected an integer in [0, 1]',
      },
      {
        name: 'shard-fraction',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shard'] = 0.5;
          return copy;
        },
        detail: 'expected an integer in [0, 1]',
      },
      {
        name: 'shard-duplicate',
        mutate: (base) => {
          const copy = clone(base);
          copy[1]!['shard'] = 0;
          return copy;
        },
        detail: 'appears twice',
      },
      {
        name: 'shards-total',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['shards'] = 3;
          return copy;
        },
        detail: 'expected shards=2',
      },
      {
        name: 'score-type',
        mutate: (base) => {
          const copy = clone(base);
          copy[0]!['score'] = null;
          return copy;
        },
        detail: 'score must be an object',
      },
      {
        name: 'dataset-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['dataset'] = 'other';
          return copy;
        },
        detail: 'does not match',
      },
      {
        name: 'dataset-type',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['dataset'] = 5;
          return copy;
        },
        detail: 'dataset must be a string',
      },
      {
        name: 'analyzer',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['analyzer'] = 'porter';
          return copy;
        },
        detail: 'analyzer must be english or none',
      },
      {
        name: 'model-type',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['model'] = 5;
          return copy;
        },
        detail: 'model must be a string or null',
      },
      {
        name: 'depth-zero',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['depth'] = 0;
          return copy;
        },
        detail: 'depth is malformed',
      },
      {
        name: 'depth-string',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['depth'] = '2';
          return copy;
        },
        detail: 'depth is malformed',
      },
      {
        name: 'k1-null',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['k1'] = null;
          return copy;
        },
        detail: 'k1 is malformed',
      },
      {
        name: 'k1-infinite',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['k1'] = Number.POSITIVE_INFINITY;
          return copy;
        },
        detail: 'k1 is malformed',
      },
      {
        name: 'b-nan',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['b'] = Number.NaN;
          return copy;
        },
        detail: 'b is malformed',
      },
      {
        name: 'candidates-fraction',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['candidates'] = 1.5;
          return copy;
        },
        detail: 'candidates is malformed',
      },
      {
        name: 'rrfK-zero',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['rrfK'] = 0;
          return copy;
        },
        detail: 'rrfK is malformed',
      },
      {
        name: 'dimensions-zero',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['dimensions'] = 0;
          return copy;
        },
        detail: 'dimensions is malformed',
      },
      {
        name: 'documents-zero',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['documents'] = 0;
          return copy;
        },
        detail: 'documents is malformed',
      },
      {
        name: 'truncated-negative',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['truncatedDocuments'] = -1;
          return copy;
        },
        detail: 'truncatedDocuments is malformed',
      },
      {
        name: 'scored-negative',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['scored'] = -1;
          return copy;
        },
        detail: 'scored is malformed',
      },
      {
        name: 'empty-negative',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['empty'] = -1;
          return copy;
        },
        detail: 'empty is malformed',
      },
      {
        name: 'missed-negative',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['missed'] = -1;
          return copy;
        },
        detail: 'missed is malformed',
      },
      {
        name: 'ndcg10-string',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['ndcg10'] = 'x';
          return copy;
        },
        detail: 'ndcg10 is malformed',
      },
      {
        name: 'arms-null',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['arms'] = null;
          return copy;
        },
        detail: 'arms must carry finite lexical, dense and hybrid scores',
      },
      {
        name: 'arms-lexical-string',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['lexical'] = 'x';
          return copy;
        },
        detail: 'arms must carry finite lexical, dense and hybrid scores',
      },
      {
        name: 'arms-dense-null',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['dense'] = null;
          return copy;
        },
        detail: 'arms must carry finite lexical, dense and hybrid scores',
      },
      {
        name: 'arms-hybrid-missing',
        mutate: (base) => {
          const copy = clone(base);
          delete (scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['hybrid'];
          return copy;
        },
        detail: 'arms must carry finite lexical, dense and hybrid scores',
      },
      {
        name: 'embedding-null',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['embedding'] = null;
          return copy;
        },
        detail: 'embedding must carry non-negative counts and finite amounts',
      },
      {
        name: 'embedding-texts-negative',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['embedding'] as Record<string, unknown>)['texts'] = -1;
          return copy;
        },
        detail: 'embedding must carry non-negative counts and finite amounts',
      },
      {
        name: 'embedding-requests-fraction',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['embedding'] as Record<string, unknown>)['requests'] = 0.5;
          return copy;
        },
        detail: 'embedding must carry non-negative counts and finite amounts',
      },
      {
        name: 'embedding-tokens-string',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['embedding'] as Record<string, unknown>)['tokensEstimate'] = '0';
          return copy;
        },
        detail: 'embedding must carry non-negative counts and finite amounts',
      },
      {
        name: 'embedding-cost-nan',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['embedding'] as Record<string, unknown>)['estimatedCostCny'] =
            Number.NaN;
          return copy;
        },
        detail: 'embedding must carry non-negative counts and finite amounts',
      },
      {
        name: 'embedding-rate-null',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['embedding'] as Record<string, unknown>)['cnyPerMillionTokens'] = null;
          return copy;
        },
        detail: 'embedding must carry non-negative counts and finite amounts',
      },
      {
        name: 'perquery-type',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['perQuery'] = {};
          return copy;
        },
        detail: 'perQuery must be a list',
      },
      {
        name: 'perquery-length',
        mutate: (base) => {
          const copy = clone(base);
          rowsOf(copy[0]!).pop();
          return copy;
        },
        detail: 'perQuery holds 2',
      },
      {
        name: 'row-string',
        mutate: (base) => {
          const copy = clone(base);
          (rowsOf(copy[0]!) as unknown[])[0] = 'x';
          return copy;
        },
        detail: 'a per-query entry is not an object',
      },
      {
        name: 'row-no-query',
        mutate: (base) => {
          const copy = clone(base);
          delete rowsOf(copy[0]!)[0]!['query'];
          return copy;
        },
        detail: 'has no query id',
      },
      {
        name: 'row-hybrid-missing',
        mutate: (base) => {
          const copy = clone(base);
          delete rowsOf(copy[0]!)[0]!['ndcg10'];
          return copy;
        },
        detail: 'carries a non-finite score',
      },
      {
        name: 'row-lexical-missing',
        mutate: (base) => {
          const copy = clone(base);
          delete rowsOf(copy[0]!)[0]!['lexical'];
          return copy;
        },
        detail: 'carries a non-finite score',
      },
      {
        name: 'row-dense-nan',
        mutate: (base) => {
          const copy = clone(base);
          rowsOf(copy[0]!)[0]!['dense'] = Number.NaN;
          return copy;
        },
        detail: 'carries a non-finite score',
      },
      {
        name: 'row-hits-fraction',
        mutate: (base) => {
          const copy = clone(base);
          rowsOf(copy[0]!)[0]!['hits'] = 0.5;
          return copy;
        },
        detail: 'carries a non-integer count',
      },
      {
        name: 'row-gold-string',
        mutate: (base) => {
          const copy = clone(base);
          rowsOf(copy[0]!)[0]!['gold'] = '2';
          return copy;
        },
        detail: 'carries a non-integer count',
      },
      {
        name: 'row-retrieved-negative',
        mutate: (base) => {
          const copy = clone(base);
          rowsOf(copy[0]!)[0]!['retrieved'] = -1;
          return copy;
        },
        detail: 'carries a non-integer count',
      },
      {
        name: 'fusion-null',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['fusion'] = null;
          return copy;
        },
        detail: 'fusion.designs must be a non-empty list',
      },
      {
        name: 'fusion-designs-empty',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['fusion'] as Record<string, unknown>)['designs'] = [];
          return copy;
        },
        detail: 'fusion.designs must be a non-empty list',
      },
      {
        name: 'fusion-designs-type',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['fusion'] as Record<string, unknown>)['designs'] = 'x';
          return copy;
        },
        detail: 'fusion.designs must be a non-empty list',
      },
      {
        name: 'design-string',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          (fusion['designs'] as unknown[])[0] = 'x';
          return copy;
        },
        detail: 'a fusion design is not an object',
      },
      {
        name: 'design-name-empty',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          (fusion['designs'] as Record<string, unknown>[])[0]!['name'] = '';
          return copy;
        },
        detail: 'a fusion design has no name',
      },
      {
        name: 'design-weights-short',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          (fusion['designs'] as Record<string, unknown>[])[0]!['weights'] = [1];
          return copy;
        },
        detail: 'two finite weights',
      },
      {
        name: 'design-weights-type',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          (fusion['designs'] as Record<string, unknown>[])[0]!['weights'] = [1, 'a'];
          return copy;
        },
        detail: 'two finite weights',
      },
      {
        name: 'design-perquery-length',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          const design = (fusion['designs'] as Record<string, unknown>[])[0]!;
          (design['perQuery'] as unknown[]).pop();
          return copy;
        },
        detail: 'per-query scores',
      },
      {
        name: 'design-perquery-type',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          const design = (fusion['designs'] as Record<string, unknown>[])[0]!;
          design['perQuery'] = 'x';
          return copy;
        },
        detail: 'per-query scores',
      },
      {
        name: 'design-row-string',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          const design = (fusion['designs'] as Record<string, unknown>[])[0]!;
          (design['perQuery'] as unknown[])[0] = 'x';
          return copy;
        },
        detail: 'non-object per-query entry',
      },
      {
        name: 'design-order',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          const design = (fusion['designs'] as Record<string, unknown>[])[0]!;
          (design['perQuery'] as Record<string, unknown>[])[0]!['query'] = 'q9';
          return copy;
        },
        detail: 'where the query list holds',
      },
      {
        name: 'design-score-type',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          const design = (fusion['designs'] as Record<string, unknown>[])[0]!;
          (design['perQuery'] as Record<string, unknown>[])[0]!['ndcg10'] = 'x';
          return copy;
        },
        detail: 'non-finite score for query',
      },
      {
        name: 'rerank-null',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['rerank'] = null;
          return copy;
        },
        detail: 'rerank must be an object',
      },
      {
        name: 'rerank-model-empty',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['rerank'] as Record<string, unknown>)['model'] = '';
          return copy;
        },
        detail: 'rerank.model must be a non-empty string',
      },
      {
        name: 'rerank-pool-zero',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['rerank'] as Record<string, unknown>)['pool'] = 0;
          return copy;
        },
        detail: 'rerank must carry a positive pool',
      },
      {
        name: 'rerank-pairs-fraction',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['rerank'] as Record<string, unknown>)['pairs'] = 1.5;
          return copy;
        },
        detail: 'rerank must carry a positive pool',
      },
      {
        name: 'rerank-moved-negative',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['rerank'] as Record<string, unknown>)['moved'] = -1;
          return copy;
        },
        detail: 'rerank must carry a positive pool',
      },
      {
        name: 'rerank-ndcg10-null',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['rerank'] as Record<string, unknown>)['ndcg10'] = null;
          return copy;
        },
        detail: 'rerank must carry a positive pool',
      },
      {
        name: 'rerank-perquery-length',
        mutate: (base) => {
          const copy = clone(base);
          const rerank = scoreOf(copy[0]!)['rerank'] as Record<string, unknown>;
          (rerank['perQuery'] as unknown[]).pop();
          return copy;
        },
        detail: 'rerank.perQuery does not hold one score per query',
      },
      {
        name: 'rerank-perquery-type',
        mutate: (base) => {
          const copy = clone(base);
          const rerank = scoreOf(copy[0]!)['rerank'] as Record<string, unknown>;
          rerank['perQuery'] = 'x';
          return copy;
        },
        detail: 'rerank.perQuery does not hold one score per query',
      },
      {
        name: 'rerank-row-string',
        mutate: (base) => {
          const copy = clone(base);
          const rerank = scoreOf(copy[0]!)['rerank'] as Record<string, unknown>;
          (rerank['perQuery'] as unknown[])[0] = 'x';
          return copy;
        },
        detail: 'rerank.perQuery has a non-object entry',
      },
      {
        name: 'rerank-order',
        mutate: (base) => {
          const copy = clone(base);
          const rerank = scoreOf(copy[0]!)['rerank'] as Record<string, unknown>;
          (rerank['perQuery'] as Record<string, unknown>[])[0]!['query'] = 'q9';
          return copy;
        },
        detail: 'where the query list holds',
      },
      {
        name: 'rerank-score-type',
        mutate: (base) => {
          const copy = clone(base);
          const rerank = scoreOf(copy[0]!)['rerank'] as Record<string, unknown>;
          (rerank['perQuery'] as Record<string, unknown>[])[0]!['ndcg10'] = 'x';
          return copy;
        },
        detail: 'non-finite score for query',
      },
      {
        name: 'depth-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['depth'] = 3;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'analyzer-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['analyzer'] = 'none';
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'k1-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['k1'] = 1.25;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'b-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['b'] = 0.7;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'candidates-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['candidates'] = 4;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'rrfK-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['rrfK'] = 70;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'model-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['model'] = 'other-model';
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'dimensions-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['dimensions'] = 5;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'documents-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['documents'] = 6;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'truncated-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[1]!)['truncatedDocuments'] = 1;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'pricing-disagree',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[1]!)['embedding'] as Record<string, unknown>)['cnyPerMillionTokens'] = 99;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'fusion-disagree',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[1]!)['fusion'] as Record<string, unknown>;
          const design = (fusion['designs'] as Record<string, unknown>[])[1]!;
          design['weights'] = [9, 0];
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'fusion-presence',
        mutate: (base) => {
          const copy = clone(base);
          delete scoreOf(copy[1]!)['fusion'];
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'rerank-model-disagree',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[1]!)['rerank'] as Record<string, unknown>)['model'] = 'other';
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'rerank-pool-disagree',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[1]!)['rerank'] as Record<string, unknown>)['pool'] = 3;
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'rerank-presence',
        mutate: (base) => {
          const copy = clone(base);
          delete scoreOf(copy[1]!)['rerank'];
          return copy;
        },
        detail: 'disagree with the first shard',
      },
      {
        name: 'foreign-query',
        mutate: (base) => {
          const copy = clone(base);
          alignQuery(copy[0]!, 0, 'ghost');
          return copy;
        },
        detail: 'is not a scored query of',
      },
      {
        name: 'duplicate-query',
        mutate: (base) => {
          const copy = clone(base);
          alignQuery(copy[1]!, 0, `q1-${mergeTag}`);
          return copy;
        },
        detail: 'appears in two shards',
      },
      {
        name: 'gold-disagree',
        mutate: (base) => {
          const copy = clone(base);
          rowsOf(copy[0]!)[0]!['gold'] = 999;
          return copy;
        },
        detail: 'where the judgements hold',
      },
      {
        name: 'partial-coverage',
        mutate: (base) => {
          const copy = clone(base);
          const only = copy[0]!;
          only['shards'] = 1;
          return [only];
        },
        detail: 'cover 3 of 5 scored queries',
      },
      {
        name: 'empty-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['empty'] = 1;
          return copy;
        },
        detail: 'disagree with its own queries',
      },
      {
        name: 'missed-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['missed'] = 2;
          return copy;
        },
        detail: 'disagree with its own queries',
      },
      {
        name: 'ndcg10-disagree',
        mutate: (base) => {
          const copy = clone(base);
          scoreOf(copy[0]!)['ndcg10'] = (scoreOf(copy[0]!)['ndcg10'] as number) + 0.2;
          return copy;
        },
        detail: 'ndcg10=',
      },
      {
        name: 'lexical-disagree',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['lexical'] =
            ((scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['lexical'] as number) + 0.2;
          return copy;
        },
        detail: 'arms.lexical',
      },
      {
        name: 'dense-disagree',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['dense'] =
            ((scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['dense'] as number) + 0.2;
          return copy;
        },
        detail: 'arms.dense',
      },
      {
        name: 'hybrid-disagree',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['hybrid'] =
            ((scoreOf(copy[0]!)['arms'] as Record<string, unknown>)['hybrid'] as number) + 0.2;
          return copy;
        },
        detail: 'arms.hybrid',
      },
      {
        name: 'design-disagree',
        mutate: (base) => {
          const copy = clone(base);
          const fusion = scoreOf(copy[0]!)['fusion'] as Record<string, unknown>;
          const design = (fusion['designs'] as Record<string, unknown>[])[0]!;
          design['ndcg10'] = (design['ndcg10'] as number) + 0.2;
          return copy;
        },
        detail: 'disagrees with its own queries',
      },
      {
        name: 'rerank-disagree',
        mutate: (base) => {
          const copy = clone(base);
          (scoreOf(copy[0]!)['rerank'] as Record<string, unknown>)['ndcg10'] = 5;
          return copy;
        },
        detail: 'rerank.ndcg10 disagrees with its own queries',
      },
    ];
    for (const entry of cases) {
      const mutated = entry.mutate(valid);
      const result = mergeBeirHybridQueryShards(data, mutated as readonly BeirHybridQueryShard[]);
      expect(result.ok, entry.name).toBe(false);
      if (!result.ok) {
        expect(result.reason, entry.name).toBe('invalid-options');
        expect(result.detail, entry.name).toContain(entry.detail);
      }
    }
  });

  it('propagates a corpus refusal before reading the pieces', async () => {
    const data = queryShardedFixture('qmergebad');
    const model = queryShardedModel('qmergebad');
    const options = mergeOptions();
    const pieces = [
      await queryShardOf(data, model, 0, 2, options),
      await queryShardOf(data, model, 1, 2, options),
    ];
    const malformed = mergeBeirHybridQueryShards(
      { name: 'broken', corpus: 'not json', queries: '', qrels: '' },
      pieces,
    );
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.reason).toBe('malformed-line');
  });

  it('merges a dataset whose judgements are all zero', async () => {
    const tag = 'qmergezero';
    const data = sources(tag, {
      corpus: [{ id: 'd1', text: `alpha-${tag}` }],
      queries: [
        { id: 'q1', text: `alpha-${tag}` },
        { id: 'q2', text: `beta-${tag}` },
      ],
      qrels: [['q1', 'd1', 0]],
    });
    const model = fakeModel({
      table: {
        [`alpha-${tag}`]: [1, 0],
        [`beta-${tag}`]: [0, 1],
      },
      dimension: 2,
    });
    const options: BeirHybridOptions = {
      batchIntervalMs: 0,
      fusionDesigns: BEIR_FUSION_DESIGNS,
      rerank: { model: 'flat-rerank', score: async (pairs) => pairs.map(() => 1) },
    };
    const pieces = [
      await queryShardOf(data, model, 0, 2, options),
      await queryShardOf(data, model, 1, 2, options),
    ];
    expect(pieces.every((piece) => piece.score.scored === 0)).toBe(true);
    const merged = mergeBeirHybridQueryShards(data, pieces);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.value.scored).toBe(0);
    expect(merged.value.ndcg10).toBe(0);
    expect(merged.value.arms).toEqual({ lexical: 0, dense: 0, hybrid: 0 });
    expect(merged.value.fusion?.designs.every((design) => design.ndcg10 === 0)).toBe(true);
    expect(merged.value.rerank?.ndcg10).toBe(0);
    expect(merged.value.rerank?.perQuery).toEqual([]);
  });

  it('recomputes empty and missed from the merged rows', async () => {
    const tag = 'qmergemiss';
    const data = sources(tag, {
      corpus: [
        { id: 'd1', text: `alpha-${tag}` },
        { id: 'd2', text: `beta-${tag}` },
      ],
      queries: [
        { id: 'q1', text: `alpha-${tag}` },
        { id: 'q2', text: `beta-${tag}` },
      ],
      qrels: [
        ['q1', 'd2', 1],
        ['q2', 'd2', 1],
      ],
    });
    const model = fakeModel({
      table: {
        [`alpha-${tag}`]: [1, 0],
        [`beta-${tag}`]: [0, 1],
      },
      dimension: 2,
    });
    const options: BeirHybridOptions = { batchIntervalMs: 0, depth: 1, candidates: 1 };
    const pieces = [
      await queryShardOf(data, model, 0, 2, options),
      await queryShardOf(data, model, 1, 2, options),
    ];
    const merged = mergeBeirHybridQueryShards(data, pieces);
    const full = await scoreBeirHybrid(data, model, options);
    expect(merged.ok).toBe(true);
    expect(full.ok).toBe(true);
    if (!merged.ok || !full.ok) return;
    expect(full.value.missed).toBe(1);
    expect(merged.value.missed).toBe(1);
    expect(merged.value.empty).toBe(0);
    expect({ ...merged.value, embedding: null }).toEqual({ ...full.value, embedding: null });
  });

  it('counts an empty fused list in every shard', async () => {
    const tag = 'qmergeempty';
    const data = sources(tag, {
      corpus: [{ id: 'q1', text: `self${tag}` }],
      queries: [
        { id: 'q1', text: `self${tag}` },
        { id: 'q2', text: `unjudged${tag}` },
      ],
      qrels: [['q1', 'q1', 1]],
    });
    const model = fakeModel({
      table: {
        [`self${tag}`]: [1, 0],
        [`unjudged${tag}`]: [0, 1],
      },
      dimension: 2,
    });
    const options: BeirHybridOptions = { batchIntervalMs: 0 };
    const pieces = [
      await queryShardOf(data, model, 0, 2, options),
      await queryShardOf(data, model, 1, 2, options),
    ];
    expect(pieces[0]!.score.empty).toBe(1);
    expect(pieces[1]!.score.scored).toBe(0);
    const merged = mergeBeirHybridQueryShards(data, pieces);
    const full = await scoreBeirHybrid(data, model, options);
    expect(merged.ok).toBe(true);
    expect(full.ok).toBe(true);
    if (!merged.ok || !full.ok) return;
    expect(full.value.empty).toBe(1);
    expect(merged.value.empty).toBe(1);
    expect(merged.value.missed).toBe(1);
    expect({ ...merged.value, embedding: null }).toEqual({ ...full.value, embedding: null });
  });
});
