/**
 * Predicate partitioning: lossless, ordered, frozen, and a subset claim rather than an equivalence.
 *
 * The census sums to the relevant slice, not to the input; both slices together are the input as a
 * multiset (duplicates included); and the slices are sorted by the canonical quad key so reversing
 * the input changes nothing. A non-IRI predicate is keyed by its `termKey` so it cannot collide with
 * an IRI of the same text.
 */

import { describe, expect, it } from 'vitest';

import { partitionByPredicate } from '../index.js';
import { iri, literal, type Quad } from '../terms.js';

const EX = 'https://example.test/';
const TYPE = iri(`${EX}type`);
const CALLS = iri(`${EX}calls`);
const NAME = iri(`${EX}name`);
const A = iri(`${EX}a`);
const B = iri(`${EX}b`);
const C = iri(`${EX}c`);

const QUADS: readonly Quad[] = [
  { s: A, p: TYPE, o: B },
  { s: A, p: CALLS, o: B },
  { s: B, p: NAME, o: literal('bee') },
  { s: B, p: CALLS, o: C },
  { s: A, p: TYPE, o: B },
];

const RELEVANT = new Set([`${EX}type`, `${EX}calls`]);

describe('partitionByPredicate', () => {
  it('splits into relevant and irrelevant slices with a relevant-only census', () => {
    const part = partitionByPredicate(QUADS, RELEVANT);
    expect(part.relevant).toHaveLength(4);
    expect(part.irrelevant).toHaveLength(1);
    expect(part.irrelevant[0]?.p).toEqual(NAME);
    expect(part.census).toEqual({ [`${EX}calls`]: 2, [`${EX}type`]: 2 });
  });

  it('is lossless as a multiset and ignores input order', () => {
    const forward = partitionByPredicate(QUADS, RELEVANT);
    const backward = partitionByPredicate([...QUADS].reverse(), RELEVANT);
    expect(forward).toEqual(backward);
    expect([...forward.relevant, ...forward.irrelevant]).toHaveLength(QUADS.length);
    const keys = [...forward.relevant, ...forward.irrelevant].map(
      (q) => `${q.s.kind}:${q.p.kind}:${q.o.kind}`,
    );
    expect(keys.sort()).toEqual(QUADS.map((q) => `${q.s.kind}:${q.p.kind}:${q.o.kind}`).sort());
    expect(Object.isFrozen(forward)).toBe(true);
    expect(Object.isFrozen(forward.relevant)).toBe(true);
    expect(Object.isFrozen(forward.irrelevant)).toBe(true);
    expect(Object.isFrozen(forward.census)).toBe(true);
  });

  it('puts everything in one slice when the set is empty or covers all predicates', () => {
    const none = partitionByPredicate(QUADS, new Set());
    expect(none.relevant).toEqual([]);
    expect(none.irrelevant).toHaveLength(QUADS.length);
    expect(none.census).toEqual({});

    const all = partitionByPredicate(QUADS, new Set([`${EX}type`, `${EX}calls`, `${EX}name`]));
    expect(all.irrelevant).toEqual([]);
    expect(all.relevant).toHaveLength(QUADS.length);
    expect(all.census).toEqual({ [`${EX}calls`]: 2, [`${EX}name`]: 1, [`${EX}type`]: 2 });
  });

  it('keys a non-IRI predicate by termKey', () => {
    const odd: Quad = { s: A, p: literal(`${EX}p`), o: B };
    const part = partitionByPredicate(
      [odd],
      new Set([`L"${EX}p"^^<http://www.w3.org/2001/XMLSchema#string>`]),
    );
    expect(part.relevant).toHaveLength(1);
    expect(part.census).toEqual({
      [`L"${EX}p"^^<http://www.w3.org/2001/XMLSchema#string>`]: 1,
    });
    const empty = partitionByPredicate([], new Set());
    expect(empty).toEqual({ relevant: [], irrelevant: [], census: {} });
  });
});
