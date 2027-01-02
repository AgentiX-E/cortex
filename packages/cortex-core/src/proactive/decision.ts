/**
 * The proactive decision: a pure, deterministic evaluation over one observation and the stored loops.
 *
 * ## Why one ordered cascade instead of a score
 *
 * "Should this loop be raised now?" is not a single number: a switch that is off outranks
 * everything, an expired loop is not merely low-scoring, and a sentence already spoken on the same
 * observation must not repeat however relevant it is. The function therefore walks a fixed order
 * of reasons — `switch-off`, `no-open-loop`, `expired`, `not-due`, `already-spoken`,
 * `low-overlap`, `low-confidence`, `speak` — eliminating candidates at each step and reporting the
 * first reason that eliminated the last one. The order is part of the contract: a caller that
 * renders `reason` depends on it, and the tests assert it.
 *
 * ## The observation convention
 *
 * `observations` is the ordered store read the caller already has; its **last** entry is the
 * observation being judged, so the decision's `observationDigest` is that entry's digest and echo
 * suppression compares the ledger against it. An empty list is allowed (no digest, empty text) and
 * simply fails the overlap gate.
 */

import { scoreOverlap } from './gate.js';
import { PROACTIVE_DECISION_SCHEMA } from './types.js';
import type {
  OpenLoop,
  ProactiveDecision,
  ProactiveObservation,
  ProactiveSilenceReason,
  ProactiveSwitch,
  SpokenEntry,
} from './types.js';

/** The inputs one decision is a function of. All of them are values, so a decision replays exactly. */
export type ProactiveDecisionInput = {
  readonly switch: ProactiveSwitch;
  readonly openLoops: readonly OpenLoop[];
  readonly observations: readonly ProactiveObservation[];
  readonly spoken: readonly SpokenEntry[];
  readonly threshold: number;
  readonly overlapThreshold: number;
  readonly now: number;
};

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byId(a: OpenLoop, b: OpenLoop): number {
  return compareIds(a.id, b.id);
}

/** The first id of a list the caller has already established is non-empty. */
function firstId(loops: readonly OpenLoop[]): string {
  return (loops[0] as OpenLoop).id;
}

/** Decide whether an observation warrants speaking about one open loop. Pure; deterministic. */
export function decideProactive(input: ProactiveDecisionInput): ProactiveDecision {
  const latest = input.observations[input.observations.length - 1];
  const observationDigest = latest === undefined ? '' : latest.digest;
  const observationText = latest === undefined ? '' : latest.text;

  const silent = (
    reason: ProactiveSilenceReason,
    intentionId: string | null,
  ): ProactiveDecision => ({
    schema: PROACTIVE_DECISION_SCHEMA,
    intentionId,
    observationDigest,
    status: 'silent',
    reason,
    score: 0,
  });

  if (!input.switch.enabled) return silent('switch-off', null);

  // Sorted by id once so every later filter preserves a deterministic order and ties break by id.
  const active = input.openLoops
    .filter((loop) => loop.status === 'open' || loop.status === 'armed')
    .sort(byId);
  if (active.length === 0) return silent('no-open-loop', null);

  const isExpired = (loop: OpenLoop): boolean =>
    loop.dueAt !== undefined && input.now >= loop.dueAt;
  const notExpired = active.filter((loop) => !isExpired(loop));
  if (notExpired.length === 0) return silent('expired', firstId(active));

  const isNotDue = (loop: OpenLoop): boolean => loop.dueAt !== undefined && input.now < loop.dueAt;
  const due = notExpired.filter((loop) => !isNotDue(loop));
  if (due.length === 0) return silent('not-due', firstId(notExpired));

  const spokenOn = (loop: OpenLoop): boolean =>
    input.spoken.some(
      (entry) =>
        entry.sessionId === loop.sessionId &&
        entry.intentionId === loop.id &&
        entry.observationDigest === observationDigest,
    );
  const unspoken = due.filter((loop) => !spokenOn(loop));
  if (unspoken.length === 0) return silent('already-spoken', firstId(due));

  const scored = unspoken.map((loop) => ({
    loop,
    score: scoreOverlap(observationText, loop.targets.length > 0 ? loop.targets : [loop.text]),
  }));
  const overlapping = scored.filter((entry) => entry.score >= input.overlapThreshold);
  if (overlapping.length === 0)
    return silent('low-overlap', (scored[0] as { loop: OpenLoop }).loop.id);

  const confident = overlapping.filter((entry) => entry.score >= input.threshold);
  if (confident.length === 0)
    return silent('low-confidence', (overlapping[0] as { loop: OpenLoop }).loop.id);

  const ranked = [...confident].sort(
    (a, b) => b.score - a.score || compareIds(a.loop.id, b.loop.id),
  );
  const winner = ranked[0] as { loop: OpenLoop; score: number };
  return {
    schema: PROACTIVE_DECISION_SCHEMA,
    intentionId: winner.loop.id,
    observationDigest,
    status: 'speak',
    reason: 'speak',
    score: winner.score,
  };
}
