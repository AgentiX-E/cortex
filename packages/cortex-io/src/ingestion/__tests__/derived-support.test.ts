/**
 * Shared helpers of the derived-knowledge readers: positioned-tree conversion, record check,
 * value description and the prefixed document error.
 */
import { describe, expect, it } from 'vitest';
import { DerivedInputError, describeValue, isRecord, plainValue } from '../derived/support.js';
import { parseJsonDocument } from '../text/json.js';

describe('derived support', () => {
  it('converts positioned JSON trees to plain values', () => {
    expect(plainValue(parseJsonDocument('{"a":[1,true,null,"x"],"b":{"c":2.5}}'))).toEqual({
      a: [1, true, null, 'x'],
      b: { c: 2.5 },
    });
  });

  it('recognises plain records only', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('x')).toBe(false);
  });

  it('describes offending values', () => {
    expect(describeValue(undefined)).toBe('(missing)');
    expect(describeValue(null)).toBe('null');
    expect(describeValue([1])).toBe('array');
    expect(describeValue('x')).toBe('"x"');
    expect(describeValue(3)).toBe('3');
    expect(describeValue(false)).toBe('false');
    expect(describeValue({})).toBe('object');
    expect(describeValue(1n)).toBe('bigint');
  });

  it('names the document error class', () => {
    const error = new DerivedInputError('codegraph: bad');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('DerivedInputError');
    expect(error.message).toBe('codegraph: bad');
  });
});
