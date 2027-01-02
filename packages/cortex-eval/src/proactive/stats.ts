/**
 * Paired statistics for the proactive comparison: exact McNemar, Wilson interval, Cohen's kappa.
 *
 * The package already carries the exact McNemar tail and the Wilson score interval in `stats.ts`.
 * The first two functions here validate their counts and delegate, so the proactive report cannot
 * silently pass a fractional or negative count into a binomial sum; `cohenKappa` is new because no
 * agreement coefficient existed in the package.
 */

import { exactMcNemar, wilsonScoreInterval } from '../stats.js';

/** A two-sided confidence interval for a proportion. */
export type Interval = { readonly lower: number; readonly upper: number };

function assertCount(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer, got ${String(value)}`);
  }
}

/**
 * Exact McNemar p-value for a paired comparison with `onlyBaseline` discordant pairs favouring the
 * baseline and `onlyFeature` favouring the feature. Two-sided, exact binomial at p = 0.5.
 */
export function mcnemarExact(onlyBaseline: number, onlyFeature: number): number {
  assertCount(onlyBaseline, 'onlyBaseline');
  assertCount(onlyFeature, 'onlyFeature');
  return exactMcNemar(onlyBaseline, onlyFeature);
}

/**
 * Wilson score interval for `successes` out of `total`. A zero total has no estimate, so the
 * interval is the whole range `[0, 1]` rather than a division by zero.
 */
export function wilsonInterval(successes: number, total: number, z = 1.96): Interval {
  assertCount(total, 'total');
  assertCount(successes, 'successes');
  if (successes > total) {
    throw new Error(`successes ${String(successes)} out of range for total ${String(total)}`);
  }
  if (total === 0) return { lower: 0, upper: 1 };
  return wilsonScoreInterval(successes, total, z);
}

/**
 * Cohen's kappa for two aligned label sequences. `pe === 1` means both raters used one category in
 * the same way; the coefficient is then 1 when they agreed on every item and 0 otherwise. An empty
 * sequence carries no agreement evidence and returns 0.
 */
export function cohenKappa(labelsA: readonly string[], labelsB: readonly string[]): number {
  if (labelsA.length !== labelsB.length) {
    throw new Error(`label counts differ: ${String(labelsA.length)} and ${String(labelsB.length)}`);
  }
  const n = labelsA.length;
  if (n === 0) return 0;
  const countA = new Map<string, number>();
  const countB = new Map<string, number>();
  let agreed = 0;
  for (let index = 0; index < n; index++) {
    const a = labelsA[index] as string;
    const b = labelsB[index] as string;
    if (a === b) agreed += 1;
    countA.set(a, (countA.get(a) ?? 0) + 1);
    countB.set(b, (countB.get(b) ?? 0) + 1);
  }
  const po = agreed / n;
  const categories = new Set<string>([...countA.keys(), ...countB.keys()]);
  let pe = 0;
  for (const category of categories) {
    pe += ((countA.get(category) ?? 0) / n) * ((countB.get(category) ?? 0) / n);
  }
  // `pe === 1` requires both raters to have used one identical category for every item, so the
  // observed agreement is already 1 and the coefficient is the limit of the ratio, 1.
  if (pe === 1) return 1;
  return (po - pe) / (1 - pe);
}
