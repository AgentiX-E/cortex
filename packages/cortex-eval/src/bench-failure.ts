/**
 * A failed pass, summarised in one block.
 *
 * ## Why this is a module and not four lines in the entry point
 *
 * Run `38659495034` cost 1h49m and left `progress: died on reference-pipeline run=0
 * q=1/500 id=e47becba` and a `TimeoutError`. Run `37281155088` cost 52 minutes and left a
 * stack trace. Both are the same defect -- a failure whose durable record cannot say how
 * long it had been failing, or whether the retry ladder under it was exhausted -- and it
 * has now cost this campaign three runs.
 *
 * The repair is not "print more": it is to move the summary into a layer a test can reach.
 * An entry point that assembles a log line by hand is a log line no test can execute, which
 * is why the previous two incidents changed nothing. This function is pure, takes its inputs
 * explicitly, and is asserted against a real progress event.
 *
 * ## What it adds to what the entry point already printed
 *
 * | Fact | Before | After |
 * | --- | --- | --- |
 * | Which question was in flight | printed | printed |
 * | **How long the pass had been running** | **inferable only from the workflow's timestamps** | printed, in ms and s |
 * | **Whether the retry ladder was exhausted, and by what** | **not printed anywhere on failure** | printed when the error carries it |
 *
 * The second row is the one that matters for the next dispatch: `q=1/500` describes both a
 * hang and a slow pass, and the two want opposite repairs.
 *
 * ## Why the error is `unknown`, and the exhaustion is read structurally
 *
 * A `catch` binding is `unknown` under this repository's settings, a system under test may
 * reject with anything, and a summary that narrowed the type would either throw while
 * describing the failure or acquire a cast that hides the same assumption.
 *
 * `RetryExhaustion` is `cortex-ai`'s type and `cortex-eval` sits **below** that package,
 * so this module reads the four fields it prints by name rather than importing the shape.
 * The dependency order is not a preference here: importing it would make the harness depend
 * on one adapter, which is the arrangement every provider-agnostic layer in this repository
 * exists to prevent.
 */

import type { BenchmarkProgress } from './benchmark.js';
import type { AdaptivePacerReading } from '@agentix-e/cortex-ai';
import type { EmbeddingQuotaReading } from './embedding-quota-valve.js';
import type { LlmQuotaLatchReading } from './llm-latch.js';

/**
 * The four fields `RetryExhaustion` carries that a reader needs, and no more.
 *
 * Every one is optional because the annotation is structural: a value that is absent is not
 * printed rather than printed as `undefined`. A line reading `attempts=undefined` would say
 * that a retry layer ran and reported nothing, which is a different fact from a failure that
 * never reached one.
 */
type ExhaustionSummary = {
  readonly attempts: number;
  readonly retried?: number | undefined;
  /** Attempts answered `429`. A count, matching `RetryExhaustion.rateLimited`. */
  readonly rateLimited?: number | undefined;
  readonly elapsedMs?: number | undefined;
  readonly url?: string | undefined;
  /** Per-attempt durations, in order. See `RetryExhaustion.attemptsMs`. */
  readonly attemptsMs?: readonly number[] | undefined;
  /** The per-attempt deadline the call was given. */
  readonly timeoutMs?: number | undefined;
  /** The ceiling the ladder was measured against, `null` for none. */
  readonly retryBudgetMs?: number | null | undefined;
};

/** How far down a `cause` chain to look before giving up. */
const MAX_CAUSE_DEPTH = 8;

/**
 * The exhaustion annotation, if the error or one of its causes carries one.
 *
 * ## Why the chain is walked
 *
 * `retryFetch` attaches the annotation to the error it throws, and every layer above it
 * wraps -- an embedding failure reaches the benchmark as a wrapper around the transport
 * error. A reader that looked only at the top level would report the missing fact for
 * exactly the failures that are deepest and hardest to diagnose.
 *
 * ## Why `attempts` is required and the rest are not
 *
 * `attempts` is the field that distinguishes "the provider answered once with a timeout"
 * from "six attempts were made against it", and that distinction is the whole reason the
 * line exists. An annotation without it is not a summary of a retry ladder, so it is
 * ignored rather than printed with holes.
 */
function findExhaustion(error: unknown): ExhaustionSummary | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (current === null || typeof current !== 'object') return undefined;
    const annotated = (current as { retryExhausted?: unknown }).retryExhausted;
    if (annotated !== null && typeof annotated === 'object') {
      const candidate = annotated as Record<string, unknown>;
      const attempts = candidate.attempts;
      if (typeof attempts === 'number' && Number.isFinite(attempts)) {
        return {
          attempts,
          ...(typeof candidate.retried === 'number' ? { retried: candidate.retried } : {}),
          // A number, not a boolean. `RetryExhaustion.rateLimited` counts the attempts answered
          // `429`, and this guard read `boolean` from the day it was written -- so the field was
          // dropped from every real exhaustion and the line below never printed it. `41585013786`
          // is the reading that missed it: the transport block said `rateLimited: 0` and the
          // retry line, which is the only one that survives in `benchmark-error.log`, said
          // nothing at all. A field whose reader rejects its producer's type is a field with no
          // reader, which is the class §13.181 named.
          ...(typeof candidate.rateLimited === 'number'
            ? { rateLimited: candidate.rateLimited }
            : {}),
          ...(typeof candidate.elapsedMs === 'number' ? { elapsedMs: candidate.elapsedMs } : {}),
          ...(typeof candidate.url === 'string' ? { url: candidate.url } : {}),
          ...(Array.isArray(candidate.attemptsMs)
            ? { attemptsMs: candidate.attemptsMs.filter((n): n is number => typeof n === 'number') }
            : {}),
          ...(typeof candidate.timeoutMs === 'number' ? { timeoutMs: candidate.timeoutMs } : {}),
          ...(typeof candidate.retryBudgetMs === 'number' || candidate.retryBudgetMs === null
            ? { retryBudgetMs: candidate.retryBudgetMs as number | null }
            : {}),
        };
      }
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The text of an error, whatever it is. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * One block describing a failed pass.
 *
 * The shape is the one the entry point already wrote -- a `progress:` line, a blank line,
 * the error -- so an existing reader of `benchmark-error.log` is not surprised by it. What
 * changed is that the first line now carries the duration and that a `retry:` line can
 * appear between the two.
 */
export function describeFailure(input: {
  /**
   * The question in flight, `null` when this entry point does not track progress, `undefined` when it tracks
   * it and none was started.
   *
   * Three states because the two absences are different facts and only one of them is knowable per entry
   * point: `bench/run.ts` drives ten ablations in sequence without a progress callback, so "no question was
   * started" is a statement it cannot make. Reporting it there would be a fabricated reading -- the same
   * class of error as a counter that no code increments.
   */
  readonly progress: BenchmarkProgress | null | undefined;
  readonly error: unknown;
  /**
   * The embedding quota valve, if the process built a guarded client.
   *
   * Optional because this function is also called by tests with nothing to say about a provider, and
   * `null` because a run can fail before it builds an embedding at all (a dataset that will not
   * parse). The states print different lines: absent is silence, `null` is "no client was built", and
   * a reading is the counter block.
   */
  readonly latch?: EmbeddingQuotaReading | null;
  /**
   * The admission schedule in force, if the run installed one.
   *
   * A separate line from `latch` because the two answer different questions and the pair is the
   * diagnosis: a valve that is cooling on a client that was paced at 100 ms is a provider problem,
   * while the same valve on an unpaced client is a client problem that the valve was asked to absorb.
   * Without this line a reader of the failure record cannot tell those two runs apart -- and every run
   * before this field existed was the second kind.
   */
  readonly pacing?: AdaptivePacerReading | null;
  /**
   * The **chat** quota latch, in the same three states and for the same reason.
   *
   * A separate line rather than a field on `latch`, because the two accounts are separate: a run can die with
   * the embedding latch open and the chat latch closed, and that pair is the whole diagnosis -- retrieval was
   * fine, the answers could not be graded, and the run stopped on the second fact.
   */
  readonly llmLatch?: LlmQuotaLatchReading;
}): string {
  const lines: string[] = [];

  if (input.progress === undefined) {
    lines.push('progress: no question was started before the failure');
  } else if (input.progress === null) {
    lines.push(
      'progress: this entry point does not track it, so the question in flight is unknown',
    );
  } else {
    const { system, run, index, total, questionId, elapsedMs } = input.progress;
    lines.push(
      `progress: died on ${system} run=${run} q=${index + 1}/${total} id=${questionId} ` +
        // Both units, because the reader wants "nearly two hours" and the log wants the
        // number that was actually measured. Seconds are derived here rather than stored.
        `at +${(elapsedMs / 1000).toFixed(1)}s (${elapsedMs}ms)`,
    );
  }

  // Printed on every failure rather than only on a quota one, for the reason the refusal line in
  // `benchmark.ts` is: a line that appears only when the account is empty leaves a reader unable to
  // tell "the account was fine" from "this record predates the counter".
  if (input.latch === null) {
    lines.push('embedding: no client was built before the failure');
  } else if (input.latch !== undefined) {
    // Three states, three lines, because they call for three different repairs and the middle one is
    // the state the previous design could not express. A run that ends `COOLING` was throttled and
    // the schedule is still searching; a run that ends `LATCHED` was refused for long enough that
    // no local parameter can help. Printing one line for both would make a tuning problem
    // indistinguishable from an outage.
    const latch = input.latch;
    if (latch.state === 'latched') {
      lines.push(
        `embedding: LATCHED at call ${latch.closure.atCall} after ${latch.closure.sustainedMs} ms ` +
          `of refusals (status ${latch.closure.status}, ${latch.closure.refusals} refusal(s) in ` +
          `this outage) — ${latch.refusedByProvider} provider refusal(s) in ` +
          `${latch.calls} call(s), ${latch.refusedAfterVerdict} refused without a request`,
      );
    } else if (latch.state === 'cooling') {
      lines.push(
        `embedding: COOLING after ${latch.refusedByProvider} provider refusal(s) in ` +
          `${latch.calls} call(s) — cooldown ${latch.cooldownMs} ms, probe pending`,
      );
    } else {
      lines.push(`embedding: no quota refusal in ${latch.calls} call(s)`);
    }
  }

  if (input.pacing !== undefined && input.pacing !== null) {
    lines.push(`pacing: ${describePacing(input.pacing)}`);
  }

  if (input.llmLatch !== undefined) {
    const { closure } = input.llmLatch;
    lines.push(
      closure === null
        ? `llm: no quota refusal in ${input.llmLatch.calls} call(s)`
        : `llm: LATCHED at call ${closure.atCall} (status ${closure.status}) after ` +
            // Both facts, because they answer the two questions a reader has: `0 ms` is a `402`, decided on
            // sight, and a number near the verdict delay is a `429` that had to be sustained before it counted.
            `${closure.sustainedMs} ms of refusals (${closure.refusals} request(s) in this outage) — ` +
            `${input.llmLatch.refusedByProvider} provider refusal(s), ` +
            `${input.llmLatch.refusedAfterLatch} refused without a request`,
    );
  }

  const exhaustion = findExhaustion(input.error);
  if (exhaustion !== undefined) {
    lines.push(
      `retry: exhausted after attempts=${exhaustion.attempts}` +
        (exhaustion.retried === undefined ? '' : ` retried=${exhaustion.retried}`) +
        (exhaustion.rateLimited === undefined ? '' : ` rateLimited=${exhaustion.rateLimited}`) +
        (exhaustion.elapsedMs === undefined ? '' : ` elapsed=${exhaustion.elapsedMs}ms`) +
        (exhaustion.url === undefined ? '' : ` url=${exhaustion.url}`),
    );
    // ## The second line, which is what makes the first one decidable
    //
    // `attempts=4 elapsed=134163ms` admits three readings -- one 134 s attempt with three fast
    // failures, four attempts of 34 s against no deadline, or four attempts truncated by a
    // budget -- and they are repaired in three different places. The deadline and the vector
    // of attempt durations separate them: `attemptsMs[i] === timeoutMs` is the deadline firing,
    // a shorter value is a wire fault, and `elapsed - sum(attemptsMs)` is the two waits, which
    // belong to the ladder and the pacer rather than to any attempt.
    if (exhaustion.attemptsMs !== undefined && exhaustion.attemptsMs.length > 0) {
      const spent = exhaustion.attemptsMs.reduce((total, ms) => total + ms, 0);
      const waited = exhaustion.elapsedMs === undefined ? undefined : exhaustion.elapsedMs - spent;
      lines.push(
        `retry: attemptsMs=[${exhaustion.attemptsMs.join(',')}]` +
          (exhaustion.timeoutMs === undefined ? '' : ` deadline=${exhaustion.timeoutMs}ms`) +
          (exhaustion.retryBudgetMs === undefined
            ? ''
            : ` budget=${exhaustion.retryBudgetMs === null ? 'none' : `${exhaustion.retryBudgetMs}ms`}`) +
          (waited === undefined ? '' : ` waited=${waited}ms`),
      );
    }
  }

  lines.push('');
  lines.push(messageOf(input.error));
  return `${lines.join('\n')}\n`;
}

/**
 * The admission schedule, in one phrase, for both the start-up line and the failure record.
 *
 * One formatter rather than two, because the two readings are read side by side by the same person:
 * the log says what the run was configured at, and the record says what it had become. A second copy
 * of this sentence would drift, and the drift would be invisible -- each line would be right on its
 * own and the pair would contradict.
 *
 * `none` rather than an empty string: a run that installed no schedule is the configuration that
 * produced the 431 refusals, and it has to be a word in the record rather than an absence.
 */
export function describePacing(reading: AdaptivePacerReading | null): string {
  if (reading === null) return 'none';
  return (
    `floor ${reading.floorMs} ms, ceiling ${reading.ceilingMs} ms, interval ${reading.intervalMs} ms` +
    ` — ${reading.refusals} refusal(s), ${reading.raised} widened, ${reading.lowered} narrowed`
  );
}
