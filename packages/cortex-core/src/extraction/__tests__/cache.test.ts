/**
 * The extraction memo: what makes an atom cost once rather than once per question.
 *
 * ## Why the version test is the one that matters
 *
 * `DESIGN-EMBEDDING-CACHE-DIMENSION-KEY.md` records the defect this mirrors: two configurations sharing a
 * cache make an A/B measure the cache. Here the failure is quieter than a wrong number -- the atoms would be
 * *correct* for the old prompt, so the run would report the new prompt's accuracy over the old prompt's
 * atoms and nothing in the artifact would look wrong. The test below therefore asserts the entry is **gone**
 * after a version mismatch, not merely that it was not returned: a refusal that leaves the entry behind lets
 * the next call with the old version hit it, and the two versions drift in opposite directions.
 *
 * ## Why eviction is tested with a refresh
 *
 * An LRU written as "delete the first key when full" passes a test that only inserts. It fails the moment a
 * key is re-read, because the read does not move it to the back and the cache evicts the entry it just
 * served. The second eviction test exists for exactly that line.
 */

import { describe, expect, it } from 'vitest';

import type { Atom } from '../atom.js';
import { DEFAULT_MAX_ENTRIES, ExtractionCache } from '../cache.js';

function atom(text: string): Atom {
  return { text, start: 0, end: text.length, verbatim: true };
}

describe('a memo keyed by wording', () => {
  it('returns what was written under the same version', () => {
    const cache = new ExtractionCache();
    cache.put('a sentence', 'v1', [atom('a sentence')]);
    expect(cache.get('a sentence', 'v1')?.map((entry) => entry.text)).toEqual(['a sentence']);
  });

  it('records an empty answer, because "asked, nothing to print" is a fact', () => {
    // Without this the pipeline would re-ask on every question for a turn whose atoms were all withheld,
    // which is a call per question for an answer that will not change.
    const cache = new ExtractionCache();
    cache.put('a sentence', 'v1', []);
    expect(cache.get('a sentence', 'v1')).toEqual([]);
  });

  it('refuses another version, drops the entry, and counts the refusal', () => {
    const cache = new ExtractionCache();
    cache.put('a sentence', 'v4', [atom('a sentence')]);

    expect(cache.get('a sentence', 'v5')).toBeUndefined();
    expect(cache.stats()).toMatchObject({ drifted: 1, hits: 0, misses: 1 });

    // The entry is gone rather than hidden: a later call under the version that wrote it misses too.
    expect(cache.get('a sentence', 'v4')).toBeUndefined();
    expect(cache.stats()).toMatchObject({ misses: 2, entries: 0 });
  });
});

describe('erasure over wording, which is the statement the product makes', () => {
  it('removes exactly the listed texts and leaves the rest', () => {
    const cache = new ExtractionCache();
    cache.put('one', 'v1', [atom('one')]);
    cache.put('two', 'v1', [atom('two')]);

    expect(cache.forget(['one'])).toBe(1);
    expect(cache.held(['one'])).toBe(0);
    expect(cache.held(['two'])).toBe(1);
  });

  it('counts a text once, however often the erasure plan names it', () => {
    // An erasure plan collects every string an erased row held, and one sentence appears in five fields of
    // it. Counting duplicates would turn one entry into five and make the consent prompt lie.
    const cache = new ExtractionCache();
    cache.put('one', 'v1', [atom('one')]);
    expect(cache.held(['one', 'one', 'one'])).toBe(1);
    expect(cache.forget(['one', 'one'])).toBe(1);
  });

  it('reports zero for a text it never held, rather than counting the call', () => {
    const cache = new ExtractionCache();
    expect(cache.forget(['never seen'])).toBe(0);
  });
});

describe('the bound, so that a long run is not a leak with a hit rate', () => {
  it('evicts the oldest entry and counts it', () => {
    const cache = new ExtractionCache({ maxEntries: 2 });
    cache.put('first', 'v1', [atom('first')]);
    cache.put('second', 'v1', [atom('second')]);
    cache.put('third', 'v1', [atom('third')]);

    expect(cache.stats()).toMatchObject({ evicted: 1, entries: 2 });
    expect(cache.get('first', 'v1')).toBeUndefined();
  });

  it('a read refreshes recency, so the entry just served is not the one evicted', () => {
    const cache = new ExtractionCache({ maxEntries: 2 });
    cache.put('first', 'v1', [atom('first')]);
    cache.put('second', 'v1', [atom('second')]);
    expect(cache.get('first', 'v1')).toBeDefined();
    cache.put('third', 'v1', [atom('third')]);

    expect(cache.get('first', 'v1')).toBeDefined();
    expect(cache.get('second', 'v1')).toBeUndefined();
  });

  it('refuses a bound that holds nothing', () => {
    expect(() => new ExtractionCache({ maxEntries: 0 })).toThrow(/positive integer/);
    expect(() => new ExtractionCache({ maxEntries: 1.5 })).toThrow(/positive integer/);
  });

  it('defaults to a bound sized for a haystack, not for a sentence', () => {
    expect(DEFAULT_MAX_ENTRIES).toBeGreaterThanOrEqual(1024);
  });
});
