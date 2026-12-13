/**
 * A run-level gate over a **chat** account that may have run out of money.
 *
 * ## The run this exists for
 *
 * `R2` was dispatched to read the reader-family rung and died with thirty-three rate-limited calls behind it
 * and **666 seconds** of wall clock spent discovering a fact the first refusal had already established. The
 * embedding side of this repository has had the repair since `44354315890` (`embedding-quota-valve.ts`). The
 * chat side did not, and the reason it went unnoticed is structural: the retry ladder in `cortex-ai` *does*
 * refuse to burn attempts on a balance (`isQuotaExhausted` separates an empty account from a throttle on the
 * same `429`), so every individual call looked correct. What no layer owned was the **run**.
 *
 * ## Why the verdict now requires sustained evidence, when it did not before
 *
 * The first version of this file closed on the **first** typed refusal, and that was wrong for the reason
 * `embedding-quota-valve.ts` records at length: the body that reaches this layer is not proof of insolvency.
 * Zhipu answers `429` with `{"code":"1113","message":"余额不足或无可用资源包,请充值。"}` both when the account
 * is empty **and** when no resource-pack slot is free -- the second is a concurrency refusal that clears in
 * seconds, and `pacing.ts` records the run where a solvent account produced 431 of them. Closing the process
 * on the first one turns a throttle storm into a dead two-hour pass, and the judge makes it worse: one
 * process builds the reader **and** the judge (§"Why the counters are process-wide"), so a Zhipu judge's
 * concurrency blip stopped a DeepSeek reader that was paying happily.
 *
 * So the two statuses get the treatment their own semantics earn:
 *
 * | status | what it means | what this file does |
 * | --- | --- | --- |
 * | `402` | the payment method was refused; it does not become true again on its own | verdict on the first answer |
 * | `429` | may be a throttle, may be an empty account, and the body cannot tell them apart | wait, re-ask, and only a refusal sustained for {@link DEFAULTS.verdictAfterMs} is a verdict |
 *
 * The cost of the second row is at most one verdict delay per process, paid once, on a run that is dead
 * anyway. The cost of the first row's absence was every storm.
 *
 * ## Why `402` had to be taught to the classifier before this file could fire at all
 *
 * `isQuotaExhausted` gated on `429`, and DeepSeek -- the reader every registered arm runs -- answers an empty
 * balance with **`402 Payment Required`**, not `429`. `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` §"the first
 * 402" records the consequence: the arm ran on past the first refusal, paying one refused call per question,
 * because the typed error this file closes on was never thrown. The mechanism existed and the condition that
 * fired it could not occur -- the defect class `retry.ts` names in its own docblock. `isQuotaExhausted` now
 * answers `true` for a `402`; this file is what consumes it.
 *
 * ## Why the counters are process-wide rather than per-wrapper
 *
 * The embedding valve is per-client with a single published slot, and the note on that slot says a second
 * client replaces the handle. That is right there because one process builds one embedding model. Here one
 * process builds **two**: the reader and the judge, possibly on different providers (`DEEPSEEK_*` for the
 * reader, `ZHIPU_*` for a pinned judge). A per-client gate would let the judge close while the reader keeps
 * spending, and the published reading would name whichever client happened to be built last.
 *
 * So the closure is one fact about the process, and the cross-provider case is the reason it is safe rather
 * than a hole in it: a run whose **verdicts** cannot be produced is not a measurement, so a judge that cannot
 * pay stops the reader too. The alternative -- keep answering questions nobody can grade -- buys tokens at the
 * price of the only thing the run was for. The closure carries the refusal's own words, so the operator still
 * learns *which* account to top up.
 *
 * ## Why waiting here does not duplicate the ladder
 *
 * `cortex-ai`'s ladder retries a `429` it believes is a throttle, and it declines to retry the ones it types as
 * a balance -- which is exactly the set that arrives here. So the wait below is not a second retry policy over
 * the same event: it is the only layer that can ask the question the ladder has already declined to ask, at the
 * only timescale that distinguishes the two readings of `1113` -- seconds, across calls, rather than per call.
 * A probe that succeeds is the caller's answer and costs one request, which is the property the first version
 * of this file could not have: it answered "cannot pay" without ever testing the claim again.
 *
 * ## Why there is no single-flight queue, when the valve has one
 *
 * The valve serialises because its guarded call is sequential and its rate is what it is protecting. A chat
 * call is the slow one, issued from a worker pool whose width is already the run's concurrency bound -- a queue
 * here would serialise the arm's throughput to police an event that has already happened. Every waiter backs
 * off by the same cooldown and re-probes, so the burst the provider sees is bounded by the pool width it was
 * already bounded by, and the gate never raises the run's request rate.
 */
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';
import { LlmQuotaExhaustedError } from '@agentix-e/cortex-ai';

/**
 * What the gate has seen, as a failure record reads it.
 *
 * The three counts answer three questions and only one of them is about money: `refusedByProvider` is calls
 * the provider answered (round trips that cost wall clock), `refusedAfterLatch` is calls that never left the
 * process (what the gate bought), and `calls` is the denominator the other two are read against -- a run with
 * four thousand calls and one refusal is a different story from a run with two.
 */
export type LlmQuotaLatchReading = {
  /** Calls that reached the provider, including the one that was refused and every probe. */
  readonly calls: number;
  /** Calls the provider answered with a refusal this file acts on. */
  readonly refusedByProvider: number;
  /** Calls refused inside this process, after the verdict, without a request. */
  readonly refusedAfterLatch: number;
  /**
   * The closure, or `null` while the gate is open.
   *
   * One object rather than three nullable fields beside a boolean: the facts are written together or not at
   * all, and a type that can express a closure with no ordinal would make every consumer write a fallback for
   * a state the mechanism cannot produce. `embedding-quota-valve.ts` records that lesson from the other side --
   * its first draft grew three unreachable `??` arms that coverage found.
   */
  readonly closure: {
    /** The ordinal of the call whose refusal produced the verdict. */
    readonly atCall: number;
    /** The refusal's status, which every later local refusal repeats. */
    readonly status: number;
    /** The provider's own words from the refusal that produced the verdict, kept verbatim. */
    readonly detail: string;
    /**
     * How long the refusals had been sustained when the verdict was reached, in milliseconds.
     *
     * Zero for a `402`, and that is a fact rather than a missing measurement: an unambiguous status needs no
     * interval to become evidence, and a reader comparing two closures can tell the two rules apart by this
     * field alone.
     */
    readonly sustainedMs: number;
    /** Requests spent on THIS outage, the one that produced the verdict included. */
    readonly refusals: number;
  } | null;
};

/**
 * How the gate waits. Every field has a default; none is required.
 *
 * Not exported, and that is the census's answer rather than a preference: an export nothing names is a door no
 * caller walks through. The defaults are the policy, the same numbers `embedding-quota-valve.ts` uses, and they
 * are reached through `Parameters<typeof latchLlmQuota>[1]` by a test that needs a virtual clock.
 */
type LlmQuotaLatchOptions = {
  /** The wait after a `429` before the next probe, in milliseconds. Doubles up to the ceiling. */
  probeCooldownMs?: number;
  /** The ceiling on the doubling, so a dead account cannot stall a run for minutes per call. */
  maxCooldownMs?: number;
  /** How long a `429` must be sustained before it becomes a verdict. */
  verdictAfterMs?: number;
  /** The clock, injectable so the cooldown arithmetic is testable without waiting. */
  now?: () => number;
  /** The sleeper, injectable for the same reason. */
  sleep?: (ms: number) => Promise<void>;
};

const DEFAULTS = {
  probeCooldownMs: 5_000,
  maxCooldownMs: 30_000,
  verdictAfterMs: 120_000,
};

/**
 * The status this file treats as its own verdict on sight.
 *
 * `402` rather than `403`: a `403` is a key that is not allowed to make the request at all (a region, a model
 * gate), while a `402` is the payment method, and the body DeepSeek sends is `Insufficient Balance`. Both are
 * fatal to a run and only the second is this file's business, because the first is repaired by a different
 * credential rather than by money.
 */
const UNCONDITIONAL_REFUSAL_STATUS = 402;

let calls = 0;
let refusedByProvider = 0;
let refusedAfterLatch = 0;
let closed: LlmQuotaLatchReading['closure'] = null;
/** When the current run of `429`s began, or `null` while none is outstanding. */
let stormSince: number | null = null;
/** Requests spent on the current run of `429`s. Reset by any call that is served. */
let stormRefusals = 0;

/** The gate's counters as they stand, for a failure record or a log line. */
export function llmQuotaLatchReading(): LlmQuotaLatchReading {
  return { calls, refusedByProvider, refusedAfterLatch, closure: closed };
}

/**
 * Narrowing predicate for the one error class the gate acts on.
 *
 * `instanceof` alone is not enough across a workspace where a package can be resolved twice, so the name is
 * checked as a fallback -- the same shape `embedding-quota-valve.ts` uses, and the reason the error sets `name`
 * in its constructor.
 */
function isQuotaRefusal(error: unknown): error is LlmQuotaExhaustedError {
  return (
    error instanceof LlmQuotaExhaustedError ||
    (error instanceof Error && error.name === 'LlmQuotaExhaustedError')
  );
}

/**
 * Wrap a chat client so a refusal the provider sustains stops the process for the rest of its life.
 *
 * Both methods are wrapped, because both spend: `completeStructured` is how the aggregated routes ask, and a
 * gate that only guarded `complete` would leave a whole family of prompts paying into an empty account.
 */
export function latchLlmQuota(inner: LLM, options: LlmQuotaLatchOptions = {}): LLM {
  const probeCooldownMs = options.probeCooldownMs ?? DEFAULTS.probeCooldownMs;
  const maxCooldownMs = options.maxCooldownMs ?? DEFAULTS.maxCooldownMs;
  const verdictAfterMs = options.verdictAfterMs ?? DEFAULTS.verdictAfterMs;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // The same three refusals `guardEmbeddingQuota` makes, for the same reasons: each of these values has a
  // reading under which the protection silently stops existing. A zero cooldown makes the loop spin against a
  // clock that does not advance; a ceiling below the first cooldown makes the doubling shrink the wait it was
  // meant to widen; a negative verdict delay closes on the first refusal, which is the mechanism this file
  // replaced.
  if (!Number.isFinite(probeCooldownMs) || probeCooldownMs < 1) {
    throw new RangeError(
      `latchLlmQuota needs a probe cooldown of at least 1 ms, got ${String(probeCooldownMs)}.`,
    );
  }
  if (!Number.isFinite(maxCooldownMs) || maxCooldownMs < probeCooldownMs) {
    throw new RangeError(
      `latchLlmQuota needs a maximum cooldown at or above the first one ` +
        `(${String(probeCooldownMs)} ms), got ${String(maxCooldownMs)}.`,
    );
  }
  if (!Number.isFinite(verdictAfterMs) || verdictAfterMs < 0) {
    throw new RangeError(
      `latchLlmQuota needs a non-negative verdict delay, got ${String(verdictAfterMs)}.`,
    );
  }

  /** Count the call, or refuse it locally, returning the ordinal this call holds. */
  function enter(): number {
    if (closed !== null) {
      refusedAfterLatch += 1;
      const { atCall, status, detail, sustainedMs } = closed;
      // The same type, so every classifier above this layer keeps working, and the same status, so a reader
      // that branches on `429` is not asked to learn a second code for the same condition.
      throw new LlmQuotaExhaustedError(
        `LLM provider has no quota left: call ${atCall} sustained the refusal for ${sustainedMs} ms, and ` +
          `${refusedAfterLatch} call(s) have been refused without a request since. ${detail}`.trimEnd(),
        status,
        detail,
      );
    }
    calls += 1;
    return calls;
  }

  /**
   * One request, with a refusal folded into the gate's state and re-asked while the answer may still change.
   *
   * The ordinal is captured per attempt rather than read off `calls` at the throw site: two calls in flight
   * increment the shared counter in the order they enter, so reading it there would stamp the *latest* caller's
   * ordinal onto the *first* refusal. `embedding-quota-valve.ts` captures it for the same reason.
   *
   * ## Why this terminates
   *
   * Every iteration returns, throws a non-quota error, closes, or sleeps at least one millisecond; the refusal
   * it woke from extends `stormSince` only when there was no storm, so `sustainedMs` grows by at least the
   * cooldown each time and reaches `verdictAfterMs` in a bounded number of requests. The constructor refuses a
   * cooldown of zero for exactly this reason.
   */
  async function attempt<T>(run: () => Promise<T>): Promise<T> {
    for (;;) {
      const ordinal = enter();
      try {
        const value = await run();
        // A served call ends the storm. Without this a refusal ten minutes later would be measured from the
        // earlier storm's start and close the gate on evidence it did not have.
        stormSince = null;
        stormRefusals = 0;
        return value;
      } catch (error) {
        if (!isQuotaRefusal(error)) throw error;
        refusedByProvider += 1;
        const at = now();
        if (error.status === UNCONDITIONAL_REFUSAL_STATUS) {
          closed = {
            atCall: ordinal,
            status: error.status,
            detail: error.detail,
            sustainedMs: 0,
            refusals: 1,
          };
          throw error;
        }
        const since = stormSince ?? at;
        stormSince = since;
        stormRefusals += 1;
        const sustainedMs = at - since;
        if (sustainedMs >= verdictAfterMs) {
          closed = {
            atCall: ordinal,
            status: error.status,
            detail: error.detail,
            sustainedMs,
            refusals: stormRefusals,
          };
          throw error;
        }
        await sleep(Math.min(probeCooldownMs * 2 ** (stormRefusals - 1), maxCooldownMs));
      }
    }
  }

  return {
    complete(prompt: string, opts?: CompleteOptions): Promise<string> {
      return attempt(() => inner.complete(prompt, opts));
    },
    completeStructured<T>(prompt: string, schema: JsonSchema, opts?: CompleteOptions): Promise<T> {
      return attempt(() => inner.completeStructured<T>(prompt, schema, opts));
    },
  };
}
