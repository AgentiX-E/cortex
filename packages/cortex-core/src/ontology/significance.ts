/**
 * The paired instrument, and the gate that will not accept a change without one.
 *
 * ## Why a paired test and not two accuracies
 *
 * Two arms scored on the same questions produce two numbers, and the difference between them is not a
 * result: on five hundred questions, an arm that gains nine and loses none is evidence, and an arm
 * that gains forty and loses thirty-one is noise wearing the same net `+9`. Only the *discordant* pairs
 * — questions one arm answers and the other does not — carry information about a change, and the exact
 * McNemar test is the arithmetic over exactly those. This is the instrument `O-75` gates on, and it is
 * why an ablation can say "this feature is worth 3 points" without a reader having to trust the
 * ordering of two runs.
 *
 * ## Why the exact test and never the approximation
 *
 * The `χ²` approximation to McNemar is invalid below about twenty-five discordant pairs, and that is
 * precisely the region an ablation lives in: a feature that changes forty of five hundred answers is a
 * *large* feature, and most changes are smaller. So the approximation is not merely unused here — it is
 * absent: no function in this module returns one, and a test asserts the module's exports contain no
 * such name. `PAIRED_METHOD.approximationFloor` records the rule the absence enforces, because a
 * constant nobody reads is a comment and a constant carried in every verdict is a claim.
 *
 * ## Why the interval is bootstrapped and the seed is an argument
 *
 * A p-value says whether a difference is distinguishable from zero; it does not say how large the
 * difference might be, and the lower bound of a paired interval is what `O-75` refuses to accept a
 * change without. The bootstrap is over pairs (not over two independent samples) because the pairs are
 * what the design has. Randomness is seeded so two runs of one reading produce one interval: an
 * instrument whose answer changes when nothing did is an instrument no reading can cite.
 *
 * ## What this module does not decide
 *
 * It does not decide what "correct" means, which questions to include, or how many repetitions to run.
 * It takes per-question booleans and returns arithmetic. The layer's rule is that a measurement is a
 * value with its basis attached, so the basis — pairs, discordant counts, seed, resamples, alpha — is
 * in the verdict and a caller cannot report the p-value without them.
 */

/** The method every verdict names. `approximationFloor` is the size below which χ² would be invalid. */
export const PAIRED_METHOD = Object.freeze({
  test: 'exact-mcnemar-two-sided',
  approximation: 'chi-square',
  approximationFloor: 25,
  note: 'the exact test is valid at every sample size, so no approximation is implemented and none can be returned',
});

/** The default number of bootstrap resamples. 2000 resolves a 95% interval to ~1 point. */
export const DEFAULT_RESAMPLES = 2000;

/** The default seed. Any fixed value would do; this one is written down so a reading is reproducible. */
export const DEFAULT_SEED = 0x5eed;

/** The default significance level. */
export const DEFAULT_ALPHA = 0.05;

/** One question's outcome on both arms. */
export type PairedPair = {
  readonly baseline: boolean;
  readonly feature: boolean;
};

/** Why a pair list is not a pair list. */
export type PairProblemKind = 'not-a-list' | 'not-a-pair' | 'not-a-boolean';

/** One problem with the pair list, at the path where the caller can fix it. */
export type PairProblem = {
  readonly path: string;
  readonly problem: PairProblemKind;
  readonly detail: string;
};

/** Either the pairs, or every problem that stopped them. */
export type PairReading =
  | { readonly ok: true; readonly pairs: readonly PairedPair[] }
  | { readonly ok: false; readonly problems: readonly PairProblem[] };

/** A paired interval: the point estimate and the two bounds of the bootstrap distribution. */
export type PairedInterval = {
  readonly delta: number;
  readonly lower: number;
  readonly upper: number;
  readonly resamples: number;
  readonly seed: number;
};

/** Why a change was or was not accepted. Closed, one sentence each, all reachable. */
export type GateReason =
  'accepted' | 'no-discordant-pairs' | 'below-alpha' | 'interval-touches-zero';

/** One sentence per reason, which is the definition of the enum. */
export const GATE_MEANING: Readonly<Record<GateReason, string>> = Object.freeze({
  accepted:
    'the discordant pairs are unlikely under no change and the paired interval excludes it, so the change is accepted',
  'no-discordant-pairs':
    'the two arms agree on every question, so there is nothing for a paired test to measure',
  'below-alpha':
    'the discordant pairs are compatible with no change at this sample size, so the difference is not evidence',
  'interval-touches-zero':
    'the paired interval does not exclude no change, so the size of the effect is not established even where the test is significant',
});

/** The enum as a list, derived from the map so the two cannot drift. */
export const GATE_REASONS: readonly GateReason[] = Object.freeze(
  Object.keys(GATE_MEANING) as GateReason[],
);

/** The verdict, with every number a reader needs to recompute it. */
export type PairedVerdict = {
  readonly accepted: boolean;
  readonly reason: GateReason;
  /** Exact two-sided McNemar p-value over the discordant pairs. */
  readonly pValue: number;
  /** `accuracy(feature) - accuracy(baseline)` over every pair. */
  readonly delta: number;
  readonly interval: PairedInterval;
  /** Questions only the baseline answered, and only the feature answered. */
  readonly discordant: { readonly baselineOnly: number; readonly featureOnly: number };
  readonly pairs: number;
  readonly alpha: number;
  readonly method: typeof PAIRED_METHOD;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What a value is, for a message a caller can act on without printing the value. */
function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value;
}

/**
 * Read a pair list.
 *
 * A missing arm is refused rather than defaulted: a pair with one arm is a question the design did not
 * answer, and treating its absence as `false` would score an arm on questions it was never asked.
 */
export function readPairs(input: unknown): PairReading {
  if (!Array.isArray(input)) {
    return {
      ok: false,
      problems: Object.freeze([
        {
          path: '$',
          problem: 'not-a-list',
          detail: `$: expected a list of pairs, found ${describe(input)}`,
        },
      ]),
    };
  }
  const problems: PairProblem[] = [];
  const pairs: PairedPair[] = [];
  for (const [index, entry] of input.entries()) {
    const path = `$[${index}]`;
    if (!isRecord(entry)) {
      problems.push({
        path,
        problem: 'not-a-pair',
        detail: `${path}: expected a record with a baseline and a feature, found ${describe(entry)}`,
      });
      continue;
    }
    const baseline = entry['baseline'];
    const feature = entry['feature'];
    if (typeof baseline !== 'boolean' || typeof feature !== 'boolean') {
      problems.push({
        path,
        problem: 'not-a-boolean',
        detail: `${path}: expected booleans, found ${describe(baseline)} and ${describe(feature)}`,
      });
      continue;
    }
    pairs.push(Object.freeze({ baseline, feature }));
  }
  if (problems.length > 0) return { ok: false, problems: Object.freeze(problems) };
  return { ok: true, pairs: Object.freeze(pairs) };
}

/**
 * The exact two-sided McNemar p-value, from the two discordant counts.
 *
 * Under no change each discordant pair is a fair coin, so the p-value is two tails of
 * `Binomial(b + c, 1/2)` at `min(b, c)`. The tail is accumulated in log space and exponentiated term by
 * term, which is exact for the sizes an ablation runs at; a tail far below the smallest normal double
 * underflows to zero, and a p-value of zero is not distinguishable from it at any decision this
 * instrument is used for. The cap at one is not decoration: for `b = c` the doubled tail exceeds one,
 * and a p-value above one is the one number a reader would notice.
 */
export function mcnemarExact(baselineOnly: number, featureOnly: number): number {
  if (
    !Number.isInteger(baselineOnly) ||
    !Number.isInteger(featureOnly) ||
    baselineOnly < 0 ||
    featureOnly < 0
  ) {
    // A negative or fractional count is not a count. Reporting "no evidence" is the only honest
    // answer: any p-value computed from it would be a number about nothing.
    return 1;
  }
  const n = baselineOnly + featureOnly;
  if (n === 0) return 1;
  const tail = Math.min(baselineOnly, featureOnly);
  let logProbability = -n * Math.LN2;
  let sum = 0;
  for (let k = 0; k <= tail; k += 1) {
    if (k > 0) logProbability += Math.log((n - k + 1) / k);
    sum += Math.exp(logProbability);
  }
  return Math.min(1, 2 * sum);
}

/** The two rates, and the difference the verdict reports. */
export function pairedRates(pairs: readonly PairedPair[]): {
  readonly baseline: number;
  readonly feature: number;
  readonly delta: number;
  readonly baselineOnly: number;
  readonly featureOnly: number;
} {
  let correctBaseline = 0;
  let correctFeature = 0;
  let baselineOnly = 0;
  let featureOnly = 0;
  for (const pair of pairs) {
    if (pair.baseline) correctBaseline += 1;
    if (pair.feature) correctFeature += 1;
    if (pair.baseline && !pair.feature) baselineOnly += 1;
    if (pair.feature && !pair.baseline) featureOnly += 1;
  }
  const total = pairs.length;
  const baseline = total === 0 ? 0 : correctBaseline / total;
  const feature = total === 0 ? 0 : correctFeature / total;
  return { baseline, feature, delta: feature - baseline, baselineOnly, featureOnly };
}

/** mulberry32: 32 bits of state, uniform enough for a percentile bootstrap, and small enough to read. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The `q`-quantile of sorted values, by linear interpolation between the two nearest ranks. */
function quantile(sorted: readonly number[], q: number): number {
  // No empty guard: the caller has already returned for an empty pair list, so the array here always
  // holds one value per resample.
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  // Walking to the two ranks rather than indexing them: both ranks are always inside the array, and
  // an index read would need a fallback for a case that cannot occur.
  let start = 0;
  let end = 0;
  let at = 0;
  for (const value of sorted) {
    if (at === low) start = value;
    if (at === high) {
      end = value;
      break;
    }
    at += 1;
  }
  return start + (end - start) * (position - low);
}

/**
 * Percentile bootstrap over pairs.
 *
 * Each resample draws `n` pairs with replacement from the observed ones and recomputes the difference
 * of rates, which is the quantity a reader wants an interval for — not the two rates separately, whose
 * intervals overlap in ways that say nothing about the difference.
 */
export function bootstrapDelta(
  pairs: readonly PairedPair[],
  options: { readonly resamples?: number; readonly seed?: number; readonly alpha?: number } = {},
): PairedInterval {
  const resamples = options.resamples ?? DEFAULT_RESAMPLES;
  const seed = options.seed ?? DEFAULT_SEED;
  const alpha = options.alpha ?? DEFAULT_ALPHA;
  const observed = pairedRates(pairs);
  if (pairs.length === 0) {
    return Object.freeze({ delta: 0, lower: 0, upper: 0, resamples, seed });
  }
  const next = seeded(seed);
  const deltas: number[] = [];
  const total = pairs.length;
  const { baselineOnly, featureOnly } = observed;
  for (let run = 0; run < resamples; run += 1) {
    let gained = 0;
    let lost = 0;
    for (let draw = 0; draw < total; draw += 1) {
      // A resample draws one observed pair per position. Drawing the *category* with its observed
      // size is the same multinomial and needs no index into the array, so no position can be out
      // of range on a run of five hundred questions.
      const tick = next() * total;
      if (tick < featureOnly) gained += 1;
      else if (tick < featureOnly + baselineOnly) lost += 1;
    }
    deltas.push((gained - lost) / total);
  }
  deltas.sort((left, right) => left - right);
  return Object.freeze({
    delta: observed.delta,
    lower: quantile(deltas, alpha / 2),
    upper: quantile(deltas, 1 - alpha / 2),
    resamples,
    seed,
  });
}

/**
 * The gate: accept a change only when the discordant pairs are unlikely under no change *and* the
 * paired interval excludes it.
 *
 * Both conditions, because they fail independently. A large sample can make a one-question improvement
 * significant while the interval still touches zero at the precision the reading has; a wide interval
 * can exclude zero on a handful of pairs whose test is not significant. Neither alone is a licence to
 * replace a baseline, so an `accepted` verdict is the only one that moves a default.
 */
export function admitPairedGate(
  pairs: readonly PairedPair[],
  options: { readonly resamples?: number; readonly seed?: number; readonly alpha?: number } = {},
): PairedVerdict {
  const alpha = options.alpha ?? DEFAULT_ALPHA;
  const observed = pairedRates(pairs);
  const interval = bootstrapDelta(pairs, { ...options, alpha });
  const pValue = mcnemarExact(observed.baselineOnly, observed.featureOnly);
  const base = {
    pValue,
    delta: observed.delta,
    interval,
    discordant: Object.freeze({
      baselineOnly: observed.baselineOnly,
      featureOnly: observed.featureOnly,
    }),
    pairs: pairs.length,
    alpha,
    method: PAIRED_METHOD,
  };
  if (observed.baselineOnly + observed.featureOnly === 0) {
    return Object.freeze({ ...base, accepted: false, reason: 'no-discordant-pairs' });
  }
  if (pValue >= alpha) {
    return Object.freeze({ ...base, accepted: false, reason: 'below-alpha' });
  }
  if (interval.lower <= 0) {
    return Object.freeze({ ...base, accepted: false, reason: 'interval-touches-zero' });
  }
  return Object.freeze({ ...base, accepted: true, reason: 'accepted' });
}
