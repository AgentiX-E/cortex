import { describe, it, expect } from 'vitest';
import { cosineSimilarity } from '../math/vector.js';
import { BruteForceVectorIndex } from '../vector/brute-force.js';

describe('BruteForceVectorIndex', () => {
  it('returns nearest neighbour by cosine similarity', async () => {
    const idx = new BruteForceVectorIndex();
    await idx.add('a', new Float64Array([1, 0]));
    await idx.add('b', new Float64Array([0, 1]));
    const hits = await idx.search(new Float64Array([1, 0]), 1);
    expect(hits[0]!.id).toBe('a');
    expect(hits[0]!.score).toBeCloseTo(1, 12);
  });

  it('filters by tags', async () => {
    const idx = new BruteForceVectorIndex();
    await idx.add('a', new Float64Array([1, 0]), { tags: ['x'] });
    await idx.add('b', new Float64Array([1, 0]), { tags: ['y'] });
    const hits = await idx.search(new Float64Array([1, 0]), 10, { tags: ['x'] });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.id).toBe('a');
  });

  it('removes entries', async () => {
    const idx = new BruteForceVectorIndex();
    await idx.add('a', new Float64Array([1, 0]));
    await idx.remove('a');
    expect(await idx.size()).toBe(0);
  });

  it('applies the tag filter before the top-k cut, not after it', async () => {
    // The ordering that has been misread once: filtering after `slice(0, k)` would let a
    // higher-scoring non-matching entry occupy the only slot and return nothing. Here `a` is the
    // best match overall but carries the wrong tag; with k=1 the only admissible entry is `c`.
    const idx = new BruteForceVectorIndex();
    await idx.add('a', new Float64Array([1, 0]), { tags: ['y'] });
    await idx.add('c', new Float64Array([0, 1]), { tags: ['x'] });
    const hits = await idx.search(new Float64Array([1, 0]), 1, { tags: ['x'] });
    expect(hits.map((hit) => hit.id)).toEqual(['c']);
    expect(hits[0]!.score).toBeCloseTo(0, 12);
  });

  it('reports the exported cosineSimilarity, which is signed', async () => {
    const idx = new BruteForceVectorIndex();
    const vector = new Float64Array([0.3, -0.5, 0.8]);
    const query = new Float64Array([-0.2, 0.7, 0.25]);
    await idx.add('v', vector);
    const hits = await idx.search(query, 1);
    expect(Math.abs(hits[0]!.score - cosineSimilarity(query, vector))).toBeLessThan(1e-9);
    expect(hits[0]!.score).toBeLessThan(0);
  });

  it('excludes entries whose metadata has no matching tags', async () => {
    const idx = new BruteForceVectorIndex();
    await idx.add('a', new Float64Array([1, 0])); // no meta
    await idx.add('b', new Float64Array([1, 0]), { other: 'x' }); // no tags array
    await idx.add('c', new Float64Array([1, 0]), { tags: ['x'] });
    const hits = await idx.search(new Float64Array([1, 0]), 10, { tags: ['x'] });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.id).toBe('c');
  });
});
