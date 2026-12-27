/**
 * Value predicates, structural equality, the `addValue` accumulator and the named failure type
 * shared by the JSON-LD reader.
 */
import { describe, expect, it } from 'vitest';
import {
  JsonLdFailure,
  addValue,
  asArray,
  deepEqualJson,
  fail,
  hasOwn,
  isBlankNodeNode,
  isGraphObject,
  isJsonArray,
  isJsonObject,
  isListObject,
  isSubjectNode,
  isSubjectReference,
  isValueObject,
  valuesOf,
  type JsonObject,
  type JsonValue,
} from '../jsonld/types.js';

describe('json value predicates', () => {
  it('classifies objects, arrays and scalar values', () => {
    expect(isJsonObject({})).toBe(true);
    expect(isJsonObject([])).toBe(false);
    expect(isJsonObject(null)).toBe(false);
    expect(isJsonObject('text')).toBe(false);
    expect(isJsonArray([])).toBe(true);
    expect(isJsonArray({})).toBe(false);
    expect(isJsonArray(undefined)).toBe(false);
    expect(asArray([1])).toEqual([1]);
    expect(asArray(1)).toEqual([1]);
    expect(hasOwn({ a: 1 }, 'a')).toBe(true);
    expect(hasOwn({ a: 1 }, 'b')).toBe(false);
    expect(valuesOf({}, 'k')).toEqual([]);
    expect(valuesOf({ k: 'v' }, 'k')).toEqual(['v']);
    expect(valuesOf({ k: ['a', 'b'] }, 'k')).toEqual(['a', 'b']);
  });

  it('recognises value, list, node, reference, blank node and graph objects', () => {
    expect(isValueObject({ '@value': 'x' })).toBe(true);
    expect(isValueObject({ '@id': 'x' })).toBe(false);
    expect(isValueObject('x')).toBe(false);
    expect(isListObject({ '@list': [] })).toBe(true);
    expect(isListObject({ '@id': 'x' })).toBe(false);
    expect(isListObject(5)).toBe(false);

    expect(isSubjectNode({ '@id': 'x', p: 'v' })).toBe(true);
    expect(isSubjectNode({ p: 'v' })).toBe(true);
    expect(isSubjectNode({ '@id': 'x' })).toBe(false);
    expect(isSubjectNode({ '@value': 'v' })).toBe(false);
    expect(isSubjectNode({ '@set': [] })).toBe(false);
    expect(isSubjectNode({ '@list': [] })).toBe(false);
    expect(isSubjectNode('scalar')).toBe(false);

    expect(isSubjectReference({ '@id': 'x' })).toBe(true);
    expect(isSubjectReference({ '@id': 'x', p: 1 })).toBe(false);
    expect(isSubjectReference([])).toBe(false);

    expect(isBlankNodeNode({ '@id': '_:b' })).toBe(true);
    expect(isBlankNodeNode({ '@id': 4 })).toBe(true);
    expect(isBlankNodeNode({ p: 'v' })).toBe(true);
    expect(isBlankNodeNode({ '@id': 'http://example.org/x' })).toBe(false);
    expect(isBlankNodeNode('x')).toBe(false);

    expect(isGraphObject({ '@graph': [] })).toBe(true);
    expect(isGraphObject({ '@graph': [], '@id': 'g' })).toBe(true);
    expect(isGraphObject({ '@graph': [], '@id': 'g', '@index': 'i' })).toBe(true);
    expect(isGraphObject({ '@graph': [], other: 1 })).toBe(false);
    expect(isGraphObject({ '@id': 'g' })).toBe(false);
    expect(isGraphObject('g')).toBe(false);
  });
});

describe('deepEqualJson', () => {
  it('compares nested values structurally', () => {
    expect(deepEqualJson('a', 'a')).toBe(true);
    expect(deepEqualJson(1, 2)).toBe(false);
    expect(deepEqualJson(null, false)).toBe(false);
    expect(deepEqualJson([1, [2]], [1, [2]])).toBe(true);
    expect(deepEqualJson([1, 2], [2, 1])).toBe(false);
    expect(deepEqualJson([1], [1, 2])).toBe(false);
    expect(deepEqualJson([1], { 0: 1 })).toBe(false);
    expect(deepEqualJson({ 0: 1 }, [1])).toBe(false);
    expect(deepEqualJson({ a: [1], b: { c: true } }, { b: { c: true }, a: [1] })).toBe(true);
    expect(deepEqualJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(deepEqualJson({ a: 1, b: 2 }, { a: 1, c: 2 })).toBe(false);
    expect(deepEqualJson({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqualJson({ a: 'x' }, 'x')).toBe(false);
    expect(deepEqualJson([[1, 2]], [[1, 2]])).toBe(true);
    expect(deepEqualJson([[1, 2]], [[1, 3]])).toBe(false);
  });
});

describe('addValue', () => {
  it('accumulates values with array, duplicate and prepend controls', () => {
    const target: JsonObject = {};
    addValue(target, 'plain', 'a');
    expect(target).toEqual({ plain: 'a' });
    addValue(target, 'plain', 'b');
    expect(target).toEqual({ plain: ['a', 'b'] });

    const asArrayTarget: JsonObject = {};
    addValue(asArrayTarget, 'many', 'a', { propertyIsArray: true });
    expect(asArrayTarget).toEqual({ many: ['a'] });

    const prependTarget: JsonObject = {};
    addValue(prependTarget, 'list', 'a');
    addValue(prependTarget, 'list', 'b', { prependValue: true });
    expect(prependTarget).toEqual({ list: ['b', 'a'] });
    addValue(prependTarget, 'list', 'c', { prependValue: true });
    expect(prependTarget).toEqual({ list: ['c', 'b', 'a'] });

    const duplicateScalar: JsonObject = { p: 'a' };
    addValue(duplicateScalar, 'p', 'a', { allowDuplicate: false });
    expect(duplicateScalar).toEqual({ p: 'a' });
    addValue(duplicateScalar, 'p', 'a', { allowDuplicate: false, propertyIsArray: true });
    expect(duplicateScalar).toEqual({ p: ['a'] });

    const duplicateArray: JsonObject = { p: ['a'] };
    addValue(duplicateArray, 'p', 'a', { allowDuplicate: false });
    expect(duplicateArray).toEqual({ p: ['a'] });
    addValue(duplicateArray, 'p', { x: [1] }, { allowDuplicate: false, propertyIsArray: true });
    expect(duplicateArray).toEqual({ p: ['a', { x: [1] }] });
    addValue(duplicateArray, 'p', { x: [1] }, { allowDuplicate: false });
    expect(duplicateArray).toEqual({ p: ['a', { x: [1] }] });
  });

  it('flattens array values and seeds empty property arrays only once', () => {
    const target: JsonObject = {};
    addValue(target, 'empty', [], { propertyIsArray: true });
    expect(target).toEqual({ empty: [] });
    const marker = target['empty'];
    addValue(target, 'empty', [], { propertyIsArray: true });
    expect(target['empty']).toBe(marker);

    const existing: JsonObject = { p: 'keep' };
    addValue(existing, 'p', [], { propertyIsArray: true });
    expect(existing).toEqual({ p: 'keep' });

    const nested: JsonObject = {};
    addValue(nested, 'p', [['a', 'b'], 'c'], { propertyIsArray: true });
    expect(nested).toEqual({ p: ['a', 'b', 'c'] });
  });
});

describe('JsonLdFailure', () => {
  it('carries the specification code and is thrown by fail', () => {
    const error = new JsonLdFailure('invalid context', 'bad context');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('JsonLdFailure');
    expect(error.code).toBe('invalid context');
    expect(error.message).toBe('bad context');
    let thrown: unknown;
    try {
      fail('invalid IRI mapping', 'no mapping');
    } catch (caught) {
      thrown = caught;
    }
    expect(thrown).toBeInstanceOf(JsonLdFailure);
    expect((thrown as JsonLdFailure).code).toBe('invalid IRI mapping');
    const value: JsonValue = { ok: true };
    expect(deepEqualJson(value, { ok: true })).toBe(true);
  });
});
