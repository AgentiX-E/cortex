/**
 * The benchmark-domain sidecar: deterministic rows, no duplicate collapse, and no change to the
 * kernel's own denominators.
 *
 * The point of the sidecar is to register a host's suites without touching the 19-id `BENCHMARKS`
 * table or the 101-row capability ledger. These tests assert both halves: the sidecar's own shape,
 * and that the kernel's inventory and census read exactly as they did before the registration.
 */

import { describe, expect, it } from 'vitest';

import {
  BENCHMARKS,
  ONTOLOGY_CAPABILITIES,
  capabilityCensus,
  declareBenchmarkDomain,
  validateCapabilities,
  type DomainEntry,
} from '../index.js';

const ENTRIES: readonly DomainEntry[] = [
  { id: 'alpha', domain: 'acme', metric: 'F1', tier: 'runner' },
  { id: 'beta', domain: 'acme', metric: 'accuracy', tier: 'offline' },
  { id: 'gamma', domain: 'zeta', metric: 'nDCG@10', tier: 'runner' },
];

describe('declareBenchmarkDomain', () => {
  it('returns sorted rows, distinct sorted domains and a two-key tier census', () => {
    const sidecar = declareBenchmarkDomain(ENTRIES);
    expect(sidecar.rows.map((row) => row.id)).toEqual(['alpha', 'beta', 'gamma']);
    expect(sidecar.domains).toEqual(['acme', 'zeta']);
    expect(sidecar.byTier).toEqual({ runner: 2, offline: 1 });
    expect(Object.isFrozen(sidecar)).toBe(true);
    expect(Object.isFrozen(sidecar.rows)).toBe(true);
    expect(Object.isFrozen(sidecar.rows[0])).toBe(true);
    expect(Object.isFrozen(sidecar.domains)).toBe(true);
    expect(Object.isFrozen(sidecar.byTier)).toBe(true);
  });

  it('is deterministic under reorder and reports an absent tier as zero', () => {
    const forward = declareBenchmarkDomain(ENTRIES);
    const backward = declareBenchmarkDomain([...ENTRIES].reverse());
    expect(backward).toEqual(forward);

    const runnerOnly = declareBenchmarkDomain([
      { id: 'solo', domain: 'acme', metric: 'F1', tier: 'runner' },
    ]);
    expect(runnerOnly.byTier).toEqual({ runner: 1, offline: 0 });
    expect(declareBenchmarkDomain([])).toEqual({
      rows: [],
      domains: [],
      byTier: { runner: 0, offline: 0 },
    });
  });

  it('keeps duplicate ids visible instead of collapsing them', () => {
    const duplicated = declareBenchmarkDomain([
      { id: 'same', domain: 'acme', metric: 'F1', tier: 'runner' },
      { id: 'same', domain: 'acme', metric: 'F1', tier: 'runner' },
    ]);
    expect(duplicated.rows).toHaveLength(2);
    expect(duplicated.byTier).toEqual({ runner: 2, offline: 0 });
    const distinct = new Set(duplicated.rows.map((row) => row.id)).size;
    expect(duplicated.rows.length - distinct).toBe(1);
  });

  it('leaves the kernel inventory and capability ledger unchanged', () => {
    declareBenchmarkDomain(ENTRIES);
    expect(Object.keys(BENCHMARKS)).toHaveLength(19);
    expect(ONTOLOGY_CAPABILITIES).toHaveLength(124);
    expect(validateCapabilities()).toEqual([]);
    expect(capabilityCensus()).toMatchObject({ total: 124, shipped: 124, specified: 0 });
  });
});
