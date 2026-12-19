/**
 * Product-reachability test for the two opt-in research components: the
 * co-evolution loop and the nightly induction engine. Both are reachable from
 * the product entry only when the host injects them, and the exact injected
 * instance is returned so host and product share state.
 */
import { describe, it, expect } from 'vitest';
import { CortexMemory } from '../memory.js';
import { CoEvoLoop } from '../coevolution/index.js';
import { NightlyInduction } from '../induction/index.js';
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

describe('opt-in research components are reachable from the product entry', () => {
  it('returns undefined for both when the host did not inject them', () => {
    const memory = new CortexMemory(options());
    expect(memory.coevolution()).toBeUndefined();
    expect(memory.induction()).toBeUndefined();
  });

  it('returns the exact injected co-evolution loop', () => {
    const loop = new CoEvoLoop({ store: new Map() });
    const memory = new CortexMemory(options({ coevolution: loop }));
    expect(memory.coevolution()).toBe(loop);
    expect(memory.induction()).toBeUndefined();
  });

  it('returns the exact injected induction engine and shares its graph', () => {
    const induction = new NightlyInduction();
    const memory = new CortexMemory(options({ induction }));
    expect(memory.induction()).toBe(induction);
    expect(memory.coevolution()).toBeUndefined();
    const reached = memory.induction()!;
    reached.run({
      now: 10,
      facts: [
        { id: 'a1', domain: 'd', text: 'one', vector: [1, 0] },
        { id: 'a2', domain: 'd', text: 'two', vector: [1, 0] },
        { id: 'a3', domain: 'd', text: 'three', vector: [1, 0] },
      ],
    });
    expect(induction.graph().size()).toBe(2);
  });
});
