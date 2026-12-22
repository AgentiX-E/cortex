/**
 * A run-level valve over an embedding account that has answered `429`.
 *
 * ## The two runs this exists for, and what they prove together
 *
 * `44354315890` dispatched `turnWindow=match` and died 28 minutes in, four criteria unread, on
 * `EmbeddingQuotaExhaustedError` (`429`, provider code `1113`, "余额不足或无可用资源包,请充值。"). Its
 * transport ledger read `attempts 3129 / calls 3129 / cleanCalls 2698 / refusedCalls 431 /
 * retriedCalls 0`. Four hundred and thirty of those refusals were avoidable: the first established
 * something, and every one after it asked the same provider the same question.
 *
 * The repair for that was a **latch**: the first quota refusal closed the client for the rest of the
 * process. It removed the 430 wasted round trips, and it encoded a claim that later turned out to be
 * false -- that `1113` means the account is empty. The account was solvent. `1113` is also what Zhipu
 * answers when the *resource pack* has no slot free, and a resource pack is a rate and concurrency
 * budget: the retry ladder now treats Zhipu's `429` as a throttle and backs off, so sustained `1113`
 * no longer reaches this valve as a typed quota refusal. What remains here is the genuinely typed
 * quota refusal (`402` or an explicit billing marker), still probed because a gateway can be wrong.
 *
 * So the two runs together say: **do not spend 430 requests on a refusal, and do not turn one refusal
 * into a verdict.** What replaces both is a valve that waits, probes, and decides on sustained
 * evidence.
 *
 * ## Why it waits instead of throwing
 *
 * A latch that throws protects the bill by destroying work: every call after the first refusal fails,
 * and a run that would have finished once the window opened loses the batches it was in the middle of
 * grading. Waiting costs **zero requests** and loses nothing. The cooldown is a few seconds, it is
 * bounded, and the caller above sees latency rather than a failure -- which is the correct shape for
 * an event that is, by hypothesis, temporary.
 *
 * ## Why the verdict needs a duration and not a count
 *
 * "This account cannot pay" is a claim about the future, and one message cannot establish it. The
 * previous design established it from a single refusal; a provider restart, a throttle storm or a
 * misrouted gateway all produce the same message and none of them lasts. A verdict therefore requires
 * refusals to be **sustained**: the valve re-probes with a widening cooldown and only concludes once
 * the first refusal is `verdictAfterMs` in the past. At the default that is two minutes of paced
 * probing -- four to six requests -- against the 430 the first run spent, and against the one the
 * latch spent arriving at a wrong answer.
 *
 * ## Why the valve is single-flight
 *
 * Every caller that wakes into an open valve would otherwise probe at once: the cooldown expires for
 * all of them at the same instant, and the burst that caused the refusals is reproduced by the repair.
 * The promise queue serialises them, so one request leaves per cooldown and the rest wait behind it.
 * A mutex is the smallest correct thing here; a "probing" flag beside a re-check loop is the same
 * mechanism with the queue written by hand and one more state to get wrong.
 *
 * ## Why the harness and not the product
 *
 * A benchmark run lasts hours and its account cannot be topped up from inside it, so a sustained
 * refusal is terminal *for that run*. A product process is the other case: its operator can top the
 * account up while it runs, and a verdict there would turn a ten-minute outage into a permanent one
 * for that process. The product's per-retrieval decision is `SearchIndex`'s `onEmbedFailure` policy,
 * which can degrade to lexical scoring and reports `embedDegraded` -- a per-call choice, which is the
 * right shape for a deployment and the wrong one for a measurement, because degrading mid-run mixes
 * two recipes into one accuracy.
 *
 * ## Why the reading is published rather than returned
 *
 * The failure record is written in `main().catch(...)`, outside the scope where the run was built,
 * which is the same reason `resolveEmbeddingProvenance` exists. The provenance is a pure function of
 * the environment and so can be re-derived there; the valve's counters are **state** and cannot.
 * Publishing the handle when the client is built is the smallest thing that closes that gap.
 */

import type { EmbeddingModel } from '@agentix-e/cortex-core';
import { EmbeddingQuotaExhaustedError } from '@agentix-e/cortex-ai';

/**
 * What the valve has done, as the failure record reads it.
 *
 * The counts are separate because they answer different questions and only two of them are about
 * money. `refusedByProvider` is round trips the provider answered, which cost wall clock and quota.
 * `refusedByProvider` is round trips the provider answered, which cost wall clock and quota. Because
 * every call after a refusal waits for a probe rather than being issued, it is also the number of
 * requests the cooldown avoided. `calls` is the denominator, because one refusal out of four thousand
 * is a different story from one out of two.
 *
 * `closure.atCall` is the ordinal of the call whose probe produced the verdict. It is not a question
 * number: the transport layer does not know which question it is serving, and inventing one here
 * would put a number in the record that no instrument measured. The question is carried by the
 * progress line beside it, and the two together bound the damage.
 */
type EmbeddingQuotaCounts = {
  /** Calls that reached the provider, including the ones that were refused. */
  readonly calls: number;
  /** Calls the provider answered with the quota error. */
  readonly refusedByProvider: number;
  /** Calls refused inside this process after the verdict, without a request. */
  readonly refusedAfterVerdict: number;
};

/**
 * What the valve has done, as the failure record reads it.
 *
 * The counts are separate because they answer different questions and only one of them is about
 * money. `refusedByProvider` is round trips the provider answered, which cost wall clock and quota --
 * and because every call after a refusal waits for a probe rather than being issued, it is also the
 * number of requests the cooldown avoided. `refusedAfterVerdict` is calls that never left the
 * process. `calls` is the denominator, because one refusal out of four thousand is a different story
 * from one out of two.
 *
 * ## Why this is a union and not a record with nullable fields
 *
 * `closure` is present exactly when `state` is `'latched'`, and the three fields it carries are
 * written together or not at all: a reading with a status and no call ordinal is a state the
 * mechanism cannot produce. A flat record would make every consumer re-derive that implication, and
 * the first draft of this file grew three unreachable `??` arms doing exactly that -- the branch gate
 * found them. Here the reader switches on `state` and each arm is total.
 */
export type EmbeddingQuotaReading =
  | (EmbeddingQuotaCounts & {
      /** No refusal outstanding, or a cooldown being waited out. */
      readonly state: 'serving' | 'cooling';
      /** No verdict, by definition of the two states above. */
      readonly closure: null;
      /** The cooldown in force, in milliseconds; zero while serving. */
      readonly cooldownMs: number;
    })
  | (EmbeddingQuotaCounts & {
      /** Sustained refusal: no further request is worth making. */
      readonly state: 'latched';
      readonly closure: {
        /** The ordinal of the call whose probe produced the verdict. */
        readonly atCall: number;
        /** The refusal's status, which every later local refusal repeats. */
        readonly status: number;
        /** The provider's own words from the refusal that produced the verdict, kept verbatim. */
        readonly detail: string;
        /** How long the outage had lasted when the verdict was reached, in milliseconds. */
        readonly sustainedMs: number;
        /**
         * Provider refusals spent on THIS outage, the one that produced the verdict included.
         *
         * Per outage rather than process-wide, which is what `refusedByProvider` reports: a run that
         * survived one storm and died of a second has two numbers and they are not the same.
         */
        readonly refusals: number;
      };
    });

/**
 * How the valve behaves. Every field has a default; none is required.
 *
 * Not exported, and that is the census's answer rather than a preference: an export nothing names is
 * a door no caller walks through. The one caller that passes options is `embedding-factory`, which
 * passes none of them, and a deployment that needs a different cooldown can reach the type through
 * `Parameters<typeof guardEmbeddingQuota>[1]` -- which is also where it should look, because the
 * defaults are the policy.
 */
type EmbeddingQuotaValveOptions = {
  /**
   * The wait after the first refusal before the next probe, in milliseconds.
   *
   * Doubles on each further refusal up to {@link maxCooldownMs}. Five seconds is longer than a
   * per-second throttle window and shorter than a per-minute one, so the first probe is likely to
   * succeed while the run loses only a few seconds.
   */
  probeCooldownMs?: number;
  /** The ceiling on the doubling, so a dead account cannot stall a run for minutes per call. */
  maxCooldownMs?: number;
  /**
   * How long refusals must be sustained before they become a verdict.
   *
   * The whole point of this file is that one refusal is not evidence. Two minutes is long enough to
   * outlast a throttle window, a rolling restart and a 502 storm, and short enough that a run that
   * really cannot pay stops paying within a few requests.
   */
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
 * The valve published by the most recent call to {@link guardEmbeddingQuota}, if any.
 *
 * A single slot rather than a registry, because one process runs one benchmark and builds one
 * embedding client for it -- the same assumption `embeddingSourceCounters` and `retryStats()` are
 * written under, and the reason a test asserts the change between two reads rather than a zeroed
 * counter. A second client replaces the handle; in the one-embedding case that is the same thing, and
 * in a test file it is the isolation a reset function would otherwise have to provide.
 */
let published: (() => EmbeddingQuotaReading) | null = null;

/**
 * Narrowing predicate for the one error class the valve reacts to.
 *
 * `instanceof` alone is not enough across a workspace where a package can be resolved twice, so the
 * name is checked as a fallback -- the same shape `benchmark.ts` uses for `ProviderContentRefusal`,
 * and the reason the error sets `name` in its constructor.
 */
function isQuotaRefusal(error: unknown): error is EmbeddingQuotaExhaustedError {
  return (
    error instanceof EmbeddingQuotaExhaustedError ||
    (error instanceof Error && error.name === 'EmbeddingQuotaExhaustedError')
  );
}

/** Where the valve is. Declared as a union so the impossible states have no representation. */
type Phase =
  /** No refusal outstanding. */
  | { readonly kind: 'serving' }
  /**
   * A refusal is outstanding and the next probe may start at `nextProbeAt`.
   *
   * `since` is the first refusal of this outage, and it is what the verdict is measured from: an
   * account that refuses once every ten minutes is not the same fact as one that has refused for two.
   */
  | {
      readonly kind: 'cooling';
      readonly since: number;
      readonly nextProbeAt: number;
      readonly cooldownMs: number;
      /** Provider refusals spent on this outage so far, the one that opened it included. */
      readonly refusals: number;
    }
  /** Sustained refusal: the account cannot pay, and no further request is worth making. */
  | {
      readonly kind: 'latched';
      readonly closure: NonNullable<EmbeddingQuotaReading['closure']>;
    };

/**
 * Wrap an embedding client so a sustained quota refusal stops it from spending, without spending on
 * the way to that conclusion.
 *
 * The wrapper forwards `dimension` and `identity` unchanged, and that forwarding is load-bearing
 * rather than tidy: `EmbeddingSpace` refuses to query a **non-empty** index whose space is unstated,
 * so a decorator that dropped the optional `identity` would turn every vector index in the process
 * into one that cannot be searched. `identity` is attached only when the inner model has one, so the
 * wrapper's absence matches the model's absence instead of inventing a method that returns `undefined`
 * through a type that forbids it.
 *
 * A non-quota failure is rethrown untouched: a malformed request, a dead socket and a schema error
 * all fail the same way on every question, and the callers above already decide those. Only the
 * provider's own quota refusal is this valve's business.
 */
export function guardEmbeddingQuota(
  inner: EmbeddingModel,
  options: EmbeddingQuotaValveOptions = {},
): EmbeddingModel {
  const probeCooldownMs = options.probeCooldownMs ?? DEFAULTS.probeCooldownMs;
  const maxCooldownMs = options.maxCooldownMs ?? DEFAULTS.maxCooldownMs;
  const verdictAfterMs = options.verdictAfterMs ?? DEFAULTS.verdictAfterMs;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // Three refusals rather than three clamps, for the reason `AdaptiveRequestGate` gives one module
  // over: each of these has a reading under which the protection silently stops existing. A zero
  // cooldown makes `drain` spin without progress against a clock that does not advance; a ceiling
  // below the first cooldown makes the doubling shrink the wait it was meant to widen; a negative
  // verdict delay latches on the first refusal, which is the mechanism this file replaced.
  if (!Number.isFinite(probeCooldownMs) || probeCooldownMs < 1) {
    throw new RangeError(
      `guardEmbeddingQuota needs a probe cooldown of at least 1 ms, got ${String(probeCooldownMs)}.`,
    );
  }
  if (!Number.isFinite(maxCooldownMs) || maxCooldownMs < probeCooldownMs) {
    throw new RangeError(
      `guardEmbeddingQuota needs a maximum cooldown at or above the first one ` +
        `(${String(probeCooldownMs)} ms), got ${String(maxCooldownMs)}.`,
    );
  }
  if (!Number.isFinite(verdictAfterMs) || verdictAfterMs < 0) {
    throw new RangeError(
      `guardEmbeddingQuota needs a non-negative verdict delay, got ${String(verdictAfterMs)}.`,
    );
  }

  let calls = 0;
  let refusedByProvider = 0;
  let refusedAfterVerdict = 0;
  let phase: Phase = { kind: 'serving' };
  /** Serialises the probes: one request leaves per cooldown, not one per waiting caller. */
  let queue: Promise<void> = Promise.resolve();

  const reading = (): EmbeddingQuotaReading => {
    const counts: EmbeddingQuotaCounts = { calls, refusedByProvider, refusedAfterVerdict };
    if (phase.kind === 'latched') {
      return { ...counts, state: 'latched', closure: phase.closure };
    }
    return {
      ...counts,
      state: phase.kind,
      closure: null,
      cooldownMs: phase.kind === 'cooling' ? phase.cooldownMs : 0,
    };
  };
  published = reading;

  /** The error every caller above this layer sees, whatever the valve's phase. */
  const refusal = (message: string, status: number, detail: string): EmbeddingQuotaExhaustedError =>
    new EmbeddingQuotaExhaustedError(message, status, detail);

  const identity = inner.identity?.bind(inner);
  return {
    async embed(texts: string[]): Promise<Float64Array[]> {
      // The verdict is checked before the queue: a latched valve has nothing to serialise, and a
      // caller that joined the queue would wait out a cooldown that can never produce a request.
      if (phase.kind === 'latched') {
        // Counted HERE and nowhere else. This is the door: a call that arrives at a latched valve
        // and never leaves. The call whose probe *produced* the verdict also throws this error, and
        // counting it too would report one refusal as two -- which a reader comparing the counts
        // against `calls` would then be unable to reconcile.
        refusedAfterVerdict += 1;
        throw verdictError(phase.closure);
      }
      // Every guarded call passes through the queue, and that is a decision rather than an
      // implementation detail: the request rate this valve exists to hold down is a property of how
      // many calls are in flight, so a valve that let concurrent callers through would police the
      // aftermath of a burst and not the burst -- the same argument `RequestGate` makes for handing
      // out slots instead of sleeping in each caller. It costs one microtask per call, and the
      // retrieval loop this guards is sequential anyway.
      const ahead = queue;
      let release!: () => void;
      queue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await ahead;
      try {
        return await drain(texts);
      } finally {
        release();
      }
    },
    dimension: () => inner.dimension(),
    ...(identity === undefined ? {} : { identity }),
  };

  /**
   * Keep asking until one of three things is true: the vectors arrive, the error is not a quota
   * refusal, or the refusal has been sustained long enough to be a verdict.
   *
   * ## Why the caller is not failed on the first refusal
   *
   * The previous mechanism threw on the first refusal and every call after it, so a throttle storm
   * destroyed the work in flight: a run grading its four-hundredth question lost the batch it was
   * embedding, and the accuracy it was computing became a number over a prefix. Waiting instead
   * costs **zero requests** and keeps the work. The only outcome worth failing on is the one where
   * the provider has said the same thing for two minutes, because that is the only one where no
   * amount of waiting helps.
   *
   * ## Why this is a function and not the tail of `embed`
   *
   * TypeScript narrows a `let` to whatever guarded it and keeps that narrowing across an `await`,
   * because the assignment happens in another function where it cannot see it. Written inline, the
   * re-read of `phase` after a sleep would be typed as its value from *before* the sleep, so the
   * branch that handles a verdict reached while this caller waited would be dead code to the
   * compiler -- and invisible to the branch gate. Entering a function discards the narrowing, which
   * is the truth: the phase changes while this caller waits, and that is the point of waiting.
   *
   * ## Why the loop terminates
   *
   * Every iteration either returns, throws a non-quota error, latches, or sleeps. A probe refuses
   * and the cooldown is at least one millisecond, so `nextProbeAt` is in the future and the next
   * iteration sleeps past it; `sustainedMs` therefore grows by at least the cooldown each time and
   * reaches `verdictAfterMs` in a bounded number of requests. The constructor refuses a cooldown of
   * zero for exactly this reason -- it is the one value that would make the loop spin without
   * progress against a clock that does not advance.
   */
  async function drain(texts: string[]): Promise<Float64Array[]> {
    for (;;) {
      // Not counted: this arm is reached by the call whose own refusal produced the verdict, and that
      // call is already in `refusedByProvider`. See the door above.
      if (phase.kind === 'latched') throw verdictError(phase.closure);
      if (phase.kind === 'cooling') {
        // Always the remaining time, clamped at zero. The clamp is arithmetic rather than a guard
        // because a negative sleep would move a virtual clock backwards, and because a `waitMs > 0`
        // test here is an arm no input can reach: the loop has just set `nextProbeAt` to
        // `now + cooldown` with a cooldown of at least one millisecond, so the only way to arrive
        // with the deadline already past is a clock that jumped while the valve was not looking.
        await sleep(Math.max(0, phase.nextProbeAt - now()));
      }
      try {
        return await issue(texts);
      } catch (error) {
        // The refusal has already been recorded and the phase already moved in `issue`. Looping is
        // the whole of this branch's work -- and the reason the provider's error, rather than a
        // wrapper, is what a non-quota failure leaves with the caller.
        if (!isQuotaRefusal(error)) throw error;
      }
    }
  }

  /**
   * The refusal every caller above this layer sees once the verdict is in.
   *
   * The closure is a parameter rather than read from `phase`: both call sites are guarded on
   * `kind === 'latched'`, so a re-check here would be an arm no input can reach -- the shape the
   * branch gate has already cost this file three of -- and passing the value is what makes the
   * guard unnecessary instead of merely redundant.
   *
   * It does not count. `refusedAfterVerdict` is incremented at the door of `embed`, because the
   * call whose probe reaches the verdict is a call the provider answered and is already in
   * `refusedByProvider`; counting it in both places would make the counts disagree with `calls`.
   */
  function verdictError(
    closure: Extract<EmbeddingQuotaReading, { state: 'latched' }>['closure'],
  ): EmbeddingQuotaExhaustedError {
    const { atCall, sustainedMs, detail, status } = closure;
    return refusal(
      `Embedding provider has no quota left: call ${atCall} sustained the refusal for ` +
        `${sustainedMs} ms, and ${refusedAfterVerdict} call(s) have been refused without a request ` +
        `since. ${detail}`.trimEnd(),
      status,
      detail,
    );
  }

  /**
   * One request, with its outcome folded into the valve's phase.
   *
   * A probe is not a different request; it is the same request with a different consequence. A probe
   * that is served closes the valve and its vectors are the caller's answer -- so the probe costs
   * nothing beyond the call it replaced. That is the property the latch could not have: it answered
   * "cannot pay" without ever testing the claim again.
   */
  async function issue(texts: string[]): Promise<Float64Array[]> {
    calls += 1;
    const ordinal = calls;
    try {
      const vectors = await inner.embed(texts);
      phase = { kind: 'serving' };
      return vectors;
    } catch (error) {
      if (!isQuotaRefusal(error)) throw error;
      refusedByProvider += 1;
      const at = now();
      const since = phase.kind === 'cooling' ? phase.since : at;
      const attempt = (phase.kind === 'cooling' ? phase.refusals : 0) + 1;
      const sustainedMs = at - since;
      if (sustainedMs >= verdictAfterMs) {
        // The verdict. It carries the *current* refusal's words rather than the first one's: the
        // question being answered is whether the provider still says this, and a reader comparing
        // the two bodies across runs can see a code change that a frozen first message would hide.
        phase = {
          kind: 'latched',
          closure: {
            atCall: ordinal,
            status: error.status,
            detail: error.detail,
            sustainedMs,
            refusals: attempt,
          },
        };
        throw error;
      }
      const cooldownMs = Math.min(
        probeCooldownMs * 2 ** (attempt - 1),
        Math.max(maxCooldownMs, probeCooldownMs),
      );
      phase = {
        kind: 'cooling',
        since,
        nextProbeAt: at + cooldownMs,
        cooldownMs,
        refusals: attempt,
      };
      // Rethrown so `drain` can see it: the valve decides how often to ask, not what the answer
      // means to the layer above, and every arm of `drain` that does not latch rethrows it
      // untouched. A probe that fails is a refusal like any other; the only difference is how many
      // have preceded it.
      throw error;
    }
  }
}

/**
 * The valve's counters, or `null` when no guarded client was built in this process.
 *
 * `null` and a serving reading are different facts and the failure record prints them differently: a
 * run that never built a client (it died parsing its dataset) has no valve to report, while a run
 * that graded 500 questions and then failed on the LLM has one and it is serving.
 */
export function embeddingQuotaReading(): EmbeddingQuotaReading | null {
  return published === null ? null : published();
}
