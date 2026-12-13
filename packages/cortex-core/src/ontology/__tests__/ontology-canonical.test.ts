/**
 * One canonical serialisation, tested against the ways two spellings of the same value diverge.
 *
 * Every use of this module is a comparison that must not be fooled: a fingerprint, an evidence
 * signature, a byte-identity check on a locked entity. A comparison that is fooled fails *silently*
 * and in the safe-looking direction -- a tampered payload gets the old signature, a locked entity
 * looks unchanged -- so the cases here are chosen for the inputs that a naive `JSON.stringify`
 * collapses or confuses: key order, `-0` versus `0`, a `NaN` that becomes `null`, a `Date` that
 * becomes a string, an `undefined` that disappears from an object but becomes `null` in an array.
 */

import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../canonical.js';

describe('canonicalJson', () => {
  it('is stable across key orderings, at every depth', () => {
    const a = { b: 1, a: { d: [1, 2], c: 'x' } };
    const b = { a: { c: 'x', d: [1, 2] }, b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(canonicalJson(a)).toBe('{"a":{"c":"x","d":[1,2]},"b":1}');
  });

  it('orders keys by code point, not by locale', () => {
    // `localeCompare` puts 'ä' before 'z' in a German collation and after it in a Swedish one, so a
    // signature built on it would differ between two machines signing the same bytes.
    const value = { z: 1, ä: 2, A: 3, a: 4, '0': 5 };
    expect(canonicalJson(value)).toBe('{"0":5,"A":3,"a":4,"z":1,"ä":2}');
    expect(Object.keys(JSON.parse(canonicalJson(value)))).toEqual(['0', 'A', 'a', 'z', 'ä']);
  });

  it('renders both booleans as themselves', () => {
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson(false)).toBe('false');
    expect(canonicalJson({ t: true, f: false })).toBe('{"f":false,"t":true}');
  });

  it('keeps array order, because array order is content', () => {
    expect(canonicalJson([3, 1, 2])).not.toBe(canonicalJson([1, 2, 3]));
  });

  it('distinguishes null, false, 0 and the empty string', () => {
    const values: readonly unknown[] = [null, false, 0, '', [], {}];
    const rendered = values.map((value) => canonicalJson(value));
    expect(new Set(rendered).size).toBe(values.length);
  });

  it('refuses the values JSON would silently change', () => {
    // Each of these is a `JSON.stringify` footgun: NaN and Infinity become `null`, a Date becomes a
    // string that loses which field it was, and a BigInt throws with a message about serialisation
    // rather than about the payload.
    expect(() => canonicalJson({ at: Number.NaN })).toThrow(/non-finite/);
    expect(() => canonicalJson({ at: Number.POSITIVE_INFINITY })).toThrow(/non-finite/);
    expect(() => canonicalJson({ when: new Date(0) })).toThrow(/Date/);
    expect(() => canonicalJson({ big: 1n })).toThrow(/bigint/);
    expect(() => canonicalJson({ fn: () => 1 })).toThrow(/function/);
  });

  it('refuses a hole rather than dropping it', () => {
    // `JSON.stringify({a: undefined, b: 1})` is `{"b":1}`: two different payloads, one signature,
    // and the difference is the field the signer thought it was covering.
    expect(() => canonicalJson({ a: undefined, b: 1 })).toThrow(/undefined at \$\.a/);
    expect(() => canonicalJson([1, undefined])).toThrow(/\$\[1\]/);
  });

  it('refuses a cycle and names where it closed', () => {
    const node: Record<string, unknown> = { id: 'x' };
    node.self = node;
    expect(() => canonicalJson(node)).toThrow(/cycle at \$\.self/);
  });

  it('names the path of the offending value, not just the file', () => {
    expect(() => canonicalJson({ a: [{ b: Number.NaN }] })).toThrow(/\$\.a\[0\]\.b/);
  });

  it('produces no whitespace and no escaping it does not have to', () => {
    expect(canonicalJson({ a: 'é/ü' })).toBe('{"a":"é/ü"}');
    expect(canonicalJson('tab\there')).toBe('"tab\\there"');
  });

  it('renders -0 as 0, because JSON has one zero', () => {
    expect(canonicalJson(-0)).toBe('0');
  });

  it('accepts a string that merely looks like structure', () => {
    expect(canonicalJson('{"a":1}')).toBe('"{\\"a\\":1}"');
  });
});
