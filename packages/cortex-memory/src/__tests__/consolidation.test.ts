/**
 * The product seam for core's FSRS consolidation: one call over a caller-owned store, observed as a
 * `cortex.memory.consolidate` span carrying counts only.
 */
import { describe, expect, it } from 'vitest';
import { MemoryGraph, createMemory, type MemoryValue } from '@agentix-e/cortex-core';
import {
  createCortexTelemetry,
  type MetricRecord,
  type SpanRecord,
} from '@agentix-e/cortex-core/observability';

import { consolidateMemoryStore } from '../consolidation.js';

const DAY = 86_400_000;
const NOW = 1_759_470_000_000;

function harness() {
  const spans: SpanRecord[] = [];
  const metrics: MetricRecord[] = [];
  const telemetry = createCortexTelemetry({
    sink: {
      span: (record) => void spans.push(record),
      metric: (record) => void metrics.push(record),
      log: () => undefined,
    },
    clock: (() => {
      let tick = 0;
      return () => ++tick;
    })(),
    random: () => 0.5,
  });
  return { spans, metrics, telemetry };
}

function storeOfEntries(...memories: MemoryValue[]): Map<string, MemoryValue> {
  return new Map(memories.map((memory) => [memory.id, memory]));
}

describe('consolidateMemoryStore', () => {
  it('strengthens accessed memories, forgets stale ones and reports counts on the span', () => {
    const { spans, telemetry } = harness();
    const stale = createMemory({
      id: 'stale',
      content: 'an old fact',
      createdAt: NOW - 40 * DAY,
      lastAccessedAt: NOW - 40 * DAY,
    });
    const fresh = createMemory({
      id: 'fresh',
      content: 'a recent fact',
      createdAt: NOW - DAY,
      lastAccessedAt: NOW - DAY,
    });
    const memories = storeOfEntries(stale, fresh);
    const graph = new MemoryGraph();

    const stats = consolidateMemoryStore(
      memories,
      graph,
      [{ memoryId: 'fresh', outcome: 'success', coactiveWith: ['stale'], at: NOW }],
      { now: NOW, telemetry },
    );

    expect(stats).toEqual({ strengthened: 1, decayedEdges: 0, forgotten: 1 });
    expect([...memories.keys()]).toEqual(['fresh']);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'cortex.memory.consolidate',
      status: 'ok',
      attributes: {
        'cortex.items.in': 2,
        'cortex.accesses': 1,
        'cortex.items.out': 1,
        'cortex.strengthened': 1,
        'cortex.forgotten': 1,
        'cortex.edges.decayed': 0,
        'cortex.outcome': 'ok',
      },
    });
  });

  it('passes the forgetting threshold through: zero keeps every memory', () => {
    const { spans, telemetry } = harness();
    const stale = createMemory({
      id: 'stale',
      content: 'an old fact',
      createdAt: NOW - 40 * DAY,
      lastAccessedAt: NOW - 40 * DAY,
    });
    const memories = storeOfEntries(stale);

    const stats = consolidateMemoryStore(memories, new MemoryGraph(), [], {
      now: NOW,
      forgettingThreshold: 0,
      decay: false,
      telemetry,
    });

    expect(stats.forgotten).toBe(0);
    expect(memories.has('stale')).toBe(true);
    expect(spans[0]?.attributes['cortex.forgotten']).toBe(0);
    expect(spans[0]?.attributes['cortex.edges.decayed']).toBe(0);
  });

  it('works without telemetry and allocates no span', () => {
    const fresh = createMemory({ id: 'fresh', content: 'a fact', lastAccessedAt: NOW });
    const memories = storeOfEntries(fresh);
    const stats = consolidateMemoryStore(memories, new MemoryGraph(), [], { now: NOW });
    expect(stats).toEqual({ strengthened: 0, decayedEdges: 0, forgotten: 0 });
  });

  it('records the error path when the store throws out of consolidation', () => {
    const { spans, telemetry } = harness();
    const hostile = new Proxy(new Map<string, MemoryValue>(), {
      get(target, property, receiver) {
        if (property === 'size') return 0;
        if (property === 'get') {
          return () => {
            throw new RangeError('hostile store');
          };
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });

    expect(() =>
      consolidateMemoryStore(
        hostile,
        new MemoryGraph(),
        [{ memoryId: 'missing', outcome: 'success', at: NOW }],
        { now: NOW, telemetry },
      ),
    ).toThrow(RangeError);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'cortex.memory.consolidate',
      status: 'error',
      attributes: { 'cortex.outcome': 'error', 'error.type': 'RangeError' },
    });
  });
});
