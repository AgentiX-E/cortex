/**
 * The chat gate: a refusal is evidence only once it has been sustained, and then every later call is refused
 * without a request.
 *
 * ## What has to be true, and what each assertion is worth
 *
 * | claim | how it is asserted | what a broken version looks like |
 * | --- | --- | --- |
 * | a `402` is a verdict on sight | `closure` carries `sustainedMs: 0` and one request | the run that kept paying one refused call per question after DeepSeek said `Insufficient Balance` |
 * | a `429` is not | a storm that clears leaves `closure === null` and returns the answer | the first version of this file: one concurrency refusal ended a two-hour pass |
 * | sustained evidence still closes | cumulative refusals past the verdict delay close with `status 429` | a gate that waits forever, which is how a dead account pays for every question |
 * | a served call resets the storm | a refusal long after a success does not inherit the earlier storm's clock | a verdict reached on evidence from a different outage |
 * | later calls cost nothing | the inner client's call count does not move | the defect `R2` paid 666 s for: 33 refusals |
 * | the refusal keeps the type | the thrown value is `LlmQuotaExhaustedError`, locally synthesised ones included | a plain `Error`, which every classifier above would have to match by wording |
 * | a non-quota failure does not close | inner throws `TypeError`, gate stays open, the error passes through | a gate that closes on any failure, abandoning a run over a malformed prompt |
 * | both methods are guarded | `completeStructured` after closure refuses locally too | a gate that guards only `complete`, leaving the aggregated routes paying |
 * | the cooldown doubles to a ceiling and stops | the injected sleeper records `[2,4,8,8]` | an unbounded doubling that stalls the run, or none, which spins |
 *
 * ## Why the module is imported afresh for each case
 *
 * The counters are process-wide by design (`llm-latch.ts` argues why a reader and a judge must share one
 * closure), so there is no reset function -- one would be an export with no production caller, which
 * `tools/export-census.mjs` reports as an orphan. `vi.resetModules()` gives each case its own process, which is
 * exactly the isolation a benchmark process has.
 *
 * ## Why the clock is injected rather than awaited
 *
 * The verdict delay is two minutes and the doubling runs to thirty seconds, so a real clock would make this
 * file take ten minutes to prove something arithmetic already decides. `now` and `sleep` are the two seams the
 * module exposes for that, and the fake advances one and resolves the other -- so a case asserts the schedule
 * the gate computed, not that `setTimeout` works.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LLM } from '@agentix-e/cortex-core';

import type * as LatchModule from '../llm-latch.js';
import type * as AiModule from '@agentix-e/cortex-ai';

let latch: typeof LatchModule;
let ai: typeof AiModule;

beforeEach(async () => {
  vi.resetModules();
  latch = await import('../llm-latch.js');
  ai = await import('@agentix-e/cortex-ai');
});

/** A virtual clock: `sleep` advances it and records what was asked for. */
function clock(): {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  slept: number[];
  advance: (ms: number) => void;
} {
  let at = 1_000;
  const slept: number[] = [];
  return {
    now: () => at,
    sleep: async (ms: number) => {
      slept.push(ms);
      at += ms;
    },
    slept,
    // Moves the clock without recording a sleep, so a case can place two storms far apart without the gate
    // having waited in between.
    advance: (ms: number) => {
      at += ms;
    },
  };
}

/** A client that fails with the given error on every call, counting the calls that reached it. */
function stub(error: unknown): { llm: LLM; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    llm: {
      complete: async () => {
        calls += 1;
        throw error;
      },
      completeStructured: async () => {
        calls += 1;
        throw error;
      },
    } as unknown as LLM,
  };
}

const DETAIL = '余额不足或无可用资源包,请充值。';

function refusal(status = 429, detail = DETAIL): Error {
  return new ai.LlmQuotaExhaustedError(`LLM request failed: ${status} — ${detail}`, status, detail);
}

describe('latchLlmQuota', () => {
  it('closes on a 402 without waiting, and records that no evidence was needed', async () => {
    const inner = stub(refusal(402, '{"error":{"message":"Insufficient Balance"}}'));
    const time = clock();
    const llm = latch.latchLlmQuota(inner.llm, { now: time.now, sleep: time.sleep });
    const error = await llm.complete('q').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ai.LlmQuotaExhaustedError);
    expect(time.slept).toEqual([]);
    expect(latch.llmQuotaLatchReading()).toEqual({
      calls: 1,
      refusedByProvider: 1,
      refusedAfterLatch: 0,
      closure: {
        atCall: 1,
        status: 402,
        detail: '{"error":{"message":"Insufficient Balance"}}',
        sustainedMs: 0,
        refusals: 1,
      },
    });
  });

  it('waits out a 429 storm that clears, and returns the answer', async () => {
    // The whole point of the change. One concurrency refusal is not an empty account: the provider answers
    // `1113` for both, and the only way to tell them apart is to ask again a few seconds later.
    const time = clock();
    let calls = 0;
    const llm = latch.latchLlmQuota(
      {
        complete: async () => {
          calls += 1;
          if (calls === 1) throw refusal();
          return 'the answer';
        },
        completeStructured: async () => 'unused',
      } as unknown as LLM,
      { now: time.now, sleep: time.sleep },
    );
    expect(await llm.complete('q')).toBe('the answer');
    // One request was refused, one was served, and the run owns both facts.
    expect(time.slept).toEqual([5_000]);
    expect(latch.llmQuotaLatchReading()).toEqual({
      calls: 2,
      refusedByProvider: 1,
      refusedAfterLatch: 0,
      closure: null,
    });
  });

  it('closes when the 429s are sustained, with the interval and the request count', async () => {
    const inner = stub(refusal());
    const time = clock();
    const llm = latch.latchLlmQuota(inner.llm, { now: time.now, sleep: time.sleep });
    const error = await llm.complete('q').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ai.LlmQuotaExhaustedError);
    const { closure } = latch.llmQuotaLatchReading();
    expect(closure).toMatchObject({ status: 429, detail: DETAIL });
    // The verdict is reached at the first refusal whose clock is at least the delay past the storm's start,
    // and it says how many requests that took -- the number the old latch could not report.
    expect(closure?.sustainedMs).toBeGreaterThanOrEqual(120_000);
    expect(closure?.refusals).toBe(time.slept.length + 1);
    // Every attempt reached the provider, so the denominator and the refusal count agree.
    expect(inner.calls()).toBe(closure?.refusals);
    expect(latch.llmQuotaLatchReading().calls).toBe(closure?.refusals);
  });

  it('refuses every later call without reaching the provider', async () => {
    const inner = stub(refusal(402, 'Insufficient Balance'));
    const time = clock();
    const llm = latch.latchLlmQuota(inner.llm, { now: time.now, sleep: time.sleep });
    await llm.complete('q1').catch(() => undefined);
    for (const question of ['q2', 'q3', 'q4']) {
      const error = await llm.complete(question).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ai.LlmQuotaExhaustedError);
      // The message names the call that closed it and how many were refused since -- the two numbers an
      // operator needs to tell "one question hit a wall" from "the run kept paying into it".
      expect((error as Error).message).toContain('no quota left');
    }
    // **The number the mechanism exists for.** One request, not four.
    expect(inner.calls()).toBe(1);
    expect(latch.llmQuotaLatchReading()).toMatchObject({
      calls: 1,
      refusedByProvider: 1,
      refusedAfterLatch: 3,
    });
    // The closure does not move: the ordinal is the call that closed it, not the last one refused.
    expect(latch.llmQuotaLatchReading().closure?.atCall).toBe(1);
  });

  it('measures each storm from its own start, after a call that was served', async () => {
    // A refusal ten minutes after a success is the first refusal of a NEW outage. Measured from the earlier
    // storm's start it would close the gate on evidence that belongs to a different one -- and a run whose
    // provider was throttled once at noon would die at the next blip. The delay is set to a minute, so a
    // gate that inherited the first storm's clock (ten virtual minutes earlier) would close on this refusal.
    const time = clock();
    let calls = 0;
    const llm = latch.latchLlmQuota(
      {
        complete: async () => {
          calls += 1;
          if (calls === 1 || calls === 3) throw refusal();
          return 'served';
        },
        completeStructured: async () => 'unused',
      } as unknown as LLM,
      { now: time.now, sleep: time.sleep, verdictAfterMs: 60_000 },
    );
    expect(await llm.complete('q1')).toBe('served');
    time.advance(600_000);
    expect(await llm.complete('q2')).toBe('served');
    const { closure } = latch.llmQuotaLatchReading();
    expect(closure).toBeNull();
    // One cooldown per storm, and both storms are visible in the count rather than in the closure.
    expect(time.slept).toEqual([5_000, 5_000]);
    expect(latch.llmQuotaLatchReading()).toMatchObject({
      calls: 4,
      refusedByProvider: 2,
      closure: null,
    });
  });

  it('guards the structured call too', async () => {
    // The aggregated routes ask through `completeStructured`. A gate that wrapped only `complete` would look
    // healthy on every single-block route and pay in full on the one family of prompts that asks for a plan.
    const inner = stub(refusal(402, 'Insufficient Balance'));
    const time = clock();
    const llm = latch.latchLlmQuota(inner.llm, { now: time.now, sleep: time.sleep });
    const schema = { type: 'object' as const, properties: {}, required: [] };
    await llm.completeStructured('q1', schema).catch(() => undefined);
    await llm.completeStructured('q2', schema).catch(() => undefined);
    expect(inner.calls()).toBe(1);
    expect(latch.llmQuotaLatchReading().refusedAfterLatch).toBe(1);
  });

  it('rethrows a failure that is not a quota refusal, and stays open', async () => {
    const inner = stub(new TypeError('malformed prompt'));
    const time = clock();
    const llm = latch.latchLlmQuota(inner.llm, { now: time.now, sleep: time.sleep });
    const error = await llm.complete('q').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TypeError);
    expect(latch.llmQuotaLatchReading()).toEqual({
      calls: 1,
      refusedByProvider: 0,
      refusedAfterLatch: 0,
      closure: null,
    });
  });

  it('recognises the refusal by name when the class is resolved twice', async () => {
    // A workspace can resolve one package twice (a nested dependency, a rebuilt `dist`), and `instanceof`
    // across two copies is false. The fallback is the `name` the producer sets, which is why the class sets it.
    const alien = Object.assign(new Error('LLM request failed: 402'), {
      name: 'LlmQuotaExhaustedError',
      status: 402,
      detail: 'insufficient_quota',
    });
    const inner = stub(alien);
    const time = clock();
    const llm = latch.latchLlmQuota(inner.llm, { now: time.now, sleep: time.sleep });
    await llm.complete('q').catch(() => undefined);
    expect(latch.llmQuotaLatchReading().closure).toMatchObject({
      status: 402,
      detail: 'insufficient_quota',
    });
  });

  it('counts calls that succeed, so the reading has a denominator', async () => {
    // A run with 4,000 calls and one refusal is a different story from a run with two, and only the counter
    // says which one happened.
    const time = clock();
    let calls = 0;
    const llm = latch.latchLlmQuota(
      {
        complete: async () => {
          calls += 1;
          return calls === 2 ? await Promise.reject(refusal(402, 'Insufficient Balance')) : 'ok';
        },
        completeStructured: async () => 'unused',
      } as unknown as LLM,
      { now: time.now, sleep: time.sleep },
    );
    expect(await llm.complete('q1')).toBe('ok');
    await llm.complete('q2').catch(() => undefined);
    expect(latch.llmQuotaLatchReading()).toMatchObject({
      calls: 2,
      refusedByProvider: 1,
      closure: { atCall: 2 },
    });
  });

  it('doubles the wait to the ceiling and no further', async () => {
    // The arithmetic, not the wall clock: 2, 4, 8 and then the ceiling on every later attempt. An unbounded
    // doubling would stall a run for minutes per call; a constant one would hammer a provider that is asking
    // for less traffic, which is the defect the embedding valve records from the other side.
    const inner = stub(refusal());
    const time = clock();
    const llm = latch.latchLlmQuota(inner.llm, {
      now: time.now,
      sleep: time.sleep,
      probeCooldownMs: 2,
      maxCooldownMs: 8,
      verdictAfterMs: 20,
    });
    await llm.complete('q').catch(() => undefined);
    expect(time.slept).toEqual([2, 4, 8, 8]);
    expect(latch.llmQuotaLatchReading().closure?.sustainedMs).toBe(22);
  });

  it('runs on the real clock when no schedule is injected', async () => {
    // The defaults are the policy, and a policy nothing exercises is a policy that can be deleted without a
    // test failing. Millisecond cooldowns make the real timer affordable, so both default seams -- `Date.now`
    // and `setTimeout` -- are reached rather than asserted about from the outside.
    const inner = stub(refusal());
    const llm = latch.latchLlmQuota(inner.llm, {
      probeCooldownMs: 1,
      maxCooldownMs: 4,
      verdictAfterMs: 4,
    });
    const error = await llm.complete('q').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ai.LlmQuotaExhaustedError);
    expect(latch.llmQuotaLatchReading().closure?.sustainedMs).toBeGreaterThanOrEqual(4);
  });

  it('refuses a schedule under which the protection would silently stop existing', () => {
    const time = clock();
    const options = { now: time.now, sleep: time.sleep };
    expect(() =>
      latch.latchLlmQuota(stub(refusal()).llm, { ...options, probeCooldownMs: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      latch.latchLlmQuota(stub(refusal()).llm, {
        ...options,
        probeCooldownMs: 5,
        maxCooldownMs: 4,
      }),
    ).toThrow(RangeError);
    expect(() =>
      latch.latchLlmQuota(stub(refusal()).llm, { ...options, verdictAfterMs: -1 }),
    ).toThrow(RangeError);
  });
});
