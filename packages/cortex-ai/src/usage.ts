/**
 * Provider spend: what a call reported it charged, accumulated process-wide.
 *
 * ## Why this module exists at all
 *
 * `OpenAICompatibleLLM.complete` read a response body for `choices` and discarded
 * `usage`. Every provider on the OpenAI-compatible wire returns that block on every
 * call, so the campaign that produced every number in `PREREGISTRATION` had a
 * complete record of its own spend available on every request and kept none of it.
 * The consequence is not cosmetic: for two weeks the only evidence of what a run
 * cost was a monthly invoice, and no experiment could state whether a change to the
 * prompt, the window or the retry policy moved the bill. §13.140 registers the
 * instrument; this file is it.
 *
 * The shape of the omission is the one this repository has now found five times --
 * a value that is produced, carried, and then dropped at the one hop where it would
 * have been compared -- and the reason it survived so long here is that nothing ever
 * read it. `tools/ledger.mjs --across` is the same failure on the answer side.
 *
 * ## Why an absence is `undefined` and not `0`
 *
 * Because the two mean opposite things. A response with no `usage` block is a call
 * whose cost is UNKNOWN -- a proxy that strips the field, a provider that does not
 * implement it -- and a ledger that recorded `0` for it would report a run that spent
 * nothing while spending everything. `unpricedCalls` is the counter that keeps that
 * case visible, and it is counted on the same `record` call so a future caller cannot
 * forget it.
 *
 * This is the same distinction `LlmProfile`'s `temperature: null` draws against a
 * number, and `dispatch-cortex-memory-ab.py`'s `None` draws against "stale".
 *
 * ## Why the aggregate is process-wide
 *
 * For the reason `retryStats()` is: the functions that issue provider requests take no
 * options object, so an aggregate threaded from the entry point would be unreachable
 * from the layer that sees the response. A run that wants per-arm totals takes a
 * snapshot before and after and subtracts (`usageDelta`); nothing in this module has
 * to know what an arm is.
 *
 * ## What is deliberately NOT here
 *
 * No prices. A currency figure in this package would be a vendor's rate card checked
 * into git, aging silently, and the artifact would then state a cost it cannot
 * defend. Token counts are facts the provider published; a price is a fact about a
 * contract, and a reader holding the counts can re-derive the bill from the rate card
 * of the day. The one thing a stale price does that a stale count cannot is survive a
 * review, because it is denominated in money and therefore looks authoritative.
 */

/** One response's reported spend. */
export type LlmUsage = {
  /** Tokens in the request, cache hits included. */
  readonly promptTokens: number;
  /** Tokens generated, which is what a truncated answer inflates. */
  readonly completionTokens: number;
  /**
   * The part of `promptTokens` the provider served from its prefix cache.
   *
   * A SUBSET, never an addition. It exists as its own field because it is the only
   * measurement that can price a prompt-ordering change: a prefix the provider can
   * reuse is billed at a fraction of a miss, so the share of a run's prompt that hits
   * is the quantity that decides whether moving a stable instruction block to the
   * front of a 47,000-character prompt is worth a run.
   */
  readonly cacheHitPromptTokens: number;
  /**
   * Characters of response content this call delivered.
   *
   * ## Why this is not in the response body, and therefore not read by `parseUsage`
   *
   * Every other number here comes out of the provider's `usage` block. This one does not exist there: it is
   * the `choices[0].message.content` string the caller receives, measured at the one place where both it and
   * the billed count are in hand. `parseUsage` therefore returns a value without it, and the adapter adds it
   * before recording.
   *
   * ## What it is for
   *
   * The ratio `completionTokens / answerChars` is the only number that can say whether a prompt contract is
   * paying for text it does not ship. `S17`'s feature arm billed 2,938 completion tokens per call and delivered
   * 513 characters per answer; the baseline, on the same client and the same thinking setting, billed 82. A
   * 36-fold gap between two sides of one harness is either a contract that makes the model write a work
   * product nobody reads, or a provider billing generation the caller never sees -- and the artifact as it
   * stood could not distinguish those, because it recorded what was charged and never what arrived.
   *
   * Optional because `parseUsage` cannot produce it; `UsageSnapshot.answerChars` is unconditional, so an
   * accumulation never has to ask whether any caller supplied one.
   */
  readonly answerChars?: number;
};

/** Spend accumulated over a set of calls. */
export type UsageSnapshot = {
  /**
   * Calls that produced a response, priced or not.
   *
   * Counted rather than derived so that `unpricedCalls > 0` is expressible: the
   * difference between "the run made no call" and "the run made 1,000 calls and the
   * provider told us nothing about any of them" is the whole point of the counter.
   */
  readonly calls: number;
  /** Responses that carried no `usage` block, so their cost is unknown. */
  readonly unpricedCalls: number;
  /** Sum over the priced calls. */
  readonly promptTokens: number;
  /** Sum over the priced calls. */
  readonly completionTokens: number;
  /** Sum over the priced calls; a subset of `promptTokens`, for the reason above. */
  readonly cacheHitPromptTokens: number;
  /**
   * Sum of the characters those calls delivered.
   *
   * Unconditional, unlike the field it sums: a call whose content was empty contributes `0` rather than
   * nothing, and a run that recorded only silent calls reads as `answerChars: 0` beside a non-zero
   * `completionTokens` -- which is the reading, not a gap in it.
   */
  readonly answerChars: number;
  /**
   * Responses the provider said it cut off at its output limit (`finish_reason: 'length'`).
   *
   * ## Why this is the companion `answerChars` needed
   *
   * `answerChars` measures how much of the bill did not reach the caller; it cannot say why. Two mechanisms
   * produce the same ratio and they are not the same defect:
   *
   * | mechanism | repair |
   * | --- | --- |
   * | a reply contract that makes the model write a work product nobody reads | a prompt change, which needs a pre-registered A/B |
   * | a generation stopped before the answer was written | a defect -- the answer never existed, and no prompt change can recover a question that was graded on a cut-off reply |
   *
   * The second one is invisible in every other field. A truncated call is `calls: 1`, priced, and -- because
   * the partial text still arrives -- `answerChars` non-zero. Only the provider's own statement separates it
   * from a call that simply wrote too much.
   *
   * ## Why it is counted here and not read off `LlmUsage`
   *
   * `LlmUsage` is the `usage` block and nothing else; `finish_reason` is a sibling block of the same body.
   * A response can be cut off **and** unpriced (a proxy stripping `usage` from a reply it also truncated), and
   * a counter that could only be incremented when the usage block parsed would report the cheapest possible
   * reading of the worst possible response. The recording therefore takes the truncation as its own argument.
   *
   * Unconditional for the reason `answerChars` is: "no call was cut off" and "nobody recorded truncation"
   * must not be the same bytes.
   */
  readonly truncatedCalls: number;
};

/**
 * Read the `usage` block of a response body.
 *
 * ## Why every rejection returns `undefined` rather than a partial object
 *
 * A half-read usage block is worse than none: `{promptTokens: 0, completionTokens: 40}`
 * from a body that named only the completion count would enter the sum as a real
 * measurement of a prompt that cost nothing. The block is taken whole or reported
 * absent, and `unpricedCalls` then carries the fact.
 *
 * ## Why `prompt_cache_miss_tokens` is not summed
 *
 * Because it is `prompt_tokens - prompt_cache_hit_tokens`, a second expression of one
 * fact. This repository has been bitten by two expressions of one fact more than once
 * (`resolveReaderIdentity` exists to stop exactly that), and the rule here is that
 * `prompt_tokens` is authoritative. A provider whose two expressions disagree is a
 * provider worth noticing, but silently preferring one of them is not the way to
 * notice it -- the hit counter is dropped instead, which understates the credit rather
 * than overstating the bill.
 */
export function parseUsage(raw: unknown): LlmUsage | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const body = raw as Record<string, unknown>;
  const promptTokens = body['prompt_tokens'];
  const completionTokens = body['completion_tokens'];
  if (!isCount(promptTokens) || !isCount(completionTokens)) {
    return undefined;
  }
  // The cache hit is read only when it can be true of the prompt it describes. A value
  // larger than the prompt is impossible from a correct provider, and reading it would
  // make `cacheHitPromptTokens`'s subset claim false; a non-numeric value is a proxy
  // rewriting the block. Both fall to `0`, so the run understates its own cache credit
  // by at most that request instead of claiming a discount it did not get.
  const rawHit = body['prompt_cache_hit_tokens'];
  const cacheHitPromptTokens = isCount(rawHit) && rawHit <= promptTokens ? rawHit : 0;
  return { promptTokens, completionTokens, cacheHitPromptTokens };
}

/** A non-negative integer, which is what a token count is. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Accumulate {@link LlmUsage} across calls.
 *
 * It is a class rather than module-level variables for the reason `RetryStatsAggregate` is one --
 * one instance per ledger, so a second ledger is a construction away. It is reachable from outside
 * this file as `createUsageTally()`, because a per-side or per-arm split needs a ledger of its own
 * and the alternative -- a caller keeping its own counters -- would be a second implementation of
 * the `unpricedCalls` rule below.
 */
class UsageAggregate implements UsageTally {
  #calls = 0;
  #unpricedCalls = 0;
  #promptTokens = 0;
  #completionTokens = 0;
  #cacheHitPromptTokens = 0;
  #answerChars = 0;
  #truncatedCalls = 0;
  #entries: UsageCall[] = [];

  /**
   * Record one call's spend, or one call's silence, and whether the provider cut it off.
   *
   * `undefined` is a legal argument and is the case that matters: it is what
   * `parseUsage` returns for a response carrying no block, and recording it as a call
   * rather than skipping it is what keeps a proxy that strips `usage` from producing an
   * artifact that reads like a free run.
   *
   * `truncated` is a second argument rather than a field on `LlmUsage` because it belongs to a different
   * block of the same response: it must survive the case where the usage block did not, and folding it into
   * `LlmUsage` would tie one fact's survival to another's.
   */
  record(usage: LlmUsage | undefined, truncated = false, call?: UsageCall): void {
    this.#calls += 1;
    if (call !== undefined) {
      // The entry is stored by reference and the one constructor freezes it, so a caller cannot
      // edit a bill after it was booked through the array it handed in.
      this.#entries.push(call);
    }
    if (truncated) {
      this.#truncatedCalls += 1;
    }
    if (usage === undefined) {
      this.#unpricedCalls += 1;
      return;
    }
    this.#promptTokens += usage.promptTokens;
    this.#completionTokens += usage.completionTokens;
    this.#cacheHitPromptTokens += usage.cacheHitPromptTokens;
    this.#answerChars += usage.answerChars ?? 0;
  }

  /** A copy, so a caller holding it cannot mutate numbers already read. */
  snapshot(): UsageSnapshot {
    return {
      calls: this.#calls,
      unpricedCalls: this.#unpricedCalls,
      promptTokens: this.#promptTokens,
      completionTokens: this.#completionTokens,
      cacheHitPromptTokens: this.#cacheHitPromptTokens,
      answerChars: this.#answerChars,
      truncatedCalls: this.#truncatedCalls,
    };
  }

  /** A copy of the array, for the same reason `snapshot` returns a copy. */
  entries(): readonly UsageCall[] {
    return [...this.#entries];
  }
}

/**
 * Something that accepts one response's spend at the moment it is recorded.
 *
 * ## Why the split is a sink and not a subtraction
 *
 * The first implementation of the per-side split took `llmUsage()` before an answer and after it,
 * and added the difference to the side's total. That is exact only while one answer is in flight:
 * the ledger is process-wide and monotone, so two answers running at once each end their interval
 * inside the other's, and **each counts the other's calls**. Run `42054107910` measured the size of
 * that error: four workers reported `20,458` calls on the two sides against a whole-run total of
 * `5,966`, a factor of 3.43, on the first dispatch that carried the field under a pool.
 *
 * A sink is attributed at the **writer**, where the response is parsed and the side is known from
 * the ambient context rather than from a pair of timestamps. Under any number of concurrent answers
 * the totals then sum to the calls that happened, because a call is counted once, where it happened.
 */
/**
 * One call, as an observer sees it and as a tally can keep it.
 *
 * `priced` repeats the fact `usage !== undefined` so a consumer attributing a bill from the
 * per-call entry alone does not have to test two shapes, and the two token fields are *absent*
 * rather than zero when the provider published no `usage` block — the same distinction
 * `unpricedCalls` draws at the aggregate level, kept at the call level so "the provider charged
 * zero tokens" and "the provider told us nothing" never collapse.
 *
 * ## Why there is no price here
 *
 * For the reason `LlmUsage` carries none: a token count is a fact the provider published, a
 * currency figure is a fact about a contract. A consumer holding the model name and the counts
 * can price the call against today's rate card; this package cannot state a bill it cannot
 * defend. `model` is the adapter's configured model, not a second reading of the response body —
 * a proxy that echoes a different `model` field must not rename the deployment's ledger.
 */
export type UsageCall = {
  /** The model the adapter was configured with. */
  readonly model: string;
  /** True when the response carried a usable `usage` block. */
  readonly priced: boolean;
  /** Tokens in the request. Present only when `priced`. */
  readonly promptTokens?: number;
  /** Tokens generated. Present only when `priced`. */
  readonly completionTokens?: number;
  /** True when the provider said it stopped at its output limit (`finish_reason: 'length'`). */
  readonly truncated: boolean;
};

type UsageSink = {
  record(usage: LlmUsage | undefined, truncated?: boolean, call?: UsageCall): void;
};

/** A sink that keeps a running total, which is what a per-side or per-arm split needs. */
export type UsageTally = UsageSink & {
  snapshot(): UsageSnapshot;
  /**
   * The per-call entries the caller recorded with a `UsageCall`, in call order.
   *
   * Empty when calls were recorded through `record(usage, truncated)` without the third argument.
   * The aggregate is complete either way; only the per-call log needs the model name, which is
   * why the entry is optional rather than synthesised from a placeholder.
   */
  entries(): readonly UsageCall[];
};

/**
 * Build a ledger that an instrument can accumulate into as calls are recorded.
 *
 * The `unpricedCalls` rule lives in the one implementation this returns, so a side's total and the
 * whole run's total cannot disagree about what a missing `usage` block means.
 */
export function createUsageTally(): UsageTally {
  return new UsageAggregate();
}

/**
 * Something that wants to see every response as it is recorded.
 *
 * ## Why this is a registration point and not an `AsyncLocalStorage`
 *
 * The attribution mechanism is `AsyncLocalStorage`, which is a Node builtin, and this package is
 * **portable**: `cortex-ai/src/index.ts` is one of the entries `tools/entry-guard.mjs` holds to the
 * reserved word list, and `node:async_hooks` is not on it. Registering it here would make the browser
 * build unloadable to answer a question only a Node run asks.
 *
 * So the product carries the **hook** and the instrument carries the **scope**. `cortex-eval` installs
 * one observer for the process (a worker's answer runs in its own async context, so four concurrent
 * workers credit four tallies), and a browser build installs none, which leaves `recordUsage` exactly
 * as it was: one process ledger and no per-side split, because nothing in a browser is splitting one.
 */
type UsageObserver = (usage: LlmUsage | undefined, truncated: boolean, call?: UsageCall) => void;

let observer: UsageObserver | undefined;

/**
 * Install the observer, replacing any previous one, and return a function that restores it.
 *
 * Replacing rather than accumulating is deliberate: an observer is a *pipe*, not a listener, and two
 * pipes over one ledger would either double-count a call (two independent accumulations of the same
 * responses) or leave the caller unable to say which numbers were whose.
 *
 * The observer's third argument is the per-call {@link UsageCall} when the adapter supplied a model
 * (it always does), so an observer can forward it to `tally.record(usage, truncated, call)` and
 * keep the per-call log without re-deriving `priced` or the token fields. A test that calls
 * `recordUsage` without a model still sees `undefined`, and the two-argument observers written
 * before the entry existed remain assignable and unchanged.
 */
export function observeUsage(next: UsageObserver): () => void {
  const previous = observer;
  observer = next;
  return () => {
    observer = previous;
  };
}

/**
 * Process-level aggregate, recorded by `OpenAICompatibleLLM.complete`.
 *
 * Process-wide for the same reason `retryStats()` is: the adapter is constructed deep
 * inside the run and the artifact writer is at the top, and every alternative -- an
 * options field, a constructor argument, an event bus -- either changes the `LLM`
 * contract in `cortex-core` or makes every caller responsible for forwarding a value
 * it does not want.
 */
const processUsage = new UsageAggregate();

/** Read the process-level aggregate. */
export function llmUsage(): UsageSnapshot {
  return processUsage.snapshot();
}

/**
 * Record into the process-level aggregate, and into every sink this call is attributed to.
 *
 * Called by the adapter, not by callers. The ambient walk is one array read on the hot path and is
 * empty for every call made outside an attribution, which is all of them in production reads.
 */
export function recordUsage(usage: LlmUsage | undefined, truncated = false, model?: string): void {
  const call = model === undefined ? undefined : callEntry(model, usage, truncated);
  processUsage.record(usage, truncated, call);
  // Absent in every production path and in every browser build; the one installer is the measurement
  // arm, which is the only caller that has a side to attribute a call to.
  //
  // The truncation is forwarded rather than dropped here: a side's snapshot is what an arm reports, and a
  // counter that only the process total knew about would make every per-side reading claim zero truncations
  // on a run that was full of them. The per-call entry rides in the same hop so a consumer cannot see
  // the aggregate and the call log disagree about which calls were priced.
  observer?.(usage, truncated, call);
}

/** One frozen call entry, or absent token fields when the provider published no block. */
function callEntry(model: string, usage: LlmUsage | undefined, truncated: boolean): UsageCall {
  if (usage === undefined) {
    return Object.freeze({ model, priced: false, truncated });
  }
  return Object.freeze({
    model,
    priced: true,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    truncated,
  });
}

/**
 * What happened between two snapshots.
 *
 * ## Why a delta and not a reset
 *
 * A run that reported the process total would report every earlier run's spend as
 * well, so two artifacts from one process -- the memory A/B writes one per arm -- would
 * each claim the whole bill and their sum would double it. Subtracting two snapshots
 * gives each run its own number without this module having to know where a run begins,
 * and without a `reset()` that would be a side effect on a global from a library
 * function.
 *
 * A negative field cannot arise: nothing in this module decreases a counter, and the
 * ledger is monotone by construction rather than by a clamp. The arithmetic is written
 * plainly rather than defensively for that reason -- a `Math.max(0, ...)` here would be
 * an arm no input can reach, and the branch-coverage gate would be the thing that found
 * it.
 */
export function usageDelta(before: UsageSnapshot, after: UsageSnapshot): UsageSnapshot {
  return {
    calls: after.calls - before.calls,
    unpricedCalls: after.unpricedCalls - before.unpricedCalls,
    promptTokens: after.promptTokens - before.promptTokens,
    completionTokens: after.completionTokens - before.completionTokens,
    cacheHitPromptTokens: after.cacheHitPromptTokens - before.cacheHitPromptTokens,
    answerChars: after.answerChars - before.answerChars,
    truncatedCalls: after.truncatedCalls - before.truncatedCalls,
  };
}
