/**
 * End-to-end product reachability for the host-observed adoption signal (note 16).
 *
 * The evaluation-side capability (`adoptionOf` + `scoreProvenance` in cortex-core)
 * must be reachable from the product entry a distributed host actually uses:
 * `MemoryLearningLoop`. This test drives the REAL loop with a REAL adoption
 * reading from archived benchmark data and asserts the loop can emit a verifiable
 * `host-observed` provenance WITHOUT the evaluator's `correct` entering the
 * feedback chain.
 *
 * RED first: this composition has no test yet.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { adoptionOf, type FeedbackEvent } from '@agentix-e/cortex-core';

import { MemoryLearningLoop } from '../learning-loop.js';

type ArchivedQuestion = {
  answer: string;
  correct: boolean;
};
type Archived = {
  questions: ArchivedQuestion[];
  ablation: { featureRetrievedContexts: string[][] };
};

// A committed fixture of real archived rows (extracted from the gitignored 87 MB
// ablation report) keeps this end-to-end test runnable in a clean CI checkout.
const artifactPath = resolve(process.cwd(), '../../tools/adoption-census-fixture.json');

function loadSample(count: number): Archived {
  const raw = JSON.parse(readFileSync(artifactPath, 'utf8')) as Archived;
  return {
    questions: raw.questions.slice(0, count),
    ablation: { featureRetrievedContexts: raw.ablation.featureRetrievedContexts.slice(0, count) },
  };
}

/**
 * The host's full loop for one question: observe the read window, compute the
 * post-hoc adoption from answer/turns, and report the verdict attributed to the
 * best turn. `correct` is deliberately not a parameter -- the host cannot feed it.
 */
function hostAnswers(
  loop: MemoryLearningLoop,
  question: ArchivedQuestion,
  turns: string[],
  index: number,
): void {
  const memoryId = `q${index}`;
  // Read-time utility the machine saw: delivered evidence volume (one proxy a
  // host can compute). This is the prediction the verdict is scored against.
  const readTimeUtility = Math.min(1, turns.length / 45);
  loop.observeRead(`w${index}`, [{ memoryId, at: 1, score: readTimeUtility }]);

  const adoption = adoptionOf({ answer: question.answer, turns });
  if (adoption.bestTurnIndex < 0) return; // unattributed: assign no credit

  const verdict: FeedbackEvent = {
    id: `f${index}`,
    memoryId,
    signal: adoption.score >= 0.5 ? 'helpful' : 'misled',
    score: adoption.score,
    at: 2,
    taskId: `task${index}`,
  };
  loop.recordFeedback(verdict);
}

describe('RED: host drives the adoption feedback loop from the product entry', () => {
  it('produces a verifiable host-observed provenance from real archived data', () => {
    const data = loadSample(30);
    const loop = new MemoryLearningLoop();
    data.questions.forEach((question, index) => {
      hostAnswers(loop, question, data.ablation.featureRetrievedContexts[index] ?? [], index);
    });

    const p = loop.scoreProvenance();
    expect(p.labelled).toBeGreaterThan(0);
    expect(p.comparable).toBe(p.labelled);
    expect(p.divergent).toBeGreaterThan(0); // post-hoc adoption differs from read-time utility
    expect(p.source).toBe('host-observed');
  });

  it('the verdict signal has both classes so a calibrator can be fitted', () => {
    const data = loadSample(30);
    const loop = new MemoryLearningLoop();
    data.questions.forEach((question, index) => {
      hostAnswers(loop, question, data.ablation.featureRetrievedContexts[index] ?? [], index);
    });
    const census = loop.census();
    expect(census.feedback.helpful).toBeGreaterThan(0);
    expect(census.feedback.misled).toBeGreaterThan(0);
    // Both classes present -> a real Platt fit is possible from host verdicts.
    expect(loop.calibrator()).toBeDefined();
  });

  it('a host that reports no verdicts cannot fabricate host-observed provenance', () => {
    const loop = new MemoryLearningLoop();
    loop.observeRead('w0', [{ memoryId: 'q0', at: 1, score: 0.5 }]);
    // No recordFeedback at all -- the honest reading is unverifiable, never a
    // self-declared host-observed state.
    expect(loop.scoreProvenance().source).toBe('unverifiable');
  });
});
