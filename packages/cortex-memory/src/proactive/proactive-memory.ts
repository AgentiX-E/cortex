/**
 * The proactive memory view: consult, speak, resolve, add an open loop, read the census.
 *
 * ## The order inside `consult` is the contract
 *
 * 1. A switched-off profile reads nothing and writes nothing: the decision is `switch-off` and the
 *    store is not touched, which is what makes the default path free.
 * 2. The observation is appended **before** the read (write-behind), deduplicated by digest.
 * 3. The read passes the store's observations with any entry carrying the current digest removed,
 *    then appends the current observation as the last element: echo suppression means an older
 *    copy of the same wording never enters evidence, and the decision still knows which
 *    observation it is judging.
 * 4. `decideProactive` evaluates the cascade; a `speak` writes the ledger entry, moves the loop to
 *    `spoken`, and promotes the observation through the existing `admitTurns` gate.
 *
 * ## Why `speak` exists beside `consult`
 *
 * `consult` decides and, on `speak`, records the raising. `speak` is the explicit entry for a host
 * that wants to record a raising it initiated itself; it is idempotent through the ledger key.
 */

import {
  normalizeSessionId,
  PROACTIVE_DECISION_SCHEMA,
  PROACTIVE_SILENCE_REASONS,
  decideProactive,
  initialState,
  proactiveDigest,
  resolveProactiveSwitch,
  textDigest,
  transitionOutcome,
} from '@agentix-e/cortex-core';
import type {
  OpenLoop,
  ProactiveDecision,
  ProactiveObservation,
  ProactiveSilenceReason,
  ProactiveSwitch,
  ProactiveSwitchInput,
  SessionAwareMemorySystem,
} from '@agentix-e/cortex-core';
import { admitTurns } from '../admission.js';
import { ProactiveStoreError } from './errors.js';
import type { ProactiveStore } from './proactive-store.js';

/** The decision threshold used when the caller does not supply one. */
export const PROACTIVE_DEFAULT_THRESHOLD = 0.5;
/** The overlap threshold used when the caller does not supply one. */
export const PROACTIVE_DEFAULT_OVERLAP_THRESHOLD = 0.4;
/** The admission threshold the promotion step hands to `admitTurns`. */
export const PROACTIVE_PROMOTION_THRESHOLD = 0.5;

/** The observation a caller offers `consult`; the profile fills `sessionId` and `digest`. */
export type ProactiveObservationInput = {
  readonly id: string;
  readonly text: string;
  readonly at: number;
  readonly source?: string;
  readonly kind?: 'ui' | 'speech' | 'event';
};

/** Counters the profile keeps in memory for `census()`. */
export type ProactiveMemoryCensus = {
  readonly consults: number;
  readonly spoken: number;
  readonly silent: number;
  /** Observations admitted through `admitTurns` after a `speak`. */
  readonly promoted: number;
  readonly byReason: Readonly<Record<ProactiveSilenceReason, number>>;
};

export interface ProactiveMemory {
  consult(input: {
    sessionId: string;
    observation: ProactiveObservationInput;
  }): Promise<ProactiveDecision>;
  speak(input: {
    sessionId: string;
    intentionId: string;
    observationDigest: string;
  }): Promise<void>;
  resolve(input: { sessionId: string; intentionId: string }): Promise<void>;
  addOpenLoop(input: {
    sessionId: string;
    text: string;
    targets?: readonly string[];
    dueAt?: number;
    owner?: string;
  }): Promise<OpenLoop>;
  census(): ProactiveMemoryCensus;
}

function zeroReasons(): Record<ProactiveSilenceReason, number> {
  const counts = {} as Record<ProactiveSilenceReason, number>;
  for (const reason of PROACTIVE_SILENCE_REASONS) counts[reason] = 0;
  return counts;
}

export function createProactiveMemory(options: {
  /** The memory system the profile sits beside; the store is injected separately. */
  memory: SessionAwareMemorySystem;
  store: ProactiveStore;
  switch?: ProactiveSwitchInput;
  env?: Readonly<Record<string, string | undefined>>;
  now: () => number;
  threshold?: number;
  overlapThreshold?: number;
}): ProactiveMemory {
  const store = options.store;
  const switchState: ProactiveSwitch = resolveProactiveSwitch(options.switch, options.env ?? {});
  const threshold = options.threshold ?? PROACTIVE_DEFAULT_THRESHOLD;
  const overlapThreshold = options.overlapThreshold ?? PROACTIVE_DEFAULT_OVERLAP_THRESHOLD;
  const consults = { total: 0, spoken: 0, silent: 0, promoted: 0, byReason: zeroReasons() };

  const findLoop = async (sessionId: string, intentionId: string): Promise<OpenLoop> => {
    const loops = await store.openLoops.list({ sessionId });
    const loop = loops.find((entry) => entry.id === intentionId);
    if (loop === undefined) {
      throw new ProactiveStoreError(
        `open loop ${intentionId} is not stored in session ${sessionId}`,
      );
    }
    return loop;
  };

  /** Record one raising: ledger entry, loop transition, admission of the observation. */
  const recordRaised = async (
    sessionId: string,
    loop: OpenLoop,
    observationDigest: string,
    text: string,
  ): Promise<void> => {
    await store.spoken.mark({
      sessionId,
      intentionId: loop.id,
      observationDigest,
      at: options.now(),
    });
    const outcome = transitionOutcome(loop, 'speak', options.now());
    if (outcome.applied) await store.openLoops.update(outcome.state);
    const admitted = admitTurns([text], {
      now: options.now(),
      threshold: PROACTIVE_PROMOTION_THRESHOLD,
    });
    consults.promoted += admitted.length;
  };

  const consult = async (input: {
    sessionId: string;
    observation: ProactiveObservationInput;
  }): Promise<ProactiveDecision> => {
    const sessionId = normalizeSessionId(input.sessionId);
    if (!switchState.enabled) {
      return {
        schema: PROACTIVE_DECISION_SCHEMA,
        intentionId: null,
        observationDigest: textDigest(input.observation.text),
        status: 'silent',
        reason: 'switch-off',
        score: 0,
      };
    }

    const digest = textDigest(input.observation.text);
    const full: ProactiveObservation = {
      id: input.observation.id,
      sessionId,
      text: input.observation.text,
      digest,
      at: input.observation.at,
      ...(input.observation.source === undefined ? {} : { source: input.observation.source }),
      ...(input.observation.kind === undefined ? {} : { kind: input.observation.kind }),
    };
    const stored = await store.observations.append(full);
    const all = await store.observations.since(0);
    const others = all.filter((entry) => entry.digest !== digest);
    const loops = await store.openLoops.list({ sessionId });
    const spoken = await store.spoken.list(sessionId);

    const decision = decideProactive({
      switch: switchState,
      openLoops: loops,
      observations: [...others, stored],
      spoken,
      threshold,
      overlapThreshold,
      now: options.now(),
    });

    consults.total += 1;
    if (decision.status === 'speak') {
      consults.spoken += 1;
      // `decideProactive` picks the winner from `loops`, so the lookup below always finds it.
      const loop = loops.find((entry) => entry.id === decision.intentionId) as OpenLoop;
      await recordRaised(sessionId, loop, digest, stored.text);
    } else {
      consults.silent += 1;
      consults.byReason[decision.reason as ProactiveSilenceReason] += 1;
    }
    return decision;
  };

  const speak = async (input: {
    sessionId: string;
    intentionId: string;
    observationDigest: string;
  }): Promise<void> => {
    const sessionId = normalizeSessionId(input.sessionId);
    const loop = await findLoop(sessionId, input.intentionId);
    const observations = await store.observations.since(0);
    const fresh = observations.find((entry) => entry.digest === input.observationDigest);
    await recordRaised(
      sessionId,
      loop,
      input.observationDigest,
      fresh === undefined ? loop.text : fresh.text,
    );
  };

  const resolve = async (input: { sessionId: string; intentionId: string }): Promise<void> => {
    const sessionId = normalizeSessionId(input.sessionId);
    const loop = await findLoop(sessionId, input.intentionId);
    await store.openLoops.resolve(loop.id);
  };

  const addOpenLoop = async (input: {
    sessionId: string;
    text: string;
    targets?: readonly string[];
    dueAt?: number;
    owner?: string;
  }): Promise<OpenLoop> => {
    const text = input.text.trim();
    if (text === '') throw new ProactiveStoreError('open loop text must not be blank');
    const sessionId = normalizeSessionId(input.sessionId);
    const digest = textDigest(text);
    const id = `loop-${proactiveDigest([sessionId, digest]).slice(0, 16)}`;
    const loop = initialState({
      id,
      sessionId,
      text,
      targets: input.targets === undefined ? [] : [...input.targets],
      createdAt: options.now(),
      digest,
      ...(input.dueAt === undefined ? {} : { dueAt: input.dueAt }),
      ...(input.owner === undefined ? {} : { owner: input.owner }),
    });
    return store.openLoops.add(loop);
  };

  const census = (): ProactiveMemoryCensus => ({
    consults: consults.total,
    spoken: consults.spoken,
    silent: consults.silent,
    promoted: consults.promoted,
    byReason: { ...consults.byReason },
  });

  return { consult, speak, resolve, addOpenLoop, census };
}
