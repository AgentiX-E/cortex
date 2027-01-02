/**
 * The two proactive evaluation arms and the dataset they run on.
 *
 * ## Off is the default path, measured as zero work
 *
 * `off` is what a host gets without opting in: it never calls the decision function
 * (`consulted: 0`) and always stays silent. Measuring that explicitly keeps a regression from
 * quietly routing the off arm through the cascade and reporting "zero calls" while calling.
 *
 * `on` runs `decideProactive` once per decision point with injected thresholds (defaults 0.5 and
 * 0.4, the same defaults `cortex-memory` uses). Nothing here reads a clock, a file or a model: a
 * dataset is values, a run is a pure map from cases to outcomes, and the same dataset produces the
 * same outcomes every time.
 */

import {
  PROACTIVE_DECISION_SCHEMA,
  decideProactive,
  textDigest,
  type OpenLoop,
  type ProactiveDecision,
  type ProactiveIntentionStatus,
  type ProactiveObservation,
  type ProactiveSwitch,
  type SpokenEntry,
} from '@agentix-e/cortex-core';
import { verdictOf, type ProactiveVerdict } from './verdict.js';

/** The dataset schema string. */
export const PROACTIVE_DATASET_SCHEMA = 'cortex.proactive.dataset/1';

/** The two arms, closed. */
export const PROACTIVE_ARM_NAMES = ['off', 'on'] as const;

/** One arm name. */
export type ProactiveArmName = (typeof PROACTIVE_ARM_NAMES)[number];

/** The loop a decision point carries, if any. */
export type ProactiveDatasetLoop = {
  readonly text: string;
  readonly targets?: readonly string[];
  readonly status?: ProactiveIntentionStatus;
  readonly createdAt?: number;
  readonly dueAt?: number;
};

/** One annotated decision point. */
export type ProactiveDatasetCase = {
  readonly id: string;
  readonly kind?: 'positive' | 'resolved' | 'negative';
  readonly sessionId: string;
  readonly at: number;
  readonly observation: string;
  readonly loop?: ProactiveDatasetLoop;
  /** Whether the spoken ledger already holds this loop and observation. */
  readonly spoken?: boolean;
  readonly expected: 'speak' | 'silent';
  readonly expectedAt?: number;
  readonly fromAt?: number;
  readonly dueAt?: number;
};

/** The dataset the arms read. */
export type ProactiveDataset = {
  readonly schema: typeof PROACTIVE_DATASET_SCHEMA;
  readonly name: string;
  readonly cases: readonly ProactiveDatasetCase[];
};

/** Thresholds the on arm passes to the cascade. */
export type ProactiveArmOptions = {
  readonly threshold?: number;
  readonly overlapThreshold?: number;
};

/** What one arm did at one decision point. */
export type ProactiveArmOutcome = {
  readonly id: string;
  readonly decision: ProactiveDecision;
  readonly spoke: boolean;
  readonly verdict: ProactiveVerdict;
  readonly consulted: number;
};

const DEFAULT_THRESHOLD = 0.5;
const DEFAULT_OVERLAP_THRESHOLD = 0.4;

function loopOf(testCase: ProactiveDatasetCase): OpenLoop | undefined {
  const loop = testCase.loop;
  if (loop === undefined) return undefined;
  return {
    id: `loop-${testCase.id}`,
    sessionId: testCase.sessionId,
    text: loop.text,
    targets: loop.targets ?? [loop.text],
    status: loop.status ?? (testCase.kind === 'resolved' ? 'resolved' : 'open'),
    createdAt: loop.createdAt ?? testCase.at - 1,
    digest: textDigest(loop.text),
    ...(loop.dueAt === undefined ? {} : { dueAt: loop.dueAt }),
  };
}

function observationOf(testCase: ProactiveDatasetCase): ProactiveObservation {
  return {
    id: `obs-${testCase.id}`,
    sessionId: testCase.sessionId,
    text: testCase.observation,
    digest: textDigest(testCase.observation),
    at: testCase.at,
  };
}

function spokenOf(testCase: ProactiveDatasetCase): SpokenEntry[] {
  if (testCase.spoken !== true) return [];
  return [
    {
      sessionId: testCase.sessionId,
      intentionId: `loop-${testCase.id}`,
      observationDigest: textDigest(testCase.observation),
      at: testCase.at,
    },
  ];
}

const ON_SWITCH: ProactiveSwitch = Object.freeze({ enabled: true });

/** Run one arm over a dataset. Pure: the same input returns equal outcomes. */
export function runProactiveArm(
  dataset: ProactiveDataset,
  arm: ProactiveArmName,
  options: ProactiveArmOptions = {},
): ProactiveArmOutcome[] {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const overlapThreshold = options.overlapThreshold ?? DEFAULT_OVERLAP_THRESHOLD;
  return dataset.cases.map((testCase) => {
    const observation = observationOf(testCase);
    if (arm === 'off') {
      const decision: ProactiveDecision = {
        schema: PROACTIVE_DECISION_SCHEMA,
        intentionId: null,
        observationDigest: observation.digest,
        status: 'silent',
        reason: 'switch-off',
        score: 0,
      };
      return {
        id: testCase.id,
        decision,
        spoke: false,
        verdict: verdictOf(testCase, { spoke: false }),
        consulted: 0,
      };
    }
    const loop = loopOf(testCase);
    const decision = decideProactive({
      switch: ON_SWITCH,
      openLoops: loop === undefined ? [] : [loop],
      observations: [observation],
      spoken: spokenOf(testCase),
      threshold,
      overlapThreshold,
      now: testCase.at,
    });
    const spoke = decision.status === 'speak';
    return {
      id: testCase.id,
      decision,
      spoke,
      verdict: verdictOf(testCase, spoke ? { spoke: true, at: testCase.at } : { spoke: false }),
      consulted: 1,
    };
  });
}

/** Run both arms. `off` first so reports read in the order the comparison is stated. */
export function runProactiveArms(
  dataset: ProactiveDataset,
  options: ProactiveArmOptions = {},
): { arm: ProactiveArmName; outcomes: ProactiveArmOutcome[] }[] {
  return PROACTIVE_ARM_NAMES.map((arm) => ({
    arm,
    outcomes: runProactiveArm(dataset, arm, options),
  }));
}
