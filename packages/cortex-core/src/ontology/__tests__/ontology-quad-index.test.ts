/**
 * The index, at the shapes a rule engine actually asks for.
 *
 * A rule body is a conjunction, and the three interesting questions are: does a fully unconstrained
 * pattern return everything, does a bounded one return a subsequence of canonical order, and does a
 * pattern naming a term that is absent return empty rather than throwing. The fourth is the one that
 * decides whether a closure is reproducible — two indexes built from the same quads in different
 * orders must answer identically — so it is asserted directly rather than inferred.
 */

import { describe, expect, it } from 'vitest';

import { indexQuads } from '../quad-index.js';
import { iri, literal, type Quad } from '../terms.js';

const EX = 'https://example.test/';
const P = iri(`${EX}p`);
const Q = iri(`${EX}q`);

const ALPHA: Quad = { s: iri(`${EX}alpha`), p: P, o: iri(`${EX}beta`) };
const GAMMA: Quad = { s: iri(`${EX}alpha`), p: Q, o: literal('2') };
const DELTA: Quad = { s: iri(`${EX}delta`), p: P, o: iri(`${EX}beta`) };

describe('indexQuads', () => {
  it('collapses duplicates and reports the distinct size', () => {
    expect(indexQuads([ALPHA, ALPHA, GAMMA]).size).toBe(2);
    expect(indexQuads([]).size).toBe(0);
  });

  it('answers identically for both input orders', () => {
    const forward = indexQuads([ALPHA, GAMMA, DELTA]);
    const backward = indexQuads([DELTA, GAMMA, ALPHA]);
    expect(forward.quads).toEqual(backward.quads);
  });

  it('returns everything for an unconstrained pattern', () => {
    expect(indexQuads([ALPHA, GAMMA, DELTA]).match({})).toHaveLength(3);
    expect(indexQuads([]).match({})).toEqual([]);
  });

  it('filters on one bound position, and an absent term yields nothing', () => {
    const index = indexQuads([ALPHA, GAMMA, DELTA]);
    expect(index.match({ p: P })).toHaveLength(2);
    expect(index.match({ s: iri(`${EX}alpha`) })).toHaveLength(2);
    expect(index.match({ o: iri(`${EX}beta`) })).toHaveLength(2);
    expect(index.match({ s: iri(`${EX}missing`) })).toEqual([]);
    expect(index.match({ p: iri(`${EX}missing`) })).toEqual([]);
    expect(index.match({ o: iri(`${EX}missing`) })).toEqual([]);
  });

  it('filters on two and three bound positions', () => {
    const index = indexQuads([ALPHA, GAMMA, DELTA]);
    expect(index.match({ s: iri(`${EX}alpha`), p: P })).toHaveLength(1);
    expect(index.match({ s: iri(`${EX}alpha`), p: Q })).toHaveLength(1);
    // Two positions that are each present but never together: the conjunction is empty, which is
    // the case a join engine gets wrong by intersecting candidate lists without rechecking.
    expect(index.match({ s: iri(`${EX}alpha`), p: P, o: literal('2') })).toEqual([]);
    expect(index.match({ s: iri(`${EX}alpha`), p: P, o: iri(`${EX}beta`) })).toHaveLength(1);
  });

  it('rechecks the bound subject when the predicate posting is the smaller candidate set', () => {
    // `A` has three quads, `p` has two: the planner takes the predicate list and must filter the
    // one candidate whose subject is not `A`. A planner that trusted its smallest list would return
    // a quad the pattern excludes, which is the classic conjunction bug.
    const index = indexQuads([
      { s: iri(`${EX}a`), p: P, o: iri(`${EX}x`) },
      { s: iri(`${EX}a`), p: Q, o: iri(`${EX}y`) },
      { s: iri(`${EX}a`), p: iri(`${EX}r`), o: iri(`${EX}z`) },
      { s: iri(`${EX}b`), p: P, o: iri(`${EX}w`) },
    ]);
    const matched = index.match({ s: iri(`${EX}a`), p: P });
    expect(matched).toHaveLength(1);
    expect(matched[0]?.s).toEqual(iri(`${EX}a`));
  });

  it('returns objects and subjects in canonical order', () => {
    const twoObjects: Quad[] = [
      { s: iri(`${EX}s`), p: P, o: iri(`${EX}zulu`) },
      { s: iri(`${EX}s`), p: P, o: iri(`${EX}alpha`) },
    ];
    const objects = indexQuads(twoObjects).objectsOf(iri(`${EX}s`), P);
    expect(objects.map((term) => (term.kind === 'iri' ? term.value : ''))).toEqual([
      `${EX}alpha`,
      `${EX}zulu`,
    ]);
    const subjects = indexQuads([
      { s: iri(`${EX}zulu`), p: P, o: iri(`${EX}o`) },
      { s: iri(`${EX}alpha`), p: P, o: iri(`${EX}o`) },
    ]).subjectsOf(P, iri(`${EX}o`));
    expect(subjects.map((term) => (term.kind === 'iri' ? term.value : ''))).toEqual([
      `${EX}alpha`,
      `${EX}zulu`,
    ]);
  });

  it('returns nothing for an object or subject that is not there', () => {
    const index = indexQuads([ALPHA]);
    expect(index.objectsOf(iri(`${EX}missing`), P)).toEqual([]);
    expect(index.subjectsOf(P, iri(`${EX}missing`))).toEqual([]);
  });

  it('answers has() by value, not by identity', () => {
    const index = indexQuads([ALPHA]);
    expect(index.has({ ...ALPHA })).toBe(true);
    expect(index.has({ ...ALPHA, o: iri(`${EX}other`) })).toBe(false);
  });
});
