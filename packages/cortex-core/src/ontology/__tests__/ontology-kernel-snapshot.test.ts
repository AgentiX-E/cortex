/**
 * The snapshot value: canonical folds, conflicts, quarantine, derived edges, gates and incremental merge.
 *
 * Every assertion is about a property that a store-backed implementation would have to earn: input
 * order and chunk size cannot move the fingerprint, a disagreeing body folds to the canonical smaller
 * one with the losers recorded, and a dangling link is either refused or quarantined — never dropped
 * silently.
 */

import { describe, expect, it } from 'vitest';

import {
  buildGraphSnapshot,
  canonicalJson,
  gateGraph,
  gateRows,
  graphIndex,
  mergeSnapshots,
  sha256Hex,
  type GraphSnapshot,
  type SnapshotRecord,
} from '../index.js';

const RECORDS = [
  {
    type: 'person',
    pk: 'p1',
    fields: { name: 'Ada', city: 'Suzhou', age: 36 },
    links: [{ relation: 'worksAt', target: 'org/acme' }],
  },
  { type: 'person', pk: 'p2', fields: { name: 'Bob', city: 'Suzhou', age: 41 } },
  { type: 'org', pk: 'acme', fields: { name: 'Acme' } },
];

function built(records: unknown = RECORDS, options = {}): GraphSnapshot {
  const reading = buildGraphSnapshot(records, options);
  if (!reading.ok) throw new Error(reading.code);
  return reading.snapshot;
}

describe('canonical build', () => {
  it('gives one fingerprint for reversed input and any chunk size', () => {
    const forward = built(RECORDS, { chunkSize: 1 });
    const backward = built([...RECORDS].reverse(), { chunkSize: 2 });
    expect(backward.fingerprint).toBe(forward.fingerprint);
    expect(forward.chunks).toHaveLength(3);
    expect(backward.chunks.map((chunk) => chunk.length)).toEqual([2, 1]);
    expect(forward.records.map((record) => record.id)).toEqual([
      'org/acme',
      'person/p1',
      'person/p2',
    ]);
    expect(forward.records[1]?.fields).toEqual({ name: 'Ada', city: 'Suzhou', age: 36 });
    expect(Object.isFrozen(forward.records)).toBe(true);
    expect(Object.isFrozen(forward.records[1]?.fields)).toBe(true);
  });

  it('folds (type, pk) into a count and keeps the canonical smaller body on conflict', () => {
    const duplicate = { type: 'person', pk: 'p1', fields: { name: 'Ada' } };
    const other = { type: 'person', pk: 'p1', fields: { name: 'Ada', age: 36 } };
    const snapshot = built([duplicate, other, duplicate]);
    expect(snapshot.folds['person/p1']).toBe(3);
    const keptCanonical = canonicalJson({
      id: 'person/p1',
      type: 'person',
      pk: 'p1',
      fields: { name: 'Ada' },
      links: [],
    });
    const droppedCanonical = canonicalJson({
      id: 'person/p1',
      type: 'person',
      pk: 'p1',
      fields: { name: 'Ada', age: 36 },
      links: [],
    });
    const smaller = [keptCanonical, droppedCanonical].sort()[0] as string;
    expect(snapshot.conflicts).toHaveLength(1);
    expect(snapshot.conflicts[0]?.kept).toBe(smaller);
    expect(snapshot.conflicts[0]?.dropped).toHaveLength(1);
    expect(snapshot.records).toHaveLength(1);
  });

  it('treats identical duplicates as a count without a conflict', () => {
    const record = { type: 'person', pk: 'p1', fields: { name: 'Ada' } };
    const snapshot = built([record, record]);
    expect(snapshot.folds['person/p1']).toBe(2);
    expect(snapshot.conflicts).toEqual([]);
  });

  it('deduplicates identical links and orders them canonically', () => {
    const record = {
      type: 'person',
      pk: 'p1',
      links: [
        { relation: 'knows', target: 'person/p2' },
        { relation: 'knows', target: 'person/p2' },
        { relation: 'knows', target: 'org/acme' },
        { relation: 'worksAt', target: 'org/acme' },
      ],
    };
    const snapshot = built([record, { type: 'person', pk: 'p2' }, { type: 'org', pk: 'acme' }]);
    expect(snapshot.records.find((entry) => entry.id === 'person/p1')?.links).toEqual([
      { relation: 'knows', target: 'org/acme' },
      { relation: 'knows', target: 'person/p2' },
      { relation: 'worksAt', target: 'org/acme' },
    ]);
  });

  it('derives same-location edges and honours declared rules and types', () => {
    const snapshot = built(RECORDS);
    expect(snapshot.derived).toEqual([
      { relation: 'same-location', from: 'person/p1', to: 'person/p2' },
    ]);
    const custom = built([...RECORDS, { type: 'org', pk: 'beta', fields: { city: 'Suzhou' } }], {
      derive: [
        { field: 'city', relation: 'same-city', types: ['person'] },
        { field: 'age', relation: 'same-age' },
      ],
    });
    expect(custom.derived).toEqual([{ relation: 'same-city', from: 'person/p1', to: 'person/p2' }]);
  });

  it('refuses a non-list, a bad chunk size and malformed records by default', () => {
    expect(buildGraphSnapshot('nope', {})).toEqual({ ok: false, code: 'not-a-record-list' });
    expect(buildGraphSnapshot([], { chunkSize: 0 })).toEqual({ ok: false, code: 'bad-chunk-size' });
    expect(buildGraphSnapshot([], { chunkSize: 1.5 })).toEqual({
      ok: false,
      code: 'bad-chunk-size',
    });
    const malformed: unknown[] = [
      null,
      [],
      { type: 'Person!', pk: 'p1' },
      { type: 'person', pk: 'p 1' },
      { type: 'person', pk: 'p1', fields: [] },
      { type: 'person', pk: 'p1', fields: { bad: Number.NaN } },
      { type: 'person', pk: 'p1', links: 'nope' },
      { type: 'person', pk: 'p1', links: [null] },
      { type: 'person', pk: 'p1', links: [{ relation: '', target: 'x' }] },
      { type: 'person', pk: 'p1', links: [{ relation: 'r', target: '' }] },
    ];
    for (const entry of malformed) {
      expect(buildGraphSnapshot([entry], {})).toEqual({ ok: false, code: 'malformed-record' });
    }
  });

  it('refuses a dangling link by default and quarantines to a fixpoint when asked', () => {
    const dangling = [
      { type: 'person', pk: 'p1', links: [{ relation: 'knows', target: 'person/missing' }] },
    ];
    expect(buildGraphSnapshot(dangling, {})).toEqual({ ok: false, code: 'dangling-link' });
    const chain = [
      { type: 'person', pk: 'p1', links: [{ relation: 'knows', target: 'person/p2' }] },
      { type: 'person', pk: 'p2', links: [{ relation: 'knows', target: 'person/missing' }] },
      { type: 'person', pk: 'p3' },
    ];
    const quarantined = built([...chain, { type: 'bad!', pk: 'x' }], { quarantine: true });
    expect(quarantined.quarantined).toBe(3);
    expect(quarantined.records.map((record) => record.id)).toEqual(['person/p3']);
  });
});

describe('multiple edges and inbound ordering', () => {
  it('orders derived edges across relation, source and target', () => {
    const records = [
      { type: 'person', pk: 'p1', fields: { city: 'X' } },
      { type: 'person', pk: 'p2', fields: { city: 'X' } },
      { type: 'person', pk: 'p3', fields: { city: 'X' } },
      { type: 'person', pk: 'p4', fields: { city: 'Y' } },
      { type: 'person', pk: 'p5', fields: { city: 'Y' } },
    ];
    const snapshot = built(records, {
      derive: [
        { field: 'city', relation: 'same-city' },
        { field: 'city', relation: 'also-city' },
      ],
    });
    expect(snapshot.derived.filter((edge) => edge.relation === 'same-city')).toEqual([
      { relation: 'same-city', from: 'person/p1', to: 'person/p2' },
      { relation: 'same-city', from: 'person/p1', to: 'person/p3' },
      { relation: 'same-city', from: 'person/p2', to: 'person/p3' },
      { relation: 'same-city', from: 'person/p4', to: 'person/p5' },
    ]);
  });

  it('sorts an inbound link list with more than one source', () => {
    const snapshot = built([
      { type: 'person', pk: 'p2', links: [{ relation: 'worksAt', target: 'org/acme' }] },
      { type: 'person', pk: 'p1', links: [{ relation: 'worksAt', target: 'org/acme' }] },
      { type: 'org', pk: 'acme' },
    ]);
    const index = graphIndex(snapshot);
    expect(index.inbound.get('org/acme')).toEqual([
      { from: 'person/p1', relation: 'worksAt' },
      { from: 'person/p2', relation: 'worksAt' },
    ]);
  });
});

describe('index and gates', () => {
  it('indexes records by identity, type, outgoing and inbound links', () => {
    const snapshot = built(RECORDS);
    const index = graphIndex(snapshot);
    expect(index.byId.get('person/p1')?.pk).toBe('p1');
    expect(index.byId.get('missing/1')).toBeUndefined();
    expect(index.idsByType.get('person')).toEqual(['person/p1', 'person/p2']);
    expect(index.idsByType.get('org')).toEqual(['org/acme']);
    expect(index.out.get('person/p1')).toEqual([{ relation: 'worksAt', target: 'org/acme' }]);
    expect(index.inbound.get('org/acme')).toEqual([{ from: 'person/p1', relation: 'worksAt' }]);
    expect(index.inbound.get('person/p1')).toBeUndefined();
  });

  it('verifies a snapshot digest and its links, naming each failure', () => {
    const snapshot = built(RECORDS);
    expect(gateGraph(snapshot)).toEqual({ ok: true });
    expect(gateGraph(null as unknown as GraphSnapshot)).toEqual({
      ok: false,
      code: 'not-a-snapshot',
    });
    expect(gateGraph({ ...snapshot, records: 'nope' } as unknown as GraphSnapshot)).toEqual({
      ok: false,
      code: 'not-a-snapshot',
    });
    expect(gateGraph({ ...snapshot, records: [] })).toEqual({
      ok: false,
      code: 'snapshot-digest-mismatch',
    });
    const record: SnapshotRecord = {
      id: 'person/p1',
      type: 'person',
      pk: 'p1',
      fields: {},
      links: [{ relation: 'knows', target: 'person/missing' }],
    };
    const folds = { 'person/p1': 1 };
    const fingerprint = sha256Hex(
      canonicalJson({ records: [record], folds: [['person/p1', 1]], derived: [] }),
    );
    const dangling: GraphSnapshot = {
      fingerprint,
      records: [record],
      chunks: [[record]],
      folds,
      conflicts: [],
      quarantined: 0,
      derived: [],
    };
    expect(gateGraph(dangling)).toEqual({ ok: false, code: 'dangling-link' });
  });

  it('gates result rows against the snapshot', () => {
    const snapshot = built(RECORDS);
    expect(gateRows([{ id: 'person/p1', name: 'Ada' }], snapshot)).toEqual({ ok: true });
    expect(gateRows('nope', snapshot)).toEqual({ ok: false, code: 'not-rows' });
    expect(gateRows([null], snapshot)).toEqual({ ok: false, code: 'row-outside-snapshot' });
    expect(gateRows([{ name: 'Ada' }], snapshot)).toEqual({
      ok: false,
      code: 'row-outside-snapshot',
    });
    expect(gateRows([{ id: 'person/missing' }], snapshot)).toEqual({
      ok: false,
      code: 'row-outside-snapshot',
    });
  });
});

describe('incremental merge', () => {
  it('equals a build over the concatenation and carries quarantine forward', () => {
    const base = built([RECORDS[1], RECORDS[2]], { quarantine: true });
    const extra = [RECORDS[0]];
    const merged = mergeSnapshots(base, extra, { chunkSize: 2 });
    const direct = built([RECORDS[1], RECORDS[2], RECORDS[0]], { chunkSize: 2 });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.snapshot.fingerprint).toBe(direct.fingerprint);
    const dirty = built([{ type: 'bad!', pk: 'x' }, RECORDS[1]], { quarantine: true });
    expect(dirty.quarantined).toBe(1);
    const mergedDirty = mergeSnapshots(dirty, [], { quarantine: true });
    expect(mergedDirty.ok).toBe(true);
    if (mergedDirty.ok) expect(mergedDirty.snapshot.quarantined).toBe(1);
  });

  it('refuses a non-snapshot and propagates a build refusal', () => {
    expect(mergeSnapshots(null as unknown as GraphSnapshot, [], {})).toEqual({
      ok: false,
      code: 'not-a-snapshot',
    });
    const base = built(RECORDS);
    expect(mergeSnapshots(base, 'nope', {})).toEqual({ ok: false, code: 'not-a-record-list' });
  });
});
