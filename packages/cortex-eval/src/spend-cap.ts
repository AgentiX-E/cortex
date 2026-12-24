/**
 * A ceiling enforced BEFORE a call is sent, not after the bill arrives.
 *
 * ## The defect this exists for
 *
 * P1's second dispatch (`51354405144`) was declared with `budget_cny=140` and spent 188.07 CNY. The
 * declaration was a pre-flight projection: it priced a 2.10M completion-token total, the provider
 * billed 7.48M because reasoning tokens are completion tokens, and nothing between the first call and
 * the last compared the bill to the ceiling. A cap that only compares after the pass is a report.
 *
 * So every call reserves its worst case first: the prompt priced as entirely cache-miss at a
 * deliberately pessimistic token bound, plus `max(declared max tokens, configured worst completion)`
 * multiplied by a reasoning factor. The call is refused before the request leaves the process when
 * `spent + reserved > cap`. After the response the reservation is replaced by the tokens the provider
 * actually reported, so the guard does not manufacture spend out of its own pessimism.
 *
 * ## Why the reserve is not settled from the response alone
 *
 * A response without a `usage` block is a call whose price is unknown. Treating that as zero is how an
 * unpriced proxy turns a ceiling into a suggestion; the reserve is kept in that case. A call that
 * throws is settled the same way when no usage was recorded, because an attempt the provider saw may
 * have been billed and an aborted one is bounded by the same reserve.
 *
 * ## Why prices are an input rather than a table here
 *
 * `cortex-eval` is portable code that may run on a browser bundle; reading `tools/prices/*.json` at
 * runtime would make its output a function of the checkout. The caller declares the rates it wants
 * to defend, and the evidence says which rates were used.
 */

export type SpendRates = {
  readonly cacheHitCnyPerMillion: number;
  readonly cacheMissCnyPerMillion: number;
  readonly outputCnyPerMillion: number;
};

type SpendCapOptions = {
  readonly capCny: number;
  readonly rates: SpendRates;
  /** Completion tokens assumed for a call whose request states no `max_tokens`. */
  readonly worstCompletionTokens: number;
  /** Multiplier on completion tokens so a reasoning model cannot outrun the reserve. Default 1. */
  readonly reasoningFactor?: number;
};

/** What a provider reported for one call, in the shape `usageDelta` already produces. */
export type SpendUsage = {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cacheHitPromptTokens: number;
  readonly unpricedCalls?: number;
  readonly calls?: number;
};

export class SpendCapExceededError extends Error {
  constructor(
    readonly capCny: number,
    readonly spentCny: number,
    readonly reservedCny: number,
  ) {
    super(
      `spend cap reached: spent ${spentCny.toFixed(4)} CNY plus outstanding reservations ` +
        `${reservedCny.toFixed(4)} CNY exceeds the ${capCny.toFixed(4)} CNY cap; no request was sent`,
    );
    this.name = 'SpendCapExceededError';
  }

  /** A ceiling refusal is not retryable: a second attempt is refused by the same arithmetic. */
  readonly retryable = false;
}

const EPSILON = 1e-9;

function requireNonNegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number, received ${String(value)}`);
  }
  return value;
}

function validatedRates(rates: SpendRates): SpendRates {
  return {
    cacheHitCnyPerMillion: requireNonNegative(rates.cacheHitCnyPerMillion, 'cacheHitCnyPerMillion'),
    cacheMissCnyPerMillion: requireNonNegative(
      rates.cacheMissCnyPerMillion,
      'cacheMissCnyPerMillion',
    ),
    outputCnyPerMillion: requireNonNegative(rates.outputCnyPerMillion, 'outputCnyPerMillion'),
  };
}

/**
 * The per-process cap. Construct one per run and pass it to every caller that spends.
 *
 * The class is shared across readers and judges on purpose: two caps of 100 on one account are a cap
 * of 200, which is the way a ceiling is lost while every component reports it obeyed one.
 */
export class SpendCap {
  readonly #capCny: number;
  readonly #rates: SpendRates;
  readonly #worstCompletionTokens: number;
  readonly #reasoningFactor: number;
  #spentCny = 0;
  /** Reservations that have been granted and whose call has not settled yet. */
  #outstandingCny = 0;

  constructor(options: SpendCapOptions) {
    if (!Number.isFinite(options.capCny) || options.capCny <= 0) {
      throw new Error(
        `capCny must be a positive finite number, received ${String(options.capCny)}`,
      );
    }
    this.#capCny = options.capCny;
    this.#rates = validatedRates(options.rates);
    if (!Number.isInteger(options.worstCompletionTokens) || options.worstCompletionTokens <= 0) {
      throw new Error(
        `worstCompletionTokens must be a positive integer, received ${String(options.worstCompletionTokens)}`,
      );
    }
    this.#worstCompletionTokens = options.worstCompletionTokens;
    const factor = options.reasoningFactor ?? 1;
    if (!Number.isFinite(factor) || factor < 1) {
      throw new Error(`reasoningFactor must be at least 1, received ${String(factor)}`);
    }
    this.#reasoningFactor = factor;
  }

  get capCny(): number {
    return this.#capCny;
  }

  get spentCny(): number {
    return this.#spentCny;
  }

  /**
   * Reserve the worst case for one call, or throw before the request is sent.
   *
   * `TextEncoder` bytes rather than string length because a non-ASCII prompt can bill more tokens than
   * its UTF-16 length; dividing bytes by 2 is above the 3.5-characters-per-token BPE ratio on English
   * and above one token per CJK character, so the bound is pessimistic on both scripts.
   *
   * Outstanding reservations are part of the comparison. A pool of workers can call this method
   * several times before the first response settles, and a ceiling that only looked at settled spend
   * would admit every one of them: the promise is that the sum of what was spent and what is in
   * flight never crosses the cap.
   */
  reserve(promptText: string, maxTokens?: number, rates?: SpendRates): number {
    const priced = rates === undefined ? this.#rates : validatedRates(rates);
    const promptTokens = Math.ceil(new TextEncoder().encode(promptText).length / 2);
    const completionTokens =
      Math.max(maxTokens ?? 0, this.#worstCompletionTokens) * this.#reasoningFactor;
    const reserveCny =
      (promptTokens * priced.cacheMissCnyPerMillion +
        completionTokens * priced.outputCnyPerMillion) /
      1_000_000;
    if (this.#spentCny + this.#outstandingCny + reserveCny > this.#capCny + EPSILON) {
      throw new SpendCapExceededError(
        this.#capCny,
        this.#spentCny,
        this.#outstandingCny + reserveCny,
      );
    }
    this.#outstandingCny += reserveCny;
    return reserveCny;
  }

  /**
   * Replace a reservation with what the provider reported, or keep the reservation when it reported
   * nothing. Throws after recording an overrun so no caller can keep sending.
   */
  settle(usage: SpendUsage | undefined, reservedCny: number, rates?: SpendRates): void {
    const priced = rates === undefined ? this.#rates : validatedRates(rates);
    this.#outstandingCny = Math.max(0, this.#outstandingCny - reservedCny);
    if (usage === undefined || (usage.unpricedCalls ?? 0) > 0) {
      this.#spentCny += reservedCny;
    } else {
      const hit = Math.min(
        Math.max(usage.cacheHitPromptTokens, 0),
        Math.max(usage.promptTokens, 0),
      );
      const miss = Math.max(0, usage.promptTokens - hit);
      const completion = Math.max(0, usage.completionTokens);
      this.#spentCny +=
        (hit * priced.cacheHitCnyPerMillion +
          miss * priced.cacheMissCnyPerMillion +
          completion * priced.outputCnyPerMillion) /
        1_000_000;
    }
    if (this.#spentCny > this.#capCny + EPSILON) {
      throw new SpendCapExceededError(this.#capCny, this.#spentCny, 0);
    }
  }
}
