/**
 * The consolidation outcome diagram: the empty frame, before/after bars, the forgotten row style,
 * the row cap, the caption counts and escaping of source text.
 */
import { describe, expect, it } from 'vitest';

import { MAX_CONSOLIDATION_ROWS, consolidationDiagramOf, consolidationOf } from '../index.js';
import type { ConsolidationMemoryRow, ConsolidationReading } from '../index.js';

const DAY = 86_400_000;
const NOW = 1_767_225_600_000;

function reading(
  memories: readonly ConsolidationMemoryRow[],
  overrides: Partial<Extract<ConsolidationReading, { readonly ok: true }>> = {},
): Extract<ConsolidationReading, { readonly ok: true }> {
  return {
    ok: true,
    tenant: 'portal',
    fileName: 'store.json',
    now: NOW,
    forgettingThreshold: null,
    decay: true,
    memoryCount: memories.length,
    retained: memories.filter((memory) => !memory.forgotten).length,
    accessCount: 0,
    strengthened: 0,
    forgotten: memories.filter((memory) => memory.forgotten).length,
    decayedEdges: 0,
    edges: [],
    memories,
    ...overrides,
  };
}

function memory(overrides: Partial<ConsolidationMemoryRow> = {}): ConsolidationMemoryRow {
  return {
    id: 'alpha',
    stabilityBefore: 2,
    difficultyBefore: 5,
    retrievabilityBefore: 0.37,
    lastAccessedBefore: NOW - 2 * DAY,
    stabilityAfter: 3,
    difficultyAfter: 4,
    retrievabilityAfter: 0.61,
    lastAccessedAfter: NOW,
    forgotten: false,
    ...overrides,
  };
}

describe('consolidationDiagramOf', () => {
  it('draws the empty frame for a snapshot without memories', () => {
    const view = consolidationDiagramOf(reading([], { accessCount: 2, edges: [] }));
    expect(view.drawn).toBe(0);
    expect(view.total).toBe(0);
    expect(view.truncated).toBe(0);
    expect(view.svg).toContain('no memory in the snapshot');
    expect(view.svg).toContain('2 access(es), 0 edge(s)');
    expect(view.caption).toContain('0 memory(ies) in');
  });

  it('draws one row per memory with before and after bars and values', () => {
    const view = consolidationDiagramOf(reading([memory(), memory({ id: 'beta' })]));
    expect(view.drawn).toBe(2);
    expect(view.total).toBe(2);
    expect(view.svg).toContain('retrievability before');
    expect(view.svg).toContain('0.37');
    expect(view.svg).toContain('0.61');
    expect(view.svg).toContain('retained');
    expect(view.caption).toContain('2 memory(ies) in, 2 retained, 0 forgotten');
  });

  it('draws a forgotten row without an after bar', () => {
    const forgotten = memory({
      id: 'stale',
      stabilityAfter: null,
      difficultyAfter: null,
      retrievabilityAfter: null,
      lastAccessedAfter: null,
      forgotten: true,
    });
    const view = consolidationDiagramOf(reading([forgotten]));
    expect(view.svg).toContain('forgotten');
    expect(view.svg).not.toContain('0.61');
    expect(view.svg).toContain('pg-svg-verdict-bad');
    expect(view.caption).toContain('1 forgotten');
  });

  it('caps the rows and states how many it omitted', () => {
    const many = Array.from({ length: MAX_CONSOLIDATION_ROWS + 3 }, (_, index) =>
      memory({ id: `m${String(index)}` }),
    );
    const view = consolidationDiagramOf(reading(many));
    expect(view.drawn).toBe(MAX_CONSOLIDATION_ROWS);
    expect(view.truncated).toBe(3);
    expect(view.svg).toContain(
      `showing the first ${String(MAX_CONSOLIDATION_ROWS)} of ${String(many.length)}`,
    );
    expect(view.caption).toContain('The diagram shows the first');
  });

  it('escapes source ids in row labels and hover titles', () => {
    const view = consolidationDiagramOf(reading([memory({ id: '<script>alert(1)</script>' })]));
    expect(view.svg).not.toContain('<script>alert(1)</script>');
    expect(view.svg).toContain('&lt;script&gt;');
  });

  it('clamps a retrievability above one to full bar width while printing the value', () => {
    const future = consolidationOf(
      'store.json',
      JSON.stringify({
        now: NOW,
        memories: [{ id: 'future', stability: 2, difficulty: 5, lastAccessedAt: NOW + DAY }],
      }),
      'tenant-a',
    );
    expect(future.ok).toBe(true);
    if (!future.ok) return;
    const view = consolidationDiagramOf(future);
    expect(view.svg).toContain('1.65');
    expect(view.svg).toContain('width="120"');
  });

  it('is deterministic for the same reading', () => {
    const one = consolidationDiagramOf(reading([memory()]));
    const two = consolidationDiagramOf(reading([memory()]));
    expect(one.svg).toBe(two.svg);
    expect(one.caption).toBe(two.caption);
  });
});
