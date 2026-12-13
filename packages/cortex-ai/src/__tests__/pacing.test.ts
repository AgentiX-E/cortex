import { describe, expect, it, vi } from 'vitest';
import { adaptivePacerReading, sharedAdaptiveGate, sharedRequestGate } from '../pacing.js';

/**
 * The gate is reached through `sharedRequestGate`, not constructed directly.
 *
 * That is the surface a caller has: the class is module-private because nothing outside this file
 * builds one by hand -- the registry is what keeps one schedule per process -- so a test that
 * imported it would be asserting a door no consumer walks through. Every interval below is unique
 * to its test for the same reason the registry exists: it is keyed by the interval and lives for
 * the life of the process, so two tests sharing one would consume each other's slots.
 */

/**
 * The gate, tested off the clock.
 *
 * `reserve` takes "now" as an argument precisely so these assertions do not need timers: the
 * property under test is the arithmetic of the reservation, and measuring it through `setTimeout`
 * would make the test's duration a second variable in an assertion about ordering.
 */
describe('RequestGate spaces requests by at least one interval', () => {
  it('lets the first reservation through with no wait', () => {
    // Without this the gate would impose a full interval on a process that has just started, which
    // is a delay no provider asked for.
    const gate = sharedRequestGate(1_001)!;
    expect(gate.reserve(10_000)).toBe(0);
  });

  it('makes the second reservation wait exactly one interval', () => {
    const gate = sharedRequestGate(1_002)!;
    gate.reserve(10_000);
    expect(gate.reserve(10_000)).toBe(1_002);
  });

  it('reserves a burst one interval apart, in the order the callers arrive', () => {
    // This is the shape the workers produce: four readers asking at the same instant must be
    // serialised into four slots, not all waved through because each compares itself to the same
    // "now" -- which is what a gate written as "wait if the last request was recent" does.
    const gate = sharedRequestGate(1_003)!;
    const waits = [0, 1, 2, 3].map(() => gate.reserve(10_000));
    expect(waits).toEqual([0, 1_003, 2_006, 3_009]);
  });

  it('does not accumulate a debt while nobody is asking', () => {
    // A gate that advanced its slot by one interval per reservation *from the last slot* would
    // come back from a long pause owing thousands of slots and stall the next caller for minutes.
    // Idle time is forgiveness, not credit: the second of two immediate calls still waits.
    const gate = sharedRequestGate(1_004)!;
    gate.reserve(10_000);
    expect(gate.reserve(60_000)).toBe(0);
    expect(gate.reserve(60_000)).toBe(1_004);
  });

  it('refuses an interval it cannot honour', () => {
    // Zero has its own meaning at this door (`off`), so the refusals here are the values that are
    // neither a rate nor a decision to have none. A `NaN` in particular would otherwise reach the
    // slot arithmetic and make every comparison false, i.e. a gate that silently never waits.
    expect(() => sharedRequestGate(-250)).toThrow(/positive/);
    expect(() => sharedRequestGate(Number.NaN)).toThrow(/positive/);
  });
});

describe('sharedRequestGate hands one gate to every caller that asks for the same rate', () => {
  it('returns the same instance for the same interval', () => {
    // The reason this is a registry and not a constructor call at the read site: baseline and
    // feature arms, and every worker in the pool, have to share one schedule. A per-caller gate
    // reproduces the rate limit it was installed to avoid, at N times the configured rate, and
    // nothing in the code would look wrong.
    expect(sharedRequestGate(7_001)).toBe(sharedRequestGate(7_001));
  });

  it('keeps different intervals apart', () => {
    // Two rates are two schedules; folding them together would make the slower one govern the
    // faster and the artifact state a number neither of them ran at.
    expect(sharedRequestGate(7_002)).not.toBe(sharedRequestGate(7_003));
  });

  it('returns nothing for a rate that asks for no pacing', () => {
    // `undefined` rather than a zero-interval gate: the retry loop then takes a branch with no
    // arithmetic in it at all, and there is no object left behind holding a schedule nobody
    // consults. Zero is the one value that means "off" here, because an operator who sets the
    // interval to zero is stating there is no limit to respect.
    expect(sharedRequestGate(0)).toBeUndefined();
  });

  it('refuses a negative interval instead of reading it as no pacing', () => {
    // Refused rather than clamped to zero: the environment parser rejects negatives first, so
    // reaching this with one is a caller defect, and a gate that quietly became "no pacing"
    // would let that defect run at the rate the provider throttles.
    expect(() => sharedRequestGate(-1)).toThrow(/positive/);
  });
});

/**
 * The adaptive schedule, tested through `sharedAdaptiveGate` for the reason the fixed gate is tested
 * that way: the registry is the door a caller walks through, and it is also what makes two adapters
 * share one search.
 *
 * Every triple below is unique to its test. The registry lives for the life of the process and is
 * keyed by the configuration, so two tests sharing one would consume each other's slots and learn
 * from each other's refusals -- which is exactly the coupling the key exists to prevent in production.
 */
describe('AdaptiveRequestGate searches for a rate it was never told', () => {
  it('starts at the floor and never emits faster than it', () => {
    const gate = sharedAdaptiveGate(2_001, 8_000, 4);
    expect(gate.reading()).toEqual({
      floorMs: 2_001,
      ceilingMs: 8_000,
      intervalMs: 2_001,
      refusals: 0,
      served: 0,
      raised: 0,
      lowered: 0,
    });
    // Two reservations in one tick: the second waits exactly the floor.
    expect(gate.reserve(10_000)).toBe(0);
    expect(gate.reserve(10_000)).toBe(2_001);
  });

  it('doubles its interval on a refusal and stops at the ceiling', () => {
    // The search itself: a rate that is refused is halved, which doubles the spacing. Powers of two
    // because the limit is unknown and unpublished -- any fixed step would have to be re-tuned per
    // vendor, and a step larger than the gap overshoots it.
    const gate = sharedAdaptiveGate(2_002, 8_000, 4);
    gate.observe(429);
    expect(gate.reading().intervalMs).toBe(4_004);
    gate.observe(429);
    expect(gate.reading().intervalMs).toBe(8_000);
    gate.observe(429);
    // At the ceiling the interval stops moving, and "raised" stops counting: a third refusal did not
    // widen anything, and a count that said it did would make the reading disagree with the number.
    expect(gate.reading()).toMatchObject({ intervalMs: 8_000, refusals: 3, raised: 2 });
  });

  it('halves back only after a run of successes, and never below the floor', () => {
    // Halving on the first success would oscillate at the refusal boundary at the ladder's
    // frequency. A run is the evidence that the slower rate is comfortably inside the limit.
    const gate = sharedAdaptiveGate(2_003, 8_000, 3);
    gate.observe(429);
    gate.observe(429);
    expect(gate.reading().intervalMs).toBe(8_000);
    gate.observe(200);
    gate.observe(200);
    expect(gate.reading().intervalMs).toBe(8_000);
    gate.observe(200);
    expect(gate.reading().intervalMs).toBe(4_000);
    gate.observe(200);
    gate.observe(200);
    gate.observe(200);
    gate.observe(200);
    gate.observe(200);
    gate.observe(200);
    expect(gate.reading().intervalMs).toBe(2_003);
    expect(gate.reading().lowered).toBe(2);
  });

  it('restarts the run when a refusal lands mid-run', () => {
    // Otherwise a client alternating 2 successes and 1 refusal would halve on every third call and
    // walk back into the rate that is being refused.
    const gate = sharedAdaptiveGate(2_004, 8_000, 3);
    gate.observe(429);
    gate.observe(200);
    gate.observe(200);
    gate.observe(429);
    gate.observe(200);
    gate.observe(200);
    expect(gate.reading()).toMatchObject({ intervalMs: 8_000, refusals: 2, lowered: 0 });
  });

  it('treats every answered status but 429 as an admitted request', () => {
    // A 400 was still counted against the provider's window, so it is evidence the rate is fine.
    // A 503 is not a statement about rate at all; the retry ladder owns it, and this schedule
    // must not read an outage as a throttle and back off from a provider that is merely down.
    const gate = sharedAdaptiveGate(2_005, 8_000, 2);
    gate.observe(400);
    gate.observe(503);
    expect(gate.reading()).toMatchObject({ refusals: 0, served: 2, intervalMs: 2_005 });
  });

  it('refuses a configuration it cannot honour', () => {
    // Each of these has a reading under which the protection quietly stops existing, which is why
    // none of them is clamped into one.
    expect(() => sharedAdaptiveGate(0, 8_000, 4)).toThrow(/positive floor/);
    expect(() => sharedAdaptiveGate(Number.NaN, 8_000, 4)).toThrow(/positive floor/);
    expect(() => sharedAdaptiveGate(1_000, 999, 4)).toThrow(/at or above its floor/);
    expect(() => sharedAdaptiveGate(1_000, 8_000, 0)).toThrow(/whole decay run/);
    expect(() => sharedAdaptiveGate(1_000, 8_000, 1.5)).toThrow(/whole decay run/);
  });
});

describe('the adaptive schedule is shared, and published', () => {
  it('hands one gate to every caller that asks for the same triple', () => {
    expect(sharedAdaptiveGate(9_001, 20_000, 5)).toBe(sharedAdaptiveGate(9_001, 20_000, 5));
  });

  it('keeps two ceilings apart, because they are two search spaces', () => {
    expect(sharedAdaptiveGate(9_002, 20_000, 5)).not.toBe(sharedAdaptiveGate(9_002, 40_000, 5));
  });

  it('reports the schedule in force, which is what a failure record prints', () => {
    // Module state for the same reason `retryStats()` is: the handler that writes the failure record
    // runs outside the scope where the client was built, and "paced at 100 ms, widened to 800 ms
    // after 3 refusals" is the line that makes an unpaced run distinguishable from a paced one.
    const gate = sharedAdaptiveGate(9_003, 20_000, 5);
    gate.observe(429);
    expect(adaptivePacerReading()).toEqual(gate.reading());
    expect(adaptivePacerReading()?.intervalMs).toBe(18_006);
  });
});

describe('a process that installed no schedule says so', () => {
  it('reports null rather than a zero rate', async () => {
    // `0 ms` would be a rate, and it is exactly the rate that produced the 431 refusals. A fresh
    // module registry is the only way to observe this: the slot is written by the first gate built,
    // and every other test in this file has built one.
    vi.resetModules();
    const fresh = await import('../pacing.js');
    expect(fresh.adaptivePacerReading()).toBeNull();
  });
});
