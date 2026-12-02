/**
 * Product-reachability test for the learning loop (issue #1, note 16): an
 * evaluation-side capability must be reachable from the product entry and
 * usable by a distributed caller. RED first -- this file asserts a getter and
 * an option that did not exist before this increment.
 *
 * The two properties asserted are the whole point of the composition: the loop
 * is opt-in (absent keeps every published answer byte-identical) and, once
 * injected, the very same instance a host holds is returned from the product
 * entry, so verdicts reported through the host are the ones settled there.
 */
import { describe, it, expect } from 'vitest';
import { CortexMemory } from '../memory.js';
import { MemoryLearningLoop } from '../learning-loop.js';
import type { CortexMemoryOptions } from '../types.js';
import type { LLM } from '@agentix-e/cortex-core';

/** Hand-written collaborator, not a mock: deterministic text, no network. */
const llm: LLM = {
  async complete() {
    return 'recorded';
  },
  async completeStructured<T>() {
    return {} as T;
  },
};

const options = (over: Partial<CortexMemoryOptions> = {}): CortexMemoryOptions => ({
  llm,
  now: 1_000_000,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 100 },
  ...over,
});

describe('learning loop is reachable from the product entry', () => {
  it('returns undefined when the host did not inject a loop (baseline unchanged)', () => {
    const memory = new CortexMemory(options());
    expect(memory.learning()).toBeUndefined();
  });

  it('returns the exact injected instance so host and product share the state', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    const memory = new CortexMemory(options({ learning: loop }));
    expect(memory.learning()).toBe(loop);
  });

  it('a loop reached through the product settles credit into a value the host holds', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    const memory = new CortexMemory(options({ learning: loop }));
    const reached = memory.learning()!;
    reached.observeRead('w1', [{ memoryId: 'm1', at: 100, score: 0.8 }]);
    reached.recordFeedback({
      id: 'f1',
      memoryId: 'm1',
      signal: 'helpful',
      score: 0.8,
      at: 200,
    });
    const store = new Map([
      [
        'm1',
        {
          id: 'm1',
          content: 'x',
          value: 0.4,
          confidence: 1,
          source: 'test',
          sourceTrust: 1,
          type: 'episodic' as const,
          tags: [],
          createdAt: 0,
          lastAccessedAt: 0,
          stability: 1,
          difficulty: 1,
          reads: 0,
        },
      ],
    ]);
    const report = reached.settle(store);
    expect(report.applied).toBe(1);
    expect(store.get('m1')!.value).toBeCloseTo(0.6, 10);
  });
});
