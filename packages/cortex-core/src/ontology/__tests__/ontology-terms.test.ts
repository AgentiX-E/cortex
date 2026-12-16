/**
 * The ordering contract, and the three ways it can be broken.
 *
 * The cases are chosen for the failures that produce equal-looking output rather than an error:
 * a comparator that agrees below the BMP and disagrees above it, a canonicaliser that dedupes by
 * first occurrence, and a blank node whose label depends on how many blanks came before it. Each of
 * those passes a casual reading of the output and fails a byte comparison, which is the only
 * comparison this layer's fingerprints are built on.
 */

import { describe, expect, it } from 'vitest';

import {
  RDF,
  blankFrom,
  canonicalQuads,
  codePointCompare,
  dirLangLiteral,
  fingerprintQuads,
  iri,
  literal,
  quadKey,
  termKey,
  tripleTerm,
  type Quad,
} from '../terms.js';

const EX = 'https://example.test/';

describe('codePointCompare', () => {
  it('orders by code point above the BMP, where UTF-16 units order differently', () => {
    // U+FF5E (FULLWIDTH TILDE) is one code unit; U+1F600 (GRINNING FACE) is a surrogate pair whose
    // high half, 0xD83D, sorts *below* 0xFF5E as a code unit and *above* it as a code point.
    const tilde = '\uFF5E';
    const grin = '\u{1F600}';
    expect(codePointCompare(tilde, grin)).toBe(-1);
    expect(codePointCompare(grin, tilde)).toBe(1);
    // The engine's own ordering disagrees, which is the defect this function exists to avoid.
    expect([grin, tilde].sort()[0]).toBe(grin);
  });

  it('returns 0 only for equal strings, and orders a prefix before its extension', () => {
    expect(codePointCompare('abc', 'abc')).toBe(0);
    expect(codePointCompare('abc', 'abcd')).toBe(-1);
    expect(codePointCompare('abcd', 'abc')).toBe(1);
    expect(codePointCompare('', 'a')).toBe(-1);
  });
});

describe('term keys', () => {
  it('tags each kind, so an IRI and a blank with one name cannot collide', () => {
    expect(termKey(iri('_:b1'))).toBe('I<_:b1>');
    expect(termKey({ kind: 'blank', label: 'b1' })).toBe('B_:b1');
    expect(termKey(literal('b1'))).toBe('L"b1"^^<http://www.w3.org/2001/XMLSchema#string>');
    expect(termKey(iri('_:b1'))).not.toBe(termKey({ kind: 'blank', label: 'b1' }));
  });

  it('carries the datatype in the key, so "1"^^xsd:int is not "1"^^xsd:string', () => {
    const asInt = literal('1', 'http://www.w3.org/2001/XMLSchema#int');
    const asString = literal('1');
    expect(termKey(asInt)).not.toBe(termKey(asString));
  });

  it('spells a quad as three keys, and the spelling cannot be ambiguous', () => {
    const quad: Quad = { s: iri(`${EX}a`), p: iri(`${EX}p`), o: literal('x y') };
    expect(quadKey(quad)).toBe(
      `I<${EX}a> I<${EX}p> L"x y"^^<http://www.w3.org/2001/XMLSchema#string>`,
    );
  });
});

describe('canonicalQuads', () => {
  const a: Quad = { s: iri(`${EX}a`), p: iri(`${EX}p`), o: iri(`${EX}b`) };
  const b: Quad = { s: iri(`${EX}a`), p: iri(`${EX}p`), o: iri(`${EX}c`) };
  const c: Quad = { s: iri(`${EX}Z`), p: iri(`${EX}p`), o: iri(`${EX}a`) };

  it('sorts and collapses duplicates, and the result does not depend on input order', () => {
    const forward = canonicalQuads([a, b, c, a]);
    const backward = canonicalQuads([a, c, b, a]);
    expect(forward.map(quadKey)).toEqual(backward.map(quadKey));
    expect(forward).toHaveLength(3);
  });

  it('keeps the minimum of two equal quads, not the first one seen', () => {
    // Same key, different object identity: the dedupe must be on the key, and the survivor must be
    // the one the comparator ranks first -- which is what makes the output a function of the set.
    const shifted = { ...a };
    expect(canonicalQuads([a, shifted])).toHaveLength(1);
    expect(quadKey(canonicalQuads([shifted, a])[0] as Quad)).toBe(quadKey(a));
  });

  it('orders a blank node by its label, not by its position', () => {
    const one: Quad = { s: { kind: 'blank', label: 'b' }, p: iri(`${EX}p`), o: iri(`${EX}x`) };
    const two: Quad = { s: { kind: 'blank', label: 'a' }, p: iri(`${EX}p`), o: iri(`${EX}x`) };
    expect(canonicalQuads([one, two])[0]).toEqual(two);
  });

  it('is a total order: sorting the same set twice gives the same list', () => {
    expect(canonicalQuads([a, b, c]).map(quadKey)).toEqual(canonicalQuads([c, b, a]).map(quadKey));
    // `ex:Z` sorts before `ex:a` by code point: an upper-case letter precedes a lower-case one, and
    // a test that assumed otherwise would encode the engine's habit instead of the standard.
    expect(canonicalQuads([a, b, c])[0]).toEqual(c);
  });
});

describe('fingerprints', () => {
  const quads: readonly Quad[] = [
    { s: iri(`${EX}a`), p: iri(`${EX}p`), o: iri(`${EX}b`) },
    { s: iri(`${EX}b`), p: iri(`${EX}p`), o: literal('2') },
  ];

  it('is a function of the set, not of the order or the duplication', () => {
    expect(fingerprintQuads(quads)).toBe(fingerprintQuads([...quads].reverse()));
    expect(fingerprintQuads(quads)).toBe(fingerprintQuads([...quads, ...quads]));
  });

  it('changes when one literal changes, including only its datatype', () => {
    const other = [{ ...quads[0] } as Quad, { ...quads[1], o: literal('3') } as Quad];
    expect(fingerprintQuads(other)).not.toBe(fingerprintQuads(quads));
    const retyped = [
      { ...quads[0] } as Quad,
      { ...quads[1], o: literal('2', 'http://www.w3.org/2001/XMLSchema#int') } as Quad,
    ];
    expect(fingerprintQuads(retyped)).not.toBe(fingerprintQuads(quads));
  });

  it('is 64 hex characters, so it can be compared as a string', () => {
    expect(fingerprintQuads(quads)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('blankFrom', () => {
  it('derives the label from content and is stable across calls', () => {
    expect(blankFrom('shape', 'a')).toEqual(blankFrom('shape', 'a'));
    expect(blankFrom('shape', 'a').label).toBe(blankFrom('shape', 'a').label);
    expect(blankFrom('shape', 'a').label).toHaveLength(8);
  });

  it('separates parts, so a join of two parts cannot equal a join of one', () => {
    expect(blankFrom('ab').label).not.toBe(blankFrom('a', 'b').label);
  });
});

describe('RDF 1.2 term identity', () => {
  it('gives a triple term a canonical spelling that includes its three parts', () => {
    const term = tripleTerm(iri(`${EX}a`), iri(`${EX}p`), literal('1'));
    expect(termKey(term)).toBe(
      `T(<<I<${EX}a> I<${EX}p> L"1"^^<http://www.w3.org/2001/XMLSchema#string>>>)`,
    );
  });

  it('separates directional language tags from each other and from plain language tags', () => {
    const ltr = dirLangLiteral('A', 'ar', 'ltr');
    const rtl = dirLangLiteral('A', 'ar', 'rtl');
    const plain = {
      kind: 'literal' as const,
      value: 'A',
      datatype: `${RDF}langString`,
      language: 'ar',
    };
    expect(new Set([termKey(ltr), termKey(rtl), termKey(plain)]).size).toBe(3);
    expect(termKey(ltr)).toContain('@ar--ltr');
  });
});
