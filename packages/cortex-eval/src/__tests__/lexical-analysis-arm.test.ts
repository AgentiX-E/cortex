/**
 * The analysis axis, from the dispatch to the artifact.
 *
 * ## What these tests are for, and what they are not
 *
 * They do not measure stemming. The reading is a 500-question run of the offline instrument
 * (`lexical-recall.yml`), and a unit test that asserted a delta would be pinning a corpus it does not have.
 *
 * What they pin is the wiring, which is the part that fails silently: a dispatch that names `english` and a
 * product that matches surface words publishes an **unchanged** account, and an unchanged account reads as
 * evidence that stemming does not help. That is the §7.3 side-channel defect in its cheapest form -- a
 * configuration nobody administered, reported as a result -- and the three assertions below are the three ways
 * it can happen: the variable is read but not refused, refused but not projected, or projected but not read.
 */
import { describe, expect, it } from 'vitest';

import { cortextMemoryArmOptions, toMemoryArmConfig } from '../bench-memory-arm.js';

describe('the lexical analysis axis', () => {
  it('is `none` when the variable is unset or blank, which is every archived run', () => {
    expect(cortextMemoryArmOptions({ CORTEX_MEMORY: '1' }).lexicalAnalysis).toBe('none');
    expect(
      cortextMemoryArmOptions({ CORTEX_MEMORY: '1', CORTEX_MEMORY_LEXICAL_ANALYSIS: '   ' })
        .lexicalAnalysis,
    ).toBe('none');
  });

  it('reads `english`, which is the candidate this round prices', () => {
    const options = cortextMemoryArmOptions({
      CORTEX_MEMORY: '1',
      CORTEX_MEMORY_LEXICAL_ANALYSIS: 'english',
    });
    expect(options.lexicalAnalysis).toBe('english');
    // The artifact carries the resolved value rather than the variable: an artifact that omits the field
    // leaves "matched surface words" and "the field was not recorded" as the same row.
    expect(toMemoryArmConfig(options).lexicalAnalysis).toBe('english');
  });

  it('refuses a name the product does not administer, rather than matching surfaces', () => {
    // `porter` is the near miss a hand-written dispatch makes. The failure it would otherwise cause is silent
    // and reads as a negative result: the arm would run the control and report no difference.
    expect(() =>
      cortextMemoryArmOptions({
        CORTEX_MEMORY: '1',
        CORTEX_MEMORY_LEXICAL_ANALYSIS: 'porter',
      }),
    ).toThrow(
      /CORTEX_MEMORY_LEXICAL_ANALYSIS must be one of "none", "english" or unset, got "porter"/,
    );
    expect(() =>
      cortextMemoryArmOptions({ CORTEX_MEMORY: '1', CORTEX_MEMORY_LEXICAL_ANALYSIS: 'English' }),
    ).toThrow(/must be one of "none", "english"/);
  });

  it('projects `none` on a disabled arm, which keyed no term', () => {
    // A disabled arm builds no index, so the variable reached nothing. Projecting the variable would put a
    // treatment on the record of a run that answered no question -- the same rule `indexEmbedding` follows.
    const options = cortextMemoryArmOptions({ CORTEX_MEMORY_LEXICAL_ANALYSIS: 'english' });
    expect(options.enabled).toBe(false);
    expect(toMemoryArmConfig(options).lexicalAnalysis).toBe('none');
  });
});
