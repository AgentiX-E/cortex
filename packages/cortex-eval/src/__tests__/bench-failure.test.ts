/**
 * What a failed pass leaves behind must be enough to say what failed and how long it had
 * been failing.
 *
 * ## The incident these tests are written against
 *
 * Run `38659495034` -- the §13.27 dispatch -- died after **1h49m** and left this:
 *
 *     progress: died on reference-pipeline run=0 q=1/500 id=e47becba
 *
 *     TimeoutError: The operation was aborted due to timeout
 *
 * Two facts are missing from that, and both matter:
 *
 *   1. **How long the pass had been running.** `q=1/500` is consistent with a pass that
 *      died immediately and with one that spent nearly two hours inside a single question,
 *      and those want opposite repairs -- a hang is retried or circuited, a slow pass is
 *      given a longer budget or a smaller sample. The reader had to infer the duration from
 *      the run's `created_at`/`completed_at`, which is a fact about the workflow rather
 *      than about the failure.
 *   2. **Whether the retry layer was exhausted and by what.** The message is the last of a
 *      ladder of attempts; a reader cannot tell whether the provider answered once with a
 *      timeout or was hammered six times, which is the difference between an endpoint that
 *      was down and one that was throttling.
 *
 * The prior incident in this suite's own header -- `37281155088`, 52 minutes and a stack
 * trace and nothing else -- is the same defect one field earlier. This is the third time
 * the same class has cost a run, which is why the summary is a function with tests rather
 * than four more lines in the entry point: an entry point that builds a log line by hand
 * is a log line no test can reach.
 *
 * ## Why this module takes the error as `unknown`
 *
 * It reads one optional property off it and must not assume a shape. A `catch` binding is
 * `unknown` under this repository's settings, a system under test may throw anything, and
 * a summary function that narrowed the type would either throw on the thing it exists to
 * describe or acquire a cast that hides the same assumption.
 */
import { describe, expect, it } from 'vitest';

import { describeFailure, describePacing } from '../bench-failure.js';
import type { BenchmarkProgress } from '../benchmark.js';

const AT_QUESTION_ONE: BenchmarkProgress = {
  system: 'reference-pipeline',
  index: 0,
  total: 500,
  run: 0,
  questionId: 'e47becba',
  elapsedMs: 6_540_000,
};

describe('describeFailure', () => {
  it('says so when no question was started, rather than naming one', () => {
    const text = describeFailure({ progress: undefined, error: new Error('boom') });

    expect(text).toContain('no question was started before the failure');
    expect(text).toContain('boom');
  });

  it('says the entry point does not track progress, rather than claiming nothing was started', () => {
    // `bench/run.ts` drives ten ablations in sequence and tracks no progress event, so the honest line is
    // that the question in flight is unknown. Printing "no question was started" there would be a claim the
    // entry point is not in a position to make -- the same defect as a fabricated counter, one field over.
    const text = describeFailure({ progress: null, error: new Error('boom') });

    expect(text).toContain('this entry point does not track it');
    expect(text).not.toContain('no question was started');
  });

  it('names the system, the run, the question and the total', () => {
    const text = describeFailure({ progress: AT_QUESTION_ONE, error: new Error('boom') });

    expect(text).toContain('reference-pipeline');
    expect(text).toContain('run=0');
    expect(text).toContain('q=1/500');
    expect(text).toContain('e47becba');
  });

  it('reports how long the pass had been running, in seconds as well as milliseconds', () => {
    // The first of the two missing facts. Seconds because the number that matters is
    // "nearly two hours" and a reader comparing it against a run's own duration should not
    // have to do the division.
    const text = describeFailure({ progress: AT_QUESTION_ONE, error: new Error('boom') });

    expect(text).toContain('6540000');
    expect(text).toContain('6540');
  });

  it('summarises an exhausted retry when the error carries one', () => {
    // The second missing fact. The shape is `RetryExhaustion` from `cortex-ai`, attached
    // under `retryExhausted`; this module reads it structurally because `cortex-eval` sits
    // below that package in the dependency order and must not import it.
    const error = new Error('fetch failed') as Error & { retryExhausted?: unknown };
    error.retryExhausted = {
      url: 'https://api.z.ai/api/paas/v4/embeddings',
      attempts: 6,
      retried: 5,
      // A count, which is what `RetryExhaustion` carries. This fixture said `true` until
      // §13.236, and it passed because the reader dropped the field on a `typeof === 'boolean'`
      // guard -- so the one line that survives in `benchmark-error.log` never named the count,
      // and a fixture written to the reader's type agreement could not notice.
      rateLimited: 3,
      elapsedMs: 391_000,
    };

    const text = describeFailure({ progress: AT_QUESTION_ONE, error });

    expect(text).toContain('attempts=6');
    expect(text).toContain('retried=5');
    expect(text).toContain('rateLimited=3');
    expect(text).toContain('391000');
    expect(text).toContain('api.z.ai');
  });

  it('decomposes an exhausted call into its attempts and its waits', () => {
    // `41585013786`: `attempts=4 retried=3 elapsed=134163ms`. That sentence admits three repairs
    // -- one deadline reached, four wire faults, or four attempts truncated by a budget -- and the
    // log had nothing to choose between them. The vector plus the pair settles it, and the wait
    // is derived rather than stored: whatever `elapsedMs` holds that no attempt spent was spent
    // waiting, which belongs to the ladder and the pacer rather than to any attempt.
    const error = new Error('aborted') as Error & { retryExhausted?: unknown };
    error.retryExhausted = {
      url: 'https://api.deepseek.com/v1/chat/completions',
      attempts: 4,
      retried: 3,
      rateLimited: 0,
      elapsedMs: 134_163,
      attemptsMs: [26_000, 26_500, 26_000, 25_500],
      timeoutMs: 60_000,
      retryBudgetMs: 120_000,
    };

    const text = describeFailure({ progress: AT_QUESTION_ONE, error });

    expect(text).toContain('attemptsMs=[26000,26500,26000,25500]');
    // None of the four reached the deadline, so the abort did not come from this client's timer:
    // that is the reading the vector exists to make available, and it is a different repair from
    // "the deadline was too short".
    expect(text).toContain('deadline=60000ms');
    expect(text).toContain('budget=120000ms');
    // 134,163 spent, 104,000 of it inside attempts, so 30,163 was waiting.
    expect(text).toContain('waited=30163ms');
  });

  it('says a ceiling was absent rather than printing a number for it', () => {
    const error = new Error('aborted') as Error & { retryExhausted?: unknown };
    error.retryExhausted = {
      url: 'http://x',
      attempts: 1,
      retried: 0,
      rateLimited: 0,
      elapsedMs: 10,
      attemptsMs: [9],
      timeoutMs: 250,
      retryBudgetMs: null,
    };
    expect(describeFailure({ progress: AT_QUESTION_ONE, error })).toContain('budget=none');
  });

  it('omits the retry line for an error that carries none', () => {
    // A summary that printed `attempts=undefined` would read as a retry layer that ran and
    // reported nothing, which is a different fact from a failure that never reached it.
    const text = describeFailure({ progress: AT_QUESTION_ONE, error: new Error('boom') });

    expect(text).not.toContain('attempts=');
  });

  it('finds the exhaustion under a cause as well as at the top', () => {
    // `retryFetch` attaches it to the error it throws, and callers wrap. Reading only the
    // top level would report the missing fact for every wrapped failure, which is the
    // state this function exists to end.
    const inner = new Error('fetch failed') as Error & { retryExhausted?: unknown };
    inner.retryExhausted = { url: 'https://example.test/v1', attempts: 3, retried: 2 };
    const outer = new Error('embedding failed', { cause: inner });

    const text = describeFailure({ progress: AT_QUESTION_ONE, error: outer });

    expect(text).toContain('attempts=3');
    expect(text).toContain('example.test');
  });

  it('describes an error that is not an Error at all', () => {
    // A rejection can carry anything, and a summary that threw while describing a failure
    // would replace the failure with itself.
    const text = describeFailure({ progress: undefined, error: 'just a string' });

    expect(text).toContain('just a string');
  });

  it('describes an object the retry layer did not annotate without inventing fields', () => {
    const error = new Error('boom') as Error & { retryExhausted?: unknown };
    error.retryExhausted = { url: undefined };

    const text = describeFailure({ progress: AT_QUESTION_ONE, error });

    expect(text).not.toContain('attempts=');
    expect(text).toContain('boom');
  });

  it('prints only the fields the annotation carried, and no placeholders', () => {
    // A line reading `url=undefined` would describe a retry that reached a nameless
    // endpoint, which is a different fact from one that never got that far. Each optional
    // field is therefore omitted rather than defaulted, and this is the case that exercises
    // every omission at once -- the minimum annotation a retry layer can attach.
    const error = new Error('boom') as Error & { retryExhausted?: unknown };
    error.retryExhausted = { attempts: 2 };

    const text = describeFailure({ progress: undefined, error });

    expect(text).toContain('retry: exhausted after attempts=2');
    expect(text).not.toContain('retried=');
    expect(text).not.toContain('rateLimited=');
    expect(text).not.toContain('elapsed=');
    expect(text).not.toContain('url=');
  });

  it('prints the attempt vector with no deadline and no budget, because the ladder had neither', () => {
    // `retryBudgetMs: null` is the documented way to say "no ceiling", and it is a different fact
    // from a budget that was never reported: the first must render `budget=none`, the second must
    // render nothing at all. `timeoutMs` absent means no per-attempt deadline was enforced, and
    // `elapsedMs` absent means the waits cannot be computed -- three omissions, one line.
    const error = new Error('boom') as Error & { retryExhausted?: unknown };
    error.retryExhausted = { attempts: 2, attemptsMs: [40, 60] };

    const text = describeFailure({ progress: undefined, error });

    expect(text).toContain('retry: attemptsMs=[40,60]');
    expect(text).not.toContain('deadline=');
    expect(text).not.toContain('budget=');
    expect(text).not.toContain('waited=');
  });

  it('renders a budget of "none" as a stated fact, not as an absence', () => {
    // `null` and "not reported" are different facts about the ladder, and they were conflated once
    // already: defaulting a missing budget to `0` would report a ladder that could not retry at all.
    const error = new Error('boom') as Error & { retryExhausted?: unknown };
    error.retryExhausted = { attempts: 1, attemptsMs: [10], retryBudgetMs: null };

    expect(describeFailure({ progress: undefined, error })).toContain(
      'attemptsMs=[10] budget=none',
    );
  });

  it('splits elapsed time into attempt time and waiting, which is the quantity that names the cause', () => {
    const error = new Error('boom') as Error & { retryExhausted?: unknown };
    error.retryExhausted = {
      attempts: 2,
      attemptsMs: [250, 250],
      timeoutMs: 250,
      retryBudgetMs: 5_000,
      elapsedMs: 900,
    };

    const text = describeFailure({ progress: undefined, error });

    // 900 elapsed against 500 spent leaves 400 that belong to the ladder and the pacer, not to any
    // attempt -- the distinction the second line exists for.
    expect(text).toContain('deadline=250ms budget=5000ms waited=400ms');
  });

  it('gives up on a self-referential cause chain instead of looping', () => {
    // A `cause` chain is caller-supplied data, so it can be a cycle -- a wrapped error whose
    // wrapper is itself the cause is easy to build by accident when two layers each attach
    // the other. The walk is bounded, and this is the test that holds the bound: an
    // unbounded walk here would hang the failure path, which is the one path that must
    // always finish.
    const first = new Error('outer') as Error & { cause?: unknown };
    const second = new Error('inner') as Error & { cause?: unknown };
    first.cause = second;
    second.cause = first;

    const text = describeFailure({ progress: undefined, error: first });

    expect(text).toContain('outer');
    expect(text).not.toContain('attempts=');
  });

  it('walks past an annotated object whose attempts is not a number', () => {
    // `attempts` is the field that makes the annotation a summary of a retry ladder rather
    // than a bag of keys, so an annotation without it is skipped and the walk continues --
    // a deeper cause may carry a complete one.
    const deep = new Error('deep') as Error & { retryExhausted?: unknown };
    deep.retryExhausted = { attempts: 4, url: 'https://deep.test/v1' };
    const shallow = new Error('shallow') as Error & {
      retryExhausted?: unknown;
      cause?: unknown;
    };
    shallow.retryExhausted = { attempts: 'four' };
    shallow.cause = deep;

    const text = describeFailure({ progress: undefined, error: shallow });

    expect(text).toContain('attempts=4');
    expect(text).toContain('deep.test');
  });
});

/**
 * The embedding quota valve, in the record a failed pass leaves behind.
 *
 * ## The two runs this is written against
 *
 * `44354315890` died on an exhausted embedding account and its artifact recorded
 * `refusedCalls 431 / retriedCalls 0`, with nothing in the durable record saying that the first of
 * those 431 had already established the fact. The repair for that closed the client on the first
 * refusal, and the account turned out to be solvent -- the refusals were a rate limit. So the record
 * has three states to distinguish now, and the middle one is the one the first repair could not
 * express: cooling is a run that was refused and is waiting to re-probe, which is a tuning problem,
 * while latched is a run whose provider said the same thing for two minutes, which is not.
 *
 * ## Why all four states are asserted
 *
 * Because they are four different facts and only two of them are about an account. `null` is a run
 * that died before it built an embedding (a dataset that would not parse); a serving reading is a run
 * that made thousands of requests and was never refused; cooling is a throttle; latched is the
 * incident. A block that printed only in the last case would leave a reader unable to tell the other
 * three apart from a record that predates the counter.
 */
describe('the pacing line says what the run was configured at', () => {
  it('prints the schedule and how it moved', () => {
    // The schedule and the valve answer different questions, and the pair is the diagnosis: a valve
    // cooling on a client paced at 100 ms is the provider's problem, and on an unpaced client it is
    // ours. Before this line existed every run was the second kind and the record could not say so.
    const text = describeFailure({
      progress: AT_QUESTION_ONE,
      error: new Error('boom'),
      latch: null,
      pacing: {
        floorMs: 100,
        ceilingMs: 5_000,
        intervalMs: 800,
        refusals: 3,
        served: 40,
        raised: 3,
        lowered: 1,
      },
    });
    expect(text).toContain(
      'pacing: floor 100 ms, ceiling 5000 ms, interval 800 ms — 3 refusal(s), 3 widened, 1 narrowed',
    );
  });

  it('names the absence of a schedule instead of omitting the line', () => {
    // `none` is the configuration that produced `44354315890`'s 431 refusals. A record that said
    // nothing here would be indistinguishable from a record written before the field existed.
    expect(describePacing(null)).toBe('none');
  });
});

describe('the embedding quota valve in the failure record', () => {
  const LATCHED = {
    calls: 3,
    refusedByProvider: 3,
    refusedAfterVerdict: 430,
    state: 'latched',
    closure: {
      atCall: 3,
      status: 429,
      detail: '{"error":{"code":"1113","message":"余额不足"}}',
      sustainedMs: 120_000,
      refusals: 3,
    },
  } as const;

  it('prints the verdict, the call that produced it and what it saved', () => {
    const text = describeFailure({
      progress: { ...AT_QUESTION_ONE, index: 56 },
      error: new Error('no quota left'),
      latch: LATCHED,
    });

    expect(text).toContain('LATCHED at call 3 after 120000 ms of refusals (status 429');
    // Per-outage and process-wide, side by side, because a run that survived one storm and died of a
    // second has two numbers and they are not the same.
    expect(text).toContain('3 refusal(s) in this outage');
    expect(text).toContain('3 provider refusal(s) in 3 call(s)');
    // The number the verdict bought: requests that never left the process.
    expect(text).toContain('430 refused without a request');
    // Beside the progress line, which is the other half of the bound: where the pass was.
    expect(text.indexOf('progress:')).toBeLessThan(text.indexOf('embedding: LATCHED'));
  });

  it('distinguishes a throttle being waited out from a verdict', () => {
    // The state the previous repair could not express, and the one a reader most needs: a run that
    // ends COOLING was refused and never got its probe answered, so nothing is known about the
    // account -- whereas a latched run has an answer. Printing one line for both would make a tuning
    // problem indistinguishable from an outage.
    const text = describeFailure({
      progress: AT_QUESTION_ONE,
      error: new Error('no quota left'),
      latch: {
        calls: 40,
        refusedByProvider: 2,
        refusedAfterVerdict: 0,
        state: 'cooling',
        closure: null,
        cooldownMs: 10_000,
      },
    });

    expect(text).toContain('COOLING after 2 provider refusal(s) in 40 call(s) — cooldown 10000 ms');
    expect(text).toContain('probe pending');
    expect(text).not.toContain('LATCHED');
  });

  it('says a healthy account made no quota refusal, and how many calls it made', () => {
    // Printed rather than omitted, so "the account was fine" and "this record predates the counter"
    // are different reads. The count is what makes the absence informative.
    const text = describeFailure({
      progress: AT_QUESTION_ONE,
      error: new Error('boom'),
      latch: {
        calls: 3129,
        refusedByProvider: 0,
        refusedAfterVerdict: 0,
        state: 'serving',
        closure: null,
        cooldownMs: 0,
      },
    });

    expect(text).toContain('embedding: no quota refusal in 3129 call(s)');
    expect(text).not.toContain('LATCHED');
  });

  it('distinguishes a run that never built a client from one that built a healthy one', () => {
    const text = describeFailure({
      progress: undefined,
      error: new Error('bad dataset'),
      latch: null,
    });

    expect(text).toContain('embedding: no client was built before the failure');
    expect(text).not.toContain('no quota refusal');
  });

  it('says nothing at all when the caller has no latch to report', () => {
    // The absent case, which is every existing test in this file. A block that appeared for callers
    // that never mentioned a provider would be a line about a mechanism they did not ask for.
    const text = describeFailure({ progress: AT_QUESTION_ONE, error: new Error('boom') });

    expect(text).not.toContain('embedding:');
  });
});

/**
 * The chat latch, in the same record and on its own line.
 *
 * ## Why a second line rather than a second field on the first
 *
 * The two accounts are separate. `R2` is the case: retrieval was paying normally while the judge's provider
 * refused, so a record that named one latch would have to choose which of two true statements to print. The
 * pair is the diagnosis -- embeddings open, chat closed means the answers existed and the verdicts could not.
 */
describe('the chat latch in the failure record', () => {
  it('prints the closure and what it saved, under its own label', () => {
    const text = describeFailure({
      progress: AT_QUESTION_ONE,
      error: new Error('no quota left'),
      llmLatch: {
        calls: 12,
        refusedByProvider: 1,
        refusedAfterLatch: 32,
        closure: {
          atCall: 12,
          status: 429,
          detail: '{"error":{"code":"1113"}}',
          sustainedMs: 125,
          refusals: 7,
        },
      },
    });

    expect(text).toContain('llm: LATCHED at call 12 (status 429)');
    // The evidence the verdict was reached on, beside the count it saved: a status and an ordinal do not say
    // whether the gate waited or closed on sight, and the two diagnoses are opposite.
    expect(text).toContain('after 125 ms of refusals (7 request(s) in this outage)');
    expect(text).toContain('32 refused without a request');
    // The embedding line is absent, and that absence is a fact: this record says the chat account stopped it.
    expect(text).not.toContain('embedding:');
  });

  it('says a healthy chat account made no quota refusal', () => {
    const text = describeFailure({
      progress: AT_QUESTION_ONE,
      error: new Error('boom'),
      llmLatch: { calls: 495, refusedByProvider: 0, refusedAfterLatch: 0, closure: null },
    });

    expect(text).toContain('llm: no quota refusal in 495 call(s)');
    expect(text).not.toContain('LATCHED');
  });
});
