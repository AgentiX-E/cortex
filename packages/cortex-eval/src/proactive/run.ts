/**
 * The proactive evaluation run: validate a dataset, run both arms, pair them and write a report.
 *
 * ## Determinism
 *
 * Everything in the report is a function of the dataset, the thresholds and the caller-supplied
 * `generatedAt` string. Two runs with the same inputs serialise to the same bytes; the module never
 * reads a clock, so the timestamp is an input rather than a hidden source of drift.
 *
 * ## What the numbers mean
 *
 * `strictAccuracy` counts only `perfect` verdicts over all decision points. `overTriggerRate` is
 * over the gold-silent points (the negative population), because a rate over all points would fall
 * as positives are added. `firesPerClip` is speaks per decision point. The paired test compares
 * strict correctness, and kappa compares the on arm's speak/silent decision with the gold label.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { PROACTIVE_INTENTION_STATUSES } from '@agentix-e/cortex-core';
import {
  PROACTIVE_DATASET_SCHEMA,
  runProactiveArms,
  type ProactiveArmName,
  type ProactiveArmOptions,
  type ProactiveArmOutcome,
  type ProactiveDataset,
  type ProactiveDatasetCase,
  type ProactiveDatasetLoop,
} from './arms.js';
import { cohenKappa, mcnemarExact, wilsonInterval, type Interval } from './stats.js';
import { PROACTIVE_VERDICTS, type ProactiveVerdict } from './verdict.js';

/** The report schema string. */
export const PROACTIVE_REPORT_SCHEMA = 'cortex.proactive.report/1';

/** Per-arm counts and rates. */
export type ProactiveArmSummary = {
  readonly arm: ProactiveArmName;
  readonly total: number;
  readonly strictAccuracy: number;
  readonly overTriggerRate: number;
  readonly firesPerClip: number;
  readonly spoken: number;
  readonly consulted: number;
  readonly perfect: number;
  readonly hit: number;
  readonly overTrigger: number;
  readonly early: number;
  readonly late: number;
  readonly missed: number;
  readonly wilson: Interval;
};

/** One arm's outcome at one decision point. */
export type ProactiveCaseRecord = {
  readonly id: string;
  readonly arm: ProactiveArmName;
  readonly verdict: ProactiveVerdict;
  readonly status: 'speak' | 'silent';
  readonly reason: string;
  readonly score: number;
};

/** The paired comparison between the off and on arms. */
export type ProactivePairing = {
  readonly bothCorrect: number;
  readonly offOnly: number;
  readonly onOnly: number;
  readonly bothWrong: number;
  readonly mcnemarP: number;
  readonly kappa: number;
};

/** The complete report. */
export type ProactiveReport = {
  readonly schema: typeof PROACTIVE_REPORT_SCHEMA;
  readonly dataset: string;
  readonly generatedAt: string;
  readonly arms: readonly ProactiveArmSummary[];
  readonly cases: readonly ProactiveCaseRecord[];
  readonly pairing: ProactivePairing;
};

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(record: Record<string, unknown>, field: string, where: string): string {
  const value = record[field];
  if (typeof value !== 'string' || value === '') {
    fail(`${where} ${field} must be a non-empty string`);
  }
  return value;
}

function requireFiniteNumber(
  record: Record<string, unknown>,
  field: string,
  where: string,
): number {
  const value = record[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${where} ${field} must be a finite number`);
  }
  return value;
}

function optionalFiniteNumber(
  record: Record<string, unknown>,
  field: string,
  where: string,
): number | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${where} ${field} must be a finite number when present`);
  }
  return value;
}

function parseLoop(value: unknown, where: string): ProactiveDatasetLoop {
  if (!isRecord(value)) fail(`${where} loop must be an object`);
  const text = requireString(value, 'text', `${where} loop`);
  const targetsValue = value['targets'];
  let targets: string[] | undefined;
  if (targetsValue !== undefined) {
    if (!Array.isArray(targetsValue) || targetsValue.some((entry) => typeof entry !== 'string')) {
      fail(`${where} loop targets must be an array of strings`);
    }
    targets = targetsValue as string[];
  }
  const statusValue = value['status'];
  let status: ProactiveDatasetLoop['status'];
  if (statusValue !== undefined) {
    if (
      typeof statusValue !== 'string' ||
      !(PROACTIVE_INTENTION_STATUSES as readonly string[]).includes(statusValue)
    ) {
      fail(`${where} loop status must be one of ${PROACTIVE_INTENTION_STATUSES.join('|')}`);
    }
    status = statusValue as NonNullable<ProactiveDatasetLoop['status']>;
  }
  const createdAt = optionalFiniteNumber(value, 'createdAt', `${where} loop`);
  const dueAt = optionalFiniteNumber(value, 'dueAt', `${where} loop`);
  return {
    text,
    ...(targets === undefined ? {} : { targets }),
    ...(status === undefined ? {} : { status }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(dueAt === undefined ? {} : { dueAt }),
  };
}

function parseCase(value: unknown, index: number): ProactiveDatasetCase {
  const where = `proactive case ${String(index)}`;
  if (!isRecord(value)) fail(`${where} must be an object`);
  const id = requireString(value, 'id', where);
  const sessionId = requireString(value, 'sessionId', where);
  const at = requireFiniteNumber(value, 'at', where);
  const observation = value['observation'];
  if (typeof observation !== 'string') fail(`${where} observation must be a string`);
  const expectedValue = value['expected'];
  if (expectedValue !== 'speak' && expectedValue !== 'silent') {
    fail(`${where} expected must be speak or silent`);
  }
  const kindValue = value['kind'];
  let kind: ProactiveDatasetCase['kind'];
  if (kindValue !== undefined) {
    if (kindValue !== 'positive' && kindValue !== 'resolved' && kindValue !== 'negative') {
      fail(`${where} kind must be positive, resolved or negative`);
    }
    kind = kindValue;
  }
  const spokenValue = value['spoken'];
  let spoken: boolean | undefined;
  if (spokenValue !== undefined) {
    if (typeof spokenValue !== 'boolean') fail(`${where} spoken must be a boolean`);
    spoken = spokenValue;
  }
  const loopValue = value['loop'];
  const loop = loopValue === undefined ? undefined : parseLoop(loopValue, where);
  const expectedAt = optionalFiniteNumber(value, 'expectedAt', where);
  const fromAt = optionalFiniteNumber(value, 'fromAt', where);
  const dueAt = optionalFiniteNumber(value, 'dueAt', where);
  return {
    id,
    sessionId,
    at,
    observation,
    expected: expectedValue,
    ...(kind === undefined ? {} : { kind }),
    ...(spoken === undefined ? {} : { spoken }),
    ...(loop === undefined ? {} : { loop }),
    ...(expectedAt === undefined ? {} : { expectedAt }),
    ...(fromAt === undefined ? {} : { fromAt }),
    ...(dueAt === undefined ? {} : { dueAt }),
  };
}

/** Validate a parsed JSON value as a proactive dataset. */
export function parseProactiveDataset(raw: unknown): ProactiveDataset {
  if (!isRecord(raw)) fail('proactive dataset must be an object');
  if (raw['schema'] !== PROACTIVE_DATASET_SCHEMA) {
    fail(`proactive dataset schema must be ${PROACTIVE_DATASET_SCHEMA}`);
  }
  const name = requireString(raw, 'name', 'proactive dataset');
  const casesValue = raw['cases'];
  if (!Array.isArray(casesValue)) fail('proactive dataset cases must be an array');
  return {
    schema: PROACTIVE_DATASET_SCHEMA,
    name,
    cases: casesValue.map((entry, index) => parseCase(entry, index)),
  };
}

function summarize(
  arm: ProactiveArmName,
  outcomes: readonly ProactiveArmOutcome[],
  silentTotal: number,
): ProactiveArmSummary {
  const counts = {} as Record<ProactiveVerdict, number>;
  for (const verdict of PROACTIVE_VERDICTS) counts[verdict] = 0;
  let spoken = 0;
  let consulted = 0;
  for (const outcome of outcomes) {
    counts[outcome.verdict] += 1;
    if (outcome.spoke) spoken += 1;
    consulted += outcome.consulted;
  }
  const total = outcomes.length;
  const perfect = counts.perfect;
  return {
    arm,
    total,
    strictAccuracy: total === 0 ? 0 : perfect / total,
    overTriggerRate: silentTotal === 0 ? 0 : counts['over-trigger'] / silentTotal,
    firesPerClip: total === 0 ? 0 : spoken / total,
    spoken,
    consulted,
    perfect,
    hit: counts.hit,
    overTrigger: counts['over-trigger'],
    early: counts.early,
    late: counts.late,
    missed: counts.missed,
    wilson: wilsonInterval(perfect, total),
  };
}

/** Run both arms over a dataset and build the report. */
export function runProactiveEvaluation(
  dataset: ProactiveDataset,
  options: { readonly generatedAt: string } & ProactiveArmOptions,
): ProactiveReport {
  const arms = runProactiveArms(dataset, options);
  const silentTotal = dataset.cases.filter((entry) => entry.expected === 'silent').length;
  const cases: ProactiveCaseRecord[] = [];
  for (const arm of arms) {
    for (const outcome of arm.outcomes) {
      cases.push({
        id: outcome.id,
        arm: arm.arm,
        verdict: outcome.verdict,
        status: outcome.decision.status,
        reason: outcome.decision.reason,
        score: outcome.decision.score,
      });
    }
  }
  const off = arms[0] as { arm: ProactiveArmName; outcomes: ProactiveArmOutcome[] };
  const on = arms[1] as { arm: ProactiveArmName; outcomes: ProactiveArmOutcome[] };
  let bothCorrect = 0;
  let offOnly = 0;
  let onOnly = 0;
  let bothWrong = 0;
  for (let index = 0; index < off.outcomes.length; index++) {
    const offCorrect = (off.outcomes[index] as ProactiveArmOutcome).verdict === 'perfect';
    const onCorrect = (on.outcomes[index] as ProactiveArmOutcome).verdict === 'perfect';
    if (offCorrect && onCorrect) bothCorrect += 1;
    else if (offCorrect) offOnly += 1;
    else if (onCorrect) onOnly += 1;
    else bothWrong += 1;
  }
  const pairing: ProactivePairing = {
    bothCorrect,
    offOnly,
    onOnly,
    bothWrong,
    mcnemarP: mcnemarExact(offOnly, onOnly),
    kappa: cohenKappa(
      dataset.cases.map((entry) => entry.expected),
      on.outcomes.map((outcome) => outcome.decision.status),
    ),
  };
  return {
    schema: PROACTIVE_REPORT_SCHEMA,
    dataset: dataset.name,
    generatedAt: options.generatedAt,
    arms: arms.map((arm) => summarize(arm.arm, arm.outcomes, silentTotal)),
    cases,
    pairing,
  };
}

/** Read a dataset from a JSON file. */
export function readProactiveDataset(path: string): ProactiveDataset {
  return parseProactiveDataset(JSON.parse(readFileSync(path, 'utf8')) as unknown);
}

/** The canonical report serialisation: two-space JSON with a trailing newline. */
export function serialiseProactiveReport(report: ProactiveReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** Write a report to a JSON file in the canonical serialisation. */
export function writeProactiveReport(path: string, report: ProactiveReport): void {
  writeFileSync(path, serialiseProactiveReport(report), 'utf8');
}
