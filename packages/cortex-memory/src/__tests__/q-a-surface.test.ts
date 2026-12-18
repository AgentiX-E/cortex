/**
 * The question-answering surface end to end: scope-aware retrieval, the envelope, citation verification,
 * the route-consistent abstention gate, and the public erasure token.
 *
 * The tests use the product's own in-memory corpus and a fake reader, so every assertion is about the
 * observable contract: what reached the model, what the envelope says, and what it deliberately does not
 * claim.
 */
import { describe, expect, it } from 'vitest';
import type { LLM, MemoryValue, ValueFunction } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import { ANSWER_REFUSAL_MEANING, CITATION_INSTRUCTION } from '../envelope.js';
import { Corpus, turnId } from '../corpus.js';
import { ERASURE_TOKEN } from '../index.js';
import { CortexMemory } from '../memory.js';
import { ScopeError } from '../scope.js';
import type { GateOptions, TurnCapRoute } from '../types.js';
import { TURN_CAP_ROUTES } from '../types.js';

const NOW = 1_759_470_000_000;

const TURNS = [
  {
    sessionId: 's1',
    ordinal: 0,
    text: '[2023/05/20 (Sat) 10:00] user: I moved to Berlin in March.',
  },
  {
    sessionId: 's1',
    ordinal: 1,
    text: '[2023/05/20 (Sat) 10:01] user: My landlord is called Anke.',
  },
  {
    sessionId: 's2',
    ordinal: 0,
    text: '[2023/06/02 (Fri) 09:00] user: The invoice was paid late again.',
  },
] as const;

const constant =
  (value: number): ValueFunction =>
  (_memory: MemoryValue) =>
    value;

const OPEN_GATE: GateOptions = {
  threshold: 0,
  retrievalThreshold: 0,
  sessionBudget: Number.POSITIVE_INFINITY,
  valueFunction: constant(1),
};

async function buildMemory(options: {
  readonly reply?: (prompt: string) => string;
  readonly citations?: boolean;
  readonly gate?: Partial<GateOptions>;
  readonly retrievalGateRoutes?: readonly TurnCapRoute[];
  readonly lastUsage?: () =>
    { readonly promptTokens: number; readonly completionTokens: number } | undefined;
  readonly turns?: readonly {
    readonly sessionId: string;
    readonly ordinal: number;
    readonly text: string;
  }[];
  readonly corpus?: boolean;
}): Promise<{ readonly memory: CortexMemory; readonly prompts: string[] }> {
  const prompts: string[] = [];
  const llm = {
    complete: async (prompt: string): Promise<string> => {
      prompts.push(prompt);
      return options.reply === undefined ? 'Answer: Berlin' : options.reply(prompt);
    },
    completeStructured: async <T>(): Promise<T> => {
      throw new Error('unused by this package');
    },
  } as LLM & {
    lastUsage?: () =>
      { readonly promptTokens: number; readonly completionTokens: number } | undefined;
  };
  if (options.lastUsage !== undefined) llm.lastUsage = options.lastUsage;
  let corpus: Corpus | undefined;
  if (options.corpus !== false) {
    corpus = new Corpus({ store: new SqliteStorage(), now: NOW });
    await corpus.append(options.turns ?? TURNS);
  }
  const memory = new CortexMemory({
    llm,
    now: NOW,
    gate: { ...OPEN_GATE, ...options.gate },
    ...(corpus === undefined ? {} : { corpus }),
    ...(options.citations === true ? { citations: true } : {}),
    ...(options.retrievalGateRoutes === undefined
      ? {}
      : { retrievalGateRoutes: options.retrievalGateRoutes }),
  });
  return { memory, prompts };
}

describe('retrieve', () => {
  it('returns deterministic ranked evidence with span ids, provenance and scores', async () => {
    const { memory } = await buildMemory({});
    const first = await memory.retrieve('Where did I move in March?', {
      scope: { visibility: 'private' },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.route).toBe('flat');
    expect(first.census).toEqual({ candidates: 3, admitted: 3, delivered: 3 });
    expect(first.items).toHaveLength(3);
    expect(first.items.map((item) => item.sessionId)).toContain('s1');
    expect(first.items.find((item) => item.id === turnId('s1', 0))).toMatchObject({
      sessionId: 's1',
      ordinal: 0,
      asOf: NOW,
    });
    for (const item of first.items) expect(Number.isFinite(item.score)).toBe(true);
    for (let at = 1; at < first.items.length; at += 1) {
      expect(first.items[at]!.score).toBeLessThanOrEqual(first.items[at - 1]!.score);
    }
    expect(
      await memory.retrieve('Where did I move in March?', { scope: { visibility: 'private' } }),
    ).toEqual(first);
  });

  it('bounds the delivered set with k and refuses a non-positive depth', async () => {
    const { memory } = await buildMemory({});
    const bounded = await memory.retrieve('Where did I move in March?', {
      scope: { visibility: 'private' },
      k: 1,
    });
    expect(bounded.ok).toBe(true);
    if (!bounded.ok) return;
    expect(bounded.items).toHaveLength(1);
    expect(bounded.census).toEqual({ candidates: 3, admitted: 3, delivered: 1 });
    await expect(memory.retrieve('q', { scope: { visibility: 'private' }, k: 0 })).rejects.toThrow(
      /positive integer/,
    );
    await expect(
      memory.retrieve('q', { scope: { visibility: 'private' }, k: 1.5 }),
    ).rejects.toThrow(/positive integer/);
  });

  it('needs a corpus and refuses scope-less, denied and out-of-scope reads before ranking', async () => {
    const noCorpus = await buildMemory({ corpus: false });
    await expect(
      noCorpus.memory.retrieve('q', { scope: { visibility: 'private' } }),
    ).rejects.toThrow(/needs options\.corpus/);
    const { memory } = await buildMemory({});
    expect(await memory.retrieve('q')).toMatchObject({
      ok: false,
      refusal: 'out-of-scope',
      items: [],
      census: { candidates: 3, admitted: 0, delivered: 0 },
    });
    expect(
      await memory.retrieve('q', {
        scope: { visibility: 'shared' },
      }),
    ).toMatchObject({ ok: false, refusal: 'policy-denied' });
    expect(
      await memory.retrieve('q', {
        scope: { visibility: 'private' },
        policy: { read: () => 'out-of-scope' },
      }),
    ).toMatchObject({ ok: false, refusal: 'out-of-scope' });
  });

  it('admits only shared rows under a shared scope and throws when a policy leaks a private row', async () => {
    const { memory } = await buildMemory({});
    const shared = await memory.retrieve('invoice', {
      scope: { visibility: 'shared' },
      visibilityOf: (row) => (row.sessionId === 's2' ? 'shared' : 'private'),
    });
    expect(shared.ok).toBe(true);
    if (!shared.ok) return;
    expect(shared.items.map((item) => item.id)).toEqual([turnId('s2', 0)]);
    expect(shared.census).toEqual({ candidates: 3, admitted: 1, delivered: 1 });
    await expect(
      memory.retrieve('invoice', {
        scope: { visibility: 'shared' },
        policy: { read: () => 'allow' },
      }),
    ).rejects.toThrow(ScopeError);
  });
});

describe('answerEnvelope', () => {
  it('answers with the delivered evidence, a prompt digest and no citations when the option is off', async () => {
    const { memory, prompts } = await buildMemory({});
    const envelope = await memory.answerEnvelope('Where did I move in March?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('answered');
    expect(envelope.answer).toBe('Berlin');
    expect(envelope.citations).toEqual([]);
    expect(envelope.citationsEnabled).toBe(false);
    expect(envelope.citationVerdicts).toEqual([]);
    expect(envelope.citationCensus).toEqual({ ok: true, checked: 0, resolved: 0 });
    expect(envelope.evidence).toHaveLength(3);
    expect(envelope.promptDigest).toMatch(/^[0-9a-f]{16}$/);
    expect(envelope.retrieval).toEqual({ candidates: 3, admitted: 3, delivered: 3 });
    expect(envelope.route).toBe('flat');
    expect(envelope.asOf).toBe(NOW);
    expect(envelope.reason).toBeUndefined();
    expect(envelope.usage).toBeUndefined();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('CITATIONS:');
  });

  it('reports usage from the caller callback or the reader, with the caller taking precedence', async () => {
    const fromReader = await buildMemory({
      lastUsage: () => ({ promptTokens: 11, completionTokens: 3 }),
    });
    const readerEnvelope = await fromReader.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(readerEnvelope.usage).toEqual({ promptTokens: 11, completionTokens: 3 });

    const callerEnvelope = await fromReader.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
      usage: () => ({ promptTokens: 1 }),
    });
    expect(callerEnvelope.usage).toEqual({ promptTokens: 1 });

    const withoutUsage = await buildMemory({});
    const plain = await withoutUsage.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(plain.usage).toBeUndefined();
  });

  it('extracts, resolves and records verified citations when citations are on', async () => {
    const { memory, prompts } = await buildMemory({
      citations: true,
      reply: () => `Answer: Berlin [[#1|${'moved to Berlin'}]]`,
    });
    const envelope = await memory.answerEnvelope('Where did I move in March?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('answered');
    expect(envelope.answer).toBe('Berlin');
    expect(envelope.citationsEnabled).toBe(true);
    expect(envelope.citations).toEqual([
      { span: turnId('s1', 0), quote: 'moved to Berlin', offset: 33 },
    ]);
    expect(envelope.citationVerdicts).toHaveLength(1);
    expect(envelope.citationVerdicts[0]).toMatchObject({ index: 0, ok: true });
    expect(envelope.citationCensus).toEqual({ ok: true, checked: 1, resolved: 1 });
    expect(envelope.corpusFingerprint).toBeTruthy();
    expect(prompts[0]).toContain(CITATION_INSTRUCTION);
  });

  it('keeps unfaithful citations in the envelope under the report policy and refuses them under decline', async () => {
    const report = await buildMemory({
      citations: true,
      reply: () => 'Answer: Berlin [[not in the evidence]]',
    });
    const reported = await report.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(reported.status).toBe('answered');
    expect(reported.answer).toBe('Berlin');
    expect(reported.citations).toEqual([{ span: '', quote: 'not in the evidence' }]);
    expect(reported.citationVerdicts[0]).toMatchObject({ ok: false, refusal: 'quote-absent' });
    expect(reported.citationCensus).toMatchObject({ ok: false, refusal: 'quote-absent', index: 0 });

    const declined = await report.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
      citationPolicy: 'decline',
    });
    expect(declined.status).toBe('declined');
    expect(declined.reason).toBe('no-answer');
    expect(declined.answer).toBeUndefined();
    expect(declined.detail).toContain('citation verification failed');
    expect(declined.citationVerdicts).toHaveLength(1);
    expect(declined.corpusFingerprint).toBeTruthy();
  });

  it('surfaces corpus-moved through the census when the expected fingerprint differs', async () => {
    const { memory } = await buildMemory({
      citations: true,
      reply: () => 'Answer: Berlin [[#1|moved to Berlin]]',
    });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
      expectedCorpusFingerprint: 'expected-other',
    });
    expect(envelope.status).toBe('answered');
    expect(envelope.citationCensus).toMatchObject({
      ok: false,
      refusal: 'corpus-moved',
      index: null,
    });
    expect(envelope.citationVerdicts[0]).toMatchObject({ ok: false, refusal: 'corpus-moved' });
  });

  it('reports a reader abstention as abstained and a failing reader as a typed decline', async () => {
    const abstain = await buildMemory({
      citations: true,
      reply: () => 'INSUFFICIENT_EVIDENCE',
    });
    const abstained = await abstain.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(abstained.status).toBe('abstained');
    expect(abstained.reason).toBe('no-answer');
    expect(abstained.answer).toBeUndefined();
    expect(abstained.citations).toEqual([]);
    expect(abstained.citationsEnabled).toBe(true);
    expect(abstained.citationCensus).toEqual({ ok: true, checked: 0, resolved: 0 });

    const failing = await buildMemory({
      reply: () => {
        throw new Error('endpoint down');
      },
    });
    const failed = await failing.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(failed.status).toBe('declined');
    expect(failed.reason).toBe('provider-error');
    expect(failed.detail).toBe('endpoint down');
    expect(failed.evidence).toHaveLength(3);

    const failingString = await buildMemory({
      reply: () => {
        throw 'boom';
      },
    });
    const failedString = await failingString.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(failedString.reason).toBe('provider-error');
    expect(failedString.detail).toBe('boom');
  });

  it('declines with no reader call for no evidence, no scope, all-denied policy and a closed gate', async () => {
    const empty = await buildMemory({ turns: [] });
    const noEvidence = await empty.memory.answerEnvelope('anything', {
      scope: { visibility: 'private' },
    });
    expect(noEvidence).toMatchObject({
      status: 'declined',
      reason: 'no-evidence',
      evidence: [],
      retrieval: { candidates: 0, admitted: 0, delivered: 0 },
      promptDigest: null,
    });
    expect(empty.prompts).toHaveLength(0);

    const { memory, prompts } = await buildMemory({});
    const noScope = await memory.answerEnvelope('Where did I move?');
    expect(noScope).toMatchObject({ status: 'declined', reason: 'out-of-scope' });
    const denied = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'shared' },
    });
    expect(denied).toMatchObject({ status: 'declined', reason: 'policy-denied' });

    const gated = await buildMemory({
      gate: {
        retrievalThreshold: 0.5,
        valueFunction: (() => 0.2) as ValueFunction,
      },
      retrievalGateRoutes: ['flat'],
    });
    const closed = await gated.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(closed.status).toBe('declined');
    expect(closed.reason).toBe('below-threshold');
    expect(closed.detail).toBe(ANSWER_REFUSAL_MEANING['below-threshold']);
    expect(closed.evidence).toHaveLength(3);
    expect(gated.prompts).toHaveLength(0);
    expect(prompts).toHaveLength(0);
  });

  it('dispatches by capability and question type and forwards asOf, k and questionDate', async () => {
    const { memory } = await buildMemory({});
    const scope = { visibility: 'private' } as const;
    const mr = await memory.answerEnvelope('Where?', { scope, capability: 'MR', asOf: 42, k: 2 });
    expect(mr.route).toBe('multi-session');
    expect(mr.asOf).toBe(42);
    expect(mr.evidence).toHaveLength(2);
    expect(mr.retrieval).toEqual({ candidates: 3, admitted: 3, delivered: 2 });
    expect(memory.lastRoute()).toBe('multi-session');

    const assistant = await memory.answerEnvelope('Where?', {
      scope,
      questionType: 'single-session-assistant',
    });
    expect(assistant.route).toBe('assistant');
    const update = await memory.answerEnvelope('Where?', {
      scope,
      questionType: 'knowledge-update',
    });
    expect(update.route).toBe('knowledge-update');
    const preference = await memory.answerEnvelope('Where?', {
      scope,
      questionType: 'single-session-preference',
    });
    expect(preference.route).toBe('preference');
    const temporal = await memory.answerEnvelope('Where?', {
      scope,
      capability: 'TR',
      questionDate: '2023/06/01',
    });
    expect(temporal.route).toBe('temporal');
    const abstention = await memory.answerEnvelope('Where?', { scope, capability: 'ABS' });
    expect(abstention.route).toBe('abstention');
  });
});

describe('route-consistent abstention gate', () => {
  const CONTEXT: readonly string[] = TURNS.map((turn) => turn.text);
  const SESSIONS: readonly (readonly string[])[] = [
    TURNS.filter((turn) => turn.sessionId === 's1').map((turn) => turn.text),
    TURNS.filter((turn) => turn.sessionId === 's2').map((turn) => turn.text),
  ];

  const CASES: readonly {
    readonly route: TurnCapRoute;
    readonly label: string;
    readonly call: (
      memory: CortexMemory,
      context: string[],
      sessions: string[][],
    ) => Promise<string | null>;
  }[] = [
    {
      route: 'multi-session',
      label: 'answerSessions',
      call: (m, _c, s) => m.answerSessions('Where?', s),
    },
    {
      route: 'temporal',
      label: 'answerTemporal',
      call: (m, c, s) => m.answerTemporal('Where?', c, '2023/06/01', s),
    },
    { route: 'flat', label: 'answer', call: (m, c) => m.answer('Where?', c) },
    {
      route: 'knowledge-update',
      label: 'answerKnowledgeUpdate',
      call: (m, c, s) => m.answerKnowledgeUpdate('Where?', c, s),
    },
    {
      route: 'abstention',
      label: 'answerAbstention',
      call: (m, c, s) => m.answerAbstention('Where?', c, s),
    },
    {
      route: 'assistant',
      label: 'answerAssistant',
      call: (m, c, s) => m.answerAssistant('Where?', c, s),
    },
  ];

  for (const one of CASES) {
    it(`${one.route} (${one.label}): closed gate spends zero reader calls and declines below-threshold`, async () => {
      const { memory, prompts } = await buildMemory({
        gate: { retrievalThreshold: 0.5, valueFunction: (() => 0.2) as ValueFunction },
        retrievalGateRoutes: TURN_CAP_ROUTES,
      });
      const answer = await one.call(
        memory,
        [...CONTEXT],
        SESSIONS.map((s) => [...s]),
      );
      expect(answer).toBeNull();
      expect(prompts).toHaveLength(0);
      expect(memory.lastDeclineReason()).toBe('below-threshold');
      expect(memory.abstentionReasons().threshold).toBe(1);
    });

    it(`${one.route} (${one.label}): open gate consults the reader at most once`, async () => {
      const { memory, prompts } = await buildMemory({
        gate: { retrievalThreshold: 0, valueFunction: (() => 0.2) as ValueFunction },
        retrievalGateRoutes: TURN_CAP_ROUTES,
      });
      const answer = await one.call(
        memory,
        [...CONTEXT],
        SESSIONS.map((s) => [...s]),
      );
      expect(answer).toBe('Berlin');
      expect(prompts.length).toBeLessThanOrEqual(1);
      expect(prompts).toHaveLength(1);
      expect(memory.lastDeclineReason()).toBeNull();
    });

    it(`${one.route} (${one.label}): empty evidence spends zero reader calls`, async () => {
      const { memory, prompts } = await buildMemory({ retrievalGateRoutes: TURN_CAP_ROUTES });
      const answer = await one.call(memory, [], []);
      expect(answer).toBeNull();
      expect(prompts).toHaveLength(0);
      expect(memory.lastDeclineReason()).toBe('no-evidence');
    });
  }

  it('applies the preference answer on the flat route window', async () => {
    const { memory, prompts } = await buildMemory({
      gate: { retrievalThreshold: 0.5, valueFunction: (() => 0.2) as ValueFunction },
      retrievalGateRoutes: ['flat'],
    });
    expect(
      await memory.answerPreference(
        'Where?',
        [...CONTEXT],
        SESSIONS.map((s) => [...s]),
      ),
    ).toBeNull();
    expect(prompts).toHaveLength(0);
    expect(memory.lastDeclineReason()).toBe('below-threshold');
  });

  it('keeps the historical single-route reach when the option is absent', async () => {
    const { memory, prompts } = await buildMemory({
      gate: { retrievalThreshold: 0.5, valueFunction: (() => 0.2) as ValueFunction },
    });
    expect(
      await memory.answerAbstention(
        'Where?',
        [...CONTEXT],
        SESSIONS.map((s) => [...s]),
      ),
    ).toBeNull();
    expect(prompts).toHaveLength(0);
    expect(await memory.answer('Where?', [...CONTEXT])).toBe('Berlin');
    expect(prompts).toHaveLength(1);
  });

  it('refuses an unknown route name in retrievalGateRoutes at construction', async () => {
    await expect(buildMemory({ retrievalGateRoutes: ['nope' as TurnCapRoute] })).rejects.toThrow(
      /not one of the six routes/,
    );
  });
});

describe('public erasure token', () => {
  it('exports the acknowledgement literal from the package entry point', () => {
    expect(ERASURE_TOKEN).toBe('erase-permanently');
  });
});

describe('answerEnvelope option forwarding and usage on every terminal state', () => {
  const scope = { visibility: 'private' } as const;
  const usage = (): { promptTokens: number; completionTokens: number } => ({
    promptTokens: 7,
    completionTokens: 3,
  });

  it('forwards policy and visibilityOf to the retrieval contract', async () => {
    const { memory } = await buildMemory({});
    const envelope = await memory.answerEnvelope('invoice', {
      scope: { visibility: 'shared' },
      visibilityOf: () => 'shared',
      policy: { read: (row) => (row.sessionId === 's2' ? 'allow' : 'deny') },
    });
    expect(envelope.status).toBe('answered');
    expect(envelope.retrieval).toEqual({ candidates: 3, admitted: 1, delivered: 1 });
  });

  it('reports usage on an answered envelope carrying citations', async () => {
    const { memory } = await buildMemory({
      citations: true,
      reply: () => 'Answer: Berlin [[#1|moved to Berlin in March]]',
    });
    const envelope = await memory.answerEnvelope('Where did I move?', { scope, usage });
    expect(envelope.status).toBe('answered');
    expect(envelope.usage).toEqual({ promptTokens: 7, completionTokens: 3 });
  });

  it('reports usage when a citation decline rejects the answer', async () => {
    const { memory } = await buildMemory({
      citations: true,
      reply: () => 'Answer: Berlin [[| nothing here]]',
    });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope,
      citationPolicy: 'decline',
      usage,
    });
    expect(envelope.status).toBe('declined');
    expect(envelope.reason).toBe('no-answer');
    expect(envelope.usage).toEqual({ promptTokens: 7, completionTokens: 3 });
  });

  it('reports usage on an abstention and on a below-threshold decline', async () => {
    const abstain = await buildMemory({ citations: true, reply: () => 'INSUFFICIENT_EVIDENCE' });
    const abstained = await abstain.memory.answerEnvelope('Where did I move?', { scope, usage });
    expect(abstained.status).toBe('abstained');
    expect(abstained.usage).toEqual({ promptTokens: 7, completionTokens: 3 });

    const gated = await buildMemory({
      gate: { retrievalThreshold: 0.5, valueFunction: (() => 0.2) as ValueFunction },
      retrievalGateRoutes: ['flat'],
    });
    const closed = await gated.memory.answerEnvelope('Where did I move?', { scope, usage });
    expect(closed.status).toBe('declined');
    expect(closed.reason).toBe('below-threshold');
    expect(closed.usage).toEqual({ promptTokens: 7, completionTokens: 3 });
  });
});
