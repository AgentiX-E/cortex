import { describe, expect, it } from 'vitest';
import {
  AdapterError,
  SESSION_ARM_NAMES,
  SESSION_DATASET_SCHEMA,
  SESSION_REPORT_SCHEMA,
  evaluateAdapter,
  exactJudge,
  exactSessionJudge,
  normalizeAdapterAnswer,
  parseBeam,
  parseLocomo,
  parseLongMemEval,
  parseMemBench,
  parseMemoryAgentBench,
  parseMemoryBench,
  runBeam,
  runLocomo,
  runLongMemEval,
  runMemBench,
  runMemoryAgentBench,
  runMemoryBench,
  runSessionArm,
  runSessionEvaluation,
} from '../index.js';
import { fieldString, identifierText, optionalString } from '../adapters/common.js';
import type {
  AdapterQuestion,
  SessionArmCase,
  SessionArmContext,
  SessionArmDataset,
  SessionArmTurn,
} from '../index.js';

function turn(sessionId: string, ordinal: number, text: string): SessionArmTurn {
  return { sessionId, ordinal, text };
}

function caseOf(overrides: Partial<SessionArmCase> = {}): SessionArmCase {
  return {
    id: 'q1',
    sessionId: 's1',
    owner: 'u1',
    deviceId: 'd1',
    query: 'what is the plan?',
    expected: 'ship it',
    scope: 'all',
    otherSessions: ['s2'],
    turns: [
      turn('s1', 0, 'older context'),
      turn('s1', 1, 'ship it'),
      turn('s2', 0, 'other session note'),
    ],
    summaries: [
      { sessionId: 's1', text: 'session one summary' },
      { sessionId: 's2', text: 'session two summary' },
    ],
    ...overrides,
  };
}

function datasetOf(cases: readonly SessionArmCase[]): SessionArmDataset {
  return { schema: SESSION_DATASET_SCHEMA, name: 'session-fixture', cases };
}

describe('session arms context construction', () => {
  it('gives the off arm an empty context and no degradation', async () => {
    const seen: SessionArmContext[] = [];
    const outcomes = await runSessionArm(datasetOf([caseOf()]), 'session-off', {
      answerer: (testCase, context) => {
        seen.push(context);
        return testCase.expected;
      },
    });
    expect(seen).toEqual([
      {
        arm: 'session-off',
        caseId: 'q1',
        query: 'what is the plan?',
        turns: [],
        summaries: [],
        degraded: false,
      },
    ]);
    expect(outcomes[0]).toMatchObject({
      id: 'q1',
      arm: 'session-off',
      answer: 'ship it',
      correct: true,
    });
  });

  it('gives the on arm only the asked session, ordered by session then ordinal', async () => {
    const outcomes = await runSessionArm(datasetOf([caseOf()]), 'session-on', {
      answerer: (_case, context) => {
        expect(context.turns.map((entry) => `${entry.sessionId}/${String(entry.ordinal)}`)).toEqual(
          ['s1/0', 's1/1'],
        );
        expect(context.summaries).toEqual([{ sessionId: 's1', text: 'session one summary' }]);
        expect(context.degraded).toBe(false);
        return 'ship it';
      },
    });
    expect(outcomes[0]?.correct).toBe(true);
  });

  it('orders turns by session id even when the input array is reversed', async () => {
    await runSessionArm(
      datasetOf([caseOf({ turns: [turn('s2', 0, 'other'), turn('s1', 0, 'first')] })]),
      'cross-session-on',
      {
        answerer: (_case, context) => {
          expect(context.turns.map((entry) => entry.sessionId)).toEqual(['s1', 's2']);
          return null;
        },
      },
    );
  });

  it('gives the cross-session arm both owner sessions when scope and identity allow', async () => {
    await runSessionArm(datasetOf([caseOf()]), 'cross-session-on', {
      answerer: (_case, context) => {
        expect(context.turns.map((entry) => `${entry.sessionId}/${String(entry.ordinal)}`)).toEqual(
          ['s1/0', 's1/1', 's2/0'],
        );
        expect(context.summaries).toHaveLength(2);
        expect(context.degraded).toBe(false);
        return 'ship it';
      },
    });
  });

  it('keeps a session scope request to the asked session even on the cross-session arm', async () => {
    await runSessionArm(datasetOf([caseOf({ scope: 'session' })]), 'cross-session-on', {
      answerer: (_case, context) => {
        expect(context.turns).toHaveLength(2);
        expect(context.summaries).toHaveLength(1);
        expect(context.degraded).toBe(false);
        return null;
      },
    });
  });

  it('degrades a cross-session request without an owner to the asked session', async () => {
    const outcomes = await runSessionArm(datasetOf([caseOf({ owner: '' })]), 'cross-session-on', {
      answerer: (_case, context) => {
        expect(context.degraded).toBe(true);
        expect(context.turns.map((entry) => entry.sessionId)).toEqual(['s1', 's1']);
        expect(context.summaries).toEqual([{ sessionId: 's1', text: 'session one summary' }]);
        return 'ship it';
      },
    });
    expect(outcomes[0]?.context.degraded).toBe(true);
  });

  it('trims turns to the character budget and skips one that does not fit', async () => {
    await runSessionArm(
      datasetOf([
        caseOf({
          budget: 10,
          turns: [turn('s1', 0, '12345'), turn('s1', 1, '1234567890'), turn('s1', 2, '12')],
        }),
      ]),
      'session-on',
      {
        answerer: (_case, context) => {
          expect(context.turns.map((entry) => entry.ordinal)).toEqual([0, 2]);
          return null;
        },
      },
    );
    await runSessionArm(datasetOf([caseOf({ budget: 0 })]), 'session-on', {
      answerer: (_case, context) => {
        expect(context.turns).toEqual([]);
        return null;
      },
    });
  });

  it('tolerates absent other sessions and summaries', async () => {
    const bare: SessionArmCase = {
      id: 'q2',
      sessionId: 's1',
      owner: 'u1',
      deviceId: 'd1',
      query: 'q',
      expected: 'a',
      scope: 'cross-session',
      turns: [turn('s1', 0, 'a')],
    };
    await runSessionArm(datasetOf([bare]), 'cross-session-on', {
      answerer: (_case, context) => {
        expect(context.turns).toHaveLength(1);
        expect(context.summaries).toEqual([]);
        return 'a';
      },
    });
  });
});

describe('session answer judging', () => {
  it('compares normalised answers and handles null expectations', () => {
    const base = caseOf({ expected: 'Ship  It' });
    expect(exactSessionJudge(base, ' ship it ')).toBe(true);
    expect(exactSessionJudge(base, 'different')).toBe(false);
    expect(exactSessionJudge(base, null)).toBe(false);
    expect(exactSessionJudge(caseOf({ expected: null }), null)).toBe(true);
    expect(exactSessionJudge(caseOf({ expected: null }), 'something')).toBe(false);
  });

  it('uses the default judge when no judge is injected and a custom async judge otherwise', async () => {
    const outcomes = await runSessionArm(datasetOf([caseOf()]), 'session-on', {
      answerer: async () => 'SHIP IT',
    });
    expect(outcomes[0]?.correct).toBe(true);

    const reversed = await runSessionArm(datasetOf([caseOf()]), 'session-on', {
      answerer: async () => 'ship it',
      judge: async () => false,
    });
    expect(reversed[0]?.correct).toBe(false);
  });
});

describe('runSessionEvaluation', () => {
  const dataset = datasetOf([
    caseOf({ id: 'a', expected: 'ship it' }),
    caseOf({ id: 'b', expected: 'other', scope: 'session' }),
  ]);

  it('summarises the three arms and pairs each continuity arm with the baseline', async () => {
    const report = await runSessionEvaluation(dataset, {
      generatedAt: '2027-01-02T00:00:00.000Z',
      answerer: (testCase, context) => {
        // The off arm sees no context and answers nothing; the cross-session arm answers both.
        if (context.arm === 'session-off') return null;
        if (context.arm === 'cross-session-on') return testCase.expected;
        return testCase.id === 'a' ? testCase.expected : null;
      },
    });
    expect(report).toMatchObject({
      schema: SESSION_REPORT_SCHEMA,
      dataset: 'session-fixture',
      generatedAt: '2027-01-02T00:00:00.000Z',
    });
    expect(SESSION_ARM_NAMES).toEqual(['session-off', 'session-on', 'cross-session-on']);
    expect(
      report.arms.map(({ arm, total, correct, accuracy, abstained }) => ({
        arm,
        total,
        correct,
        accuracy,
        abstained,
      })),
    ).toEqual([
      { arm: 'session-off', total: 2, correct: 0, accuracy: 0, abstained: 2 },
      { arm: 'session-on', total: 2, correct: 1, accuracy: 0.5, abstained: 1 },
      { arm: 'cross-session-on', total: 2, correct: 2, accuracy: 1, abstained: 0 },
    ]);
    expect(report.arms[0]?.wilson.lower).toBe(0);
    expect(report.arms[0]?.wilson.upper).toBeCloseTo(0.6576, 3);
    expect(report.arms[2]?.wilson.lower).toBeCloseTo(0.3424, 3);
    expect(report.arms[2]?.wilson.upper).toBe(1);
    expect(report.pairing[0]).toEqual({
      baseline: 'session-off',
      feature: 'session-on',
      baselineOnly: 0,
      featureOnly: 1,
      mcnemarP: 1,
    });
    expect(report.pairing[1]).toMatchObject({
      baseline: 'session-off',
      feature: 'cross-session-on',
      baselineOnly: 0,
      featureOnly: 2,
    });
    expect(report.pairing[1]?.mcnemarP).toBeCloseTo(0.5, 12);
    expect(report.cases).toHaveLength(6);
    expect(report.cases[0]).toEqual({
      id: 'a',
      arm: 'session-off',
      answer: null,
      correct: false,
      degraded: false,
      turns: 0,
    });
    expect(report.cases[5]).toMatchObject({
      id: 'b',
      arm: 'cross-session-on',
      correct: true,
      turns: 2,
    });
  });

  it('repeats exactly and reports empty datasets without dividing by zero', async () => {
    const options = {
      generatedAt: 'fixed',
      answerer: () => null,
    };
    const first = await runSessionEvaluation(dataset, options);
    const second = await runSessionEvaluation(dataset, options);
    expect(first).toEqual(second);

    const empty = await runSessionEvaluation(datasetOf([]), options);
    expect(
      empty.arms.every((arm) => arm.total === 0 && arm.accuracy === 0 && arm.abstained === 0),
    ).toBe(true);
    expect(empty.arms.every((arm) => arm.wilson.lower === 0 && arm.wilson.upper === 1)).toBe(true);
    expect(empty.pairing).toEqual([
      {
        baseline: 'session-off',
        feature: 'session-on',
        baselineOnly: 0,
        featureOnly: 0,
        mcnemarP: 1,
      },
      {
        baseline: 'session-off',
        feature: 'cross-session-on',
        baselineOnly: 0,
        featureOnly: 0,
        mcnemarP: 1,
      },
    ]);
  });

  it('counts baseline-only pairs when the continuity arms are wrong where the baseline was right', async () => {
    const report = await runSessionEvaluation(dataset, {
      generatedAt: 'fixed',
      answerer: (testCase, context) =>
        context.arm === 'session-off' ? testCase.expected : 'wrong',
    });
    expect(report.pairing[0]).toMatchObject({ baselineOnly: 2, featureOnly: 0 });
    expect(report.pairing[1]).toMatchObject({ baselineOnly: 2, featureOnly: 0 });
    expect(report.arms[0]?.correct).toBe(2);
    expect(report.arms[1]?.correct).toBe(0);
  });

  it('passes an injected judge through the whole evaluation', async () => {
    const report = await runSessionEvaluation(dataset, {
      generatedAt: 'fixed',
      answerer: () => 'anything',
      judge: () => true,
    });
    expect(report.arms.every((arm) => arm.correct === 2 && arm.accuracy === 1)).toBe(true);
  });
});

function adapterError(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    expect(error).toBeInstanceOf(AdapterError);
    return (error as Error).message;
  }
  throw new Error('expected an AdapterError');
}

describe('adapter helpers', () => {
  it('validates records, arrays, strings, identifiers and answers', () => {
    expect(adapterError(() => parseLocomo(1))).toBe('locomo sample must be an object');
    expect(adapterError(() => parseLocomo({ sample_id: '', conversation: {} }))).toBe(
      'locomo sample sample_id must be a non-empty string',
    );
    expect(adapterError(() => fieldString({ a: '' }, 'a', 'w'))).toBe(
      'w a must be a non-empty string',
    );
  });

  it('rejects malformed helper inputs with named messages', () => {
    expect(adapterError(() => fieldString({}, 'a', 'w'))).toBe('w a must be a non-empty string');
    expect(adapterError(() => fieldString({ a: 5 }, 'a', 'w'))).toBe(
      'w a must be a non-empty string',
    );
    expect(fieldString({ a: 'x' }, 'a', 'w')).toBe('x');
    expect(optionalString({}, 'a', 'w')).toBeUndefined();
    expect(optionalString({ a: 'x' }, 'a', 'w')).toBe('x');
    expect(adapterError(() => optionalString({ a: 1 }, 'a', 'w'))).toBe(
      'w a must be a string when present',
    );
    expect(identifierText('id', 'w')).toBe('id');
    expect(identifierText(7, 'w')).toBe('7');
    expect(adapterError(() => identifierText('', 'w'))).toBe(
      'w identifier must be a non-empty string or a finite number',
    );
    expect(adapterError(() => identifierText(Number.NaN, 'w'))).toBe(
      'w identifier must be a non-empty string or a finite number',
    );
  });

  it('normalises answers and applies the exact judge with null handling', () => {
    expect(normalizeAdapterAnswer('  Ship   IT ')).toBe('ship it');
    const q = (expected: string | null): AdapterQuestion => ({ id: 'q', question: 'q', expected });
    expect(exactJudge(q('Yes'), ' yes ')).toBe(true);
    expect(exactJudge(q('Yes'), 'no')).toBe(false);
    expect(exactJudge(q('Yes'), null)).toBe(false);
    expect(exactJudge(q(null), null)).toBe(true);
    expect(exactJudge(q(null), 'yes')).toBe(false);
  });

  it('evaluates groups, abstentions and an empty dataset', async () => {
    const questions: AdapterQuestion[] = [
      { id: '1', question: 'q1', expected: 'a', group: 'g' },
      { id: '2', question: 'q2', expected: 'b', group: 'g' },
      { id: '3', question: 'q3', expected: null },
    ];
    const report = await evaluateAdapter({ name: 'x', questions }, (question) => {
      if (question.id === '1') return 'a';
      if (question.id === '2') return 'wrong';
      return null;
    });
    expect(report).toEqual({
      dataset: 'x',
      total: 3,
      correct: 2,
      accuracy: 2 / 3,
      abstained: 1,
      groups: { g: { total: 2, correct: 1, accuracy: 0.5 } },
      questions: [
        { id: '1', answer: 'a', correct: true },
        { id: '2', answer: 'wrong', correct: false },
        { id: '3', answer: null, correct: true },
      ],
    });
    const empty = await evaluateAdapter({ name: 'e', questions: [] }, () => null);
    expect(empty).toMatchObject({
      total: 0,
      correct: 0,
      accuracy: 0,
      abstained: 0,
      groups: {},
      questions: [],
    });
  });
});

describe('LoCoMo adapter', () => {
  const fixture = {
    sample_id: 'conv-1',
    conversation: {
      speaker_a: 'Alex',
      session_1: [{ speaker: 'Alex', text: 'hello' }],
      session_2: [{ speaker: 'Sam', text: 'hi' }],
    },
    qa: [
      { question: 'What did Alex say?', answer: 'hello', category: 1 },
      { question: 'Who left?', answer: 2 },
    ],
  };

  it('converts sessions to context and QA to grouped questions', async () => {
    const parsed = parseLocomo(fixture);
    expect(parsed).toEqual({
      name: 'locomo:conv-1',
      questions: [
        {
          id: 'locomo-conv-1-0',
          question: 'What did Alex say?',
          expected: 'hello',
          group: 'category-1',
          context: ['Alex: hello', 'Sam: hi'],
        },
        {
          id: 'locomo-conv-1-1',
          question: 'Who left?',
          expected: '2',
          context: ['Alex: hello', 'Sam: hi'],
        },
      ],
    });
    const report = await runLocomo(fixture, (question) =>
      question.id.endsWith('-0') ? 'HELLO' : '2',
    );
    expect(report.total).toBe(2);
    expect(report.correct).toBe(2);
    expect(report.groups['category-1']).toEqual({ total: 1, correct: 1, accuracy: 1 });
  });

  it('refuses malformed LoCoMo fixtures', () => {
    expect(adapterError(() => parseLocomo({ sample_id: 'x', conversation: 1, qa: [] }))).toBe(
      'locomo conversation must be an object',
    );
    expect(
      adapterError(() =>
        parseLocomo({ sample_id: 'x', conversation: { session_1: [{ speaker: 'A' }] }, qa: [] }),
      ),
    ).toBe('locomo session_1 turn text must be a non-empty string');
    expect(
      adapterError(() => parseLocomo({ sample_id: 'x', conversation: { session_1: [1] }, qa: [] })),
    ).toBe('locomo session_1 turn must be an object');
    expect(adapterError(() => parseLocomo({ sample_id: 'x', conversation: {} }))).toBe(
      'locomo qa must be an array',
    );
    expect(adapterError(() => parseLocomo({ sample_id: 'x', conversation: {}, qa: [1] }))).toBe(
      'locomo qa 0 must be an object',
    );
    expect(
      adapterError(() =>
        parseLocomo({ sample_id: 'x', conversation: {}, qa: [{ question: 'q', answer: true }] }),
      ),
    ).toBe('locomo qa 0 answer must be a string, a finite number or null');
  });
});

describe('LongMemEval adapter', () => {
  const fixture = {
    name: 'lme',
    questions: [
      {
        question_id: 'q1',
        question: 'When?',
        answer: 'Tuesday',
        question_type: 'temporal-reasoning',
      },
      { question_id: 2, question: 'Guess?', answer: null },
    ],
  };

  it('converts questions with identifiers, groups and null answers', async () => {
    const parsed = parseLongMemEval(fixture);
    expect(parsed).toEqual({
      name: 'lme',
      questions: [
        { id: 'q1', question: 'When?', expected: 'Tuesday', group: 'temporal-reasoning' },
        { id: '2', question: 'Guess?', expected: null },
      ],
    });
    expect(parseLongMemEval({ questions: [] }).name).toBe('longmemeval');
    const report = await runLongMemEval(fixture, (question) => question.expected);
    expect(report.accuracy).toBe(1);
  });

  it('refuses malformed LongMemEval fixtures', () => {
    expect(adapterError(() => parseLongMemEval([]))).toBe('longmemeval dataset must be an object');
    expect(adapterError(() => parseLongMemEval({ questions: {} }))).toBe(
      'longmemeval questions must be an array',
    );
    expect(adapterError(() => parseLongMemEval({ questions: [1] }))).toBe(
      'longmemeval question 0 must be an object',
    );
    expect(
      adapterError(() =>
        parseLongMemEval({
          questions: [{ question_id: 'q', question: 'q', answer: 'a', question_type: 3 }],
        }),
      ),
    ).toBe('longmemeval question 0 question_type must be a string when present');
    expect(
      adapterError(() =>
        parseLongMemEval({ questions: [{ question_id: false, question: 'q', answer: 'a' }] }),
      ),
    ).toBe('longmemeval question 0 identifier must be a non-empty string or a finite number');
  });
});

describe('MemBench adapter', () => {
  const fixture = {
    name: 'mb',
    memory: ['fact one'],
    items: [
      { id: 'i1', question: 'q1?', answer: 'a1', category: 'cat' },
      { id: 2, question: 'q2?', answer: 42 },
    ],
  };

  it('converts items, numeric answers and optional context', async () => {
    expect(parseMemBench(fixture)).toEqual({
      name: 'mb',
      questions: [
        { id: 'i1', question: 'q1?', expected: 'a1', group: 'cat', context: ['fact one'] },
        { id: '2', question: 'q2?', expected: '42', context: ['fact one'] },
      ],
    });
    const withoutContext = parseMemBench({ items: [{ id: 'i', question: 'q', answer: 'a' }] });
    expect(withoutContext.name).toBe('membench');
    expect(withoutContext.questions[0]).toEqual({ id: 'i', question: 'q', expected: 'a' });
    expect(parseMemBench({ memory: [], items: [] })).toEqual({ name: 'membench', questions: [] });
    const report = await runMemBench(fixture, (question) => question.expected);
    expect(report.accuracy).toBe(1);
  });

  it('refuses malformed MemBench fixtures', () => {
    expect(adapterError(() => parseMemBench(1))).toBe('membench dataset must be an object');
    expect(adapterError(() => parseMemBench({ memory: 'x', items: [] }))).toBe(
      'membench memory must be an array',
    );
    expect(adapterError(() => parseMemBench({ memory: [1], items: [] }))).toBe(
      'membench memory entry 0 must be a string',
    );
    expect(adapterError(() => parseMemBench({ items: 1 }))).toBe('membench items must be an array');
    expect(
      adapterError(() =>
        parseMemBench({ items: [{ id: 'i', question: 'q', answer: 'a', category: 1 }] }),
      ),
    ).toBe('membench item 0 category must be a string when present');
    expect(adapterError(() => parseMemBench({ items: [{ id: 'i', question: 'q' }] }))).toBe(
      'membench item 0 answer must be a string, a finite number or null',
    );
  });
});

describe('MemoryBench adapter', () => {
  const fixture = {
    data: [
      { id: 'd1', input: 'q1', output: 'a1', domain: 'work' },
      { id: 2, input: 'q2', output: null },
    ],
  };

  it('converts data rows into questions and metrics', async () => {
    expect(parseMemoryBench(fixture)).toEqual({
      name: 'memorybench',
      questions: [
        { id: 'd1', question: 'q1', expected: 'a1', group: 'work' },
        { id: '2', question: 'q2', expected: null },
      ],
    });
    const report = await runMemoryBench(fixture, (question) =>
      question.expected === null ? null : 'A1',
    );
    expect(report).toMatchObject({ total: 2, correct: 2, accuracy: 1, abstained: 1 });
  });

  it('refuses malformed MemoryBench fixtures', () => {
    expect(adapterError(() => parseMemoryBench(null))).toBe(
      'memorybench dataset must be an object',
    );
    expect(adapterError(() => parseMemoryBench({ data: 1 }))).toBe(
      'memorybench data must be an array',
    );
    expect(adapterError(() => parseMemoryBench({ data: [null] }))).toBe(
      'memorybench item 0 must be an object',
    );
    expect(
      adapterError(() =>
        parseMemoryBench({ data: [{ id: 'd', input: 'q', output: 'a', domain: 5 }] }),
      ),
    ).toBe('memorybench item 0 domain must be a string when present');
    expect(
      adapterError(() => parseMemoryBench({ data: [{ id: 'd', input: '', output: 'a' }] })),
    ).toBe('memorybench item 0 input must be a non-empty string');
  });
});

describe('MemoryAgentBench adapter', () => {
  const fixture = {
    episodes: [
      {
        id: 'e1',
        turns: ['turn one', 'turn two'],
        questions: [
          { question: 'q1?', answer: 'a1', ability: 'accurate-retrieval' },
          { question: 'q2?', answer: 'a2' },
        ],
      },
      { id: 'e2', turns: [], questions: [{ question: 'q3?', answer: 'a3' }] },
    ],
  };

  it('converts episodes with turn context and ability groups', async () => {
    const parsed = parseMemoryAgentBench(fixture);
    expect(parsed.questions).toEqual([
      {
        id: 'memoryagentbench-e1-0',
        question: 'q1?',
        expected: 'a1',
        group: 'accurate-retrieval',
        context: ['turn one', 'turn two'],
      },
      {
        id: 'memoryagentbench-e1-1',
        question: 'q2?',
        expected: 'a2',
        context: ['turn one', 'turn two'],
      },
      {
        id: 'memoryagentbench-e2-0',
        question: 'q3?',
        expected: 'a3',
        context: [],
      },
    ]);
    const report = await runMemoryAgentBench(fixture, (question) => question.expected);
    expect(report.total).toBe(3);
    expect(report.groups['accurate-retrieval']?.accuracy).toBe(1);
  });

  it('refuses malformed MemoryAgentBench fixtures', () => {
    expect(adapterError(() => parseMemoryAgentBench(1))).toBe(
      'memoryagentbench dataset must be an object',
    );
    expect(adapterError(() => parseMemoryAgentBench({ episodes: 1 }))).toBe(
      'memoryagentbench episodes must be an array',
    );
    expect(adapterError(() => parseMemoryAgentBench({ episodes: [1] }))).toBe(
      'memoryagentbench episode 0 must be an object',
    );
    expect(
      adapterError(() =>
        parseMemoryAgentBench({ episodes: [{ id: 'e', turns: [1], questions: [] }] }),
      ),
    ).toBe('memoryagentbench episode 0 turn 0 must be a string');
    expect(
      adapterError(() =>
        parseMemoryAgentBench({ episodes: [{ id: 'e', turns: [], questions: 1 }] }),
      ),
    ).toBe('memoryagentbench episode 0 questions must be an array');
    expect(
      adapterError(() =>
        parseMemoryAgentBench({
          episodes: [
            { id: 'e', turns: [], questions: [{ question: 'q', answer: 'a', ability: 1 }] },
          ],
        }),
      ),
    ).toBe('memoryagentbench episode 0 question 0 ability must be a string when present');
  });
});

describe('BEAM adapter', () => {
  const fixture = {
    conversations: [
      {
        id: 'c1',
        messages: [
          { role: 'user', content: 'hello' },
          { role: 'assistant', content: 'hi' },
        ],
        probes: [
          { question: 'q1?', expected: 'a1', axis: 'temporal' },
          { question: 'q2?', expected: null },
        ],
      },
    ],
  };

  it('converts messages and probes into grouped questions', async () => {
    expect(parseBeam(fixture)).toEqual({
      name: 'beam',
      questions: [
        {
          id: 'beam-c1-0',
          question: 'q1?',
          expected: 'a1',
          group: 'temporal',
          context: ['user: hello', 'assistant: hi'],
        },
        {
          id: 'beam-c1-1',
          question: 'q2?',
          expected: null,
          context: ['user: hello', 'assistant: hi'],
        },
      ],
    });
    const report = await runBeam(fixture, (question) => question.expected);
    expect(report.accuracy).toBe(1);
  });

  it('refuses malformed BEAM fixtures', () => {
    expect(adapterError(() => parseBeam('x'))).toBe('beam dataset must be an object');
    expect(adapterError(() => parseBeam({ conversations: {} }))).toBe(
      'beam conversations must be an array',
    );
    expect(adapterError(() => parseBeam({ conversations: [null] }))).toBe(
      'beam conversation 0 must be an object',
    );
    expect(
      adapterError(() => parseBeam({ conversations: [{ id: 'c', messages: [1], probes: [] }] })),
    ).toBe('beam conversation 0 message 0 must be an object');
    expect(
      adapterError(() =>
        parseBeam({ conversations: [{ id: 'c', messages: [{ role: 'user' }], probes: [] }] }),
      ),
    ).toBe('beam conversation 0 message 0 content must be a non-empty string');
    expect(
      adapterError(() => parseBeam({ conversations: [{ id: 'c', messages: [], probes: 1 }] })),
    ).toBe('beam conversation 0 probes must be an array');
    expect(
      adapterError(() =>
        parseBeam({ conversations: [{ id: 'c', messages: [], probes: [{ question: 'q' }] }] }),
      ),
    ).toBe('beam conversation 0 probe 0 answer must be a string, a finite number or null');
  });
});
