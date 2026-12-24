/**
 * The L2 scene navigation block: labels, clipping, ceiling, failures and the composition factory.
 *
 * Every case drives `createSceneNavigation` through its public entry with a scripted producer, so the
 * memo, the quota and the block are measured without a provider call. The last group answers one
 * question a reader of the artifact will ask: does the block change the evidence? It must not -- the
 * treatment is additive, and the test compares the two prompts byte for byte below the block.
 */
import { describe, expect, it } from 'vitest';
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';
import type { IsolationContext } from '@agentix-e/cortex-core/isolation';
import {
  createL2SceneNavigation,
  createLazySessionSummaries,
  createSceneNavigation,
  L2_SUMMARY_GUARD_CNY,
  LayerFailure,
  SCENE_NAVIGATION_HEADER,
  sessionKeyOf,
} from '../index.js';
import { CortexMemory } from '../memory.js';
import type { AdmittedTurn } from '../admission.js';
import type { AdmittedSession } from '../sessionize.js';

const ISOLATION: IsolationContext = { userId: 'u1', agentId: 'a1', sessionId: 's1' };

function turn(id: string, content: string): AdmittedTurn {
  return {
    id,
    content,
    value: 0.5,
    confidence: 0.5,
    source: 'user',
    sourceTrust: 0.5,
    type: 'episodic',
    tags: [],
    createdAt: 0,
    lastAccessedAt: 0,
    stability: 1,
    difficulty: 5,
    reads: 0,
    ordinal: 0,
  };
}

function session(index: number, turns: AdmittedTurn[]): AdmittedSession {
  return { index, size: turns.length, turns };
}

/** A lazy facade whose producer is scripted per session key. */
function scripted(reply: (key: string, call: number) => string | (() => Promise<string>)): {
  lazy: ReturnType<typeof createLazySessionSummaries>;
  calls: string[];
} {
  const calls: string[] = [];
  let n = 0;
  const lazy = createLazySessionSummaries({
    promptVersion: 'test-v1',
    summarize: async (request) => {
      n += 1;
      calls.push(request.sessionId);
      const text = reply(request.sessionId, n);
      const produced = typeof text === 'function' ? await text() : text;
      return {
        layer: 'l2',
        key: request.sessionId,
        text: produced,
        sourceTurnIds: request.turns.map((t) => t.id),
        promptVersion: 'test-v1',
        promptDigest: 'digest',
        isolation: request.isolation,
        tokenizerId: 'test',
        tokenizerVersion: '1',
        producer: 'extractive',
      };
    },
  });
  return { lazy, calls };
}

function fakeLlm(reply: string): { llm: LLM; prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    llm: {
      complete: async (prompt: string, _opts?: CompleteOptions) => {
        prompts.push(prompt);
        return reply;
      },
      completeStructured: async <T>(_p: string, _s: JsonSchema): Promise<T> => {
        throw new Error('unused');
      },
    },
  };
}

describe('createSceneNavigation', () => {
  it('names the session key by content and separates different conversations', () => {
    const a = sessionKeyOf([{ content: 'hello' }, { content: 'world' }]);
    const b = sessionKeyOf([{ content: 'hello' }, { content: 'world' }]);
    const c = sessionKeyOf([{ content: 'hello' }, { content: 'there' }]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.startsWith('session-')).toBe(true);
  });

  it('refuses a non-positive ceiling or concurrency at construction', () => {
    const { lazy } = scripted(() => 'x');
    expect(() =>
      createSceneNavigation({ summarize: lazy, isolation: ISOLATION, lineChars: 0 }),
    ).toThrow('lineChars');
    expect(() =>
      createSceneNavigation({ summarize: lazy, isolation: ISOLATION, blockChars: 1.5 }),
    ).toThrow('blockChars');
    expect(() =>
      createSceneNavigation({ summarize: lazy, isolation: ISOLATION, concurrency: 0 }),
    ).toThrow('concurrency');
  });

  it('returns no block when the evidence carries no session and asks nothing', async () => {
    const { lazy, calls } = scripted(() => 'never');
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION });
    const block = await nav.describe({
      sessions: [session(0, [turn('t1', 'alpha')])],
      carried: [turn('other', 'not this one')],
    });
    expect(block).toBe('');
    expect(calls).toEqual([]);
    expect(nav.census().questions).toBe(0);
  });

  it('prints one labelled line per delivered session in input order', async () => {
    const { lazy } = scripted(() => 'a summary');
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION });
    const s0 = session(0, [turn('a', 'first session')]);
    const s1 = session(1, [turn('b', 'second session')]);
    const s2 = session(2, [turn('c', 'third session')]);
    const block = await nav.describe({
      sessions: [s0, s1, s2],
      carried: [s2.turns[0]!, s0.turns[0]!],
    });
    // The third session carries no delivered turn, so it earns no line, and the labels are the renderer's
    // `index + 1` rather than positions in the delivered subset: the middle session is `Session 3`.
    expect(block).toBe(`${SCENE_NAVIGATION_HEADER}\nSession 1: a summary\nSession 3: a summary`);
    const census = nav.census();
    expect(census).toMatchObject({ questions: 1, sessions: 2, lines: 2, dropped: 0, reused: 0 });
    expect(census.producer).toBe('unknown');
  });

  it('collapses whitespace and clips a line with an ellipsis on code points', async () => {
    const long = `${'word '.repeat(60)}end`;
    const { lazy } = scripted((_key) => `line one\n\n  line\ttwo ${long}`);
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION, lineChars: 30 });
    const s0 = session(0, [turn('a', 'x')]);
    const block = await nav.describe({ sessions: [s0], carried: s0.turns });
    const line = block.split('\n')[1]!;
    expect(line.startsWith('Session 1: line one line two ')).toBe(true);
    expect(line.endsWith('…')).toBe(true);
    // `Session 1: ` is 11 characters and the clip keeps lineChars - 1 code points plus the ellipsis.
    expect(Array.from(line).length).toBe(11 + 30);
    expect(Array.from(line).some((ch) => ch === '\n' || ch === '\t')).toBe(false);
  });

  it('stops at the block ceiling and counts the lines it dropped', async () => {
    const { lazy } = scripted(() => 'y'.repeat(40));
    // Header 17 + newline + `Session 1: ` (11) + 40 = 69 fits one line but not two (69 + 53 > 100).
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION, blockChars: 100 });
    const s0 = session(0, [turn('a', 'x')]);
    const s1 = session(1, [turn('b', 'x')]);
    const block = await nav.describe({ sessions: [s0, s1], carried: [...s0.turns, ...s1.turns] });
    expect(block.split('\n')).toHaveLength(2);
    expect(nav.census()).toMatchObject({ lines: 1, dropped: 1 });
  });

  it('returns no block and counts each failure kind when every session fails', async () => {
    const kinds: Array<() => Error> = [
      () => new LayerFailure({ kind: 'timeout', layer: 'l2', retryable: true, detail: 'slow' }),
      () => new LayerFailure({ kind: 'budget', layer: 'l2', retryable: false, detail: 'cap' }),
      () => new LayerFailure({ kind: 'refused', layer: 'l2', retryable: false, detail: 'blank' }),
      () => new Error('socket closed'),
    ];
    let index = 0;
    const lazy = createLazySessionSummaries({
      promptVersion: 'test-v1',
      summarize: async () => {
        const error = kinds[index % kinds.length]!;
        index += 1;
        throw error();
      },
    });
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION });
    const sessions = kinds.map((_kind, at) => session(at, [turn(`t${at}`, `content ${at}`)]));
    const block = await nav.describe({
      sessions,
      carried: sessions.flatMap((s) => s.turns),
    });
    expect(block).toBe('');
    const census = nav.census();
    expect(census.lines).toBe(0);
    expect(census.failures).toEqual({ timeout: 1, budget: 1, refused: 1, provider: 1 });
    expect(census.sessions).toBe(4);
  });

  it('counts a plain producer error as a provider failure', async () => {
    const nav = createSceneNavigation({
      summarize: {
        summaryOf: async () => {
          throw new Error('socket closed');
        },
        size: () => 0,
        erase: () => 0,
      },
      isolation: ISOLATION,
    });
    const s0 = session(0, [turn('a', 'x')]);
    expect(await nav.describe({ sessions: [s0], carried: s0.turns })).toBe('');
    expect(nav.census().failures.provider).toBe(1);
  });

  it('serves a repeated conversation from the memo and counts it as reused', async () => {
    const { lazy, calls } = scripted(() => 'same text');
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION });
    const s0 = session(0, [turn('a', 'shared conversation')]);
    const first = await nav.describe({ sessions: [s0], carried: s0.turns });
    const second = await nav.describe({ sessions: [s0], carried: s0.turns });
    expect(first).toBe(second);
    expect(calls).toHaveLength(1);
    expect(nav.census()).toMatchObject({ questions: 2, sessions: 2, lines: 2, reused: 1 });
  });

  it('bounds requests in flight and keeps the lines in session order', async () => {
    let inFlight = 0;
    let peak = 0;
    const lazy = createLazySessionSummaries({
      promptVersion: 'test-v1',
      summarize: async (request) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        inFlight -= 1;
        return {
          layer: 'l2',
          key: request.sessionId,
          text: `summary of ${request.turns[0]!.content}`,
          sourceTurnIds: [request.turns[0]!.id],
          promptVersion: 'test-v1',
          promptDigest: 'digest',
          isolation: request.isolation,
          tokenizerId: 'test',
          tokenizerVersion: '1',
          producer: 'extractive',
        };
      },
    });
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION, concurrency: 2 });
    const sessions = Array.from({ length: 6 }, (_v, at) =>
      session(at, [turn(`t${at}`, `topic ${at}`)]),
    );
    const block = await nav.describe({
      sessions,
      carried: sessions.flatMap((s) => s.turns),
    });
    expect(peak).toBeLessThanOrEqual(2);
    const lines = block.split('\n').slice(1);
    expect(lines.map((line) => line.split(':')[0])).toEqual([
      'Session 1',
      'Session 2',
      'Session 3',
      'Session 4',
      'Session 5',
      'Session 6',
    ]);
  });
});

describe('createL2SceneNavigation', () => {
  it('runs the extractive producer with no model call and zero cost', async () => {
    const nav = createL2SceneNavigation({
      producer: 'extractive',
      isolation: ISOLATION,
      lineChars: 400,
    });
    expect(nav.census().producer).toBe('extractive');
    const s0 = session(0, [
      turn('a', 'I moved to Lisbon in May 2023.'),
      turn('b', 'The rent is 900.'),
    ]);
    const block = await nav.describe({ sessions: [s0], carried: s0.turns });
    expect(block).toContain(`${SCENE_NAVIGATION_HEADER}\nSession 1: `);
    expect(block).toContain('I moved to Lisbon in May 2023.');
    const census = nav.census();
    expect(census.usage.costCny).toBe(0);
    expect(census.failures).toEqual({ timeout: 0, budget: 0, provider: 0, refused: 0 });
  });

  it('refuses the model producer without an injected llm and model name', () => {
    expect(() =>
      createL2SceneNavigation({ producer: 'model', isolation: ISOLATION, model: 'deepseek-chat' }),
    ).toThrow('llm');
    expect(() =>
      createL2SceneNavigation({
        producer: 'model',
        isolation: ISOLATION,
        llm: fakeLlm('x').llm,
        model: '  ',
      }),
    ).toThrow('model');
  });

  it('summarises with the injected model, charges the guard rate and reports its usage', async () => {
    const { llm, prompts } = fakeLlm('A note about Lisbon and rent.');
    const nav = createL2SceneNavigation({
      producer: 'model',
      llm,
      model: 'deepseek-chat',
      isolation: ISOLATION,
      lineChars: 200,
    });
    const s0 = session(0, [turn('a', 'I moved to Lisbon in May 2023.')]);
    const block = await nav.describe({ sessions: [s0], carried: s0.turns });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('I moved to Lisbon in May 2023.');
    expect(block).toContain('Session 1: A note about Lisbon and rent.');
    const census = nav.census();
    expect(census.usage.calls).toBe(1);
    expect(census.usage.costCny).toBeCloseTo(L2_SUMMARY_GUARD_CNY, 10);
  });

  it('refuses beyond the call ceiling and counts the refusal as budget', async () => {
    const { llm } = fakeLlm('a summary');
    const nav = createL2SceneNavigation({
      producer: 'model',
      llm,
      model: 'deepseek-chat',
      isolation: ISOLATION,
      maxCalls: 1,
    });
    const s0 = session(0, [turn('a', 'first')]);
    const s1 = session(1, [turn('b', 'second')]);
    const block = await nav.describe({ sessions: [s0, s1], carried: [...s0.turns, ...s1.turns] });
    expect(block.split('\n')).toEqual([SCENE_NAVIGATION_HEADER, 'Session 1: a summary']);
    expect(nav.census().failures.budget).toBe(1);
    expect(nav.census().usage.calls).toBe(1);
  });

  it('honours the CNY ceiling through the declared per-call reservation', async () => {
    const { llm } = fakeLlm('a summary');
    const nav = createL2SceneNavigation({
      producer: 'model',
      llm,
      model: 'deepseek-chat',
      isolation: ISOLATION,
      maxCalls: 100,
      maxCostCny: 1,
      costPerCallCny: 0.6,
    });
    const s0 = session(0, [turn('a', 'first')]);
    const s1 = session(1, [turn('b', 'second')]);
    const s2 = session(2, [turn('c', 'third')]);
    await nav.describe({
      sessions: [s0, s1, s2],
      carried: [...s0.turns, ...s1.turns, ...s2.turns],
    });
    const census = nav.census();
    expect(census.lines).toBe(1);
    expect(census.failures.budget).toBe(2);
    expect(Number(census.usage.costCny.toFixed(6))).toBe(0.6);
  });

  it('clamps the block to a per-call ceiling and skips a line that no longer fits', async () => {
    const { lazy } = scripted((_key, call) => (call === 1 ? 'a summary' : 'b summary'));
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION });
    const s0 = session(0, [turn('a', 'first')]);
    const s1 = session(1, [turn('b', 'second')]);
    const block = await nav.describe({
      sessions: [s0, s1],
      carried: [...s0.turns, ...s1.turns],
      maxChars: 40,
    });
    expect(block.split('\n')).toEqual([SCENE_NAVIGATION_HEADER, 'Session 1: a summary']);
    expect(nav.census().lines).toBe(1);
    expect(nav.census().dropped).toBe(1);
  });

  it('prints nothing and asks nothing when the per-call ceiling cannot hold the header', async () => {
    const { lazy, calls } = scripted(() => 'never asked');
    const nav = createSceneNavigation({ summarize: lazy, isolation: ISOLATION });
    const s0 = session(0, [turn('a', 'first')]);
    const block = await nav.describe({
      sessions: [s0],
      carried: [...s0.turns],
      maxChars: SCENE_NAVIGATION_HEADER.length - 1,
    });
    expect(block).toBe('');
    expect(calls).toEqual([]);
    expect(nav.census().questions).toBe(0);
  });
});

describe('CortexMemory with l2Summaries', () => {
  const GATE = {
    threshold: 0,
    retrievalThreshold: 0,
    sessionBudget: Number.POSITIVE_INFINITY,
    sourceTrust: 0.5,
  } as const;
  const NOW = 1_759_470_000_000;

  async function promptFor(
    l2?: ReturnType<typeof createSceneNavigation>,
    maxPromptChars?: number,
    sessions: string[][] = [['I moved to Lisbon in May 2023.'], ['Rent is 900 euro a month.']],
  ): Promise<string> {
    const seen: string[] = [];
    const llm: LLM = {
      complete: async (prompt: string) => {
        seen.push(prompt);
        return 'Answer: Lisbon';
      },
      completeStructured: async () => {
        throw new Error('unused');
      },
    };
    const memory = new CortexMemory({
      llm,
      now: NOW,
      name: 'cortex-memory',
      gate: { ...GATE },
      ...(maxPromptChars === undefined ? {} : { maxPromptChars }),
      ...(l2 === undefined ? {} : { l2Summaries: l2 }),
    });
    await memory.answerSessions('Where did the user move?', sessions);
    expect(seen).toHaveLength(1);
    return seen[0]!;
  }

  it('prepends the block above unchanged evidence and leaves the off prompt byte for byte', async () => {
    const control = await promptFor();
    expect(control.startsWith('EVIDENCE:')).toBe(true);
    const nav = createL2SceneNavigation({
      producer: 'extractive',
      isolation: ISOLATION,
      lineChars: 200,
    });
    const treated = await promptFor(nav);
    expect(treated.startsWith(`${SCENE_NAVIGATION_HEADER}\n`)).toBe(true);
    // Everything after the block is the control's prompt exactly: the evidence selection, the question
    // and the instruction are untouched, which is the additive contract of the block.
    const [block, ...rest] = treated.split('\n\n');
    expect(block!.startsWith(SCENE_NAVIGATION_HEADER)).toBe(true);
    expect(rest.join('\n\n')).toBe(control);
    expect(block).toContain('Session 1: ');
    expect(nav.census().questions).toBe(1);
  });

  it('leaves the prompt byte-identical when every summary is refused', async () => {
    const control = await promptFor();
    const failing = createSceneNavigation({
      summarize: {
        summaryOf: async () => {
          throw new LayerFailure({
            kind: 'provider',
            layer: 'l2',
            retryable: true,
            detail: 'down',
          });
        },
        size: () => 0,
        erase: () => 0,
      },
      isolation: ISOLATION,
    });
    expect(await promptFor(failing)).toBe(control);
    expect(failing.census().failures.provider).toBe(2);
  });

  it('charges the block to the route room so the delivered prompt fits maxPromptChars', async () => {
    const ROOM = 700;
    const sessions = [
      ['I moved to Lisbon in May 2023.'],
      [`The lease runs for ${'many '.repeat(200)}pages.`],
    ];
    const control = await promptFor(undefined, ROOM, sessions);
    expect(control.length).toBeLessThanOrEqual(ROOM);
    const nav = createL2SceneNavigation({
      producer: 'extractive',
      isolation: ISOLATION,
      lineChars: 80,
      blockChars: 120,
    });
    const treated = await promptFor(nav, ROOM, sessions);
    expect(treated.length).toBeLessThanOrEqual(ROOM);
    expect(treated.startsWith(`${SCENE_NAVIGATION_HEADER}\n`)).toBe(true);
    const [block, ...rest] = treated.split('\n\n');
    expect(block).toContain('Session 1: ');
    // The room the block spent is no longer available to the evidence.
    expect(rest.join('\n\n').length).toBeLessThan(control.length);
  });

  it('answers on the control prompt when every summary fails under a room', async () => {
    const ROOM = 700;
    const control = await promptFor(undefined, ROOM);
    const failing = createSceneNavigation({
      summarize: {
        summaryOf: async () => {
          throw new LayerFailure({
            kind: 'provider',
            layer: 'l2',
            retryable: true,
            detail: 'down',
          });
        },
        size: () => 0,
        erase: () => 0,
      },
      isolation: ISOLATION,
      blockChars: 120,
    });
    expect(await promptFor(failing, ROOM)).toBe(control);
    expect(failing.census().questions).toBe(1);
  });
});
