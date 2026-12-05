/**
 * Wiring the issue #1 learning loop to the retrieval decision point.
 *
 * `decideRetrievalCalibrated` exists in cortex-core and is tested there, and
 * `MemoryLearningLoop.calibrator()` exists here. The defect this suite is
 * written against is that nothing connects them: the only machine abstention
 * point (`answerAbstention` -> `#retrievalAdmitted`) always reads the RAW gate.
 * A host that has fitted a calibrator from post-hoc verdicts therefore cannot
 * use it -- the three-gate reach audit (`learning-loop-effect-reach.py`) reads
 * this as `decision_point: closed`.
 *
 * The assertions are behavioural, not source-text: a calibrator that separates
 * a weak candidate must close the gate WITHOUT consulting the model, and the
 * census must count that decline as `threshold`. Absent opt-in or absent labels
 * must keep the historical path byte-for-byte.
 *
 * No mock: a real MemoryLearningLoop with real labelled FeedbackEvents supplies
 * the calibrator; a recording LLM observes whether the model was consulted.
 */

import { describe, expect, it } from 'vitest';
import type { FeedbackEvent, LLM, MemoryValue, ValueFunction } from '@agentix-e/cortex-core';

import { CortexMemory } from '../memory.js';
import { MemoryLearningLoop } from '../learning-loop.js';
import type { CortexMemoryOptions } from '../types.js';

const NOW = 1_759_470_000_000;

function recordingLlm(seen: string[], answer = 'Berlin'): LLM {
  return {
    complete: async (prompt: string) => {
      seen.push(prompt);
      return answer;
    },
    completeStructured: async () => {
      throw new Error('unused by this package');
    },
  };
}

function constantValue(value: number): ValueFunction {
  return (_memory: MemoryValue) => value;
}

/**
 * A loop fitted from two labelled verdicts. `fitPlatt` needs both classes, so
 * one helpful and one misled event with different observed scores give a
 * monotonic calibrator that separates a low from a high utility.
 */
function fittedLoop(): MemoryLearningLoop {
  const loop = new MemoryLearningLoop();
  const base: Omit<FeedbackEvent, 'id' | 'memoryId' | 'signal' | 'score' | 'at'> = {};
  loop.recordFeedback({
    ...base,
    id: 'f-helpful',
    memoryId: 'm1',
    signal: 'helpful',
    score: 0.9,
    at: NOW,
  });
  loop.recordFeedback({
    ...base,
    id: 'f-m1',
    memoryId: 'm2',
    signal: 'misled',
    score: 0.1,
    at: NOW,
  });
  loop.recordFeedback({
    ...base,
    id: 'f-m2',
    memoryId: 'm3',
    signal: 'misled',
    score: 0.1,
    at: NOW,
  });
  loop.recordFeedback({
    ...base,
    id: 'f-m3',
    memoryId: 'm4',
    signal: 'misled',
    score: 0.1,
    at: NOW,
  });
  loop.recordFeedback({
    ...base,
    id: 'f-m4',
    memoryId: 'm5',
    signal: 'misled',
    score: 0.1,
    at: NOW,
  });
  return loop;
}

function system(options: Partial<CortexMemoryOptions> & { llm: LLM }): CortexMemory {
  return new CortexMemory({
    now: NOW,
    gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: Number.POSITIVE_INFINITY },
    ...options,
  });
}

describe('calibrated retrieval wiring (issue #1 decision point)', () => {
  it('closes the gate from a fitted calibrator WITHOUT consulting the model', async () => {
    const seen: string[] = [];
    const memory = system({
      llm: recordingLlm(seen),
      learning: fittedLoop(),
      calibratedRetrieval: true,
      gate: {
        threshold: 0,
        retrievalThreshold: 0.2,
        sessionBudget: Number.POSITIVE_INFINITY,
        // Raw utility 0.3 >= 0.2, so the RAW gate would answer. The fitted
        // calibrator maps 0.3 -> 0.054 < 0.2, so only the CALIBRATED branch
        // declines. This separates the two comparators behaviourally.
        valueFunction: constantValue(0.3),
      },
    });

    const answer = await memory.answerAbstention('Where did I travel?', [
      'user: I went to Lisbon.',
    ]);
    expect(answer).toBeNull();
    expect(seen).toHaveLength(0);
    expect(memory.abstentionReasons().threshold).toBe(1);
  });

  it('keeps the historical raw path when calibratedRetrieval is absent', async () => {
    const seen: string[] = [];
    const memory = system({
      llm: recordingLlm(seen, 'Berlin'),
      learning: fittedLoop(),
      gate: {
        threshold: 0,
        retrievalThreshold: 0.5,
        sessionBudget: Number.POSITIVE_INFINITY,
        valueFunction: constantValue(0.6),
      },
    });
    const answer = await memory.answerAbstention('Where did I travel?', [
      'user: I went to Lisbon.',
    ]);
    expect(answer).toBe('Berlin');
    expect(seen).toHaveLength(1);
    expect(memory.abstentionReasons().llm).toBe(0);
  });

  it('keeps the historical path when opt-in has no labels yet (no fabricated boundary)', async () => {
    const seen: string[] = [];
    const memory = system({
      llm: recordingLlm(seen, 'Berlin'),
      learning: new MemoryLearningLoop(), // no feedback -> calibrator() undefined
      calibratedRetrieval: true,
      gate: {
        threshold: 0,
        // Raw utility 0.6 >= 0.6 answers. A FABRICATED constant calibrator
        // mapping everything to 0.5 would fall BELOW 0.6 and wrongly decline —
        // so this fixture distinguishes the honest fallback from a fabricated
        // boundary, the defect gap 3 forbids.
        retrievalThreshold: 0.6,
        sessionBudget: Number.POSITIVE_INFINITY,
        valueFunction: constantValue(0.6),
      },
    });
    const answer = await memory.answerAbstention('Where did I travel?', [
      'user: I went to Lisbon.',
    ]);
    expect(answer).toBe('Berlin');
    expect(seen).toHaveLength(1);
  });

  it('rejects an out-of-interval threshold ONLY in calibrated mode', () => {
    expect(() =>
      system({
        llm: recordingLlm([]),
        calibratedRetrieval: true,
        gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 1 },
      }),
    ).toThrow(/retrievalThreshold/);
    expect(() =>
      system({
        llm: recordingLlm([]),
        calibratedRetrieval: true,
        gate: { threshold: 0, retrievalThreshold: 1, sessionBudget: 1 },
      }),
    ).toThrow(/retrievalThreshold/);
    // raw mode keeps 0 legal (identity configuration).
    expect(() =>
      system({
        llm: recordingLlm([]),
        gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 1 },
      }),
    ).not.toThrow();
  });

  it('empty evidence still declines with the empty reason, not threshold', async () => {
    const memory = system({
      llm: recordingLlm([]),
      learning: fittedLoop(),
      calibratedRetrieval: true,
      gate: {
        threshold: 0,
        retrievalThreshold: 0.5,
        sessionBudget: Number.POSITIVE_INFINITY,
      },
    });
    const answer = await memory.answerAbstention('Where did I travel?', []);
    expect(answer).toBeNull();
    const reasons = memory.abstentionReasons();
    expect(reasons?.empty).toBe(1);
    expect(reasons?.threshold).toBe(0);
  });
});
