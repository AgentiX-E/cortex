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
import { HYBRID_CANDIDATES, scoreBeirHybrid } from '../beir-hybrid.js';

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
