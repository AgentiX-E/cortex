/**
 * Parity between the harness's dispatch and the one shared capability-route table.
 *
 * `runBenchmark` used to restate the capability -> answer-target precedence as an `if`/`else` chain
 * while the product adapter restated the same order independently. Two copies compile, both answer
 * questions, and a reordered row in one of them is invisible until a published row moves -- so the
 * table moved to `cortex-core` and both consumers now resolve through `answerRouteFor`.
 *
 * This suite is the executable statement that the harness has no second table: for every
 * capability x question-type combination it records the member `runBenchmark` actually called and
 * compares it with the route `answerRouteFor` resolves. A restated branch order, an added row in
 * one place, or a precedence flip is a red test here rather than a quiet difference in a published
 * row.
 *
 * The degradation cases -- a declared route whose member is absent, or a multi-session route on a
 * question with no session boundaries -- are asserted separately so the parity table stays about
 * dispatch rather than about capability of the system under test.
 */
import { describe, it, expect } from 'vitest';
import { answerRouteFor, type AnswerRoute } from '@agentix-e/cortex-core';
import { runBenchmark } from '../benchmark.js';
import type { BenchmarkDataset, SessionAwareMemorySystem } from '../types.js';

const CAPABILITIES = ['IE', 'MR', 'KU', 'TR', 'ABS'] as const;
const QUESTION_TYPES = [
  undefined,
  'single-session-assistant',
  'single-session-preference',
  'knowledge-update',
  'unlisted-type',
] as const;

/** The member each route must call. Exhaustive over the closed route union. */
const MEMBER_FOR: Record<AnswerRoute, string> = {
  'multi-session': 'answerSessions',
  temporal: 'answerTemporal',
  abstention: 'answerAbstention',
  assistant: 'answerAssistant',
  preference: 'answerPreference',
  'knowledge-update': 'answerKnowledgeUpdate',
  flat: 'answer',
};

function combinationDataset(): BenchmarkDataset {
  const questions: BenchmarkDataset['questions'] = [];
  for (const capability of CAPABILITIES) {
    for (const questionType of QUESTION_TYPES) {
      const id = `${capability}:${questionType ?? '(none)'}`;
      questions.push({
        id,
        capability,
        ...(questionType === undefined ? {} : { questionType }),
        question: id,
        expected: null,
        context: ['flat'],
        sessions: [['s1'], ['s2']],
        questionDate: '2024/03/01',
      });
    }
  }
  return { name: 'capability-route-parity', questions };
}

function recordingSystem(calls: Map<string, string>): SessionAwareMemorySystem {
  const record =
    (member: string) =>
    async (question: string): Promise<string> => {
      calls.set(question, member);
      return member;
    };
  return {
    name: 'parity-recorder',
    answer: record('answer'),
    answerSessions: record('answerSessions'),
    answerTemporal: record('answerTemporal'),
    answerAbstention: record('answerAbstention'),
    answerAssistant: record('answerAssistant'),
    answerPreference: record('answerPreference'),
    answerKnowledgeUpdate: record('answerKnowledgeUpdate'),
  };
}

describe('runBenchmark dispatches through the shared capability-route table', () => {
  it('calls the member answerRouteFor selects for every capability x question-type combination', async () => {
    const dataset = combinationDataset();
    const calls = new Map<string, string>();
    await runBenchmark(dataset, recordingSystem(calls));

    for (const q of dataset.questions) {
      const route = answerRouteFor({
        capability: q.capability,
        questionType: q.questionType,
      });
      expect(calls.get(q.question)).toBe(MEMBER_FOR[route]);
    }
    expect(calls.size).toBe(dataset.questions.length);
  });

  it('keeps the load-bearing precedence rows of the shared table', async () => {
    // Named explicitly so a reorder that makes the parity loop self-consistent (both sides
    // reading a changed table) still fails here: the contract is the table's order, and these
    // are the pairs that move a published row when it changes.
    const dataset: BenchmarkDataset = {
      name: 'precedence',
      questions: [
        {
          id: 'abs-assistant',
          capability: 'ABS',
          questionType: 'single-session-assistant',
          question: 'abs-assistant',
          expected: null,
          context: ['flat'],
          sessions: [['s1']],
        },
        {
          id: 'mr-assistant',
          capability: 'MR',
          questionType: 'single-session-assistant',
          question: 'mr-assistant',
          expected: null,
          context: ['flat'],
          sessions: [['s1']],
        },
        {
          id: 'tr-preference',
          capability: 'TR',
          questionType: 'single-session-preference',
          question: 'tr-preference',
          expected: null,
          context: ['flat'],
          sessions: [['s1']],
        },
        {
          id: 'abs-ku',
          capability: 'ABS',
          questionType: 'knowledge-update',
          question: 'abs-ku',
          expected: null,
          context: ['flat'],
          sessions: [['s1']],
        },
      ],
    };
    const calls = new Map<string, string>();
    await runBenchmark(dataset, recordingSystem(calls));
    expect([...calls.entries()]).toEqual([
      ['abs-assistant', 'answerAbstention'],
      ['mr-assistant', 'answerSessions'],
      ['tr-preference', 'answerTemporal'],
      ['abs-ku', 'answerAbstention'],
    ]);
  });

  it('degrades a declared route to the flat answer path when its member is absent', async () => {
    // Declaring `answerSessions` makes a system session-aware, not temporal. The route still
    // resolves through the table; the missing member degrades to `answer` rather than throwing
    // or falling through to an unrelated branch.
    const dataset = combinationDataset();
    const calls = new Map<string, string>();
    const partial: SessionAwareMemorySystem = {
      name: 'partial',
      answer: async (question) => {
        calls.set(question, 'answer');
        return 'answer';
      },
      answerSessions: async (question) => {
        calls.set(question, 'answerSessions');
        return 'answerSessions';
      },
    };
    await runBenchmark(dataset, partial);
    for (const q of dataset.questions) {
      const route = answerRouteFor({
        capability: q.capability,
        questionType: q.questionType,
      });
      expect(calls.get(q.question)).toBe(route === 'multi-session' ? 'answerSessions' : 'answer');
    }
  });

  it('degrades a multi-session route without session boundaries to the flat answer path', async () => {
    const dataset: BenchmarkDataset = {
      name: 'mr-no-sessions',
      questions: [
        {
          id: 'mr-flat',
          capability: 'MR',
          questionType: 'single-session-assistant',
          question: 'mr-flat',
          expected: null,
          context: ['flat'],
        },
      ],
    };
    const calls = new Map<string, string>();
    await runBenchmark(dataset, recordingSystem(calls));
    expect(calls.get('mr-flat')).toBe('answer');
  });
});
