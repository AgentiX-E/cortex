/**
 * The three session-continuity evaluation arms and their dataset.
 *
 * ## What each arm may see
 *
 * - `session-off`: no continuity context at all — the answerer sees the question only.
 * - `session-on`: turns and stored summaries of the asked session, trimmed by the case budget.
 * - `cross-session-on`: the same, plus turns and summaries of the case's other owner sessions,
 *   narrowed through the profile's `scopeFilter`: a scope that needs both `owner` and `deviceId`
 *   degrades to the asked session when either is missing, and the context carries `degraded: true`.
 *
 * Answering and judging are injected ports. Nothing in this module calls a model, reads storage or
 * compares an answer by itself except the default exact-match judge; a deterministic oracle
 * answerer in a test and a real system in a benchmark run the same arms.
 */

import { scopeFilter } from '@agentix-e/cortex-core';
import type { SessionScope } from '@agentix-e/cortex-core';
import { mcnemarExact, wilsonInterval, type Interval } from '../proactive/stats.js';

/** The session evaluation dataset schema string. */
export const SESSION_DATASET_SCHEMA = 'cortex.session.dataset/1';
/** The session report schema string. */
export const SESSION_REPORT_SCHEMA = 'cortex.session.report/1';

/** The three arms, closed, in comparison order. */
export const SESSION_ARM_NAMES = ['session-off', 'session-on', 'cross-session-on'] as const;

/** One arm name. */
export type SessionArmName = (typeof SESSION_ARM_NAMES)[number];

/** One stored turn as the arms read it. */
export type SessionArmTurn = {
  readonly sessionId: string;
  readonly ordinal: number;
  readonly text: string;
};

/** One stored summary as the arms read it. */
export type SessionArmSummaryInput = {
  readonly sessionId: string;
  readonly text: string;
};

/** One question over a session dataset. */
export type SessionArmCase = {
  readonly id: string;
  readonly sessionId: string;
  readonly owner: string;
  readonly deviceId: string;
  readonly query: string;
  readonly expected: string | null;
  readonly scope: SessionScope;
  /** Other sessions belonging to `owner` besides `sessionId`. */
  readonly otherSessions?: readonly string[];
  readonly budget?: number;
  readonly turns: readonly SessionArmTurn[];
  readonly summaries?: readonly SessionArmSummaryInput[];
};

/** The dataset the session arms read. */
export type SessionArmDataset = {
  readonly schema: typeof SESSION_DATASET_SCHEMA;
  readonly name: string;
  readonly cases: readonly SessionArmCase[];
};

/** What the answerer of one arm receives for one case. */
export type SessionArmContext = {
  readonly arm: SessionArmName;
  readonly caseId: string;
  readonly query: string;
  readonly turns: readonly SessionArmTurn[];
  readonly summaries: readonly SessionArmSummaryInput[];
  readonly degraded: boolean;
};

/** Injected answering port. */
export type SessionArmAnswerer = (
  testCase: SessionArmCase,
  context: SessionArmContext,
) => string | null | Promise<string | null>;

/** Injected judging port. */
export type SessionArmJudge = (
  testCase: SessionArmCase,
  answer: string | null,
) => boolean | Promise<boolean>;

/** The outcome of one case under one arm. */
export type SessionArmOutcome = {
  readonly id: string;
  readonly arm: SessionArmName;
  readonly answer: string | null;
  readonly correct: boolean;
  readonly context: SessionArmContext;
};

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Exact-match judge for session answers; null matches only an unanswerable (null) gold. */
export function exactSessionJudge(testCase: SessionArmCase, answer: string | null): boolean {
  if (testCase.expected === null) return answer === null;
  if (answer === null) return false;
  return normalize(answer) === normalize(testCase.expected);
}

function withinBudget(turns: readonly SessionArmTurn[], budget: number): SessionArmTurn[] {
  const kept: SessionArmTurn[] = [];
  let spent = 0;
  for (const turn of turns) {
    if (spent + turn.text.length > budget) continue;
    kept.push(turn);
    spent += turn.text.length;
  }
  return kept;
}

function buildContext(testCase: SessionArmCase, arm: SessionArmName): SessionArmContext {
  const empty: SessionArmContext = {
    arm,
    caseId: testCase.id,
    query: testCase.query,
    turns: [],
    summaries: [],
    degraded: false,
  };
  if (arm === 'session-off') return empty;

  const budget = testCase.budget ?? Number.POSITIVE_INFINITY;
  const requestedScope = arm === 'cross-session-on' ? testCase.scope : 'session';
  const { scope, degraded } = scopeFilter(requestedScope, testCase.owner, testCase.deviceId);
  const visible =
    scope === 'session'
      ? [testCase.sessionId]
      : [testCase.sessionId, ...(testCase.otherSessions ?? [])];
  const visibleSet = new Set(visible);
  const turns = [...testCase.turns]
    .filter((turn) => visibleSet.has(turn.sessionId))
    .sort((a, b) =>
      a.sessionId === b.sessionId ? a.ordinal - b.ordinal : a.sessionId < b.sessionId ? -1 : 1,
    );
  const summaries = (testCase.summaries ?? []).filter((summary) =>
    visibleSet.has(summary.sessionId),
  );
  return {
    arm,
    caseId: testCase.id,
    query: testCase.query,
    turns: withinBudget(turns, budget),
    summaries,
    degraded,
  };
}

/** Run one arm over a dataset. */
export async function runSessionArm(
  dataset: SessionArmDataset,
  arm: SessionArmName,
  ports: { readonly answerer: SessionArmAnswerer; readonly judge?: SessionArmJudge },
): Promise<SessionArmOutcome[]> {
  const judge = ports.judge ?? exactSessionJudge;
  const outcomes: SessionArmOutcome[] = [];
  for (const testCase of dataset.cases) {
    const context = buildContext(testCase, arm);
    const answer = await ports.answerer(testCase, context);
    const correct = await judge(testCase, answer);
    outcomes.push({ id: testCase.id, arm, answer, correct, context });
  }
  return outcomes;
}

/** Per-arm summary. */
export type SessionArmSummary = {
  readonly arm: SessionArmName;
  readonly total: number;
  readonly correct: number;
  readonly accuracy: number;
  readonly abstained: number;
  readonly wilson: Interval;
};

/** One paired comparison between two arms. */
export type SessionPairing = {
  readonly baseline: SessionArmName;
  readonly feature: SessionArmName;
  readonly baselineOnly: number;
  readonly featureOnly: number;
  readonly mcnemarP: number;
};

/** One case outcome record. */
export type SessionCaseRecord = {
  readonly id: string;
  readonly arm: SessionArmName;
  readonly answer: string | null;
  readonly correct: boolean;
  readonly degraded: boolean;
  readonly turns: number;
};

/** The session evaluation report. */
export type SessionReport = {
  readonly schema: typeof SESSION_REPORT_SCHEMA;
  readonly dataset: string;
  readonly generatedAt: string;
  readonly arms: readonly SessionArmSummary[];
  readonly cases: readonly SessionCaseRecord[];
  readonly pairing: readonly SessionPairing[];
};

function pairOutcomes(
  baseline: SessionArmName,
  feature: SessionArmName,
  baselineOutcomes: readonly SessionArmOutcome[],
  featureOutcomes: readonly SessionArmOutcome[],
): SessionPairing {
  let baselineOnly = 0;
  let featureOnly = 0;
  for (let index = 0; index < baselineOutcomes.length; index++) {
    const base = (baselineOutcomes[index] as SessionArmOutcome).correct;
    const feat = (featureOutcomes[index] as SessionArmOutcome).correct;
    if (base && !feat) baselineOnly += 1;
    else if (!base && feat) featureOnly += 1;
  }
  return {
    baseline,
    feature,
    baselineOnly,
    featureOnly,
    mcnemarP: mcnemarExact(baselineOnly, featureOnly),
  };
}

/** Run all three arms, summarise them and pair the two continuity arms against the baseline. */
export async function runSessionEvaluation(
  dataset: SessionArmDataset,
  options: { readonly generatedAt: string } & {
    readonly answerer: SessionArmAnswerer;
    readonly judge?: SessionArmJudge;
  },
): Promise<SessionReport> {
  const perArm: { arm: SessionArmName; outcomes: SessionArmOutcome[] }[] = [];
  for (const arm of SESSION_ARM_NAMES) {
    perArm.push({
      arm,
      outcomes: await runSessionArm(dataset, arm, {
        answerer: options.answerer,
        ...(options.judge === undefined ? {} : { judge: options.judge }),
      }),
    });
  }
  const arms: SessionArmSummary[] = perArm.map(({ arm, outcomes }) => {
    const total = outcomes.length;
    const correct = outcomes.filter((outcome) => outcome.correct).length;
    const abstained = outcomes.filter((outcome) => outcome.answer === null).length;
    return {
      arm,
      total,
      correct,
      accuracy: total === 0 ? 0 : correct / total,
      abstained,
      wilson: wilsonInterval(correct, total),
    };
  });
  const cases: SessionCaseRecord[] = [];
  for (const { arm, outcomes } of perArm) {
    for (const outcome of outcomes) {
      cases.push({
        id: outcome.id,
        arm,
        answer: outcome.answer,
        correct: outcome.correct,
        degraded: outcome.context.degraded,
        turns: outcome.context.turns.length,
      });
    }
  }
  const off = perArm[0] as { outcomes: SessionArmOutcome[] };
  const on = perArm[1] as { outcomes: SessionArmOutcome[] };
  const cross = perArm[2] as { outcomes: SessionArmOutcome[] };
  return {
    schema: SESSION_REPORT_SCHEMA,
    dataset: dataset.name,
    generatedAt: options.generatedAt,
    arms,
    cases,
    pairing: [
      pairOutcomes('session-off', 'session-on', off.outcomes, on.outcomes),
      pairOutcomes('session-off', 'cross-session-on', off.outcomes, cross.outcomes),
    ],
  };
}
