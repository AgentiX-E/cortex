/**
 * A reader that throws must leave nothing of the question before it, and must still be one
 * outcome.
 *
 * ## The run these tests are written against
 *
 * `50347059442` (the `R2` reader-family dispatch, `zhipu:glm-4.6`, `capability=MR`, four runs)
 * ended `failure` on `Audit the artifact against itself` with two lines:
 *
 * ```text
 * FAIL  census-unit   480 outcomes, 484 question-answers (121 x 4)
 * moved: 1 question(s) sent more than one prompt -- 46a3abf7(2)
 * ```
 *
 * Both lines are one event. Question `46a3abf7` ("How many tanks do I currently have...") was
 * refused by the provider's content filter (`400 ... contentFilter ... code 1301`) on all four
 * passes, so `runBenchmark` recorded the harness's blank `''` for it under its own per-question
 * catch. The throw unwound `answerSessions` before any write the happy path makes, and the
 * multi-session route never cleared its slots on entry: `lastRawOutput()` and `lastPromptText()`
 * still held question `6cb6f249`'s text (the social-media-breaks answer and its prompt). The
 * roster published both under the refused question's name, `promptVariants` counted the stale
 * prompt as a second variant, and `abstentionReasons` missed the four refused answers because
 * `#recordOutcome` is only reached on a return.
 *
 * ## What is asserted
 *
 * 1. Every per-question slot is empty after a throw, on the session route and on the flat route
 *    -- the contract `decline-resets-capture.test.ts` already pins for machine declines.
 * 2. The census books the thrown question once, as `failed`: a question-answer the harness
 *    records (the blank it substituted) still has an outcome in the arm's own census, which is
 *    the identity `census-unit` checks.
 * 3. A throw on a second consultation of the same question (the bare-decline retry) does not
 *    book a second outcome: the unit is the question, not the call.
 */
import { describe, expect, it } from 'vitest';
import type { LLM, MemoryValue, ValueFunction } from '@agentix-e/cortex-core';

import { CortexMemory } from '../memory.js';
import { ABSTAIN_TOKEN } from '../parse.js';

const NOW = 1_759_470_000_000;

const ALWAYS_ONE: ValueFunction = (_memory: MemoryValue) => 1;

function openSystem(
  llm: LLM,
  extra: Partial<ConstructorParameters<typeof CortexMemory>[0]> = {},
): CortexMemory {
  return new CortexMemory({
    now: NOW,
    llm,
    gate: {
      threshold: 0,
      retrievalThreshold: 0,
      sessionBudget: Number.POSITIVE_INFINITY,
      valueFunction: ALWAYS_ONE,
    },
    ...extra,
  });
}

/** An LLM that answers `answer` until `throwOnCall` (1-based), then throws the provider refusal. */
function refusingLlm(answer: string, throwOnCall: number): LLM {
  let calls = 0;
  return {
    complete: async () => {
      calls += 1;
      if (calls >= throwOnCall) {
        const error = new Error(
          'LLM request failed: 400 Bad Request — {"contentFilter":[{"level":1,"role":"user"}],"error":{"code":"1301"}}',
        );
        error.name = 'ProviderContentRefusal';
        throw error;
      }
      return answer;
    },
    completeStructured: async () => {
      throw new Error('unused by this package');
    },
  };
}

const EVIDENCE = ['[2023/02/15 (Wed) 03:14] user: I need to pick up two jackets.'];
const SESSIONS = [[EVIDENCE[0]!]];

describe('a thrown reader call leaves no trace of the previous question', () => {
  // The prompt and the delivery stay, and they are **this** question's: the prompt the reader was
  // sent is what the provider refused, and without it the artifact cannot prove that both arms of a
  // provider pair sent the same bytes on a refused question (`P1-a`, run `51354405144`). The stale
  // text the first version of this file was written against is prevented at entry -- `#enterRoute`
  // resets before any call -- so what remains after a throw is the delivery of the question that
  // threw. Only the model's own outcome is cleared, because there is none.
  it('keeps the refused question’s own delivery and clears its output on the session route', async () => {
    const memory = openSystem(refusingLlm('Berlin', 2));

    await memory.answerSessions('first', SESSIONS);
    // The premise: the first question populated the slots.
    expect(memory.lastRawOutput()).toBe('Berlin');
    expect(memory.lastPromptText()).not.toBeNull();
    expect(memory.lastRetrievedContext()).toEqual(EVIDENCE);

    await expect(memory.answerSessions('second', SESSIONS)).rejects.toThrow(/contentFilter/);

    expect(memory.lastRawOutput()).toBeNull();
    // The prompt is the second question's, not the first's: the stale-text defect is what this
    // distinguishes.
    expect(memory.lastPromptText()).toContain('second');
    expect(memory.lastPromptText()).not.toContain('first');
    expect(memory.lastRetrievedContext()).toEqual(EVIDENCE);
    expect(memory.lastAdmittedEvidence()).not.toBeNull();
    expect(memory.lastPromptEvidenceChars()).not.toBeNull();
    expect(memory.lastReview()).toBeNull();
    expect(memory.lastVote()).toBeNull();
  });

  it('keeps the refused question’s own delivery and clears its output on the flat route', async () => {
    const memory = openSystem(refusingLlm('Berlin', 2));

    await memory.answer('first', EVIDENCE);
    expect(memory.lastRawOutput()).toBe('Berlin');

    await expect(memory.answer('second', EVIDENCE)).rejects.toThrow(/contentFilter/);

    expect(memory.lastRawOutput()).toBeNull();
    expect(memory.lastPromptText()).toContain('second');
    expect(memory.lastRetrievedContext()).toEqual(EVIDENCE);
    expect(memory.lastAdmittedEvidence()).not.toBeNull();
  });
});

describe('a thrown reader call is one outcome in the census', () => {
  it('books the refused question as `failed` and leaves the other buckets alone', async () => {
    const memory = openSystem(refusingLlm('Berlin', 2));

    await memory.answerSessions('first', SESSIONS);
    await expect(memory.answerSessions('second', SESSIONS)).rejects.toThrow(/contentFilter/);

    expect(memory.abstentionReasons()).toEqual({
      empty: 0,
      threshold: 0,
      llm: 0,
      answered: 1,
      failed: 1,
    });
  });

  it('books a later answered question normally after a refusal', async () => {
    let calls = 0;
    const memory = openSystem({
      complete: async () => {
        calls += 1;
        if (calls === 2) throw new Error('LLM request failed: 400 — contentFilter code 1301');
        return calls === 1 ? 'Berlin' : 'Paris';
      },
      completeStructured: async () => {
        throw new Error('unused by this package');
      },
    });
    await memory.answer('one', EVIDENCE);
    await expect(memory.answer('two', EVIDENCE)).rejects.toThrow(/contentFilter/);
    await memory.answer('three', EVIDENCE);

    expect(memory.abstentionReasons()).toEqual({
      empty: 0,
      threshold: 0,
      llm: 0,
      answered: 2,
      failed: 1,
    });
    expect(memory.lastRawOutput()).toBe('Paris');
  });

  it('counts a throw on the bare-decline retry once, not once per consultation', async () => {
    let calls = 0;
    const memory = openSystem(
      {
        complete: async () => {
          calls += 1;
          if (calls === 1) return ABSTAIN_TOKEN;
          throw new Error('LLM request failed: 400 — contentFilter code 1301');
        },
        completeStructured: async () => {
          throw new Error('unused by this package');
        },
      },
      { reviewBareDecline: true },
    );

    await expect(memory.answerSessions('first', SESSIONS)).rejects.toThrow(/contentFilter/);

    expect(calls).toBe(2);
    expect(memory.abstentionReasons()).toEqual({
      empty: 0,
      threshold: 0,
      llm: 0,
      answered: 0,
      failed: 1,
    });
    expect(memory.lastRawOutput()).toBeNull();
  });
});
