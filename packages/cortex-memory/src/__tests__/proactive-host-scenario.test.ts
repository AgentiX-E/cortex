import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';
import { textDigest } from '@agentix-e/cortex-core';
import {
  createCrossSessionView,
  createOpenLoopStore,
  createProactiveMemory,
  createProactiveStore,
  createSessionRegistry,
  createSessionWindow,
  createSkillProvenanceStore,
} from '../index.js';
import type { SessionAwareMemorySystem } from '@agentix-e/cortex-core';

const memory: SessionAwareMemorySystem = {
  name: 'host-memory',
  answer: async () => null,
  answerSessions: async () => null,
};

async function host() {
  const storage = new MemoryStorage();
  const clock = [1000];
  const now = () => clock[0] as number;
  const registry = createSessionRegistry({ store: storage, now });
  await registry.ensureTables();
  const openLoops = createOpenLoopStore({ store: storage, now });
  const proactiveStore = createProactiveStore({ store: storage, now });
  const provenance = createSkillProvenanceStore({ store: storage, now });
  await openLoops.ensureTables();
  await proactiveStore.ensureTables();
  await provenance.ensureTables();
  const window = createSessionWindow({ memory, store: registry, now, recentTurns: 1 });
  const cross = createCrossSessionView({ memory, registry, now, openLoops });
  const proactive = createProactiveMemory({
    memory,
    store: proactiveStore,
    switch: true,
    now,
  });
  return { registry, openLoops, proactiveStore, provenance, window, cross, proactive, clock };
}

describe('proactive host scenarios (L5)', () => {
  it('sees the first turn from the second round of one session and never the current one', async () => {
    const { window } = await host();
    expect(await window.beforeTurn('s1')).toBe(-1);
    await window.ingest({
      sessionId: 's1',
      ordinal: 0,
      role: 'user',
      text: 'the deployment is on friday',
      at: 10,
    });
    const secondBefore = await window.beforeTurn('s1');
    expect(secondBefore).toBe(0);
    const context = await window.context({ sessionId: 's1', query: 'deployment', budget: 100 });
    expect(context.turns.map((turn) => turn.text)).toEqual(['the deployment is on friday']);
    await window.ingest({
      sessionId: 's1',
      ordinal: secondBefore + 1,
      role: 'user',
      text: 'thanks',
      at: 20,
    });
    const compressed = await window.context({ sessionId: 's1', query: 'thanks', budget: 100 });
    expect(compressed.summary?.turns).toBe(1);
    expect(compressed.summary?.text).toContain('deployment');
  });

  it('carries an unresolved open loop from an earlier session into a new one', async () => {
    const { openLoops, registry, cross } = await host();
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 10 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 20 });
    await registry.appendTurn({
      sessionId: 's1',
      ordinal: 0,
      role: 'user',
      text: 'remember the tax form',
      at: 10,
    });
    await registry.appendTurn({
      sessionId: 's2',
      ordinal: 0,
      role: 'user',
      text: 'what did i ask you to remember?',
      at: 20,
    });
    await openLoops.add({
      id: 'loop-tax',
      sessionId: 's1',
      text: 'file the tax form',
      targets: ['tax', 'form'],
      status: 'open',
      createdAt: 10,
      digest: textDigest('file the tax form'),
      owner: 'u1',
    });
    const carried = await cross.carryOver({ owner: 'u1' });
    expect(carried.map((loop) => loop.id)).toEqual(['loop-tax']);
    const recalled = await cross.recall({
      owner: 'u1',
      deviceId: 'd1',
      sessionId: 's2',
      query: 'remember tax',
      scope: 'all',
    });
    expect(recalled.degraded).toBe(false);
    expect(recalled.sessions).toEqual(['s1', 's2']);
    const degraded = await cross.recall({
      owner: 'u1',
      deviceId: '',
      sessionId: 's2',
      query: 'remember tax',
      scope: 'cross-session',
    });
    expect(degraded.degraded).toBe(true);
    expect(degraded.sessions).toEqual(['s2']);
  });

  it('sees an observation once and refuses to repeat it in the same session', async () => {
    const { proactive, proactiveStore, clock } = await host();
    const added = await proactive.addOpenLoop({
      sessionId: 's1',
      text: 'submit the expense report',
      targets: ['expense', 'report'],
      owner: 'u1',
    });
    const first = await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o1', text: 'expense report', at: clock[0] as number },
    });
    expect(first).toMatchObject({ status: 'speak', reason: 'speak', intentionId: added.id });
    const repeated = await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o2', text: 'expense   report', at: (clock[0] as number) + 1 },
    });
    expect(repeated).toMatchObject({ status: 'silent', reason: 'no-open-loop' });
    const observations = await proactiveStore.observations.since(0);
    expect(observations.map((entry) => entry.id)).toEqual(['o1']);
    expect(proactive.census()).toMatchObject({ consults: 2, spoken: 1, silent: 1, promoted: 1 });
  });

  it('round-trips a skill provenance environment key and its outcome trace', async () => {
    const { provenance, clock } = await host();
    const environmentKey = '0123456789abcdef'.repeat(4);
    const artifact = await provenance.rememberArtifact({
      artifactId: 'artifact-1',
      kind: 'resource2skill',
      skillId: 'skill-expense',
      sessionIds: ['s1'],
      text: 'distilled expense skill',
      digest: textDigest('distilled expense skill'),
      environmentKey,
    });
    expect(artifact.environmentKey).toBe(environmentKey);
    const [stored] = await provenance.artifacts({ environmentKey });
    expect(stored?.environmentKey).toBe(environmentKey);
    expect(stored?.artifactId).toBe('artifact-1');
    const plain = await provenance.rememberArtifact({
      artifactId: 'artifact-2',
      kind: 'skillopt',
      sessionIds: ['s2'],
      text: 'plain skill',
      digest: textDigest('plain skill'),
    });
    expect(plain).not.toHaveProperty('environmentKey');
    await provenance.recordSkillOutcome({
      skillId: 'skill-expense',
      sessionId: 's1',
      outcome: 'ok',
      at: clock[0] as number,
    });
    const traces = await provenance.skillTraces({ skillId: 'skill-expense' });
    expect(traces).toEqual([
      { skillId: 'skill-expense', sessionId: 's1', outcomes: ['ok'], firstAt: 1000, lastAt: 1000 },
    ]);
  });
});
