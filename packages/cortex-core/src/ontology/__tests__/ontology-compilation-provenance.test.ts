import { describe, expect, it } from 'vitest';

import {
  PROVENANCE_MEANING,
  PROVENANCE_REFUSALS,
  emitArtefact,
  provenanceOf,
  readProvenance,
  sealArtefact,
  type Provenance,
} from '../compilation/provenance.js';
import { shop } from './fixtures/compilation.js';

const MODEL = 'f'.repeat(64);

function provenance(overrides: Partial<Provenance> = {}): Provenance {
  return { ...provenanceOf(shop(), MODEL, ['metric.count']), ...overrides };
}

describe('provenanceOf', () => {
  it('names the catalogue in hand and sorts the rules', () => {
    const snapshot = shop();
    const sealed = provenanceOf(snapshot, MODEL, ['metric.sum', 'bridge.enumeration']);
    expect(sealed.snapshotId).toBe('shop');
    expect(sealed.snapshotDigest).toBe(snapshot.digest);
    expect(sealed.modelFingerprint).toBe(MODEL);
    expect(sealed.rules).toEqual(['bridge.enumeration', 'metric.sum']);
  });
});

describe('sealArtefact', () => {
  it('copies the rule list, so a caller cannot make a sealed artefact non-canonical afterwards', () => {
    const rules = ['b.rule', 'a.rule'];
    const artefact = sealArtefact({ sql: 'SELECT 1' }, provenanceOf(shop(), MODEL, rules));
    rules.push('c.rule');
    rules[0] = 'z.rule';
    expect(artefact.provenance.rules).toEqual(['a.rule', 'b.rule']);
    expect(Object.isFrozen(artefact)).toBe(true);
    expect(Object.isFrozen(artefact.provenance.rules)).toBe(true);
  });
});

describe('readProvenance', () => {
  it('reads a sealed artefact', () => {
    const artefact = sealArtefact({ sql: 'SELECT 1' }, provenance());
    const reading = readProvenance(artefact);
    expect(reading.ok).toBe(true);
    if (reading.ok) expect(reading.provenance.snapshotId).toBe('shop');
  });

  it('refuses a value with no provenance record', () => {
    for (const value of [null, 7, { body: {} }, { provenance: 'yes' }]) {
      const reading = readProvenance(value);
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.refusal).toBe('no-provenance');
    }
  });

  it('refuses a provenance whose names are empty or not strings', () => {
    const cases: readonly [Partial<Provenance>, string][] = [
      [{ snapshotId: '  ' }, 'snapshot-unnamed'],
      [{ snapshotId: 7 as unknown as string }, 'snapshot-unnamed'],
      [{ snapshotDigest: '' }, 'digest-unnamed'],
      [{ snapshotDigest: null as unknown as string }, 'digest-unnamed'],
      [{ modelFingerprint: '' }, 'model-unnamed'],
      [{ modelFingerprint: 0 as unknown as string }, 'model-unnamed'],
    ];
    for (const [overrides, refusal] of cases) {
      const reading = readProvenance({ provenance: { ...provenance(), ...overrides } });
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.refusal).toBe(refusal);
    }
  });

  it('refuses a rule list that is not a list of strings', () => {
    for (const rules of ['metric.count', [1, 2], undefined]) {
      const reading = readProvenance({
        provenance: { ...provenance(), rules },
      });
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.refusal).toBe('rules-not-canonical');
    }
  });
});

describe('emitArtefact', () => {
  it('emits an artefact whose provenance agrees with the catalogue in hand', () => {
    const snapshot = shop();
    const emission = emitArtefact<{ sql: string }>(
      sealArtefact({ sql: 'SELECT 1' }, provenanceOf(snapshot, MODEL, ['metric.count'])),
      snapshot,
    );
    expect(emission.ok).toBe(true);
    if (emission.ok) expect(emission.snapshot.digest).toBe(snapshot.digest);
  });

  it('refuses an artefact with no provenance at all', () => {
    const emission = emitArtefact<{ sql: string }>({ body: { sql: 'SELECT 1' } }, shop());
    expect(emission.ok).toBe(false);
    if (!emission.ok) expect(emission.refusal).toBe('no-provenance');
  });

  it('refuses an artefact compiled against another catalogue, including one with the same content', () => {
    const snapshot = shop();
    const renamed = { ...snapshot, id: 'staging' };
    const emission = emitArtefact<{ sql: string }>(
      sealArtefact({ sql: 'SELECT 1' }, provenanceOf(renamed, MODEL, ['metric.count'])),
      snapshot,
    );
    expect(emission.ok).toBe(false);
    if (!emission.ok) expect(emission.refusal).toBe('foreign-snapshot');
  });

  it('refuses a stale artefact: the content moved and the name did not', () => {
    const snapshot = shop();
    const stale = sealArtefact(
      { sql: 'SELECT 1' },
      { ...provenanceOf(snapshot, MODEL, ['metric.count']), snapshotDigest: 'a'.repeat(64) },
    );
    const emission = emitArtefact<{ sql: string }>(stale, snapshot);
    expect(emission.ok).toBe(false);
    if (!emission.ok) expect(emission.refusal).toBe('digest-mismatch');
  });

  it('refuses rules that are out of order or repeated', () => {
    const snapshot = shop();
    for (const rules of [
      ['b', 'a'],
      ['a', 'a'],
    ]) {
      const emission = emitArtefact<{ sql: string }>(
        { body: { sql: 'SELECT 1' }, provenance: { ...provenanceOf(snapshot, MODEL, []), rules } },
        snapshot,
      );
      expect(emission.ok).toBe(false);
      if (!emission.ok) {
        expect(emission.refusal).toBe('rules-not-canonical');
        expect(emission.detail).toContain('rules[0]');
      }
    }
  });

  it('emits with an empty rule list, which is canonical because it has no order to violate', () => {
    const snapshot = shop();
    const emission = emitArtefact<{ sql: string }>(
      sealArtefact({ sql: 'SELECT 1' }, provenanceOf(snapshot, MODEL, [])),
      snapshot,
    );
    expect(emission.ok).toBe(true);
  });

  it('names one sentence per refusal, and no refusal without one', () => {
    expect(PROVENANCE_REFUSALS).toHaveLength(Object.keys(PROVENANCE_MEANING).length);
    for (const refusal of PROVENANCE_REFUSALS) expect(PROVENANCE_MEANING[refusal]).toMatch(/\S/);
  });
});
