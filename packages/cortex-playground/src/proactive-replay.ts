/**
 * The proactive replay: one deterministic pass of the pure decision cascade over a short script.
 *
 * ## Why replay instead of a live consult
 *
 * The portal already renders what a stored session decided (`session-view`). Tuning the two
 * thresholds, however, needs the opposite direction: "what would the cascade decide on these
 * observations with these loops and this threshold?". This module answers that from values only —
 * no store, no clock, no model — by running `decideProactive` step by step and applying the same
 * bookkeeping the memory view applies on a raising: the spoken ledger gains one entry and the
 * winning loop moves to `spoken`, so the rest of the replay sees what a real session would see.
 *
 * ## What it deliberately does not model
 *
 * `dueAt` follows the adjudicated reading of the contract (it is a TTL stamp, not a reminder
 * time): a replay has no wall clock, so loops are created without `dueAt` and the cascade is
 * exercised for the reasons a host controls — overlap, confidence and the spoken ledger. Reminder
 * scheduling belongs to the host that calls `consult`, as documented in
 * `docs/DESIGN-PROACTIVE-MEMORY.md`.
 */

import {
  PROACTIVE_SILENCE_REASONS,
  decideProactive,
  normalizeSessionId,
  proactiveDigest,
  textDigest,
  transition,
} from '@agentix-e/cortex-core';
import type {
  OpenLoop,
  ProactiveDecision,
  ProactiveObservation,
  ProactiveSilenceReason,
  SpokenEntry,
} from '@agentix-e/cortex-core';

/** One replay request: the script lines and the two thresholds the cascade reads. */
export type ProactiveReplayInput = {
  readonly sessionId: string;
  readonly loopTexts: readonly string[];
  readonly observationTexts: readonly string[];
  readonly threshold: number;
  readonly overlapThreshold: number;
};

/** One replay step: the observation as offered and the decision it produced. */
export type ProactiveReplayStep = {
  readonly step: number;
  readonly observation: string;
  readonly decision: ProactiveDecision;
};

/** The whole replay: inputs echoed, every step, and the silence counts by reason. */
export type ProactiveReplay = {
  readonly sessionId: string;
  readonly loops: number;
  readonly threshold: number;
  readonly overlapThreshold: number;
  readonly steps: readonly ProactiveReplayStep[];
  readonly spoken: number;
  readonly silent: number;
  readonly byReason: Readonly<Record<ProactiveSilenceReason, number>>;
};

function zeroReasons(): Record<ProactiveSilenceReason, number> {
  const counts = {} as Record<ProactiveSilenceReason, number>;
  for (const reason of PROACTIVE_SILENCE_REASONS) counts[reason] = 0;
  return counts;
}

/** Replay the proactive cascade over one script. Throws `SessionScopeError` on a bad session id. */
export function replayProactive(input: ProactiveReplayInput): ProactiveReplay {
  const sessionId = normalizeSessionId(input.sessionId);
  const loops: OpenLoop[] = input.loopTexts.map((text, index) => ({
    id: `loop-${String(index + 1)}`,
    sessionId,
    text,
    targets: [],
    status: 'open',
    createdAt: 0,
    digest: proactiveDigest({ sessionId, text }),
  }));
  const observations: ProactiveObservation[] = [];
  const spoken: SpokenEntry[] = [];
  const steps: ProactiveReplayStep[] = [];
  const byReason = zeroReasons();
  let spokenCount = 0;
  let silentCount = 0;

  for (const [index, text] of input.observationTexts.entries()) {
    const step = index + 1;
    const observation: ProactiveObservation = {
      id: `observation-${String(step)}`,
      sessionId,
      text,
      digest: textDigest(text),
      at: step,
    };
    observations.push(observation);
    const decision = decideProactive({
      switch: { enabled: true },
      openLoops: loops,
      observations,
      spoken,
      threshold: input.threshold,
      overlapThreshold: input.overlapThreshold,
      now: step,
    });
    steps.push({ step, observation: text, decision });
    if (decision.status === 'speak') {
      spokenCount += 1;
      spoken.push({
        sessionId,
        intentionId: decision.intentionId as string,
        observationDigest: decision.observationDigest,
        at: step,
      });
      const winner = loops.findIndex((loop) => loop.id === decision.intentionId);
      loops[winner] = transition(loops[winner] as OpenLoop, 'speak', step);
    } else {
      silentCount += 1;
      byReason[decision.reason as ProactiveSilenceReason] += 1;
    }
  }

  return {
    sessionId,
    loops: loops.length,
    threshold: input.threshold,
    overlapThreshold: input.overlapThreshold,
    steps,
    spoken: spokenCount,
    silent: silentCount,
    byReason,
  };
}
