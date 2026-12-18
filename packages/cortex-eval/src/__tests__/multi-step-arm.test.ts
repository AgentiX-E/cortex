/**
 * The multi-step arm: parity at zero steps, intervention on one route only, and the verdict rule.
 *
 * The fixture uses a deterministic fake retrieval and a one-call reader so every assertion names a
 * property of the arm rather than of a provider: the zero-step wrapper must reproduce the base
 * arm's answer and prompt, the one-step wrapper must exercise the loop only on `answerSessions`,
 * and the evaluator must refuse adoption on any bar it did not clear.
 */
import { describe, expect, it } from 'vitest';
import type { LLM } from '@agentix-e/cortex-core';
import type { AgentTrace, Renderer, Retrieval } from '@agentix-e/cortex-ai/agent';
import {
  MULTI_STEP_BAR,
  assertMultiStepInstrumented,
  evaluateMultiStepArm,
  summarizeMultiStepTraces,
  withMultiStep,
  type MultiStepPairedReading,
} from '../multi-step-arm.js';
import { cortextMemoryArmOptions, toMemoryArmConfig } from '../bench-memory-arm.js';
import type { Answer, MemorySystem, SessionAwareMemorySystem } from '../types.js';

const QUESTION = 'what did the user say about the move?';
const SESSIONS = [['user: I moved to Berlin.', 'assistant: noted'], ['user: I live there now.']];

function traceWith(queries: number, added: readonly number[], promptChars = 100): AgentTrace {
  return {
    steps: [
      {
        step: 0,
        action: 'seed',
        query: QUESTION,
        hits: [0],
        added: [0],
        repeated: [],
        promptChars: 0,
        note: null,
      },
      ...added.map((count, index) => ({
        step: index + 1,
        action: 'search' as const,
        query: `query-${index}`,
        hits: Array.from({ length: count }, (_, i) => i + 1),
        added: Array.from({ length: count }, (_, i) => i + 1),
        repeated: [],
        promptChars,
        note: null,
      })),
    ],
    stop: queries > 0 ? 'step-limit' : 'answered',
    calls: queries,
    queries,
    promptChars,
    selected: [0],
    corpusTurns: 3,
  };
}

function fakeRetrieval(): Retrieval {
  return {
    turns: 3,
    search: async (query) =>
      query === QUESTION
        ? [{ turn: 0, score: 0.9 }]
        : [
            { turn: 1, score: 0.8 },
            { turn: 2, score: 0.7 },
          ],
    read: (turn) => `turn-${String(turn)}`,
    session: (turn) => [turn],
  };
}

const renderer: Renderer<{ readonly tag: string }> = ({ question, turns, ordered, config }) => ({
  prompt: `${config.tag}|${question}|${ordered.map((id) => turns[id] ?? '').join(';')}`,
  evidenceChars: 42,
  carried: ordered.map((ordinal) => ({ ordinal })),
});

function baseSystem(prompt = 'BASE_PROMPT'): SessionAwareMemorySystem & {
  lastPromptText: () => string | null;
  lastRawOutput: () => string | null;
  lastRetrievedContext: () => readonly string[] | null;
} {
  let lastPrompt: string | null = prompt;
  const lastRaw: string | null = 'base raw';
  const lastRetrieved: readonly string[] | null = ['base turn'];
  return {
    name: 'base',
    answer: async () => {
      lastPrompt = prompt;
      return 'base-flat';
    },
    answerSessions: async () => {
      lastPrompt = prompt;
      return 'base-sessions';
    },
    lastPromptText: () => lastPrompt,
    lastRawOutput: () => lastRaw,
    lastRetrievedContext: () => lastRetrieved,
  };
}

function reader(): { llm: LLM; calls: { prompt: string }[] } {
  const calls: { prompt: string }[] = [];
  const llm: LLM = {
    complete: async (prompt) => {
      calls.push({ prompt });
      return '{"action":"search","query":"needed next"}';
    },
    completeStructured: () => Promise.reject(new Error('not used')),
  };
  return { llm, calls };
}

function stepOptions(llm: LLM) {
  return {
    llm,
    retrievalFor: () => fakeRetrieval(),
    renderer,
    config: { tag: 'multi' },
    parse: (raw: string): Answer => `parsed:${raw}`,
  };
}

describe('withMultiStep — 0-step parity', () => {
  it('delegates answerSessions byte for byte and records no trace', async () => {
    const base = baseSystem();
    const { llm, calls } = reader();
    const wrapped = withMultiStep(base, { ...stepOptions(llm), multiStep: 0 });

    const answer = await wrapped.answerSessions(QUESTION, SESSIONS);
    expect(answer).toBe('base-sessions');
    expect(wrapped.lastPromptText?.()).toBe(base.lastPromptText());
    expect(wrapped.lastRawOutput?.()).toBe(base.lastRawOutput());
    expect(wrapped.lastRetrievedContext?.()).toBe(base.lastRetrievedContext());
    expect(calls).toHaveLength(0);
    expect(wrapped.multiStepTraces()).toEqual([]);
  });

  it('leaves other routes on the base path at both depths', async () => {
    const base = baseSystem();
    const { llm } = reader();
    for (const multiStep of [0, 1] as const) {
      const wrapped = withMultiStep(base, { ...stepOptions(llm), multiStep });
      expect(await wrapped.answer('q', ['c'])).toBe('base-flat');
      expect(wrapped.lastPromptText?.()).toBe('BASE_PROMPT');
    }
  });
});

describe('withMultiStep — 1-step intervention', () => {
  it('runs exactly one reader decision and composes through the supplied renderer', async () => {
    const base = baseSystem();
    const { llm, calls } = reader();
    const wrapped = withMultiStep(base, {
      ...stepOptions(llm),
      multiStep: 1,
      ask: async (prompt) => `ASKED:${prompt}`,
      k: 2,
      digestChars: 50,
      digestTurns: 4,
      budgetChars: 5000,
      decisionTokens: 64,
    });

    const answer = await wrapped.answerSessions(QUESTION, SESSIONS);
    expect(answer).toBe(
      'parsed:ASKED:multi|what did the user say about the move?|user: I moved to Berlin.;assistant: noted;user: I live there now.',
    );
    expect(calls).toHaveLength(1);
    const traces = wrapped.multiStepTraces();
    expect(traces).toHaveLength(1);
    expect(traces[0]!.trace.queries).toBe(1);
    expect(traces[0]!.trace.calls).toBe(1);
    expect(traces[0]!.newTurns).toBeGreaterThan(0);
    expect(wrapped.lastRawOutput?.()).toContain('ASKED:multi|');
    expect(wrapped.lastRetrievedContext?.()).toEqual(SESSIONS.flat());
    // The base arm was not consulted for this route.
    expect(wrapped.lastPromptText?.()).not.toBe('BASE_PROMPT');
  });

  it('returns copies of the trace list', async () => {
    const base = baseSystem();
    const { llm } = reader();
    const wrapped = withMultiStep(base, { ...stepOptions(llm), multiStep: 1 });
    await wrapped.answerSessions(QUESTION, SESSIONS);
    const first = wrapped.multiStepTraces();
    (first[0] as { question: string }).question = 'mutated';
    expect(wrapped.multiStepTraces()[0]!.question).toBe(QUESTION);
  });

  it('delegates an empty session list instead of calling the loop', async () => {
    const base = baseSystem();
    const { llm, calls } = reader();
    const wrapped = withMultiStep(base, { ...stepOptions(llm), multiStep: 1 });
    expect(await wrapped.answerSessions(QUESTION, [])).toBe('base-sessions');
    expect(calls).toHaveLength(0);
    expect(wrapped.multiStepTraces()).toEqual([]);
  });

  it('forwards every declared optional route and omits undeclared ones', async () => {
    const minimal = baseSystem();
    const { llm } = reader();
    const bare = withMultiStep(minimal, { ...stepOptions(llm), multiStep: 1 });
    expect('answerTemporal' in bare).toBe(false);
    expect('answerAbstention' in bare).toBe(false);
    expect('answerAssistant' in bare).toBe(false);
    expect('answerPreference' in bare).toBe(false);
    expect('answerKnowledgeUpdate' in bare).toBe(false);
    expect('lastPromptText' in bare).toBe(true);

    const full: SessionAwareMemorySystem = {
      name: 'full',
      answer: async () => 'flat',
      answerSessions: async () => 'sessions',
      answerTemporal: async () => 'temporal',
      answerAbstention: async () => 'abstention',
      answerAssistant: async () => 'assistant',
      answerPreference: async () => 'preference',
      answerKnowledgeUpdate: async () => 'knowledge',
    };
    const wrapped = withMultiStep(full, { ...stepOptions(llm), multiStep: 1 });
    expect(await wrapped.answerTemporal?.('q', ['c'], '2024/01/01', SESSIONS)).toBe('temporal');
    expect(await wrapped.answerAbstention?.('q', ['c'], SESSIONS)).toBe('abstention');
    expect(await wrapped.answerAssistant?.('q', ['c'], SESSIONS)).toBe('assistant');
    expect(await wrapped.answerPreference?.('q', ['c'], SESSIONS)).toBe('preference');
    expect(await wrapped.answerKnowledgeUpdate?.('q', ['c'], SESSIONS)).toBe('knowledge');
    expect('lastPromptText' in wrapped).toBe(false);
  });
});

describe('multi-step instrumentation', () => {
  it('summarises queries, steps and new turns across traces', () => {
    const summary = summarizeMultiStepTraces([traceWith(1, [2], 100), traceWith(2, [0, 3], 200)]);
    expect(summary).toEqual({
      questions: 2,
      queries: 3,
      stepsWithNewTurns: 2,
      newTurns: 5,
      calls: 3,
      promptChars: 300,
    });
  });

  it('refuses a run that never queried and a run whose query added nothing', () => {
    expect(() => assertMultiStepInstrumented([])).toThrow(/trace\.queries=0/);
    expect(() => assertMultiStepInstrumented([traceWith(1, [])])).toThrow(/newTurns > 0=0/);
    expect(() => assertMultiStepInstrumented([traceWith(0, [2])])).toThrow(/trace\.queries=0/);
    expect(assertMultiStepInstrumented([traceWith(1, [1])]).newTurns).toBe(1);
  });
});

function readings(
  rows: readonly (readonly [boolean, boolean])[],
  baselineTokens = 100,
  featureTokens = 120,
): MultiStepPairedReading[] {
  return rows.map(([baselineCorrect, featureCorrect], index) => ({
    id: `q${String(index)}`,
    baselineCorrect,
    featureCorrect,
    baselinePromptTokens: baselineTokens,
    featurePromptTokens: featureTokens,
  }));
}

const GOOD_TRACES = [traceWith(1, [2])];

describe('evaluateMultiStepArm', () => {
  it('adopts only when every pre-registered bar is cleared', () => {
    const rows = readings(
      Array.from({ length: 10 }, () => [false, true] as const),
      100,
      120,
    );
    const verdict = evaluateMultiStepArm({ readings: rows, traces: GOOD_TRACES });
    expect(verdict.verdict).toBe('adopted');
    expect(verdict.deltaQuestions).toBe(10);
    expect(verdict.mcnemar).toEqual({ improved: 10, regressed: 0, pValue: expect.any(Number) });
    expect(verdict.mcnemar.pValue).toBeLessThan(MULTI_STEP_BAR.alpha);
    expect(verdict.costRatio).toBeCloseTo(1.2, 10);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.instrumentation.newTurns).toBe(2);
  });

  it('returns a negative verdict when the delta bar is missed', () => {
    const rows = readings([
      [false, true],
      [false, true],
      [true, true],
    ]);
    const verdict = evaluateMultiStepArm({ readings: rows, traces: GOOD_TRACES });
    expect(verdict.verdict).toBe('negative');
    expect(verdict.reasons.some((reason) => reason.includes('delta 2'))).toBe(true);
  });

  it('returns a negative verdict when the McNemar bar is missed despite a +3 delta', () => {
    const rows = readings([
      [false, true],
      [false, true],
      [false, true],
      [false, true],
      [true, false],
    ]);
    const verdict = evaluateMultiStepArm({ readings: rows, traces: GOOD_TRACES });
    expect(verdict.deltaQuestions).toBe(3);
    expect(verdict.mcnemar).toEqual({ improved: 4, regressed: 1, pValue: expect.any(Number) });
    expect(verdict.mcnemar.pValue).toBeGreaterThanOrEqual(MULTI_STEP_BAR.alpha);
    expect(verdict.verdict).toBe('negative');
    expect(verdict.reasons.some((reason) => reason.includes('McNemar p='))).toBe(true);
  });

  it('returns a negative verdict when the cost ratio ceiling is exceeded', () => {
    const rows = readings(
      Array.from({ length: 10 }, () => [false, true] as const),
      100,
      131,
    );
    const verdict = evaluateMultiStepArm({ readings: rows, traces: GOOD_TRACES });
    expect(verdict.costRatio).toBeCloseTo(1.31, 10);
    expect(verdict.verdict).toBe('negative');
    expect(verdict.reasons.some((reason) => reason.includes('cost ratio'))).toBe(true);
  });

  it('treats an uninstrumented run as failed rather than negative', () => {
    const rows = readings(Array.from({ length: 10 }, () => [false, true] as const));
    const verdict = evaluateMultiStepArm({
      readings: rows,
      traces: [traceWith(0, [])],
    });
    expect(verdict.verdict).toBe('instrumentation-failed');
    expect(verdict.reasons[0]).toContain('instrumentation:');
  });

  it('allows bar overrides and handles zero-token baselines', () => {
    const rows = readings(
      Array.from({ length: 5 }, () => [false, true] as const),
      0,
      0,
    );
    const adopted = evaluateMultiStepArm({
      readings: rows,
      traces: GOOD_TRACES,
      bar: { minDeltaQuestions: 1, alpha: 0.1 },
    });
    expect(adopted.mcnemar.pValue).toBeGreaterThan(MULTI_STEP_BAR.alpha);
    expect(adopted.costRatio).toBe(1);
    expect(adopted.verdict).toBe('adopted');

    const infinite = evaluateMultiStepArm({
      readings: readings(
        Array.from({ length: 5 }, () => [false, true] as const),
        0,
        5,
      ),
      traces: GOOD_TRACES,
      bar: { minDeltaQuestions: 1, alpha: 0.1 },
    });
    expect(infinite.costRatio).toBe(Number.POSITIVE_INFINITY);
    expect(infinite.verdict).toBe('negative');
  });

  it('refuses negative or non-finite prompt token counts', () => {
    expect(() =>
      evaluateMultiStepArm({
        readings: readings([[false, true]], -1, 1),
        traces: GOOD_TRACES,
      }),
    ).toThrow(/non-negative finite/);
    expect(() =>
      evaluateMultiStepArm({
        readings: readings([[false, true]], 1, Number.NaN),
        traces: GOOD_TRACES,
      }),
    ).toThrow(/non-negative finite/);
  });
});

describe('the evaluation arm option', () => {
  it('reads an absent variable as the registered arm', () => {
    const options = cortextMemoryArmOptions({ CORTEX_MEMORY: '1' });
    expect('multiStep' in options).toBe(false);
    expect('multiStep' in toMemoryArmConfig(options)).toBe(false);
  });

  it('projects 0 and 1 through the option and into the artifact config', () => {
    for (const raw of ['0', '1'] as const) {
      const options = cortextMemoryArmOptions({
        CORTEX_MEMORY: '1',
        CORTEX_MEMORY_MULTI_STEP: ` ${raw} `,
      });
      expect(options.multiStep).toBe(Number(raw));
      expect(toMemoryArmConfig(options).multiStep).toBe(Number(raw));
    }
  });

  it('refuses an unrecognised flag instead of defaulting to the control', () => {
    expect(() =>
      cortextMemoryArmOptions({ CORTEX_MEMORY: '1', CORTEX_MEMORY_MULTI_STEP: 'yes' }),
    ).toThrow(/CORTEX_MEMORY_MULTI_STEP must be '0'/);
  });

  it('keeps the disabled option object unchanged', () => {
    const options = cortextMemoryArmOptions({ CORTEX_MEMORY: '0' });
    expect(options.enabled).toBe(false);
    expect('multiStep' in options).toBe(false);
    expect('multiStep' in toMemoryArmConfig(options)).toBe(false);
  });

  it('leaves a MemorySystem wrapper structurally conformant', async () => {
    const base: MemorySystem = { name: 'm', answer: async () => 'ok' };
    const sessionAware: SessionAwareMemorySystem = { ...base, answerSessions: async () => 'ok' };
    const { llm } = reader();
    const wrapped = withMultiStep(sessionAware, { ...stepOptions(llm), multiStep: 0 });
    expect(wrapped.name).toBe('m');
    expect(await wrapped.answer('q', [])).toBe('ok');
  });
});
