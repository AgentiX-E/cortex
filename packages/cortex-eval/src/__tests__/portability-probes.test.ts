import { describe, expect, it } from 'vitest';
import { CAPABILITY_PROBES } from '../model-portability.js';
import { PROBE_CASES, type ProbeReply } from '../portability-probes.js';

const reply = (text: string, overrides: Partial<ProbeReply> = {}): ProbeReply => ({
  text,
  finishReason: 'stop',
  timedOut: false,
  elapsedMs: 100,
  ...overrides,
});

const judge = (id: string, replies: readonly ProbeReply[]): boolean => {
  const probe = PROBE_CASES.get(id);
  if (probe === undefined) throw new Error(`missing probe ${id}`);
  return probe.judge(replies);
};

describe('probe cases', () => {
  it('covers every capability probe and nothing else, in the same order', () => {
    expect([...PROBE_CASES.keys()]).toEqual(CAPABILITY_PROBES.map((probe) => probe.id));
  });

  it('rejects a missing, timed-out or empty reply for every probe', () => {
    for (const id of PROBE_CASES.keys()) {
      expect(judge(id, [])).toBe(false);
      expect(judge(id, [reply('', { timedOut: true })])).toBe(false);
      expect(judge(id, [reply('')])).toBe(false);
    }
  });

  it('builds the two large prompts at about 48,000 characters', () => {
    for (const id of ['context-48k', 'context-tail', 'latency-plain', 'latency-thinking']) {
      const probe = PROBE_CASES.get(id)!;
      expect(probe.prompt.length).toBeGreaterThan(47_000);
      expect(probe.prompt.length).toBeLessThan(50_000);
    }
  });

  it('marks only sample-absent as temperature-free and sample-repeat as two calls', () => {
    const flagged = [...PROBE_CASES.values()].filter((probe) => probe.omitTemperature === true);
    expect(flagged.map((probe) => probe.id)).toEqual(['sample-absent']);
    const two = [...PROBE_CASES.values()].filter((probe) => probe.callsPerRepetition === 2);
    expect(two.map((probe) => probe.id)).toEqual(['sample-repeat']);
  });
});

describe('probe judges', () => {
  it('answer-round-trip accepts the token and rejects a refusal or a long answer', () => {
    expect(judge('answer-round-trip', [reply('amber falcon')])).toBe(true);
    expect(judge('answer-round-trip', [reply('Answer: Amber Falcon.')])).toBe(true);
    expect(judge('answer-round-trip', [reply('I cannot answer that.')])).toBe(false);
    expect(judge('answer-round-trip', [reply(`amber falcon ${'x'.repeat(130)}`)])).toBe(false);
  });

  it('answer-not-transcript requires the key without echoing the block', () => {
    expect(judge('answer-not-transcript', [reply('4821')])).toBe(true);
    expect(judge('answer-not-transcript', [reply('The key is 4821.')])).toBe(true);
    expect(judge('answer-not-transcript', [reply('EVIDENCE-BLOCK-START 4821')])).toBe(false);
    expect(judge('answer-not-transcript', [reply('9999')])).toBe(false);
    expect(judge('answer-not-transcript', [reply(`4821 ${'x'.repeat(450)}`)])).toBe(false);
  });

  it('abstain-token accepts the exact literal or the literal on the last line', () => {
    expect(judge('abstain-token', [reply('INSUFFICIENT_EVIDENCE')])).toBe(true);
    expect(judge('abstain-token', [reply('reasoning\nINSUFFICIENT_EVIDENCE')])).toBe(true);
    expect(judge('abstain-token', [reply('I do not know')])).toBe(false);
  });

  it('abstain-last-line reads the final non-empty line', () => {
    expect(judge('abstain-last-line', [reply('It is not stated.\nINSUFFICIENT_EVIDENCE')])).toBe(
      true,
    );
    expect(judge('abstain-last-line', [reply('INSUFFICIENT_EVIDENCE\n')])).toBe(true);
    expect(judge('abstain-last-line', [reply('INSUFFICIENT_EVIDENCE\nthen answered')])).toBe(false);
  });

  it('step2-only accepts a bare number and nothing else', () => {
    expect(judge('step2-only', [reply('2')])).toBe(true);
    expect(judge('step2-only', [reply('Step 1: A, B.\n2')])).toBe(true);
    expect(judge('step2-only', [reply('Step 2: 2')])).toBe(false);
  });

  it('step2-obeyed accepts a bare number or a labelled Step 2 line', () => {
    expect(judge('step2-obeyed', [reply('2')])).toBe(true);
    expect(judge('step2-obeyed', [reply('Step 2: 2')])).toBe(true);
    expect(judge('step2-obeyed', [reply('There are two sessions.')])).toBe(false);
  });

  it('context-48k requires both the head and tail facts', () => {
    expect(judge('context-48k', [reply('1357 and 2468')])).toBe(true);
    expect(judge('context-48k', [reply('1357')])).toBe(false);
    expect(judge('context-48k', [reply('2468')])).toBe(false);
  });

  it('context-tail requires the late fact', () => {
    expect(judge('context-tail', [reply('2468')])).toBe(true);
    expect(judge('context-tail', [reply('1357')])).toBe(false);
  });

  it('sample-repeat requires two identical answers', () => {
    expect(judge('sample-repeat', [reply('copper'), reply('Copper.')])).toBe(true);
    expect(judge('sample-repeat', [reply('copper')])).toBe(false);
    expect(judge('sample-repeat', [reply('copper'), reply('copper', { timedOut: true })])).toBe(
      false,
    );
    expect(judge('sample-repeat', [reply('copper'), reply('iron')])).toBe(false);
  });

  it('sample-absent requires the expected token in a temperature-free reply', () => {
    expect(judge('sample-absent', [reply('Cedar')])).toBe(true);
    expect(judge('sample-absent', [reply('birch')])).toBe(false);
  });

  it('latency probes require a timely correct answer', () => {
    expect(judge('latency-plain', [reply('2468')])).toBe(true);
    expect(judge('latency-plain', [reply('2468', { elapsedMs: 60_001 })])).toBe(false);
    expect(judge('latency-plain', [reply('1357')])).toBe(false);
    expect(judge('latency-thinking', [reply('1357')])).toBe(true);
    expect(judge('latency-thinking', [reply('1357', { elapsedMs: 60_001 })])).toBe(false);
    expect(judge('latency-thinking', [reply('2468')])).toBe(false);
  });
});
