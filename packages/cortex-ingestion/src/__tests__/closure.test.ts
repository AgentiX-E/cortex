/**
 * Gate 3 through the ingestion seam: the OWL 2 RL closure over declared quads with the seed and
 * closure addresses side by side, the truncated-run refusal said by name, and the document diff a
 * change plan is read from.
 *
 * The closure assertions are the properties a later gate or a change plan depends on: the set, not
 * the input order, decides both fingerprints; the closure is reported even when it carries an
 * inconsistency witness; and a run that compared only a prefix of the datatype pairs is refused
 * under `refuse` with the kernel's own reason.
 */

import { describe, expect, it } from 'vitest';

import {
  OWL,
  RDF,
  RDFS,
  RL_TRUNCATION_REFUSAL_REASON,
  XSD,
  fingerprintQuads,
  iri,
  literal,
  quadKey,
} from '@agentix-e/cortex-core/ontology';
import type { OntologyDocument, Quad } from '@agentix-e/cortex-core/ontology';

import { diffDeclaredDocuments, materializeDeclaredClosure } from '../assembly/closure.js';

const SUBCLASS = iri(`${RDFS}subClassOf`);
const TYPE = iri(`${RDF}type`);
const DISJOINT = iri(`${OWL}disjointWith`);

const A = iri('urn:onto:A');
const B = iri('urn:onto:B');
const C = iri('urn:onto:C');
const X = iri('urn:ex:x');

const SEED: readonly Quad[] = [
  { s: A, p: SUBCLASS, o: B },
  { s: B, p: SUBCLASS, o: C },
  { s: X, p: TYPE, o: A },
];

/** Two same-datatype literals: the `dt-diff` pair the datatype bound caps. */
const PAIR: readonly Quad[] = [
  { s: iri('urn:onto:i'), p: iri('urn:onto:p'), o: literal('a') },
  { s: iri('urn:onto:i'), p: iri('urn:onto:p'), o: literal('b') },
];

describe('materializeDeclaredClosure', () => {
  it('materialises the RL fixpoint with the seed address beside the closure address', () => {
    const outcome = materializeDeclaredClosure(SEED, { onTruncated: 'report' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { seedFingerprint, closure } = outcome.assembly;
    expect(seedFingerprint).toBe(fingerprintQuads(SEED));
    expect(seedFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(closure.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(closure.fingerprint).not.toBe(seedFingerprint);
    expect(closure.reachedFixpoint).toBe(true);
    const derived = new Set(closure.derived.map(quadKey));
    expect(derived.has(quadKey({ s: A, p: SUBCLASS, o: C }))).toBe(true);
    expect(derived.has(quadKey({ s: X, p: TYPE, o: B }))).toBe(true);
    expect(derived.has(quadKey({ s: X, p: TYPE, o: C }))).toBe(true);
    // `derived` is exactly the closure minus its seed, and the closure is the canonical union.
    expect(closure.derived).toHaveLength(closure.quads.length - new Set(SEED.map(quadKey)).size);
  });

  it('is a function of the set: a reordered and duplicated seed yields identical fingerprints', () => {
    const first = materializeDeclaredClosure(SEED, { onTruncated: 'report' });
    const second = materializeDeclaredClosure([SEED[2]!, SEED[0]!, SEED[0]!, SEED[1]!], {
      onTruncated: 'report',
    });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.assembly.seedFingerprint).toBe(first.assembly.seedFingerprint);
    expect(second.assembly.closure.fingerprint).toBe(first.assembly.closure.fingerprint);
    expect(second.assembly.closure.quads).toEqual(first.assembly.closure.quads);
  });

  it('keeps a truncated datatype pair reading visible under report', () => {
    const outcome = materializeDeclaredClosure(PAIR, {
      onTruncated: 'report',
      datatypePairLimit: 0,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.assembly.closure.datatypePairs).toEqual({
      compared: 0,
      limit: 0,
      truncated: true,
    });
  });

  it('refuses a truncated run under refuse with the kernel reason', () => {
    const outcome = materializeDeclaredClosure(PAIR, {
      onTruncated: 'refuse',
      datatypePairLimit: 0,
    });
    expect(outcome).toEqual({ ok: false, reason: RL_TRUNCATION_REFUSAL_REASON });
  });

  it('reports inconsistency witnesses on a closure that still materialises', () => {
    const outcome = materializeDeclaredClosure(
      [
        { s: X, p: TYPE, o: A },
        { s: X, p: TYPE, o: B },
        { s: A, p: DISJOINT, o: B },
      ],
      { onTruncated: 'report' },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.assembly.closure.inconsistencies.map((witness) => witness.ruleId)).toEqual([
      'cax-dw',
    ]);
  });
});

const BASE: OntologyDocument = {
  id: 'urn:onto:enzyme',
  classes: [
    { id: 'urn:onto:Enzyme', label: 'Enzyme', subClassOf: ['urn:onto:Protein'] },
    { id: 'urn:onto:Protein', label: 'Protein' },
  ],
  properties: [
    {
      id: 'urn:onto:mass',
      kind: 'datatype',
      domain: 'urn:onto:Enzyme',
      range: `${XSD}double`,
      maxCount: 1,
    },
  ],
};

const NEXT: OntologyDocument = {
  id: 'urn:onto:enzyme',
  classes: [
    {
      id: 'urn:onto:Enzyme',
      label: 'Catalyst',
      subClassOf: ['urn:onto:Protein', 'urn:onto:Substrate'],
    },
    { id: 'urn:onto:Protein', label: 'Protein' },
    { id: 'urn:onto:Substrate', label: 'Substrate' },
  ],
  properties: [
    {
      id: 'urn:onto:mass',
      kind: 'datatype',
      domain: 'urn:onto:Enzyme',
      range: `${XSD}double`,
      maxCount: 2,
    },
    {
      id: 'urn:onto:hasSubstrate',
      kind: 'object',
      domain: 'urn:onto:Enzyme',
      range: 'urn:onto:Substrate',
      required: true,
    },
  ],
};

describe('diffDeclaredDocuments', () => {
  it('names both compiled versions and lists the changes in the kernel order', () => {
    const diff = diffDeclaredDocuments(BASE, NEXT);
    expect(diff.from).toMatch(/^[0-9a-f]{64}$/);
    expect(diff.to).toMatch(/^[0-9a-f]{64}$/);
    expect(diff.to).not.toBe(diff.from);
    expect(diff.changes.map((change) => change.kind)).toEqual([
      'class-added',
      'class-relabelled',
      'superclass-set',
      'property-added',
      'property-replaced',
    ]);
    expect(diff.changes[0]).toMatchObject({
      class: { id: 'urn:onto:Substrate', label: 'Substrate' },
    });
    expect(diff.changes[1]).toMatchObject({ id: 'urn:onto:Enzyme', label: 'Catalyst' });
    expect(diff.changes[2]).toMatchObject({
      id: 'urn:onto:Enzyme',
      subClassOf: ['urn:onto:Protein', 'urn:onto:Substrate'],
    });
    expect(diff.changes[3]).toMatchObject({
      property: { id: 'urn:onto:hasSubstrate', kind: 'object' },
    });
    expect(diff.changes[4]).toMatchObject({ property: { id: 'urn:onto:mass', maxCount: 2 } });
  });

  it('reports no changes and one fingerprint for a document diffed against itself', () => {
    const diff = diffDeclaredDocuments(BASE, BASE);
    expect(diff.changes).toEqual([]);
    expect(diff.from).toBe(diff.to);
  });
});
