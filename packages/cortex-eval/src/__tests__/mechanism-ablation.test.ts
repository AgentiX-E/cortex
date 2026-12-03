import { describe, it, expect } from 'vitest';
import {
  mem0RetrievalReading,
  hormaRetrievalReading,
  sfamsRetentionReading,
  compareMechanism,
  type MechanismHit,
  type MechanismReading,
} from '../mechanism-ablation.js';

/**
 * These fixtures are deliberately small enough that every score is a fact about
 * the fixture, not an inference about a tokenizer or an embedder. No LLM, no
 * clock and no I/O is involved: all signals are injected, which is the whole
 * point of an offline instrument — the same hit list and gold set are handed to
 * the baseline and to every mechanism so the only thing that differs is the
 * ranking or retention rule under test.
 */
function hit(id: string, semantic: number, bm25: number, entity: number): MechanismHit {
  return { id, semantic, bm25, entity };
}

/** Recall@K over a ranked id list against a gold set, computed independently of the module. */
function recallAt(ids: readonly string[], gold: ReadonlySet<string>, k: number): number {
  const head = ids.slice(0, k);
  let found = 0;
  for (const id of head) if (gold.has(id)) found++;
  return gold.size === 0 ? 1 : found / gold.size;
}

describe('mem0 hybrid-scoring as an offline retrieval instrument', () => {
  const gold = new Set(['e1', 'e2']);
  // Retriever order puts two high-semantic decoys first; the real evidence has
  // decisive BM25/entity support but sits just below the semantic floor. A
  // semantic-only read misses both. mem0's additive fusion with a *per-call*
  // maxPossible and a low threshold promotes them without a model call.
  const hits = [
    hit('d1', 0.95, 0.0, 0.0),
    hit('d2', 0.94, 0.0, 0.0),
    hit('e1', 0.55, 0.9, 1.0),
    hit('e2', 0.52, 0.85, 1.0),
  ];

  it('reports the injected retriever order as the baseline reading', () => {
    const reading = mem0RetrievalReading(hits, { threshold: 0.05 });
    expect(reading.baselineIds).toEqual(['d1', 'd2', 'e1', 'e2']);
    expect(recallAt(reading.baselineIds, gold, 2)).toBe(0);
  });

  it('fuses semantic + BM25 + entity so gold evidence outranks decoys', () => {
    const reading = mem0RetrievalReading(hits, { threshold: 0.05 });
    expect(reading.treatmentIds.slice(0, 2)).toEqual(['e1', 'e2']);
    expect(recallAt(reading.treatmentIds, gold, 2)).toBe(1);
  });

  it('applies the semantic pre-gate: below-threshold evidence is dropped', () => {
    const gated = mem0RetrievalReading(hits, { threshold: 0.6 });
    // e1/e2 semantic scores are 0.55/0.52, below 0.6 — even a huge BM25 cannot rescue them.
    expect(gated.treatmentIds).not.toContain('e1');
    expect(gated.treatmentIds).not.toContain('e2');
  });

  it('never mutates the injected hit list', () => {
    const before = hits.map((h) => h.id);
    mem0RetrievalReading(hits, { threshold: 0.05 });
    expect(hits.map((h) => h.id)).toEqual(before);
  });

  it('honours an explicit topK and works with default options', () => {
    // Default options (no threshold/topK override) exercise the adapter's
    // defaults; an explicit topK proves truncation is forwarded, not dropped.
    const full = mem0RetrievalReading(hits);
    expect(full.treatmentIds.length).toBe(4);
    const topTwo = mem0RetrievalReading(hits, { threshold: 0.05, topK: 2 });
    expect(topTwo.treatmentIds.length).toBe(2);
  });

  it('treats an empty gold set as full recall', () => {
    // The vacuous case: nothing is required, so any retained set covers it.
    const reading = sfamsRetentionReading(
      [{ id: 'x', salience: 0.5, entityWeight: 0, usage: 1 }],
      new Set(),
      1,
    );
    expect(reading.goldRecall).toBe(1);
  });
});

describe('HORMA evidence-reward as an offline retrieval instrument', () => {
  const gold = new Set(['e1', 'e2', 'e3']);

  it('scores a tight evidence-focused top-k above a padded one by Jaccard', () => {
    const tight = new Set(['e1', 'e2', 'e3']);
    const padded = new Set(['e1', 'e2', 'e3', 'noise1', 'noise2']);
    const reading = hormaRetrievalReading([tight, padded], gold);
    expect(reading.treatment[0]!.jaccard).toBe(1);
    expect(reading.treatment[1]!.jaccard).toBeCloseTo(3 / 5);
    expect(reading.treatment[0]!.precision).toBe(1);
    expect(reading.treatment[1]!.precision).toBeCloseTo(3 / 5);
    // Recall is identical; the reward separates them purely on noise penalty.
    expect(reading.treatment[0]!.recall).toBe(reading.treatment[1]!.recall);
  });

  it('reports the baseline (first candidate set) separately from treatment', () => {
    const padded = new Set(['e1', 'noise']);
    const tight = new Set(['e1', 'e2']);
    const reading = hormaRetrievalReading([padded, tight], gold);
    // padded={e1,noise} ∩ gold={e1,e2,e3} = 1, union = 4 => J = 1/4.
    expect(reading.baseline.jaccard).toBeCloseTo(1 / 4);
    expect(reading.treatment[1]!.jaccard).toBeCloseTo(2 / 3);
  });

  it('resolves the both-empty vacuous case as a perfect match, never NaN', () => {
    const reading = hormaRetrievalReading([new Set(), new Set()], new Set());
    expect(reading.treatment[0]!.jaccard).toBe(1);
    expect(Number.isFinite(reading.treatment[0]!.jaccard)).toBe(true);
  });

  it('computes a zero-variance group advantage without Infinity', () => {
    const reading = hormaRetrievalReading([new Set(['e1']), new Set(['e1'])], gold);
    for (const advantage of reading.advantage) expect(Number.isFinite(advantage)).toBe(true);
  });

  it('falls back to an empty evidence reward when no candidate set is supplied', () => {
    // No candidate set: the baseline is an empty retrieval against a non-empty
    // gold (J=0, recall=0 — nothing was found), rather than indexing treatment[0]
    // undefined. The treatment and advantage arrays are empty.
    const reading = hormaRetrievalReading([], gold);
    expect(reading.baseline.jaccard).toBe(0);
    expect(reading.treatment).toEqual([]);
    expect(reading.advantage).toEqual([]);
  });

  it('prices group advantage by Jaccard, not precision', () => {
    // Both sets have precision 1/2 (one of two / two of four retrieved are gold),
    // but Jaccard differs (1/4 vs 2/5) because the padded set adds more noise.
    // An advantage built on precision would see zero variance and report [0,0];
    // one built on Jaccard ranks the tighter set above the padded one.
    const sparse = new Set(['e1', 'n1']); // ∩=1, |C|=2, P=1/2, J=1/4
    const wider = new Set(['e1', 'e2', 'n1', 'n2']); // ∩=2, |C|=4, P=1/2, J=2/5
    const reading = hormaRetrievalReading([sparse, wider], gold);
    expect(reading.treatment[0]!.precision).toBeCloseTo(reading.treatment[1]!.precision);
    expect(reading.treatment[0]!.jaccard).toBeLessThan(reading.treatment[1]!.jaccard);
    expect(reading.advantage[0]!).toBeLessThan(0);
    expect(reading.advantage[1]!).toBeGreaterThan(0);
  });
});

describe('SF-AMS survival as an offline retention instrument', () => {
  it('keeps high-usage gold evidence under a tight capacity, evicting cold decoys', () => {
    // Four memories; gold = e1/e2; capacity 2. Usage marks e1/e2 as used, so
    // survival potential raises them above the unused decoys and eviction keeps gold.
    const reading = sfamsRetentionReading(
      [
        { id: 'd1', salience: 0.4, entityWeight: 0.1, usage: 0 },
        { id: 'e1', salience: 0.8, entityWeight: 0.6, usage: 1 },
        { id: 'd2', salience: 0.35, entityWeight: 0.1, usage: 0 },
        { id: 'e2', salience: 0.75, entityWeight: 0.5, usage: 1 },
      ],
      new Set(['e1', 'e2']),
      2,
    );
    expect([...reading.keptIds].sort()).toEqual(['e1', 'e2']);
    expect(reading.goldRecall).toBe(1);
  });

  it('reports baseline recall under arrival-order eviction for comparison', () => {
    const reading = sfamsRetentionReading(
      [
        { id: 'e1', salience: 0.8, entityWeight: 0.6, usage: 1 },
        { id: 'd1', salience: 0.4, entityWeight: 0.1, usage: 0 },
        { id: 'd2', salience: 0.35, entityWeight: 0.1, usage: 0 },
      ],
      new Set(['e1']),
      1,
    );
    // Baseline (arrival order) keeps index 0 = e1 here; both agree.
    expect(reading.baselineKeptIds).toEqual(['e1']);
  });

  it('forwards a custom lambda and injected similarities to the survival step', () => {
    const base = sfamsRetentionReading(
      [
        { id: 'a', salience: 0.9, entityWeight: 0.5, usage: 1 },
        { id: 'b', salience: 0.3, entityWeight: 0.1, usage: 1 },
      ],
      new Set(['a']),
      1,
      { lambda: 0.01, similarities: [0.9, 0.1] },
    );
    // a is important, used and redundant (high similarity => diversity < 1) but
    // its importance still dominates; b is novel but low importance. Both options
    // are exercised and the reading stays finite and deterministic.
    expect(base.keptIds.length).toBe(1);
    expect(Number.isFinite(base.goldRecall)).toBe(true);
  });

  it('defaults a missing similarity entry to novel (0)', () => {
    // A shorter injected similarity array is a valid caller: the missing entry
    // is treated as zero similarity (novel), not as NaN or an out-of-range read.
    const reading = sfamsRetentionReading(
      [
        { id: 'a', salience: 0.9, entityWeight: 0.5, usage: 1 },
        { id: 'b', salience: 0.2, entityWeight: 0.1, usage: 0 },
      ],
      new Set(['a']),
      1,
      { similarities: [0.3] },
    );
    expect(reading.keptIds.length).toBe(1);
    expect(Number.isFinite(reading.goldRecall)).toBe(true);
  });

  it('rejects a non-integer capacity', () => {
    expect(() =>
      sfamsRetentionReading(
        [{ id: 'x', salience: 0.5, entityWeight: 0, usage: 1 }],
        new Set(),
        1.5,
      ),
    ).toThrow(/capacity/);
  });

  it('counts a duplicated kept id once so goldRecall stays within [0, 1]', () => {
    // Two distinct candidates injected under the same id, both kept. Recall is
    // |kept ∩ gold| / |gold| — a set overlap — so the duplicate must not push the
    // reading above 1. This is the second call site of the same recall helper.
    const reading = sfamsRetentionReading(
      [
        { id: 'e1', salience: 0.8, entityWeight: 0.6, usage: 1 },
        { id: 'e1', salience: 0.7, entityWeight: 0.4, usage: 1 },
      ],
      new Set(['e1']),
      2,
    );
    expect(reading.goldRecall).toBe(1);
  });
});

describe('compareMechanism produces an attributable reading', () => {
  it('names the mechanism and reports baseline vs treatment recall delta', () => {
    const reading: MechanismReading = compareMechanism('mem0', {
      gold: new Set(['e1']),
      hits: [hit('noise', 0.9, 0, 0), hit('e1', 0.4, 1, 1)],
      k: 1,
      options: { threshold: 0.05 },
    });
    expect(reading.mechanism).toBe('mem0');
    expect(reading.baselineRecall).toBe(0);
    expect(reading.treatmentRecall).toBe(1);
    expect(reading.delta).toBe(1);
  });

  it('works with no options object at all', () => {
    // The default-options path: a caller that omits `options` still gets the
    // shipped threshold/topK from scoreAndRank, not a thrown TypeError. With a
    // single gold hit there is nothing to reorder, so both reads are 1 and the
    // delta is 0 — the point is that the call succeeds and is attributable.
    const reading = compareMechanism('mem0', {
      gold: new Set(['e1']),
      hits: [hit('e1', 0.8, 0.5, 0.2)],
      k: 1,
    });
    expect(reading.baselineRecall).toBe(1);
    expect(reading.treatmentRecall).toBe(1);
    expect(reading.delta).toBe(0);
  });

  it('refuses non-mem0 mechanisms and points at their dedicated reader', () => {
    const instance = {
      gold: new Set(['e1']),
      hits: [hit('e1', 0.4, 1, 1)],
      k: 1,
    };
    expect(() => compareMechanism('horma', instance)).toThrow(/hormaRetrievalReading/);
    expect(() => compareMechanism('sfams', instance)).toThrow(/sfamsRetentionReading/);
  });

  it('counts each gold id once when injected ids repeat, so recall never exceeds 1', () => {
    // Recall is a set-overlap ratio, |ids ∩ gold| / |gold|. The instrument accepts
    // injected data with no uniqueness constraint, so a duplicated id must not be
    // counted twice: a one-gold instance with two copies would otherwise read 2.0
    // and hand a false direction signal to the runner-decision gate. Both the
    // retriever's own order (baseline) and the fused order (treatment) are read.
    const reading = compareMechanism('mem0', {
      gold: new Set(['e1']),
      hits: [hit('e1', 0.9, 0.9, 0.9), hit('e1', 0.8, 0.8, 0.8)],
      k: 2,
      options: { threshold: 0.05 },
    });
    expect(reading.baselineRecall).toBe(1);
    expect(reading.treatmentRecall).toBe(1);
    expect(reading.delta).toBe(0);
  });
});
