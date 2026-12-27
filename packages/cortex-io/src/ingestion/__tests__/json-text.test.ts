/**
 * The positioned JSON reader: RFC 8259 values with UTF-16 spans, and every refusal it raises
 * instead of letting `JSON.parse` pick a meaning (duplicate names, out-of-range numbers, deep
 * nesting, malformed escapes and trailing content).
 */
import { describe, expect, it } from 'vitest';
import { JsonSyntaxError, parseJsonDocument, type JsonNode } from '../text/json.js';

function syntaxError(text: string): string {
  try {
    parseJsonDocument(text);
  } catch (error) {
    expect(error).toBeInstanceOf(JsonSyntaxError);
    expect((error as JsonSyntaxError).offset).toBeGreaterThanOrEqual(0);
    return (error as JsonSyntaxError).message;
  }
  throw new Error(`expected ${JSON.stringify(text)} to be refused`);
}

describe('parseJsonDocument values and spans', () => {
  it('records member key and value spans around the exact source offsets', () => {
    const root = parseJsonDocument('{"a": 1, "b": [true, null]}');
    expect(root.kind).toBe('object');
    if (root.kind !== 'object') return;
    expect(root.start).toBe(0);
    expect(root.end).toBe(27);
    expect(root.members.map((member) => member.key)).toEqual(['a', 'b']);
    expect(root.members[0]).toMatchObject({ keyStart: 1, keyEnd: 4 });
    expect(root.members[0]?.value).toEqual({ kind: 'number', start: 6, end: 7, value: 1 });
    const array = root.members[1]?.value;
    expect(array?.kind).toBe('array');
    if (array?.kind !== 'array') return;
    expect(array.start).toBe(14);
    expect(array.end).toBe(26);
    expect(array.items[0]).toEqual({ kind: 'boolean', start: 15, end: 19, value: true });
    expect(array.items[1]).toEqual({ kind: 'null', start: 21, end: 25 });
  });

  it('decodes escapes, simple literals, negative and exotic numbers', () => {
    const escaped = parseJsonDocument('"a\\n\\t\\"\\/\\b\\f\\r\\\\\\u0041"');
    expect(escaped).toMatchObject({ kind: 'string', value: 'a\n\t"/\b\f\r\\A' });
    expect(parseJsonDocument('true')).toMatchObject({ kind: 'boolean', value: true });
    expect(parseJsonDocument('false')).toMatchObject({ kind: 'boolean', value: false });
    expect(parseJsonDocument('null')).toMatchObject({ kind: 'null' });
    expect(parseJsonDocument('-12.5e+2')).toMatchObject({ kind: 'number', value: -1250 });
    expect(parseJsonDocument('1E-2')).toMatchObject({ kind: 'number', value: 0.01 });
    expect(parseJsonDocument('0')).toMatchObject({ kind: 'number', value: 0 });
    expect(parseJsonDocument('{ }')).toMatchObject({ kind: 'object', members: [] });
    expect(parseJsonDocument('[ ]')).toMatchObject({ kind: 'array', items: [] });
    expect(parseJsonDocument(' \n\t\r [1] ')).toMatchObject({ kind: 'array' });
  });

  it('accepts nesting up to the depth limit and refuses one level deeper', () => {
    const deep = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels);
    const allowed = parseJsonDocument(deep(257));
    expect(allowed.kind).toBe('array');
    expect(syntaxError(deep(258))).toContain('nesting is too deep');
  });
});

describe('parseJsonDocument refusals', () => {
  it('refuses malformed strings and escapes', () => {
    expect(syntaxError('"abc')).toContain('unterminated string');
    expect(syntaxError('"a\\x"')).toContain('invalid escape sequence');
    expect(syntaxError('"a\\')).toContain('invalid escape sequence');
    expect(syntaxError('"\\u12G4"')).toContain('invalid unicode escape');
    expect(syntaxError('"a\u0001b"')).toContain('unescaped control character');
  });

  it('refuses malformed numbers, literals and trailing content', () => {
    expect(syntaxError('-')).toContain('invalid number');
    expect(syntaxError('01')).toContain('unexpected content after the document');
    expect(syntaxError('1.')).toContain('invalid fraction');
    expect(syntaxError('1e')).toContain('invalid exponent');
    expect(syntaxError('1e+')).toContain('invalid exponent');
    expect(syntaxError('1e400')).toContain('number out of range');
    expect(syntaxError('tru')).toContain('invalid literal');
    expect(syntaxError('x')).toContain('unexpected character');
    expect(syntaxError('')).toContain('unexpected end of input');
    expect(syntaxError('1 2')).toContain('unexpected content after the document');
  });

  it('refuses malformed objects and arrays with the duplicate-name check', () => {
    expect(syntaxError('{')).toContain('unterminated object');
    expect(syntaxError('{1: 2}')).toContain('expected a member name');
    expect(syntaxError('{"a" 1}')).toContain('expected a colon');
    expect(syntaxError('{"a": 1 "b": 2}')).toContain('expected a comma or closing brace');
    expect(syntaxError('{"a": 1,}')).toContain('expected a member name');
    expect(syntaxError('{"a": 1, "a": 2}')).toContain('duplicate member name "a"');
    expect(syntaxError('[1 2]')).toContain('expected a comma or closing bracket');
    expect(syntaxError('[1,]')).toContain('unexpected character');
  });

  it('exposes the failing offset on the error', () => {
    try {
      parseJsonDocument('{"a": ]}');
    } catch (error) {
      const failure = error as JsonSyntaxError;
      expect(failure.name).toBe('JsonSyntaxError');
      expect(failure.offset).toBe(6);
      expect(failure.message).toContain('at offset 6');
      return;
    }
    throw new Error('expected a syntax error');
  });
});

describe('parseJsonDocument node shapes', () => {
  it('returns typed nodes for every kind without extra members', () => {
    const kinds = new Map<string, JsonNode['kind']>();
    const collect = (node: JsonNode): void => {
      kinds.set(node.kind, node.kind);
      if (node.kind === 'object') node.members.forEach((member) => collect(member.value));
      if (node.kind === 'array') node.items.forEach(collect);
    };
    collect(parseJsonDocument('{"s":"x","n":1,"b":false,"z":null,"a":[0]}'));
    expect([...kinds.keys()].sort()).toEqual([
      'array',
      'boolean',
      'null',
      'number',
      'object',
      'string',
    ]);
  });
});
