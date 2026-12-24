/**
 * The L2 record contract and its first producer.
 *
 * ## What these tests pin
 *
 * The extractive producer is the zero-cost shape `DESIGN-LAYERED-MEMORY.md` §7 refuses to price out
 * of existence: no model call, same bytes for the same input, provenance that names exactly the
 * turns it printed. So the tests pin three things a later model producer would be graded against:
 * the text never exceeds the declared ceiling, the provenance is exactly the printed turns, and the
 * producer is deterministic.
 *
 * The lazy wrapper is where a paid producer's mistakes become silent: a memo that shares entries
 * across prompt versions, a failed call that stays cached, or a record accepted with no provenance
 * would each let a reading say "layered" when the layer was empty. Each of those is a test, and
 * each refusal is checked on `kind` rather than on a message.
 *
 * The last tests walk the public entry, because a producer that exists in a module and cannot be
 * reached from `@agentix-e/cortex-memory` is the defect the package's own index comments warn of.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  LayerFailure,
  createLayerTrace,
  createLazySessionSummaries,
  extractiveProfiles,
  extractiveSessionSummary,
  type ProfileAtom,
  type SessionSummary,
  type SessionTurn,
} from '../index.js';
import { createTokenizer } from '@agentix-e/cortex-core';
import type { IsolationContext } from '@agentix-e/cortex-core/isolation';

const SCOPE = { userId: 'u1', agentId: 'a1', sessionId: 'sess-1' } as const;
const OTHER = { userId: 'u2', agentId: 'a1', sessionId: 'sess-1' } as const;

const TURNS: SessionTurn[] = [
  { id: 't1', content: '  I moved   to Lisbon on\n2023/05/21.  ' },
  { id: 't2', content: 'We discussed the lease.' },
  { id: 't3', content: 'The landlord asked for a deposit.' },
];

describe('extractiveSessionSummary', () => {
  it('joins turns in order until the character ceiling is met', () => {
    const summary = extractiveSessionSummary({
      sessionId: 's1',
      isolation: SCOPE,
      turns: TURNS,
      chars: 1000,
    });
    expect(summary.layer).toBe('l2');
    expect(summary.key).toBe('s1');
    expect(summary.producer).toBe('extractive');
    expect(summary.text).toBe(
      'I moved to Lisbon on 2023/05/21.\nWe discussed the lease.\nThe landlord asked for a deposit.',
    );
    expect(summary.sourceTurnIds).toEqual(['t1', 't2', 't3']);
    expect(summary.promptVersion).toBe('extractive-v1');
    expect(summary.tokenizerId).toMatch(/^cjk-/);
    expect(summary.tokenizerVersion).not.toBe('');
  });

  it('stops at the first turn that does not fit and never resumes after it', () => {
    const ceiling = 'I moved to Lisbon on 2023/05/21.\nWe discussed the lease.'.length;
    const summary = extractiveSessionSummary({
      sessionId: 's1',
      isolation: SCOPE,
      turns: TURNS,
      chars: ceiling,
    });
    expect(summary.text).toBe('I moved to Lisbon on 2023/05/21.\nWe discussed the lease.');
    expect(summary.sourceTurnIds).toEqual(['t1', 't2']);
    expect(summary.text.length).toBeLessThanOrEqual(ceiling);
  });

  it('clips the first turn when no turn fits whole, so the text is never empty', () => {
    const summary = extractiveSessionSummary({
      sessionId: 's1',
      isolation: SCOPE,
      turns: TURNS,
      chars: 10,
    });
    expect(summary.text).toBe('I moved to');
    expect(summary.sourceTurnIds).toEqual(['t1']);
    expect(summary.text.length).toBe(10);
  });

  it('skips blank turns but keeps the provenance of what it printed', () => {
    const turns: SessionTurn[] = [
      { id: 'blank', content: '   \n\t ' },
      { id: 'kept', content: 'Hello there.' },
    ];
    const summary = extractiveSessionSummary({
      sessionId: 's1',
      isolation: SCOPE,
      turns,
      chars: 100,
    });
    expect(summary.text).toBe('Hello there.');
    expect(summary.sourceTurnIds).toEqual(['kept']);
  });

  it('is deterministic and frozen', () => {
    const a = extractiveSessionSummary({
      sessionId: 's1',
      isolation: SCOPE,
      turns: TURNS,
      chars: 80,
    });
    const b = extractiveSessionSummary({
      sessionId: 's1',
      isolation: SCOPE,
      turns: TURNS,
      chars: 80,
    });
    expect(a).toEqual(b);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.sourceTurnIds)).toBe(true);
  });

  it('reports an injected prompt version and tokenizer identity', () => {
    const tokenizer = createTokenizer({ segmenter: null });
    const summary = extractiveSessionSummary({
      sessionId: 's1',
      isolation: SCOPE,
      turns: TURNS,
      chars: 100,
      promptVersion: 'extractive-v2',
      tokenizer,
    });
    expect(summary.promptVersion).toBe('extractive-v2');
    expect(summary.tokenizerId).toBe(tokenizer.id);
    expect(summary.tokenizerVersion).toBe(tokenizer.version);
  });

  it('refuses a session with no turns and a blank session id', () => {
    expect(() =>
      extractiveSessionSummary({ sessionId: 's1', isolation: SCOPE, turns: [], chars: 10 }),
    ).toThrow(/at least one turn/);
    expect(() =>
      extractiveSessionSummary({ sessionId: '  ', isolation: SCOPE, turns: TURNS, chars: 10 }),
    ).toThrow(/sessionId must not be blank/);
  });

  it('refuses a record without a full isolation scope', () => {
    expect(() =>
      extractiveSessionSummary({
        sessionId: 's1',
        turns: TURNS,
        chars: 10,
        isolation: { userId: 'u1', agentId: '', sessionId: 's1' },
      }),
    ).toThrow(/isolation agentId/);
  });

  it('refuses a ceiling that is not a positive integer', () => {
    for (const chars of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        extractiveSessionSummary({ sessionId: 's1', isolation: SCOPE, turns: TURNS, chars }),
      ).toThrow(/positive integer/);
    }
  });

  it('refuses a blank turn id and a session whose turns are all blank', () => {
    expect(() =>
      extractiveSessionSummary({
        sessionId: 's1',
        isolation: SCOPE,
        turns: [{ id: ' ', content: 'hi' }],
        chars: 10,
      }),
    ).toThrow(/turn id must not be blank/);
    expect(() =>
      extractiveSessionSummary({
        sessionId: 's1',
        isolation: SCOPE,
        turns: [{ id: 'a', content: '  ' }],
        chars: 10,
      }),
    ).toThrow(/non-blank turn/);
  });
});

describe('createLazySessionSummaries', () => {
  function producer(overrides: Partial<SessionSummary> = {}, calls?: SessionTurn[][]) {
    return vi.fn(
      async (request: {
        readonly sessionId: string;
        readonly turns: readonly SessionTurn[];
        readonly isolation: IsolationContext;
      }) => {
        calls?.push([...request.turns]);
        return {
          ...extractiveSessionSummary({
            sessionId: request.sessionId,
            isolation: request.isolation,
            turns: request.turns,
            chars: 1000,
          }),
          promptVersion: 'v1',
          ...overrides,
        };
      },
    );
  }

  it('memoises by session id and prompt version', async () => {
    const summarize = producer();
    const v1 = createLazySessionSummaries({ summarize, promptVersion: 'v1' });
    const first = await v1.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    const second = await v1.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    expect(second).toBe(first);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(v1.size()).toBe(1);

    const v2 = createLazySessionSummaries({ summarize, promptVersion: 'v1' });
    await v2.summaryOf({ sessionId: 's2', turns: TURNS, isolation: SCOPE });
    expect(summarize).toHaveBeenCalledTimes(2);

    const other = createLazySessionSummaries({
      summarize: producer({ promptVersion: 'v2' }),
      promptVersion: 'v2',
    });
    await other.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    expect(summarize).toHaveBeenCalledTimes(2);
    expect(v2.size()).toBe(1);
  });

  it('shares one in-flight call between concurrent requests for the same session', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const summarize = vi.fn(
      async (request: {
        readonly sessionId: string;
        readonly turns: readonly SessionTurn[];
        readonly isolation: IsolationContext;
      }) => {
        await gate;
        return {
          ...extractiveSessionSummary({
            sessionId: request.sessionId,
            isolation: request.isolation,
            turns: request.turns,
            chars: 100,
          }),
          promptVersion: 'v1',
        };
      },
    );
    const lazy = createLazySessionSummaries({ summarize, promptVersion: 'v1' });
    const a = lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    const b = lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    release();
    const [first, second] = await Promise.all([a, b]);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('does not memoise a failure, so a later question can retry the same session', async () => {
    const summarize = vi
      .fn()
      .mockRejectedValueOnce(new Error('upstream 503'))
      .mockImplementation(
        async (request: {
          readonly sessionId: string;
          readonly turns: readonly SessionTurn[];
          readonly isolation: IsolationContext;
        }) => ({
          ...extractiveSessionSummary({
            sessionId: request.sessionId,
            isolation: request.isolation,
            turns: request.turns,
            chars: 100,
          }),
          promptVersion: 'v1',
        }),
      );
    const lazy = createLazySessionSummaries({ summarize, promptVersion: 'v1' });
    await expect(
      lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({
      kind: 'provider',
      retryable: true,
    });
    expect(lazy.size()).toBe(0);
    const retried = await lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    expect(retried.key).toBe('s1');
    expect(summarize).toHaveBeenCalledTimes(2);
  });

  it('leaves an erased failure out of the memo even when it rejects later', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lazy = createLazySessionSummaries({
      summarize: async () => {
        await gate;
        throw new Error('late failure');
      },
      promptVersion: 'v1',
    });
    const pending = lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    expect(lazy.erase('s1')).toBe(1);
    release();
    await expect(pending).rejects.toMatchObject({ kind: 'provider' });
    expect(lazy.size()).toBe(0);
  });

  it('reports a spend cap as a non-retryable budget failure', async () => {
    const cap = new Error('spend cap reached: 0.01 plus 0 exceeds 0');
    cap.name = 'SpendCapExceededError';
    const lazy = createLazySessionSummaries({
      summarize: () => Promise.reject(cap),
      promptVersion: 'v1',
    });
    const failure = await lazy
      .summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE })
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(LayerFailure);
    expect(failure).toMatchObject({ kind: 'budget', layer: 'l2', retryable: false });
  });

  it('reports a thrown non-Error as a provider failure with a string detail', async () => {
    const lazy = createLazySessionSummaries({
      summarize: () => {
        throw 'boom';
      },
      promptVersion: 'v1',
    });
    await expect(
      lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({
      kind: 'provider',
      detail: 'boom',
    });
  });

  it('passes a LayerFailure from the producer through unchanged', async () => {
    const refusedFailure = new LayerFailure({
      kind: 'refused',
      layer: 'l2',
      retryable: false,
      detail: 'no',
    });
    const lazy = createLazySessionSummaries({
      summarize: () => Promise.reject(refusedFailure),
      promptVersion: 'v1',
    });
    await expect(lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE })).rejects.toBe(
      refusedFailure,
    );
  });

  it('reports a deadline as a retryable timeout', async () => {
    const summarize = vi.fn(
      (_request: unknown, signal: AbortSignal) =>
        new Promise<SessionSummary>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const lazy = createLazySessionSummaries({ summarize, promptVersion: 'v1', deadlineMs: 5 });
    await expect(
      lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({
      kind: 'timeout',
      retryable: true,
    });
  });

  it('honours a caller signal combined with a deadline', async () => {
    const summarize = vi.fn(
      (_request: unknown, signal: AbortSignal) =>
        new Promise<SessionSummary>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const lazy = createLazySessionSummaries({ summarize, promptVersion: 'v1', deadlineMs: 60_000 });
    const controller = new AbortController();
    const pending = lazy.summaryOf(
      { sessionId: 's1', turns: TURNS, isolation: SCOPE },
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('refuses a record with a wrong layer, key or prompt version', async () => {
    const cases: Partial<SessionSummary>[] = [
      { layer: 'l3' as unknown as 'l2' },
      { key: 'other' },
      { promptVersion: 'v0' },
      { isolation: { ...SCOPE, userId: 'someone-else' } },
      { isolation: undefined as unknown as typeof SCOPE },
      { isolation: 'nope' as unknown as typeof SCOPE },
    ];
    for (const override of cases) {
      const lazy = createLazySessionSummaries({
        summarize: producer(override),
        promptVersion: 'v1',
      });
      await expect(
        lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE }),
      ).rejects.toMatchObject({
        kind: 'refused',
        layer: 'l2',
      });
    }
  });

  it('refuses a record with empty provenance, an unknown turn or blank text', async () => {
    const cases: Partial<SessionSummary>[] = [
      { sourceTurnIds: [] },
      { sourceTurnIds: ['t1', 'ghost'] },
      { text: '   ' },
    ];
    for (const override of cases) {
      const lazy = createLazySessionSummaries({
        summarize: producer(override),
        promptVersion: 'v1',
      });
      const failure = await lazy
        .summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE })
        .catch((e: unknown) => e);
      expect(failure).toMatchObject({ kind: 'refused' });
    }
  });

  it('refuses a producer that returns nothing at all', async () => {
    const lazy = createLazySessionSummaries({
      summarize: () => null as unknown as SessionSummary,
      promptVersion: 'v1',
    });
    await expect(
      lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({
      kind: 'refused',
      detail: 'producer returned no record',
    });
  });

  it('refuses a blank session id on the request', async () => {
    const lazy = createLazySessionSummaries({ summarize: producer(), promptVersion: 'v1' });
    await expect(
      lazy.summaryOf({ sessionId: ' ', turns: TURNS, isolation: SCOPE }),
    ).rejects.toThrow(/sessionId must not be blank/);
  });

  it('refuses a record without the request scope and isolates memo entries by scope', async () => {
    const summarize = producer();
    const lazy = createLazySessionSummaries({ summarize, promptVersion: 'v1' });
    const first = await lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    const second = await lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: OTHER });
    expect(summarize).toHaveBeenCalledTimes(2);
    expect(first.isolation).toEqual(SCOPE);
    expect(second.isolation).toEqual(OTHER);
    expect(lazy.size()).toBe(2);
    expect(lazy.erase('s1')).toBe(2);

    await expect(
      lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: { userId: '' } as never }),
    ).rejects.toMatchObject({ kind: 'refused', layer: 'l2', retryable: false });
  });

  it('normalises the scope fields and keeps the record frozen', () => {
    const summary = extractiveSessionSummary({
      sessionId: 's1',
      turns: TURNS,
      chars: 100,
      isolation: { ...SCOPE, teamId: '  team-a  ', taskId: 'task-1' },
    });
    expect(summary.isolation).toEqual({ ...SCOPE, teamId: 'team-a', taskId: 'task-1' });
    expect(Object.isFrozen(summary.isolation)).toBe(true);
  });

  it('validates its options at construction', () => {
    expect(() => createLazySessionSummaries({ summarize: producer(), promptVersion: ' ' })).toThrow(
      /promptVersion must not be blank/,
    );
    expect(() =>
      createLazySessionSummaries({ summarize: producer(), promptVersion: 'v1', deadlineMs: 0 }),
    ).toThrow(/deadlineMs/);
    expect(() =>
      createLazySessionSummaries({
        summarize: producer(),
        promptVersion: 'v1',
        costPerCallCny: -1,
      }),
    ).toThrow(/costPerCallCny/);
    expect(() =>
      createLazySessionSummaries({
        summarize: producer(),
        promptVersion: 'v1',
        costPerCallCny: Number.NaN,
      }),
    ).toThrow(/costPerCallCny/);
  });

  it('erases one session across prompt versions and leaves others held', async () => {
    const summarize = producer();
    const lazy = createLazySessionSummaries({ summarize, promptVersion: 'v1' });
    await lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    await lazy.summaryOf({ sessionId: 's2', turns: TURNS, isolation: SCOPE });
    expect(lazy.erase('s1')).toBe(1);
    expect(lazy.size()).toBe(1);
    expect(lazy.erase('s1')).toBe(0);
    await lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    expect(summarize).toHaveBeenCalledTimes(3);
  });
});

const makeSummaryProducer = (overrides: Partial<SessionSummary> = {}) =>
  vi.fn(
    async (request: {
      readonly sessionId: string;
      readonly turns: readonly SessionTurn[];
      readonly isolation: IsolationContext;
    }) => ({
      ...extractiveSessionSummary({
        sessionId: request.sessionId,
        isolation: request.isolation,
        turns: request.turns,
        chars: 1000,
      }),
      promptVersion: 'v1',
      ...overrides,
    }),
  );

describe('provenance digest on the L2 record', () => {
  it('reports the digest of the extractive rule, never the text', () => {
    const summary = extractiveSessionSummary({
      sessionId: 's1',
      isolation: SCOPE,
      turns: TURNS,
      chars: 100,
    });
    expect(summary.promptDigest).toMatch(/^[0-9a-f]{16}$/);
    expect(summary.promptDigest).toBe(
      extractiveSessionSummary({ sessionId: 's2', isolation: SCOPE, turns: TURNS, chars: 50 })
        .promptDigest,
    );
  });

  it('refuses a producer record without a prompt digest', async () => {
    const lazy = createLazySessionSummaries({
      summarize: makeSummaryProducer({ promptDigest: '' }),
      promptVersion: 'v1',
    });
    await expect(
      lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({ kind: 'refused', detail: /prompt digest/ });
  });
});

describe('extractiveProfiles', () => {
  const ATOMS: ProfileAtom[] = [
    { id: 'a1', kind: 'identity', text: '  Lives   in Lisbon. ', sourceTurnIds: ['t1'] },
    { id: 'a2', kind: 'preference', text: 'Prefers window seats.', sourceTurnIds: ['t2'] },
    { id: 'a3', kind: 'identity', text: 'Works on compilers.', sourceTurnIds: ['t1', 't3'] },
    { id: 'a4', kind: 'other', text: 'Ignored kind.', sourceTurnIds: ['t4'] },
  ];

  it('folds declared kinds in order, deduplicates provenance and records atom ids', () => {
    const profiles = extractiveProfiles({
      isolation: SCOPE,
      atoms: ATOMS,
      kinds: ['identity', 'preference'],
      chars: 200,
    });
    expect(profiles).toHaveLength(2);
    expect(profiles[0]).toMatchObject({
      layer: 'l3',
      key: 'identity',
      text: 'Lives in Lisbon.\nWorks on compilers.',
      sourceTurnIds: ['t1', 't3'],
      sourceAtomIds: ['a1', 'a3'],
      promptVersion: 'profile-fold-v1',
      producer: 'fold',
    });
    expect(profiles[1]?.sourceTurnIds).toEqual(['t2']);
    expect(Object.isFrozen(profiles)).toBe(true);
    expect(Object.isFrozen(profiles[0])).toBe(true);
    expect(profiles[0]?.promptDigest).toMatch(/^[0-9a-f]{16}$/);
    expect(profiles[0]?.isolation).toEqual(SCOPE);
  });

  it('stops at the ceiling, skips blank atoms and skips kinds with no usable atom', () => {
    const profiles = extractiveProfiles({
      isolation: SCOPE,
      atoms: [
        { id: 'a1', kind: 'identity', text: 'One.', sourceTurnIds: ['t1'] },
        { id: 'b', kind: 'identity', text: '   ', sourceTurnIds: ['t2'] },
        { id: 'a2', kind: 'identity', text: 'Two is longer.', sourceTurnIds: ['t3'] },
      ],
      kinds: ['identity', 'missing'],
      chars: 8,
    });
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.text).toBe('One.');
    expect(profiles[0]?.sourceAtomIds).toEqual(['a1']);
    expect(
      extractiveProfiles({ isolation: SCOPE, atoms: [], kinds: ['identity'], chars: 10 }),
    ).toEqual([]);
  });

  it('reports an injected prompt version and tokenizer identity', () => {
    const tokenizer = createTokenizer({ segmenter: null });
    const [profile] = extractiveProfiles({
      isolation: SCOPE,
      atoms: ATOMS,
      kinds: ['identity'],
      chars: 100,
      promptVersion: 'profile-fold-v2',
      tokenizer,
    });
    expect(profile?.promptVersion).toBe('profile-fold-v2');
    expect(profile?.tokenizerId).toBe(tokenizer.id);
    expect(profile?.tokenizerVersion).toBe(tokenizer.version);
  });

  it('refuses bad ceilings, declarations, atom ids and provenance', () => {
    const base = { isolation: SCOPE, atoms: ATOMS, kinds: ['identity'], chars: 100 };
    expect(() => extractiveProfiles({ ...base, chars: 0 })).toThrow(/positive integer/);
    expect(() => extractiveProfiles({ ...base, kinds: [] })).toThrow(/at least one atom kind/);
    expect(() => extractiveProfiles({ ...base, kinds: ['identity', 'identity'] })).toThrow(
      /declared twice/,
    );
    expect(() => extractiveProfiles({ ...base, kinds: [' '] })).toThrow(/kind must not be blank/);
    expect(() =>
      extractiveProfiles({
        ...base,
        atoms: [{ id: ' ', kind: 'identity', text: 'x', sourceTurnIds: ['t'] }],
      }),
    ).toThrow(/atom id must not be blank/);
    expect(() =>
      extractiveProfiles({
        ...base,
        atoms: [{ id: 'a1', kind: 'identity', text: 'x', sourceTurnIds: [] }],
      }),
    ).toThrow(/no provenance/);
    expect(() => extractiveProfiles({ ...base, isolation: { userId: 'u1' } as never })).toThrow(
      /isolation agentId/,
    );
  });
});

describe('layer trace wiring in the lazy memo', () => {
  it('admits against the quota, records a content-free event and reports usage', async () => {
    const events: unknown[] = [];
    const trace = createLayerTrace({ onEvent: (event) => events.push(event) });
    const lazy = createLazySessionSummaries({
      summarize: makeSummaryProducer(),
      promptVersion: 'v1',
      trace,
    });
    const summary = await lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    expect(trace.usage()).toEqual({
      calls: 1,
      chars: TURNS.reduce((total, turn) => total + turn.content.length, 0),
      costCny: 0,
    });
    expect(events).toEqual([
      {
        layer: 'l2',
        producer: 'summary',
        outcome: 'ok',
        durationMs: expect.any(Number),
        chars: summary.text.length,
        retryable: null,
      },
    ]);
    expect(JSON.stringify(events)).not.toContain('Lisbon');
  });

  it('charges the declared per-call cost to the trace and refuses past the CNY ceiling', async () => {
    const trace = createLayerTrace({ quota: { maxCostCny: 1 } });
    const summarize = vi.fn(makeSummaryProducer());
    const lazy = createLazySessionSummaries({
      summarize,
      promptVersion: 'v1',
      trace,
      costPerCallCny: 0.6,
    });
    await lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    expect(trace.usage().costCny).toBeCloseTo(0.6, 10);
    await expect(
      lazy.summaryOf({ sessionId: 's2', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({ kind: 'budget', retryable: false });
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it('refuses a call over the quota before the producer runs', async () => {
    const summarize = vi.fn(makeSummaryProducer());
    const trace = createLayerTrace({ quota: { maxCalls: 1 } });
    const lazy = createLazySessionSummaries({ summarize, promptVersion: 'v1', trace });
    await lazy.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE });
    await expect(
      lazy.summaryOf({ sessionId: 's2', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({ kind: 'budget', layer: 'l2', retryable: false });
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(trace.usage().calls).toBe(1);
  });

  it('records the failure kind when the producer throws or returns a refused record', async () => {
    const trace = createLayerTrace();
    const failing = createLazySessionSummaries({
      summarize: () => {
        throw new Error('upstream down');
      },
      promptVersion: 'v1',
      trace,
    });
    await expect(
      failing.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({ kind: 'provider' });

    const refusing = createLazySessionSummaries({
      summarize: makeSummaryProducer({ text: '' }),
      promptVersion: 'v1',
      trace,
    });
    await expect(
      refusing.summaryOf({ sessionId: 's1', turns: TURNS, isolation: SCOPE }),
    ).rejects.toMatchObject({ kind: 'refused' });
    expect(trace.events().map((event) => [event.outcome, event.retryable])).toEqual([
      ['provider', true],
      ['refused', false],
    ]);
  });
});
