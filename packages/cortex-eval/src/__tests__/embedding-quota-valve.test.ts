/**
 * The valve: a throttled account is waited out, and only a sustained refusal is a verdict.
 *
 * ## What these tests are written against, and what changed
 *
 * The mechanism they replace was a latch that closed on the **first** `429` and refused every call
 * after it, on the argument that `{"code":"1113"}` means the account cannot pay. Run `44354315890`
 * produced 431 such refusals out of 3,129 calls, and the account was solvent the whole time: `1113`
 * is also what Zhipu answers when a resource pack has no slot free, and the client that filled it was
 * unpaced. So two claims are tested here that the old file could not state:
 *
 * 1. a refusal is **waited out**, and the probe that ends the wait is the caller's own answer -- the
 *    work is not thrown away, and the probe is not an extra request;
 * 2. a verdict requires refusals to be **sustained**, measured on the clock rather than counted.
 *
 * ## Why the clock is virtual
 *
 * The property under test is arithmetic over time -- a cooldown doubles, a verdict waits for two
 * minutes of refusals -- and measuring it with `setTimeout` would make the test's wall-clock duration
 * a second variable in every assertion, and would put four minutes of real waiting into `pnpm check`.
 * `sleep` advances the same counter `now` reads, so a two-minute verdict costs three iterations.
 *
 * ## Why the fake counts its own calls
 *
 * Because "did not reach the provider" is invisible from the outside: a valve that threw a
 * convincing error after forwarding the request would satisfy every assertion written against the
 * error alone. `calls` and `maxInFlight` on the inner model are the only observers that can tell a
 * valve from a lie, and the second is what separates "one request per cooldown" from "one request per
 * waiting caller".
 */

import { describe, expect, it, vi } from 'vitest';
import { EmbeddingQuotaExhaustedError } from '@agentix-e/cortex-ai';
import type { EmbeddingIdentity, EmbeddingModel } from '@agentix-e/cortex-core';
import { embeddingQuotaReading, guardEmbeddingQuota } from '../embedding-quota-valve.js';

const IDENTITY: EmbeddingIdentity = {
  provider: 'zhipu',
  model: 'embedding-3',
  endpoint: 'https://open.bigmodel.cn/api/paas/v4',
  dimensions: 3,
};

/** A clock whose `sleep` advances the same counter `now` reads. */
function virtualClock(start = 1_000_000): {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  advance: (ms: number) => void;
} {
  let t = start;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      return Promise.resolve();
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

type Fake = EmbeddingModel & {
  calls: number;
  maxInFlight: number;
};

/**
 * A client that answers `[1,2,3]`, and refuses while `refusals` remains.
 *
 * `inFlight` is tracked inside the call, so a valve that released its queue too early -- the defect
 * single-flight exists to prevent -- shows up as `maxInFlight > 1` rather than as a passing test with
 * a wrong request count.
 */
function fakeModel(
  options: {
    refusals?: number;
    detail?: (ordinal: number) => string;
    identity?: boolean;
    fail?: (ordinal: number) => unknown;
  } = {},
): Fake {
  let remaining = options.refusals ?? 0;
  let inFlight = 0;
  const model: Fake = {
    calls: 0,
    maxInFlight: 0,
    async embed(texts: string[]): Promise<Float64Array[]> {
      model.calls += 1;
      const ordinal = model.calls;
      inFlight += 1;
      model.maxInFlight = Math.max(model.maxInFlight, inFlight);
      // An await inside the call, so concurrency is observable: synchronous bodies would never
      // overlap whatever the wrapper did.
      await Promise.resolve();
      try {
        const forced = options.fail?.(ordinal);
        if (forced !== undefined) throw forced;
        if (remaining > 0) {
          remaining -= 1;
          const detail = options.detail?.(ordinal) ?? '{"error":{"code":"1113"}}';
          throw new EmbeddingQuotaExhaustedError(
            `Embedding provider has no quota left: 429 Too Many Requests — ${detail}`,
            429,
            detail,
          );
        }
        return texts.map(() => new Float64Array([1, 2, 3]));
      } finally {
        inFlight -= 1;
      }
    },
    dimension: () => 3,
    ...(options.identity === false ? {} : { identity: () => IDENTITY }),
  };
  return model;
}

/** A storm that resolves: one-minute cooldowns, a two-minute verdict. */
const COOL = { probeCooldownMs: 60_000, maxCooldownMs: 60_000, verdictAfterMs: 120_000 };

describe('a refusal is waited out and the probe is the answer', () => {
  it('returns the probe’s vectors to the caller that was refused, rather than failing it', async () => {
    // The claim the latch could not make. One refusal, one cooldown, one request -- and the caller
    // holds the vectors it asked for, so the batch it was embedding is not lost from the run.
    const clock = virtualClock();
    const inner = fakeModel({ refusals: 1 });
    const embedding = guardEmbeddingQuota(inner, { ...COOL, now: clock.now, sleep: clock.sleep });

    await expect(embedding.embed(['a'])).resolves.toEqual([new Float64Array([1, 2, 3])]);
    expect(inner.calls).toBe(2);
    expect(embeddingQuotaReading()).toMatchObject({
      calls: 2,
      refusedByProvider: 1,
      refusedAfterVerdict: 0,
      state: 'serving',
      closure: null,
    });
  });

  it('does not latch when the outage is shorter than the verdict', async () => {
    // Four refusals in four minutes is a series of incidents, not an insolvency. This is the
    // assertion the old mechanism failed: it would have closed on the first of them.
    const clock = virtualClock();
    const inner = fakeModel({ refusals: 4 });
    const embedding = guardEmbeddingQuota(inner, {
      ...COOL,
      now: clock.now,
      sleep: clock.sleep,
      verdictAfterMs: 600_000,
    });

    await expect(embedding.embed(['a'])).resolves.toHaveLength(1);
    expect(embeddingQuotaReading()).toMatchObject({
      refusedByProvider: 4,
      state: 'serving',
      closure: null,
    });
  });

  it('reports the cooldown in force while it is waiting, not only once it is over', async () => {
    // The state a failure record has to be able to name. A run whose last observable moment was a
    // wait was throttled and never got an answer; a run that latched got one. If the reading only
    // moved once the wait ended, every record of a throttle would read as healthy.
    const clock = virtualClock();
    let release: (() => void) | null = null;
    const sleep = (ms: number): Promise<void> =>
      new Promise<void>((resolve) => {
        release = () => {
          clock.advance(ms);
          resolve();
        };
      });
    const inner = fakeModel({ refusals: 1 });
    const embedding = guardEmbeddingQuota(inner, { ...COOL, now: clock.now, sleep });

    const pending = embedding.embed(['a']);
    // Two turns: one for the refused attempt, one for the loop to reach the sleep.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(embeddingQuotaReading()).toMatchObject({ state: 'cooling', cooldownMs: 60_000 });
    expect(inner.calls).toBe(1);

    release!();
    await expect(pending).resolves.toHaveLength(1);
    expect(embeddingQuotaReading()).toMatchObject({ state: 'serving' });
  });
});

describe('a sustained refusal is a verdict, and it is reached cheaply', () => {
  it('spends three requests and two minutes of clock where the run spent 431 requests', async () => {
    // The headline arithmetic. `44354315890` asked a refusing provider 431 times because nothing
    // between the caller and the wire could say "stop asking". The old repair said it after one
    // answer, which was cheaper and wrong. Three requests over two minutes is the shape that is both.
    const clock = virtualClock();
    const inner = fakeModel({ refusals: Number.POSITIVE_INFINITY });
    const embedding = guardEmbeddingQuota(inner, { ...COOL, now: clock.now, sleep: clock.sleep });

    await expect(embedding.embed(['a'])).rejects.toThrow(EmbeddingQuotaExhaustedError);
    expect(inner.calls).toBe(3);
    const reading = embeddingQuotaReading();
    expect(reading).toMatchObject({
      calls: 3,
      refusedByProvider: 3,
      refusedAfterVerdict: 0,
      state: 'latched',
    });
    // Two minutes of refusals to the millisecond, and the boundary is the third call rather than the
    // first: `atCall` is what a reader uses to place the outage inside the run.
    expect(reading?.closure).toMatchObject({
      atCall: 3,
      status: 429,
      sustainedMs: 120_000,
      refusals: 3,
    });
    expect(inner.maxInFlight).toBe(1);
  });

  it('refuses every later call without a request, and counts them apart from the probes', async () => {
    const clock = virtualClock();
    const inner = fakeModel({ refusals: Number.POSITIVE_INFINITY });
    const embedding = guardEmbeddingQuota(inner, { ...COOL, now: clock.now, sleep: clock.sleep });

    await expect(embedding.embed(['a'])).rejects.toThrow(/sustained the refusal/);
    const afterVerdict = inner.calls;
    for (let i = 0; i < 20; i += 1) {
      await expect(embedding.embed([`x${i}`])).rejects.toThrow(/no quota left/);
    }
    expect(inner.calls).toBe(afterVerdict);
    expect(embeddingQuotaReading()).toMatchObject({
      refusedByProvider: 3,
      refusedAfterVerdict: 20,
      state: 'latched',
    });
  });

  it('quotes the refusal that produced the verdict, so a code change is visible across runs', async () => {
    // The first refusal's words would be the wrong evidence: the question is whether the provider
    // still says this, and a frozen first message hides a vendor that changed its code or its mind.
    const clock = virtualClock();
    const inner = fakeModel({
      refusals: Number.POSITIVE_INFINITY,
      detail: (ordinal) => `{"error":{"code":"1113","message":"attempt ${String(ordinal)}"}}`,
    });
    const embedding = guardEmbeddingQuota(inner, { ...COOL, now: clock.now, sleep: clock.sleep });

    await expect(embedding.embed(['a'])).rejects.toThrow(/attempt 3/);
    expect(embeddingQuotaReading()?.closure?.detail).toContain('attempt 3');
    // And the same words survive into every local refusal, so a reader of the failure record sees
    // what the provider said rather than a paraphrase of it.
    await expect(embedding.embed(['b'])).rejects.toThrow(/attempt 3/);
  });

  it('still accepts a verdict on the first refusal, for a caller that knows the account is dead', async () => {
    // `verdictAfterMs: 0` is the old behaviour, now a statement a caller makes rather than one the
    // mechanism assumes. It exists because a probe costs a request, and an operator who has just
    // emptied an account may not want to pay for one.
    const clock = virtualClock();
    const inner = fakeModel({ refusals: Number.POSITIVE_INFINITY });
    const embedding = guardEmbeddingQuota(inner, {
      ...COOL,
      verdictAfterMs: 0,
      now: clock.now,
      sleep: clock.sleep,
    });

    await expect(embedding.embed(['a'])).rejects.toThrow(/sustained the refusal for 0 ms/);
    expect(inner.calls).toBe(1);
    expect(embeddingQuotaReading()).toMatchObject({
      state: 'latched',
      closure: { atCall: 1, sustainedMs: 0 },
    });
  });
});

describe('what the valve does not react to', () => {
  it('rethrows a non-quota failure untouched and leaves the phase serving', async () => {
    // A 400 is the same on every question: the answer is the caller's, and a valve that waited on it
    // would turn a malformed request into a two-minute stall.
    let failing = true;
    const inner = fakeModel({
      fail: () => (failing ? new Error('Embedding request failed: 400 Bad Request') : undefined),
    });
    const clock = virtualClock();
    const embedding = guardEmbeddingQuota(inner, { ...COOL, now: clock.now, sleep: clock.sleep });

    await expect(embedding.embed(['a'])).rejects.toThrow(/400/);
    failing = false;
    await expect(embedding.embed(['b'])).resolves.toHaveLength(1);
    expect(embeddingQuotaReading()).toMatchObject({
      calls: 2,
      refusedByProvider: 0,
      state: 'serving',
      closure: null,
    });
  });

  it('forwards an empty batch like any other', async () => {
    const clock = virtualClock();
    const embedding = guardEmbeddingQuota(fakeModel(), {
      ...COOL,
      now: clock.now,
      sleep: clock.sleep,
    });
    await expect(embedding.embed([])).resolves.toEqual([]);
    expect(embeddingQuotaReading()).toMatchObject({ calls: 1, state: 'serving' });
  });
});

describe('concurrent callers are serialised, not served a request each', () => {
  it('lets one request leave at a time when three callers arrive during one refusal', async () => {
    // The defect single-flight prevents: the cooldown expires for every waiting caller at the same
    // instant, so a repair written without a queue reproduces the burst that caused the refusals.
    const clock = virtualClock();
    const inner = fakeModel({ refusals: 1 });
    const embedding = guardEmbeddingQuota(inner, { ...COOL, now: clock.now, sleep: clock.sleep });

    const settled = await Promise.allSettled([
      embedding.embed(['a']),
      embedding.embed(['b']),
      embedding.embed(['c']),
    ]);
    expect(settled.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    expect(inner.maxInFlight).toBe(1);
    // One refusal, one probe that was served, then two calls that found the valve closed. Three
    // callers, four requests, never two in flight.
    expect(inner.calls).toBe(4);
    expect(embeddingQuotaReading()).toMatchObject({ refusedByProvider: 1, state: 'serving' });
  });
});

describe('the wrapper forwards what the index needs', () => {
  it('forwards dimension', () => {
    expect(guardEmbeddingQuota(fakeModel()).dimension()).toBe(3);
  });

  it('forwards identity when the model states one', () => {
    // Load-bearing rather than tidy: `EmbeddingSpace` refuses to query a non-empty index whose space
    // is unstated, so a decorator that dropped this would make every vector index unsearchable.
    expect(guardEmbeddingQuota(fakeModel()).identity?.()).toEqual(IDENTITY);
  });

  it('stays silent about identity when the model does, rather than answering undefined', () => {
    expect(guardEmbeddingQuota(fakeModel({ identity: false })).identity).toBeUndefined();
  });
});

describe('the reading is published, not returned', () => {
  it('reports null in a process that never built a guarded client', async () => {
    // A fresh module registry, because the value is module state by design: the failure record is
    // written outside the scope where the client was built.
    vi.resetModules();
    const fresh = await import('../embedding-quota-valve.js');
    expect(fresh.embeddingQuotaReading()).toBeNull();
  });

  it('reads the client built most recently, which in a one-embedding process is the only one', () => {
    const first = guardEmbeddingQuota(fakeModel());
    const second = guardEmbeddingQuota(fakeModel());
    expect(first).not.toBe(second);
    expect(embeddingQuotaReading()).toMatchObject({ calls: 0, state: 'serving', closure: null });
  });
});

describe('the settings are refused rather than clamped', () => {
  it('refuses a cooldown that would let the loop spin without progress', () => {
    expect(() => guardEmbeddingQuota(fakeModel(), { probeCooldownMs: 0 })).toThrow(/at least 1 ms/);
    expect(() => guardEmbeddingQuota(fakeModel(), { probeCooldownMs: Number.NaN })).toThrow(
      /at least 1 ms/,
    );
  });

  it('refuses a ceiling below the first cooldown, which would shrink the wait it widens', () => {
    expect(() =>
      guardEmbeddingQuota(fakeModel(), { probeCooldownMs: 1_000, maxCooldownMs: 500 }),
    ).toThrow(/at or above the first one/);
  });

  it('refuses a negative verdict delay, which is the mechanism this file replaced', () => {
    expect(() => guardEmbeddingQuota(fakeModel(), { verdictAfterMs: -1 })).toThrow(
      /non-negative verdict delay/,
    );
  });
});

describe('the default wait is a real one', () => {
  it('sleeps on the real clock when the caller injects no sleeper', async () => {
    // Every other test here injects a virtual clock, which leaves the production sleeper -- the one
    // a dispatch actually runs -- unexecuted. One millisecond is enough to execute it: what is being
    // asserted is that the default is wired, not that `setTimeout` works.
    const inner = fakeModel({ refusals: 1 });
    const embedding = guardEmbeddingQuota(inner, { probeCooldownMs: 1, verdictAfterMs: 60_000 });
    await expect(embedding.embed(['a'])).resolves.toHaveLength(1);
    expect(instanceofReading()).toBe('serving');
  });
});

/** The valve's state, as the assertion above reads it. */
function instanceofReading(): string {
  const reading = embeddingQuotaReading();
  if (reading === null) throw new Error('no valve was published');
  return reading.state;
}
