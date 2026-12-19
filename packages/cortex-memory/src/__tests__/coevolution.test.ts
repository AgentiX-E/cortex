/**
 * Tests for the opt-in co-evolution loop: schedule, gated residual router,
 * relation-specific credit propagation, and the closed loop that composes the
 * real core credit chain and typed graph.
 */
import { describe, expect, it } from 'vitest';
import { MemoryGraph, createMemory } from '@agentix-e/cortex-core';
import {
  AlternatingSchedule,
  CoEvoLoop,
  GatedResidualRouter,
  propagateRelationCredit,
} from '../coevolution/index.js';

describe('AlternatingSchedule', () => {
  it('defaults to phase length 40 starting in the router phase', () => {
    const schedule = new AlternatingSchedule();
    expect(schedule.phase()).toBe('router');
    expect(schedule.census()).toEqual({
      phase: 'router',
      phaseLength: 40,
      steps: 0,
      switches: 0,
    });
    for (let step = 0; step < 40; step += 1) {
      expect(schedule.record(1000 + step)).toBe('router');
    }
    expect(schedule.record(1040)).toBe('memory');
    expect(schedule.census()).toEqual({
      phase: 'memory',
      phaseLength: 40,
      steps: 41,
      switches: 1,
    });
  });

  it('supports a memory-first schedule and resets its clock', () => {
    const schedule = new AlternatingSchedule({ phaseLength: 1, initial: 'memory' });
    expect(schedule.record(10)).toBe('memory');
    expect(schedule.record(11)).toBe('router');
    expect(schedule.census().switches).toBe(1);
    schedule.reset();
    expect(schedule.phase()).toBe('memory');
    expect(schedule.census().steps).toBe(0);
    expect(schedule.record(1)).toBe('memory');
  });

  it('validates options and timestamp ordering', () => {
    expect(() => new AlternatingSchedule({ phaseLength: 0 })).toThrow(/phaseLength/);
    expect(() => new AlternatingSchedule({ phaseLength: 1.5 })).toThrow(/phaseLength/);
    expect(() => new AlternatingSchedule({ initial: 'both' as never })).toThrow(/initial/);
    const schedule = new AlternatingSchedule();
    expect(() => schedule.record(Number.NaN)).toThrow(/finite/);
    schedule.record(500);
    expect(() => schedule.record(499)).toThrow(/non-decreasing/);
  });
});

describe('GatedResidualRouter', () => {
  it('defaults to three channels and zero-origin residuals equal to the normalised prior', () => {
    const router = new GatedResidualRouter();
    expect(router.probabilities([2, 1, 1])).toEqual([
      expect.closeTo(0.5, 10),
      expect.closeTo(0.25, 10),
      expect.closeTo(0.25, 10),
    ]);
    expect(router.weights([2, 1, 1], 'global', 0)).toEqual([
      expect.closeTo(0.3 * 0.5 + 0.7, 10),
      expect.closeTo(0.3 * 0.25, 10),
      expect.closeTo(0.3 * 0.25, 10),
    ]);
    expect(router.census()).toEqual({ updates: 0, skipped: 0, projected: 0, keys: 1, lastKl: 0 });
  });

  it('validates every numeric option', () => {
    expect(() => new GatedResidualRouter({ channels: 1 })).toThrow(/channels/);
    expect(() => new GatedResidualRouter({ channels: 2.5 })).toThrow(/channels/);
    expect(() => new GatedResidualRouter({ learningRate: 0 })).toThrow(/learningRate/);
    expect(() => new GatedResidualRouter({ learningRate: Number.NaN })).toThrow(/learningRate/);
    expect(() => new GatedResidualRouter({ klBound: 0 })).toThrow(/klBound/);
    expect(() => new GatedResidualRouter({ klBound: Number.POSITIVE_INFINITY })).toThrow(/klBound/);
    expect(() => new GatedResidualRouter({ emaRetention: 0 })).toThrow(/emaRetention/);
    expect(() => new GatedResidualRouter({ emaRetention: 1.1 })).toThrow(/emaRetention/);
    expect(() => new GatedResidualRouter({ confidenceFloor: 0 })).toThrow(/confidenceFloor/);
    expect(() => new GatedResidualRouter({ confidenceFloor: 1.1 })).toThrow(/confidenceFloor/);
    expect(() => new GatedResidualRouter({ advantageFloor: -1 })).toThrow(/advantageFloor/);
    expect(() => new GatedResidualRouter({ advantageFloor: Number.NaN })).toThrow(/advantageFloor/);
    expect(() => new GatedResidualRouter({ meanMix: 0 })).toThrow(/meanMix/);
    expect(() => new GatedResidualRouter({ meanMix: 1.2 })).toThrow(/meanMix/);
    expect(() => new GatedResidualRouter({ initialBaseline: -0.1 })).toThrow(/initialBaseline/);
    expect(() => new GatedResidualRouter({ initialBaseline: 1.1 })).toThrow(/initialBaseline/);
  });

  it('validates prior, key and sampled inputs', () => {
    const router = new GatedResidualRouter();
    expect(() => router.probabilities([1, 1, 1], ' ')).toThrow(/key/);
    expect(() => router.probabilities([1, 1])).toThrow(/3 entries/);
    expect(() => router.probabilities([1, -1, 1])).toThrow(/finite and >= 0/);
    expect(() => router.probabilities([Number.NaN, 1, 1])).toThrow(/finite and >= 0/);
    expect(() => router.probabilities([0, 0, 0])).toThrow(/positive mass/);
    expect(() => router.weights([1, 1, 1], 'global', 3)).toThrow(/sampled channel/);
    expect(() => router.weights([1, 1, 1], 'global', 1.5)).toThrow(/sampled channel/);
    expect(() => router.update({ prior: [1, 1, 1], sampled: 3, reward: 1 })).toThrow(
      /sampled channel/,
    );
    expect(() => router.update({ prior: [1, 1, 1], sampled: 0, reward: 1.5 })).toThrow(/reward/);
    expect(() => router.update({ prior: [1, 1, 1], sampled: 0, reward: Number.NaN })).toThrow(
      /reward/,
    );
  });

  it('updates toward the rewarded channel and tracks an EMA baseline', () => {
    const router = new GatedResidualRouter({ channels: 2, learningRate: 0.5, klBound: 10 });
    const update = router.update({ prior: [0.5, 0.5], sampled: 0, reward: 1 });
    expect(update.updated).toBe(true);
    expect(update.reason).toBe('updated');
    expect(update.probabilities[0]).toBeGreaterThan(0.5);
    expect(router.probabilities([0.5, 0.5])[0]).toBeGreaterThan(0.5);
    const census = router.census();
    expect(census.updates).toBe(1);
    expect(census.skipped).toBe(0);
    expect(census.projected).toBe(0);
    expect(census.keys).toBe(1);
    expect(census.lastKl).toBeGreaterThan(0);
  });

  it('projects a step that leaves the KL ball', () => {
    const router = new GatedResidualRouter({
      channels: 2,
      learningRate: 5,
      klBound: 0.0001,
      emaRetention: 1,
    });
    const update = router.update({ prior: [0.5, 0.5], sampled: 0, reward: 1 });
    expect(update.reason).toBe('kl-projected');
    expect(router.census().projected).toBe(1);
    expect(update.kl).toBeGreaterThan(0);
  });

  it('closes the gate when the prior is confident and the advantage is small', () => {
    const router = new GatedResidualRouter({
      channels: 2,
      confidenceFloor: 0.55,
      advantageFloor: 0.5,
      initialBaseline: 0.5,
    });
    const closed = router.update({ prior: [0.9, 0.1], sampled: 0, reward: 0.5 });
    expect(closed.updated).toBe(false);
    expect(closed.reason).toBe('gate-closed');
    expect(router.census().skipped).toBe(1);
    // Same prior, large advantage: the gate opens.
    const opened = router.update({ prior: [0.9, 0.1], sampled: 0, reward: 1 });
    expect(opened.updated).toBe(true);
    // Low-confidence prior opens the gate even with zero advantage.
    const lowConfidence = router.update({ prior: [0.5, 0.5], sampled: 1, reward: 0.5 });
    expect(lowConfidence.updated).toBe(true);
  });

  it('keeps separate residual rows per key', () => {
    const router = new GatedResidualRouter({ channels: 2, klBound: 10 });
    router.update({ prior: [0.5, 0.5], key: 'temporal', sampled: 0, reward: 1 });
    expect(router.probabilities([0.5, 0.5], 'temporal')[0]).toBeGreaterThan(0.5);
    expect(router.probabilities([0.5, 0.5], 'dense')[0]).toBeCloseTo(0.5, 10);
    expect(router.census().keys).toBe(2);
  });
});

describe('propagateRelationCredit', () => {
  const edges = [
    { from: 'a', to: 'b', kind: 'semantic' as const },
    { from: 'b', to: 'c', kind: 'cooccurrence' as const },
    { from: 'c', to: 'd', kind: 'temporal' as const },
  ];

  it('propagates over typed edges with max-product decay and averages over sources', () => {
    const credit = propagateRelationCredit(edges, new Map([['a', 1]]));
    expect(credit.get('b')).toBeCloseTo(0.8, 12);
    expect(credit.get('c')).toBeCloseTo(0.8 * 0.5, 12);
    expect(credit.get('d')).toBeCloseTo(0.8 * 0.5 * 0.6, 12);
    const averaged = propagateRelationCredit(
      edges,
      new Map([
        ['a', 1],
        ['d', 1],
      ]),
    );
    expect(averaged.get('b')).toBeCloseTo((0.8 + 1 * 0.6 * 0.5) / 2, 12);
  });

  it('keeps the strongest path, skips exposed targets, self-loops and zero-decay edges', () => {
    const graph = [
      { from: 'a', to: 'b', kind: 'semantic' as const },
      { from: 'b', to: 'c', kind: 'semantic' as const },
      { from: 'a', to: 'c', kind: 'temporal' as const },
      { from: 'a', to: 'a', kind: 'semantic' as const },
      { from: 'a', to: 'z', kind: 'temporal' as const },
    ];
    const credit = propagateRelationCredit(
      graph,
      new Map([
        ['a', 1],
        ['b', 0.5],
      ]),
      {
        decay: { temporal: 0 },
      },
    );
    // c gets max(a->c degenerate 0, a->b->c 0.8*0.8) plus b->c; exposed b is skipped.
    expect(credit.has('b')).toBe(false);
    expect(credit.has('a')).toBe(false);
    expect(credit.has('z')).toBe(false);
    expect(credit.get('c')).toBeCloseTo((1 * 0.64 + 0.5 * 0.8) / 2, 12);
  });

  it('clamps returned credit and handles isolated sources', () => {
    const credit = propagateRelationCredit(
      edges,
      new Map([
        ['isolated', 100],
        ['a', 10],
      ]),
      {
        clamp: 0.5,
      },
    );
    expect(credit.get('b')).toBeCloseTo(0.5, 12);
    expect(credit.get('c')).toBeCloseTo(0.5, 12);
    expect(credit.get('d')).toBeCloseTo(0.5, 12);
    expect(credit.has('isolated')).toBe(false);
  });

  it('returns an empty map for trivial inputs', () => {
    expect(propagateRelationCredit(edges, new Map([['a', 1]]), { maxDepth: 0 }).size).toBe(0);
    expect(propagateRelationCredit(edges, new Map()).size).toBe(0);
    expect(propagateRelationCredit([], new Map([['a', 1]])).size).toBe(0);
  });

  it('validates edges, deltas and options', () => {
    expect(() =>
      propagateRelationCredit(edges, new Map([['a', 1]]), { decay: { semantic: 2 } }),
    ).toThrow(/decay/);
    expect(() =>
      propagateRelationCredit(edges, new Map([['a', 1]]), { decay: { semantic: Number.NaN } }),
    ).toThrow(/decay/);
    expect(() => propagateRelationCredit(edges, new Map([['a', 1]]), { maxDepth: -1 })).toThrow(
      /maxDepth/,
    );
    expect(() => propagateRelationCredit(edges, new Map([['a', 1]]), { maxDepth: 1.5 })).toThrow(
      /maxDepth/,
    );
    expect(() => propagateRelationCredit(edges, new Map([['a', 1]]), { clamp: 0 })).toThrow(
      /clamp/,
    );
    expect(() => propagateRelationCredit(edges, new Map([[' ', 1]]))).toThrow(/exposed id/);
    expect(() => propagateRelationCredit(edges, new Map([['a', Number.NaN]]))).toThrow(/finite/);
    expect(() =>
      propagateRelationCredit([{ from: ' ', to: 'b', kind: 'semantic' }], new Map([['a', 1]])),
    ).toThrow(/edge from/);
    expect(() =>
      propagateRelationCredit([{ from: 'a', to: ' ', kind: 'semantic' }], new Map([['a', 1]])),
    ).toThrow(/edge to/);
    expect(() =>
      propagateRelationCredit(
        [{ from: 'a', to: 'b', kind: 'unknown' as never }],
        new Map([['a', 1]]),
      ),
    ).toThrow(/unknown relation kind/);
  });
});

function storeWith(ids: readonly string[]): Map<string, ReturnType<typeof createMemory>> {
  const store = new Map();
  for (const id of ids) {
    store.set(
      id,
      createMemory({ id, content: `memory ${id}`, value: 0.5, createdAt: 0, lastAccessedAt: 0 }),
    );
  }
  return store;
}

describe('CoEvoLoop', () => {
  it('validates constructor options', () => {
    expect(() => new CoEvoLoop({ store: null as never })).toThrow(/store must be a Map/);
    expect(() => new CoEvoLoop({ store: storeWith(['a']), alpha: 0 })).toThrow(/alpha/);
    expect(() => new CoEvoLoop({ store: storeWith(['a']), alpha: 1.5 })).toThrow(/alpha/);
    expect(() => new CoEvoLoop({ store: storeWith(['a']), gamma: -0.1 })).toThrow(/gamma/);
    expect(() => new CoEvoLoop({ store: storeWith(['a']), gamma: 2 })).toThrow(/gamma/);
  });

  it('observeQuery records a receipt, normalises the prior without a router, and rejects duplicates', () => {
    const store = storeWith(['a']);
    const loop = new CoEvoLoop({ store, schedule: new AlternatingSchedule({ phaseLength: 1 }) });
    const receipt = loop.observeQuery({ queryId: 'q1', at: 10, prior: [2, 2], sampledChannel: 0 });
    expect(receipt.phase).toBe('router');
    expect(receipt.weights).toEqual([0.5, 0.5]);
    expect(receipt.key).toBe('global');
    expect(() =>
      loop.observeQuery({ queryId: 'q1', at: 11, prior: [1, 1], sampledChannel: 0 }),
    ).toThrow(/duplicate query id/);
    expect(() =>
      loop.observeQuery({ queryId: ' ', at: 11, prior: [1, 1], sampledChannel: 0 }),
    ).toThrow(/queryId/);
    expect(() =>
      loop.observeQuery({ queryId: 'q2', at: Number.NaN, prior: [1, 1], sampledChannel: 0 }),
    ).toThrow(/query time/);
    expect(() =>
      loop.observeQuery({ queryId: 'q2', at: 12, prior: [-1, 1], sampledChannel: 0 }),
    ).toThrow(/finite and >= 0/);
    expect(() =>
      loop.observeQuery({ queryId: 'q2', at: 12, prior: [0, 0], sampledChannel: 0 }),
    ).toThrow(/positive mass/);
    expect(loop.census().pending).toBe(1);
  });

  it('uses the router for weights when one is injected', () => {
    const router = new GatedResidualRouter({ channels: 2, klBound: 10 });
    router.update({ prior: [0.5, 0.5], key: 'k', sampled: 0, reward: 1 });
    const loop = new CoEvoLoop({ store: storeWith(['a']), router });
    const receipt = loop.observeQuery({
      queryId: 'q1',
      at: 1,
      prior: [0.5, 0.5],
      sampledChannel: 0,
      key: 'k',
    });
    expect(receipt.weights[0]).toBeGreaterThan(0.7);
  });

  it('settles a router-phase query by updating only the router', () => {
    const router = new GatedResidualRouter({ channels: 2, klBound: 10 });
    const store = storeWith(['a']);
    const loop = new CoEvoLoop({
      store,
      router,
      schedule: new AlternatingSchedule({ phaseLength: 10 }),
    });
    loop.observeQuery({ queryId: 'q1', at: 10, prior: [0.5, 0.5], sampledChannel: 0 });
    const settled = loop.settle('q1', { reward: 1, exposed: ['a'] });
    expect(settled.routerUpdated).toBe(true);
    expect(settled.creditApplied).toBe(0);
    expect(store.get('a')!.value).toBe(0.5);
    expect(loop.census().routerSteps).toBe(1);
    expect(loop.census().memorySteps).toBe(0);
  });

  it('settles a router-phase query without a router and counts the step', () => {
    const loop = new CoEvoLoop({ store: storeWith(['a']) });
    loop.observeQuery({ queryId: 'q1', at: 10, prior: [0.5, 0.5], sampledChannel: 0 });
    const settled = loop.settle('q1', { reward: 1, exposed: ['a'] });
    expect(settled.routerUpdated).toBe(false);
    expect(settled.phase).toBe('router');
  });

  it('applies direct credit and relation propagation in the memory phase', () => {
    const store = storeWith(['a', 'b', 'c', 'gone']);
    const graph = new MemoryGraph({ learningRate: 0.2 });
    const loop = new CoEvoLoop({
      store,
      graph,
      schedule: new AlternatingSchedule({ phaseLength: 1 }),
      alpha: 0.5,
      gamma: 0.2,
    });
    expect(
      loop.link([
        { from: 'a', to: 'b', kind: 'semantic' },
        { from: 'a', to: 'c', kind: 'cooccurrence' },
        { from: 'a', to: 'gone', kind: 'temporal' },
      ]),
    ).toBe(3);
    // Duplicates and self-loops are ignored.
    expect(
      loop.link([
        { from: 'b', to: 'a', kind: 'semantic' },
        { from: 'a', to: 'a', kind: 'semantic' },
      ]),
    ).toBe(0);
    expect(() => loop.link([{ from: '', to: 'a', kind: 'semantic' }])).toThrow(/link.from/);
    expect(() => loop.link([{ from: 'a', to: '', kind: 'semantic' }])).toThrow(/link.to/);
    expect(graph.edgeCount()).toBeGreaterThan(0);

    // Query 1 takes the router phase; query 2 takes the memory phase.
    loop.observeQuery({ queryId: 'q1', at: 1, prior: [1, 1], sampledChannel: 0 });
    loop.settle('q1', { reward: 1, exposed: ['a'] });
    loop.observeQuery({ queryId: 'q2', at: 2, prior: [1, 1], sampledChannel: 0 });
    store.delete('gone');
    const settled = loop.settle('q2', {
      reward: 1,
      exposed: ['a', 'a', 'b'],
      attributions: new Map([
        ['a', 1],
        ['b', 0.2],
      ]),
    });
    expect(settled.phase).toBe('memory');
    expect(settled.creditApplied).toBe(2);
    expect(settled.propagated).toBe(1);
    expect(settled.skipped).toBe(1);
    expect(store.get('a')!.value).toBeGreaterThan(0.5);
    expect(store.get('a')!.value).toBeLessThanOrEqual(1);
    expect(store.get('c')!.value).toBeGreaterThan(0.5);
    const census = loop.census();
    expect(census.memorySteps).toBe(1);
    expect(census.creditApplied).toBe(2);
    expect(census.propagated).toBe(1);
    expect(census.links).toBe(3);
    expect(census.settled).toBe(2);
    expect(census.pending).toBe(0);
  });

  it('returns zero movement when the memory phase has an empty exposure set', () => {
    const loop = new CoEvoLoop({
      store: storeWith(['a']),
      schedule: new AlternatingSchedule({ phaseLength: 1 }),
    });
    loop.observeQuery({ queryId: 'q1', at: 1, prior: [1], sampledChannel: 0 });
    loop.settle('q1', { reward: 1, exposed: [] });
    loop.observeQuery({ queryId: 'q2', at: 2, prior: [1], sampledChannel: 0 });
    const settled = loop.settle('q2', { reward: 1, exposed: [] });
    expect(settled.phase).toBe('memory');
    expect(settled.creditApplied).toBe(0);
    expect(settled.propagated).toBe(0);
    expect(loop.census().memorySteps).toBe(1);
  });

  it('defaults missing attributions to one in the memory phase', () => {
    const store = storeWith(['a', 'b']);
    const loop = new CoEvoLoop({
      store,
      schedule: new AlternatingSchedule({ phaseLength: 1 }),
    });
    loop.observeQuery({ queryId: 'q0', at: 1, prior: [1], sampledChannel: 0 });
    loop.settle('q0', { reward: 1, exposed: ['a'] });
    loop.observeQuery({ queryId: 'q1', at: 2, prior: [1], sampledChannel: 0 });
    const noMap = loop.settle('q1', { reward: 1, exposed: ['a', 'b'] });
    expect(noMap.phase).toBe('memory');
    expect(noMap.creditApplied).toBe(2);
    loop.observeQuery({ queryId: 'q2', at: 3, prior: [1], sampledChannel: 0 });
    loop.settle('q2', { reward: 1, exposed: ['a'] });
    loop.observeQuery({ queryId: 'q3', at: 4, prior: [1], sampledChannel: 0 });
    const partial = loop.settle('q3', {
      reward: 1,
      exposed: ['a', 'b'],
      attributions: new Map([['a', 0.5]]),
    });
    expect(partial.creditApplied).toBe(2);
    for (const id of ['a', 'b']) {
      expect(store.get(id)!.value).toBeLessThanOrEqual(1);
      expect(store.get(id)!.value).toBeGreaterThanOrEqual(0);
    }
  });

  it('validates settlement inputs strictly', () => {
    const store = storeWith(['a']);
    const loop = new CoEvoLoop({
      store,
      schedule: new AlternatingSchedule({ phaseLength: 1 }),
    });
    expect(() => loop.settle('  ', { reward: 1, exposed: ['a'] })).toThrow(/queryId/);
    expect(() => loop.settle('missing', { reward: 1, exposed: ['a'] })).toThrow(
      /unknown or already settled/,
    );
    loop.observeQuery({ queryId: 'q1', at: 1, prior: [1], sampledChannel: 0 });
    expect(() => loop.settle('q1', { reward: 2, exposed: ['a'] })).toThrow(/reward/);
    expect(() => loop.settle('q1', { reward: 1, exposed: [' '] })).toThrow(/exposed id/);
    expect(() => loop.settle('q1', { reward: 1, exposed: ['missing'] })).toThrow(
      /not in the store/,
    );
    expect(() =>
      loop.settle('q1', {
        reward: 1,
        exposed: ['a'],
        attributions: new Map([['missing', 1]]),
      }),
    ).toThrow(/attribution for unknown memory/);
    expect(() =>
      loop.settle('q1', {
        reward: 1,
        exposed: ['a'],
        attributions: new Map([['a', 2]]),
      }),
    ).toThrow(/attribution for a/);
    expect(loop.settle('q1', { reward: 1, exposed: ['a'] }).phase).toBe('router');
    expect(() => loop.settle('q1', { reward: 1, exposed: ['a'] })).toThrow(
      /unknown or already settled/,
    );
  });
});
