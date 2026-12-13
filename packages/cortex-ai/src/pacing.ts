/**
 * Client-side pacing: a floor on how fast requests *leave*, as opposed to how long we wait after
 * one is refused.
 *
 * ## The run that made this necessary
 *
 * `41553176719` and `41552258320` are the same smoke twice. Both were the second provider, both
 * reached 55 of 60 questions and then died on
 * `429 {"code":"1302"} — not retried (budget-exhausted) after 8 attempt(s) and 0 s was left`, with
 * `retryAfterHonoured: 0` in the artifact's transport block. The provider publishes no `Retry-After`,
 * so every retry was this client's computed backoff: 1, 2, 4, 8 … seconds against a window measured
 * in minutes. The ladder was not too short — it had nothing to aim at.
 *
 * What the counters do say is the rate: 1.41 questions per minute at a width of four, roughly 42 s
 * per request once the provider had slowed to a crawl, and 140 of 279 requests refused over 50%.
 * A provider that refuses half the traffic is not asking for a longer wait after a refusal; it is
 * asking for fewer requests. Nothing in this repository could express that. `retryBudgetMs` bounds
 * what happens *after* a rejection, and a run that never rejects is exactly the run that ignores it.
 *
 * ## Why the schedule is a gate and not a delay before each call
 *
 * `await sleep(interval)` before each request would be pacing that doubles as a per-call latency
 * floor, correct only when requests are serial. The pool runs `CORTEX_MEMORY_WORKERS` readers, so a
 * delay carried by each of them still lets four requests leave in the first four seconds. A gate
 * hands out *slots* from one shared schedule, so the width of the pool changes how much work is in
 * flight and not the rate at which it hits the provider — which is the property the experiment in
 * §13.224 needs and could not otherwise have.
 *
 * ## Why the gate is process-wide by default
 *
 * `sharedRequestGate` exists because the sharing must not depend on a caller remembering it. The
 * arms of an A/B are built by different factories, the workers by another; every one of them would
 * have to be handed the same object, and the day one is constructed without it the run goes out at
 * a rate the artifact does not claim. A registry keyed by interval makes the default correct and
 * the mistake unavailable. It is the same argument `recordUsage` makes one layer over: one hop
 * every request passes through, rather than N call sites that each have to get it right.
 */
class RequestGate {
  /** The minimum wall-clock gap between two request starts, in milliseconds. */
  readonly intervalMs: number;

  /** The earliest instant the next request may start. Monotone within the process. */
  #nextSlotAt = 0;

  constructor(intervalMs: number) {
    // Zero and negative are refused rather than interpreted. A zero-interval gate is a schedule
    // with no schedule in it, and the caller who wants no pacing has a clearer way to say so: pass
    // no gate. Accepting it here would mean an operator typo disables the protection while the run
    // reports it as configured.
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError(
        `RequestGate needs a positive interval in milliseconds, got ${String(intervalMs)}. ` +
          'A run that wants no pacing passes no gate at all.',
      );
    }
    this.intervalMs = intervalMs;
  }

  /**
   * Claim the next slot, returning how long the caller must wait before issuing its request.
   *
   * Synchronous on purpose: `reserve` runs to completion before any `await`, so two callers in the
   * same tick cannot read the same `#nextSlotAt`. Reserving inside an async function with an
   * `await` ahead of the read would reopen exactly the race the gate closes.
   *
   * The slot is `max(now, nextSlotAt)` rather than an accumulation of intervals. Idle time is
   * forgiveness, not credit: a process that has been quiet for an hour does not owe an hour of
   * slots, and a schedule computed from the last slot instead of from `now` would come back from a
   * pause owing thousands of them.
   */
  reserve(now: number = Date.now()): number {
    const slotAt = Math.max(now, this.#nextSlotAt);
    this.#nextSlotAt = slotAt + this.intervalMs;
    return slotAt - now;
  }
}

/**
 * One gate per interval, per process.
 *
 * The map is keyed by the interval because two rates are two schedules: a caller that asks for a
 * slower rate must not inherit the faster one's slots, and folding them together would make the
 * stricter setting govern and the artifact state a number neither party ran at.
 *
 * Growth is bounded by the number of distinct intervals a process ever configures — one per run in
 * practice, since the interval arrives from the environment at start-up. A reset door is therefore
 * absent: it would be an export with no caller but a test, and a test can pick an interval nothing
 * else uses.
 */
const gates = new Map<number, RequestGate>();

/**
 * The shared gate for `intervalMs`, or `undefined` when the caller asked for no pacing.
 *
 * `0` is the one value that means off, because it is what an environment variable says when the
 * operator has decided there is no limit to respect. Negative values are refused rather than
 * clamped: the environment parser rejects them first, so one arriving here is a caller defect, and
 * a gate that quietly became "no pacing" would run at precisely the rate the provider throttles.
 */
export function sharedRequestGate(intervalMs: number): RequestPacer | undefined {
  if (intervalMs === 0) return undefined;
  const existing = gates.get(intervalMs);
  if (existing !== undefined) return existing;
  const created = new RequestGate(intervalMs);
  gates.set(intervalMs, created);
  return created;
}

/**
 * What the retry loop needs from a schedule: how long to wait before the next attempt, and
 * optionally what the provider said about the last one.
 *
 * A structural type rather than {@link RequestGate} so a test can hand the loop a scripted wait
 * without a clock, and so a caller with a different admission rule (a token bucket, a semaphore
 * around a paid endpoint) can plug into the same seam.
 *
 * ## Why `observe` is optional and not a required no-op
 *
 * The two schedulers in this module answer different questions. A fixed gate has already been told
 * the rate by its operator and has nothing to learn; an adaptive gate is *estimating* a rate it was
 * never told. A required method would force the fixed gate to implement an empty body, and an empty
 * body is the one shape this repository keeps deleting: it reads as a policy ("this schedule ignores
 * refusals") when the truth is that the schedule has no opinion to update. Optional makes the
 * absence a fact a reader can see, and the loop's single `?.` call is the whole cost.
 */
export type RequestPacer = {
  reserve(now?: number): number;
  observe?(status: number): void;
};

/**
 * An adaptive schedule: the rate is estimated from the provider's answers instead of configured.
 *
 * ## The measurement that forced this
 *
 * Every benchmark dispatch in this repository until now ran the embedding path at whatever rate the
 * batch loop could produce, because `OpenAIEmbedding` had no `pacer` option at all -- the gate
 * existed, was tested, and was wired into the LLM adapter only. Dispatch `44354315890` issued 3,129
 * embedding calls that way and was answered `429` `1113` ("余额不足或无可用资源包,请充值。") 431
 * times, which the transport layer read as insolvency and the run-level latch then froze for the
 * rest of the process.
 *
 * The account was solvent. `1113` is Zhipu's refusal for "no resource pack is available right now",
 * and a resource pack is a *concurrency and rate* budget: a client that fills it is told there is
 * nothing left in exactly the words it uses for an empty balance. So the failure was not a balance
 * and not a bug in the retry ladder. It was an unpaced client, and the ladder could not have fixed
 * it: backoff reacts to a refusal *after* the refusal, while the rate that caused 431 of them was
 * set by the caller's emission schedule.
 *
 * ## Why the interval moves in powers of two and not by a tuned step
 *
 * The limit is unknown, unpublished and per-account, so the schedule has to *search* for it. Doubling
 * on a refusal and halving after a run of successes is a binary search around the true limit: it
 * reaches any interval between the floor and the ceiling in `log2` steps, converges without knowing
 * where it is going, and needs no constant that would have to be re-tuned per vendor. The sawtooth it
 * leaves behind is the point -- an interval that settles is an interval that stopped looking.
 *
 * ## Why it halves only after a run, not on the first success
 *
 * A single success after a refusal is the retry that was paced into a free slot, and halving on it
 * would oscillate at the refusal boundary at the ladder's frequency. `decayAfter` successes in a row
 * is the evidence that the slower rate is comfortably inside the limit, and the halving then costs
 * one avoided refusal per `decayAfter` requests rather than one per request.
 *
 * ## Why the floor is required
 *
 * A caller that wants no pacing has {@link sharedRequestGate}'s zero and no gate at all. Here the
 * floor is the deployment's statement about the fastest rate it is willing to emit even when the
 * provider is answering everything, and it is what stops the halving from walking back to an
 * unpaced burst after a quiet spell -- which is precisely the traffic pattern that produced the
 * 431 refusals.
 */
class AdaptiveRequestGate implements RequestPacer {
  /** The fastest this schedule will ever emit: the halving floor. */
  readonly floorMs: number;
  /** The slowest it will back off to, so a bad hour cannot make the run take days. */
  readonly ceilingMs: number;
  /** Successes in a row required before the interval halves once. */
  readonly decayAfter: number;

  /** The current spacing between two request starts, in milliseconds. */
  #intervalMs: number;
  /** The earliest instant the next request may start, monotone within the process. */
  #nextSlotAt = 0;
  /** Consecutive answered-and-not-refused attempts since the last refusal. */
  #run = 0;

  #refusals = 0;
  #served = 0;
  #raised = 0;
  #lowered = 0;

  constructor(floorMs: number, ceilingMs: number, decayAfter: number) {
    // The three refusals are the same argument `RequestGate` makes one class up: each of these values
    // has a reading under which the protection silently disappears, so none of them is clamped into
    // one. A non-positive floor is an unpaced client wearing a schedule's name; a ceiling below the
    // floor is a schedule whose two bounds contradict, and the first refusal would then *widen* the
    // rate it was supposed to narrow.
    if (!Number.isFinite(floorMs) || floorMs <= 0) {
      throw new RangeError(
        `AdaptiveRequestGate needs a positive floor in milliseconds, got ${String(floorMs)}. ` +
          'A run that wants no pacing passes no gate at all.',
      );
    }
    if (!Number.isFinite(ceilingMs) || ceilingMs < floorMs) {
      throw new RangeError(
        `AdaptiveRequestGate needs a ceiling at or above its floor (${String(floorMs)} ms), ` +
          `got ${String(ceilingMs)}.`,
      );
    }
    if (!Number.isInteger(decayAfter) || decayAfter < 1) {
      throw new RangeError(
        `AdaptiveRequestGate needs a whole decay run of at least 1, got ${String(decayAfter)}.`,
      );
    }
    this.floorMs = floorMs;
    this.ceilingMs = ceilingMs;
    this.decayAfter = decayAfter;
    this.#intervalMs = floorMs;
  }

  /**
   * Claim the next slot, returning how long the caller must wait before issuing its request.
   *
   * Synchronous for the reason `RequestGate.reserve` is: two callers in one tick must not read the
   * same `#nextSlotAt`. The slot is `max(now, nextSlotAt)` so idle time is forgiveness rather than
   * credit, and the reservation uses the interval in force at the moment it is claimed -- a refusal
   * that arrives while three slots are already promised cannot retroactively slow them, and that is
   * correct: those requests are already accounted for in the rate the provider is about to see.
   */
  reserve(now: number = Date.now()): number {
    const slotAt = Math.max(now, this.#nextSlotAt);
    this.#nextSlotAt = slotAt + this.#intervalMs;
    return slotAt - now;
  }

  /**
   * Move the schedule in response to what the provider answered.
   *
   * Only `429` widens it. `5xx` is retried by the ladder and is not a statement about rate, and a
   * successful request is not a refusal to undo; folding either in would make the schedule respond
   * to load rather than to the limit it exists to find. `200`-class and every other client error call
   * this `served`, because "the request was admitted" is the fact the halving reads, and a `400` is
   * still an admitted request -- it was counted against the quota window whether or not it was valid.
   */
  observe(status: number): void {
    if (status === 429) {
      this.#refusals += 1;
      this.#run = 0;
      const widened = Math.min(this.#intervalMs * 2, this.ceilingMs);
      if (widened !== this.#intervalMs) {
        this.#intervalMs = widened;
        this.#raised += 1;
      }
      return;
    }
    this.#served += 1;
    this.#run += 1;
    if (this.#run < this.decayAfter) return;
    this.#run = 0;
    const narrowed = Math.max(this.#intervalMs / 2, this.floorMs);
    if (narrowed !== this.#intervalMs) {
      this.#intervalMs = narrowed;
      this.#lowered += 1;
    }
  }

  /** What the schedule currently is, as the run's artifact reports it. */
  reading(): AdaptivePacerReading {
    return {
      floorMs: this.floorMs,
      ceilingMs: this.ceilingMs,
      intervalMs: this.#intervalMs,
      refusals: this.#refusals,
      served: this.#served,
      raised: this.#raised,
      lowered: this.#lowered,
    };
  }
}

/** The adaptive schedule's state, as a run reports it. */
export type AdaptivePacerReading = {
  /** The interval the schedule started at and will not go below. */
  readonly floorMs: number;
  /** The slowest interval it can back off to. */
  readonly ceilingMs: number;
  /** The interval in force when the reading was taken. */
  readonly intervalMs: number;
  /** Attempts the provider answered `429`. */
  readonly refusals: number;
  /** Attempts the provider admitted. */
  readonly served: number;
  /** How many times a refusal widened the interval. */
  readonly raised: number;
  /** How many times a run of successes narrowed it. */
  readonly lowered: number;
};

const adaptiveGates = new Map<string, AdaptiveRequestGate>();

/**
 * The adaptive gate built most recently in this process.
 *
 * A single slot for the reason `retryStats()` is module state: the failure record is written in
 * `main().catch(...)`, outside the scope where the run built its client, and the reading it needs to
 * print -- "paced at 100 ms, widened to 800 ms after 3 refusals" -- is state rather than a pure
 * function of the environment. A registry keyed by configuration would make the caller re-derive the
 * key it used, which is the same value written down twice.
 */
let lastAdaptiveGate: AdaptiveRequestGate | null = null;

/**
 * The pacing actually in force, or `null` when this process built no adaptive schedule.
 *
 * `null` is a statement: a run that paced nothing must not print a number, because a zero would read
 * as "paced at 0 ms" and that is the configuration that produced the 431 refusals.
 */
export function adaptivePacerReading(): AdaptivePacerReading | null {
  return lastAdaptiveGate === null ? null : lastAdaptiveGate.reading();
}

/**
 * The adaptive schedule for a floor/ceiling pair, shared by every caller in the process.
 *
 * Keyed by the pair rather than by the floor alone, because two ceilings are two search spaces: a
 * run that allows a 30 s backoff and one that caps at 2 s will occupy different intervals for the
 * same provider, and folding them into one gate would make whichever ran first govern the other
 * while the artifact reported the settings of the second.
 *
 * Shared for the reason `sharedRequestGate` is: the arms of an A/B are built by different factories
 * and the workers by another, and a per-caller adaptive gate would run N independent searches, each
 * learning from a fraction of the refusals.
 */
export function sharedAdaptiveGate(
  floorMs: number,
  ceilingMs: number,
  decayAfter: number,
): AdaptiveRequestGate {
  const key = `${String(floorMs)}:${String(ceilingMs)}:${String(decayAfter)}`;
  const existing = adaptiveGates.get(key);
  if (existing !== undefined) {
    lastAdaptiveGate = existing;
    return existing;
  }
  const created = new AdaptiveRequestGate(floorMs, ceilingMs, decayAfter);
  adaptiveGates.set(key, created);
  lastAdaptiveGate = created;
  return created;
}
