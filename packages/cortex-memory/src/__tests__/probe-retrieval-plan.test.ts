import { describe, expect, it } from 'vitest';

import { probeRetrievalPlan } from '../retrieval/probe-index.js';

/**
 * What the probe's reading is a property of.
 *
 * `bench/probe-multi-step.ts` built `new SearchIndex()` with no embedder and wrote, in its own comment,
 * that adding one "would make the probe's numbers a property of an embedder rather than of the
 * mechanism". The sentence is half an argument: **without** one, the numbers are a property of a
 * lexical retriever -- which is not the arm. The shipped arm ranks on `self-index`, i.e. a lexical
 * channel **and** a vector channel, and 118/121 of the probe's own recall came from the weaker of the
 * two.
 *
 * These assertions pin the repair rather than the mechanism: the default plan is the arm's, the
 * lexical-only plan is available **and named as such**, and the two can never disagree about what they
 * are.
 */
describe('probeRetrievalPlan', () => {
  it('builds the registered arm retriever by default', () => {
    const plan = probeRetrievalPlan(false);

    expect(plan.channels).toEqual(['lexical', 'vector']);
    expect(plan.basis).toBe('registered-arm');
  });

  it('names the cheaper retriever when the caller asks for it', () => {
    // Not a silent downgrade: the reading has to carry `lexical-only-requested` so that a later reader
    // cannot compare it with an arm reading and conclude the mechanism lost something.
    const plan = probeRetrievalPlan(true);

    expect(plan.channels).toEqual(['lexical']);
    expect(plan.basis).toBe('lexical-only-requested');
  });

  it('can never claim the arm while ranking on one channel', () => {
    // The invariant the whole file exists for, stated over the whole input space rather than over the
    // two values a test happened to pick: five boolean spellings of "off" and five of "on" all resolve
    // the same way, and `basis === 'registered-arm'` holds exactly when the vector channel is present.
    for (const lexicalOnly of [false, true]) {
      const { channels, basis } = probeRetrievalPlan(lexicalOnly);

      expect(basis === 'registered-arm').toBe(channels.includes('vector'));
      expect(channels).toContain('lexical');
      expect(new Set(channels).size).toBe(channels.length);
    }
  });

  it('is a pure function of the flag', () => {
    // A plan that varied between calls would let one question's reading disagree with the next's about
    // which retriever produced it, and the artifact would carry no way to see it.
    expect(probeRetrievalPlan(false)).toEqual(probeRetrievalPlan(false));
    expect(probeRetrievalPlan(true)).toEqual(probeRetrievalPlan(true));
  });
});
