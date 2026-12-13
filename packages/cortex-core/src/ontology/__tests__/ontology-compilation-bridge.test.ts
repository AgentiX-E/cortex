import { describe, expect, it } from 'vitest';

import { BRIDGE_REASONS, BRIDGE_REASON_MEANING, enumerateBridges } from '../compilation/bridge.js';
import { compileModel, type CompiledModel } from '../compilation/model.js';
import { SHOP_VOCABULARY, shop, zoo } from './fixtures/compilation.js';

/** The zoo's vocabulary: one term is enough, because the classifier reads the catalogue, not the terms. */
function zooModel(): CompiledModel {
  const reading = compileModel(zoo(), {
    id: 'zoo-vocabulary',
    terms: [{ iri: 'urn:zoo:Alpha', label: 'alpha', kind: 'entity', relation: 'alpha' }],
  });
  if (!reading.ok)
    throw new Error(`the zoo vocabulary does not compile: ${JSON.stringify(reading.problems)}`);
  return reading.model;
}

function shopModel(): CompiledModel {
  const reading = compileModel(shop(), SHOP_VOCABULARY);
  if (!reading.ok)
    throw new Error(`the shop vocabulary does not compile: ${JSON.stringify(reading.problems)}`);
  return reading.model;
}

describe('enumerateBridges', () => {
  it('gives every table a verdict, in catalogue order', () => {
    const enumeration = enumerateBridges(zoo(), zooModel()).body;
    expect(enumeration.rows.map((row) => row.table)).toEqual([
      'alpha',
      'beta',
      'zoo_bridge',
      'zoo_child',
      'zoo_key_in_second',
      'zoo_not_covered',
      'zoo_overlap',
      'zoo_pair',
      'zoo_surrogate',
      'zoo_ternary',
    ]);
  });

  it('returns every reason the enum declares, each on the table built to produce it', () => {
    const enumeration = enumerateBridges(zoo(), zooModel()).body;
    const reasons = new Map(enumeration.rows.map((row) => [row.table, row.reason]));
    expect(reasons.get('alpha')).toBe('no-foreign-key');
    expect(reasons.get('zoo_bridge')).toBe('composite-key-of-two-foreign-keys');
    expect(reasons.get('zoo_child')).toBe('single-foreign-key');
    // The single key column is carried by the second foreign key, so the surrogate test does not fire
    // and the union test is the one that decides.
    expect(reasons.get('zoo_key_in_second')).toBe('composite-key-not-covered');
    expect(reasons.get('zoo_not_covered')).toBe('composite-key-not-covered');
    expect(reasons.get('zoo_overlap')).toBe('foreign-keys-overlap');
    expect(reasons.get('zoo_pair')).toBe('same-table-pair');
    expect(reasons.get('zoo_surrogate')).toBe('surrogate-primary-key');
    expect(reasons.get('zoo_ternary')).toBe('three-or-more-foreign-keys');
  });

  it('counts one bridge in a catalogue built with one, and names its ends', () => {
    const enumeration = enumerateBridges(zoo(), zooModel()).body;
    expect(enumeration.bridges).toBe(1);
    const bridge = enumeration.rows.find((row) => row.verdict === 'bridge');
    expect(bridge?.table).toBe('zoo_bridge');
    // `alpha` sorts before `beta`, and the catalogue sorts its foreign keys by target, so which end is
    // `left` is a property of the catalogue rather than of the order the keys were declared in.
    expect([bridge?.left, bridge?.right]).toEqual(['alpha', 'beta']);
    expect(bridge?.links.map((link) => [link.table, link.columns, link.references])).toEqual([
      ['alpha', ['alpha_id'], ['id']],
      ['beta', ['beta_id'], ['id']],
    ]);
  });

  it('finds the junction table in a schema that has one, and leaves the rest as entities', () => {
    const enumeration = enumerateBridges(shop(), shopModel()).body;
    expect(enumeration.bridges).toBe(1);
    const bridge = enumeration.rows.find((row) => row.verdict === 'bridge');
    expect(bridge?.table).toBe('order_items');
    expect([bridge?.left, bridge?.right]).toEqual(['orders', 'products']);
    expect(enumeration.rows.filter((row) => row.verdict === 'bridge')).toHaveLength(1);
  });

  it('carries the rule that decided each row, and the snapshot it was decided against', () => {
    const model = zooModel();
    const enumeration = enumerateBridges(zoo(), model).body;
    for (const row of enumeration.rows) {
      expect(row.provenance.rules).toEqual([`bridge.${row.reason}`]);
      expect(row.provenance.snapshotId).toBe('zoo');
      expect(row.provenance.snapshotDigest).toBe(zoo().digest);
      expect(row.provenance.modelFingerprint).toBe(model.fingerprint);
    }
  });

  it('seals the enumeration itself with one rule and the model fingerprint', () => {
    const model = shopModel();
    const artefact = enumerateBridges(shop(), model);
    expect(artefact.provenance.rules).toEqual(['bridge.enumeration']);
    expect(artefact.provenance.modelFingerprint).toBe(model.fingerprint);
    expect(artefact.provenance.snapshotId).toBe('shop');
  });

  it('names one sentence per reason, and no reason without one', () => {
    expect(BRIDGE_REASONS).toHaveLength(Object.keys(BRIDGE_REASON_MEANING).length);
    for (const reason of BRIDGE_REASONS) expect(BRIDGE_REASON_MEANING[reason]).toMatch(/\S/);
  });
});
