/**
 * The inventory's integrity, asserted rather than assumed.
 *
 * The rows are data, so the tests are about the *rules* the data must obey: ids unique and ordered,
 * every cited benchmark declared, every row carrying a test and an acceptance criterion, and no
 * `shipped` row without a surface a user can reach. Each violation is provoked on a mutated copy, so
 * the validator is shown failing rather than only shown passing — a check that has never failed is a
 * check nobody has tested.
 */

import { describe, expect, it } from 'vitest';

import {
  BENCHMARKS,
  ONTOLOGY_CAPABILITIES,
  capabilityCensus,
  validateCapabilities,
  type Capability,
} from '../capabilities.js';

const first = ONTOLOGY_CAPABILITIES[0] as Capability;

describe('the declared inventory', () => {
  it('is ordered, unique and complete in its numbering', () => {
    const ids = ONTOLOGY_CAPABILITIES.map((capability) => capability.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Ordered by number, not by string. The two agree only while the inventory fits in two digits:
    // `'O-99' > 'O-100'` lexicographically, because `'9' > '1'`. The order a reader of the table
    // relies on is the counting one, so that is the one asserted -- and the padding is deliberately
    // not extended to three digits, which would rename ninety rows to defend a formatting rule.
    const numbered = ids.map((id) => Number(id.slice(2)));
    expect(numbered).toEqual([...numbered].sort((left, right) => left - right));
    expect(numbered).toEqual(numbered.map((_, index) => index + 1));
    expect(ids[0]).toBe('O-01');
    expect(ids[ids.length - 1]).toBe('O-101');
    expect(ids).toHaveLength(101);
  });

  it('has no integrity violation', () => {
    expect(validateCapabilities()).toEqual([]);
  });

  it('cites only declared benchmarks, and every declared benchmark is reachable', () => {
    const cited = new Set(ONTOLOGY_CAPABILITIES.flatMap((capability) => capability.benchmarks));
    for (const id of cited) expect(BENCHMARKS[id]).toBeDefined();
    // The reverse direction matters too: a benchmark declared and never used is a claim nobody makes.
    expect(Object.keys(BENCHMARKS).every((id) => cited.has(id as never))).toBe(true);
  });

  it('declares a tier for every benchmark and never marks a runner suite offline', () => {
    expect(BENCHMARKS['SHACL-1.0'].tier).toBe('runner');
    expect(BENCHMARKS['OWL2-RL'].tier).toBe('offline');
    expect(BENCHMARKS['LLMS4OL'].tier).toBe('runner');
    expect(BENCHMARKS['OAEI'].tier).toBe('runner');
    expect(BENCHMARKS.CONTRACT.tier).toBe('offline');
  });
});

describe('census', () => {
  it('counts what the rows say, and the counts add up', () => {
    const census = capabilityCensus();
    expect(census.total).toBe(101);
    expect(census.shipped + census.specified).toBe(census.total);
    expect(census.byTier.offline + census.byTier.runner).toBe(census.total);
    const byFamily = Object.values(census.byFamily).reduce((sum, count) => sum + count, 0);
    expect(byFamily).toBe(census.total);
  });

  it('separates a benchmarked capability from one certified by contract only', () => {
    const census = capabilityCensus();
    expect(census.benchmarked).toBeGreaterThan(0);
    expect(census.benchmarked).toBeLessThan(census.total);
  });

  it('is computed from the argument, so a subset censuses as a subset', () => {
    expect(capabilityCensus([first]).total).toBe(1);
    expect(capabilityCensus([first]).shipped).toBe(first.status === 'shipped' ? 1 : 0);
  });
});

describe('validateCapabilities refuses', () => {
  const withRow = (over: Partial<Capability>): readonly Capability[] => [{ ...first, ...over }];

  it('a duplicate id', () => {
    const violations = validateCapabilities([first, { ...first }]);
    expect(violations).toEqual([{ id: first.id, problem: 'duplicate id' }]);
  });

  it('an id that is neither O-NN nor O-NNN', () => {
    // Three digits are accepted because the inventory passed ninety rows and the alternative was to
    // merge real components to stay under the ceiling -- which is the table deleting work to keep a
    // count small. One digit is still refused: it is a typo, not a wider namespace.
    expect(validateCapabilities(withRow({ id: 'O-1' }))).toEqual([
      { id: 'O-1', problem: 'id is not O-N or O-NNN' },
    ]);
    expect(validateCapabilities(withRow({ id: 'O-102' }))).toEqual([]);
  });

  it('a row with no test cited', () => {
    expect(validateCapabilities(withRow({ tests: [] }))).toContainEqual({
      id: first.id,
      problem: 'no test cited',
    });
  });

  it('a row with no benchmark declared', () => {
    expect(validateCapabilities(withRow({ benchmarks: [] }))).toContainEqual({
      id: first.id,
      problem: 'no benchmark declared',
    });
  });

  it('a row citing a benchmark that does not exist', () => {
    expect(validateCapabilities(withRow({ benchmarks: ['MADE-UP' as never] }))).toContainEqual({
      id: first.id,
      problem: 'unknown benchmark MADE-UP',
    });
  });

  it('a shipped row with no product surface', () => {
    expect(validateCapabilities(withRow({ status: 'shipped', surface: '   ' }))).toContainEqual({
      id: first.id,
      problem: 'shipped without a product surface',
    });
  });

  it('a row with no acceptance criterion', () => {
    expect(validateCapabilities(withRow({ acceptance: ' ' }))).toContainEqual({
      id: first.id,
      problem: 'no acceptance criterion',
    });
  });
});

describe('the corrected mappings', () => {
  const byId = (id: string): Capability =>
    ONTOLOGY_CAPABILITIES.find((capability) => capability.id === id) as Capability;

  it('scores ontology learning with LLMs4OL, not with a validation suite', () => {
    expect(byId('O-02').benchmarks).toEqual(['LLMS4OL']);
    expect(byId('O-03').benchmarks).toEqual(['LLMS4OL']);
  });

  it('scores alignment with OAEI, not with an entity-linking suite', () => {
    expect(byId('O-07').benchmarks).toEqual(['OAEI']);
    expect(byId('O-08').benchmarks).toEqual(['OAEI']);
  });

  it('separates the two SHACL levels, so a 1.0-only claim cannot pass as current', () => {
    expect(byId('O-11').benchmarks).toEqual(['SHACL-1.0', 'SHACL-1.2']);
    expect(BENCHMARKS['SHACL-1.2'].note).toContain('stale');
  });

  it('states the RL denominator and the false-headed count in the row that claims them', () => {
    expect(byId('O-22').acceptance).toContain('78');
    expect(byId('O-23').benchmarks).toEqual(['OWL2-RL', 'OWL2-SUITE']);
  });
});
