/**
 * Durable tests for the layer trace and quota contract.
 *
 * The quota has one job: refuse before the call, not after the bill. These tests pin that order
 * (a refused admission does not count as a call and never reaches the producer), the three ceilings
 * separately, and the content-free shape of every event.
 */
import { describe, expect, it } from 'vitest';
import { createLayerTrace } from '../index.js';

describe('createLayerTrace', () => {
  it('admits calls under no quota and reports usage', () => {
    const trace = createLayerTrace();
    expect(trace.admit({ layer: 'l2', producer: 'summary', chars: 120 })).toBeNull();
    expect(trace.usage()).toEqual({ calls: 1, chars: 120, costCny: 0 });
    expect(Object.isFrozen(trace.usage())).toBe(true);
  });

  it('refuses over maxCalls, maxChars and maxCostCny without charging usage', () => {
    const calls = createLayerTrace({ quota: { maxCalls: 1 } });
    expect(calls.admit({ layer: 'l2', producer: 'summary', chars: 1 })).toBeNull();
    expect(calls.admit({ layer: 'l2', producer: 'summary', chars: 1 })).toMatchObject({
      kind: 'budget',
      layer: 'l2',
      retryable: false,
      detail: /call quota/,
    });
    expect(calls.usage()).toEqual({ calls: 1, chars: 1, costCny: 0 });

    const chars = createLayerTrace({ quota: { maxChars: 10 } });
    expect(chars.admit({ layer: 'l3', producer: 'fold', chars: 6 })).toBeNull();
    expect(chars.admit({ layer: 'l3', producer: 'fold', chars: 5 })).toMatchObject({
      kind: 'budget',
      layer: 'l3',
      detail: /character quota/,
    });
    expect(chars.usage().chars).toBe(6);

    const cost = createLayerTrace({ quota: { maxCostCny: 1 } });
    expect(cost.admit({ layer: 'l2', producer: 'summary', chars: 1, costCny: 0.6 })).toBeNull();
    expect(cost.admit({ layer: 'l2', producer: 'summary', chars: 1, costCny: 0.5 })).toMatchObject({
      kind: 'budget',
      detail: /cost quota/,
    });
    expect(cost.usage().costCny).toBe(0.6);
  });

  it('validates its options and admission inputs', () => {
    expect(() => createLayerTrace({ quota: { maxCalls: -1 } })).toThrow(/non-negative integer/);
    expect(() => createLayerTrace({ quota: { maxChars: 1.5 } })).toThrow(/non-negative integer/);
    expect(() => createLayerTrace({ quota: { maxCostCny: -2 } })).toThrow(/non-negative integer/);
    const trace = createLayerTrace();
    expect(() => trace.admit({ layer: 'l2', producer: 'p', chars: -1 })).toThrow(/chars/);
    expect(() => trace.admit({ layer: 'l2', producer: 'p', chars: 1, costCny: -1 })).toThrow(
      /costCny/,
    );
    expect(() =>
      trace.admit({ layer: 'l2', producer: 'p', chars: 1, costCny: Number.NaN }),
    ).toThrow(/costCny/);
  });

  it('records content-free events with retryability and hands them to the sink', () => {
    const seen: unknown[] = [];
    const trace = createLayerTrace({ onEvent: (event) => seen.push(event) });
    const ok = trace.complete({
      layer: 'l2',
      producer: 'summary',
      outcome: 'ok',
      durationMs: 12,
      chars: 40,
    });
    const timeout = trace.complete({
      layer: 'l2',
      producer: 'summary',
      outcome: 'timeout',
      durationMs: 30,
      chars: 0,
    });
    const provider = trace.complete({
      layer: 'l2',
      producer: 'summary',
      outcome: 'provider',
      durationMs: 5,
      chars: 0,
    });
    const budget = trace.complete({
      layer: 'l2',
      producer: 'summary',
      outcome: 'budget',
      durationMs: 0,
      chars: 0,
    });
    const refused = trace.complete({
      layer: 'l2',
      producer: 'summary',
      outcome: 'refused',
      durationMs: 1,
      chars: 0,
    });
    expect(ok.retryable).toBeNull();
    expect(timeout.retryable).toBe(true);
    expect(provider.retryable).toBe(true);
    expect(budget.retryable).toBe(false);
    expect(refused.retryable).toBe(false);
    expect(seen).toHaveLength(5);
    expect(trace.events()).toHaveLength(5);
    expect(Object.isFrozen(trace.events())).toBe(true);
    expect(Object.isFrozen(ok)).toBe(true);
  });
});
