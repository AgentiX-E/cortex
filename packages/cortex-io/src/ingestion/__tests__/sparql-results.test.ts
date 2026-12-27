/**
 * The shared SPARQL result model through its one public projection: `rowFromTerms` writes each
 * term's plain cell and labels, the canonical term-token text for triple terms (all term kinds,
 * escapes, recursion), `booleanRow` names the ASK row and `chunksOf` slices the head and rows by
 * code-point span.
 */
import { describe, expect, it } from 'vitest';
import {
  booleanRow,
  chunksOf,
  rowFromTerms,
  type SparqlTerm,
} from '../adapters/structured/sparql-results.js';

const SPAN = { start: 0, end: 1 };
const SUBJECT: SparqlTerm = { kind: 'uri', value: 'http://example.org/s' };
const PREDICATE: SparqlTerm = { kind: 'uri', value: 'http://example.org/p' };

function rowOf(term: SparqlTerm): ReturnType<typeof rowFromTerms> {
  return rowFromTerms(SPAN, ['v'], new Map<string, SparqlTerm>([['v', term]]));
}

/** The canonical text of `term` as seen inside a triple-term cell. */
function tokenOf(term: SparqlTerm): string {
  const wrapped: SparqlTerm = {
    kind: 'triple',
    subject: SUBJECT,
    predicate: PREDICATE,
    object: term,
  };
  return rowOf(wrapped).cells['v'] as string;
}

describe('term tokens inside a triple cell', () => {
  it('writes every term kind in the canonical term syntax', () => {
    expect(tokenOf({ kind: 'uri', value: 'http://example.org/o' })).toBe(
      '<<( <http://example.org/s> <http://example.org/p> <http://example.org/o> )>>',
    );
    expect(tokenOf({ kind: 'bnode', label: 'b1' })).toBe(
      '<<( <http://example.org/s> <http://example.org/p> _:b1 )>>',
    );
    expect(tokenOf({ kind: 'literal', value: 'plain' })).toBe(
      '<<( <http://example.org/s> <http://example.org/p> "plain" )>>',
    );
    expect(tokenOf({ kind: 'literal', value: 'hi', language: 'en' })).toBe(
      '<<( <http://example.org/s> <http://example.org/p> "hi"@en )>>',
    );
    expect(tokenOf({ kind: 'literal', value: 'hi', language: 'ar', direction: 'rtl' })).toBe(
      '<<( <http://example.org/s> <http://example.org/p> "hi"@ar--rtl )>>',
    );
    expect(
      tokenOf({
        kind: 'literal',
        value: '7',
        datatype: 'http://www.w3.org/2001/XMLSchema#integer',
      }),
    ).toBe(
      '<<( <http://example.org/s> <http://example.org/p> "7"^^<http://www.w3.org/2001/XMLSchema#integer> )>>',
    );
    // A language tag and a datatype never coexist; the language wins when both are present.
    expect(
      tokenOf({
        kind: 'literal',
        value: 'x',
        language: 'en',
        datatype: 'http://www.w3.org/2001/XMLSchema#string',
      }),
    ).toBe('<<( <http://example.org/s> <http://example.org/p> "x"@en )>>');
  });

  it('escapes every character that needs an escape in a term token', () => {
    const value = 'a\\b"c\nd\re\tf\bg\fh';
    expect(tokenOf({ kind: 'literal', value })).toBe(
      '<<( <http://example.org/s> <http://example.org/p> "a\\\\b\\"c\\nd\\re\\tf\\bg\\fh" )>>',
    );
  });

  it('writes triple terms recursively', () => {
    const inner: SparqlTerm = {
      kind: 'triple',
      subject: { kind: 'bnode', label: 'b0' },
      predicate: { kind: 'uri', value: 'http://example.org/p' },
      object: { kind: 'literal', value: 'o', language: 'en' },
    };
    expect(tokenOf(inner)).toBe(
      '<<( <http://example.org/s> <http://example.org/p> ' +
        '<<( _:b0 <http://example.org/p> "o"@en )>> )>>',
    );
  });
});

describe('rowFromTerms', () => {
  it('projects a term to its plain cell value', () => {
    expect(rowOf({ kind: 'uri', value: 'http://example.org/s' }).cells).toEqual({
      v: 'http://example.org/s',
    });
    expect(rowOf({ kind: 'bnode', label: 'b1' }).cells).toEqual({ v: '_:b1' });
    expect(rowOf({ kind: 'literal', value: 'hi', language: 'en' }).cells).toEqual({ v: 'hi' });
    expect(
      rowOf({
        kind: 'triple',
        subject: SUBJECT,
        predicate: PREDICATE,
        object: { kind: 'literal', value: 'o' },
      }).cells,
    ).toEqual({ v: '<<( <http://example.org/s> <http://example.org/p> "o" )>>' });
  });

  it('orders cells by the header, appends unseen variables and labels each bound term', () => {
    const span = { start: 0, end: 10 };
    const terms = new Map<string, SparqlTerm>([
      ['s', { kind: 'uri', value: 'http://example.org/s' }],
      [
        'v',
        {
          kind: 'literal',
          value: 'hi',
          language: 'en',
          direction: 'ltr',
          datatype: 'http://www.w3.org/2001/XMLSchema#string',
        },
      ],
      ['n', { kind: 'bnode', label: 'b1' }],
      ['x', { kind: 'literal', value: '7', datatype: 'http://www.w3.org/2001/XMLSchema#integer' }],
    ]);
    expect(rowFromTerms(span, ['s', 'v', 'n', 'missing'], terms)).toEqual({
      span,
      cells: {
        s: 'http://example.org/s',
        v: 'hi',
        n: '_:b1',
        missing: '',
        x: '7',
      },
      labels: {
        's.kind': 'uri',
        'v.kind': 'literal',
        'v.language': 'en',
        'v.direction': 'ltr',
        'v.datatype': 'http://www.w3.org/2001/XMLSchema#string',
        'n.kind': 'bnode',
        'x.kind': 'literal',
        'x.datatype': 'http://www.w3.org/2001/XMLSchema#integer',
      },
    });
  });

  it('gives a plain literal only its kind label', () => {
    const span = { start: 0, end: 1 };
    const terms = new Map<string, SparqlTerm>([['v', { kind: 'literal', value: 'plain' }]]);
    expect(rowFromTerms(span, ['v', 'u'], terms)).toEqual({
      span,
      cells: { v: 'plain', u: '' },
      labels: { 'v.kind': 'literal' },
    });
  });
});

describe('booleanRow', () => {
  it('spells the boolean in its cell and names the row', () => {
    const span = { start: 2, end: 9 };
    expect(booleanRow(span, true)).toEqual({
      span,
      cells: { boolean: 'true' },
      labels: { 'boolean.kind': 'boolean' },
    });
    expect(booleanRow(span, false)).toEqual({
      span,
      cells: { boolean: 'false' },
      labels: { 'boolean.kind': 'boolean' },
    });
  });
});

describe('chunksOf', () => {
  it('slices the head and every row by code-point span and numbers the rows', () => {
    const text = '😀HEAD\n😀ROW\nplain\n';
    const chunks = chunksOf(text, {
      head: { start: 1, end: 5 },
      vars: ['s', 'v'],
      rows: [
        { span: { start: 6, end: 10 }, cells: { s: 'a', v: '' }, labels: { 's.kind': 'uri' } },
        {
          span: { start: 11, end: 16 },
          cells: { s: 'b', v: 'c' },
          labels: { 'v.kind': 'literal' },
        },
      ],
    });
    expect(chunks).toEqual([
      {
        id: 'head',
        kind: 'block',
        span: { start: 1, end: 5 },
        text: 'HEAD',
        labels: { role: 'header', variables: '["s","v"]' },
      },
      {
        id: 'row-1',
        kind: 'row',
        span: { start: 6, end: 10 },
        text: '😀ROW',
        cells: { s: 'a', v: '' },
        labels: { 's.kind': 'uri' },
      },
      {
        id: 'row-2',
        kind: 'row',
        span: { start: 11, end: 16 },
        text: 'plain',
        cells: { s: 'b', v: 'c' },
        labels: { 'v.kind': 'literal' },
      },
    ]);
  });

  it('emits only the head block for an empty result', () => {
    expect(chunksOf('head', { head: { start: 0, end: 4 }, vars: [], rows: [] })).toEqual([
      {
        id: 'head',
        kind: 'block',
        span: { start: 0, end: 4 },
        text: 'head',
        labels: { role: 'header', variables: '[]' },
      },
    ]);
  });
});
