/**
 * CURIE, term and IRI resolution for the RDFa 1.1 decoder (§6, §7.4).
 */
import { describe, expect, it } from 'vitest';
import {
  parseCurie,
  resolveIriTerm,
  resolveRoleToken,
  resolveSafeCurieOrIri,
  resolveTermList,
  resolveTermOrCurieOrIri,
  splitTokens,
  type ResolutionContext,
} from '../rdfa/curie.js';
import { initialPrefixes, initialTerms } from '../rdfa/context.js';

const BASE = 'http://example.org/doc.html';
const XHV = 'http://www.w3.org/1999/xhtml/vocab#';

function context(overrides: Partial<ResolutionContext> = {}): ResolutionContext {
  return {
    base: BASE,
    documentBase: BASE,
    prefixes: initialPrefixes(),
    terms: initialTerms('html5'),
    vocab: undefined,
    ...overrides,
  };
}

describe('rdfa tokens and terms', () => {
  it('splits on RDFa whitespace only and drops empties', () => {
    expect(splitTokens('  a\tb\u000Dc\u000Ad  ')).toEqual(['a', 'b', 'c', 'd']);
    expect(splitTokens('')).toEqual([]);
    expect(splitTokens('\u000B')).toEqual([]);
  });

  it('accepts NCName terms with slashes and rejects anything else', () => {
    const term = context({ vocab: 'http://example.org/vocab#' });
    expect(resolveTermOrCurieOrIri('name', term)).toEqual({
      kind: 'iri',
      value: 'http://example.org/vocab#name',
    });
    expect(resolveTermOrCurieOrIri('pred/name', term)).toEqual({
      kind: 'iri',
      value: 'http://example.org/vocab#pred/name',
    });
    expect(resolveTermOrCurieOrIri('_x-1.2', term)).toEqual({
      kind: 'iri',
      value: 'http://example.org/vocab#_x-1.2',
    });
    expect(resolveTermOrCurieOrIri('1name', term)).toBeUndefined();
    expect(resolveTermOrCurieOrIri('ex:name', term)).toEqual({ kind: 'iri', value: 'ex:name' });
    expect(resolveTermOrCurieOrIri('a b', term)).toBeUndefined();
    expect(resolveTermOrCurieOrIri('', term)).toBeUndefined();
  });
});

describe('rdfa CURIE parsing', () => {
  const prefixes = initialPrefixes();

  it('parses explicit blank nodes, the default prefix and mapped prefixes case-insensitively', () => {
    expect(parseCurie('_:a', prefixes)).toEqual({ kind: 'blank', value: '_:a' });
    expect(parseCurie('_:', prefixes)).toEqual({ kind: 'blank', value: '_:' });
    expect(parseCurie(':next', prefixes)).toEqual({ kind: 'iri', value: `${XHV}next` });
    const ex = new Map(prefixes);
    ex.set('ex', 'http://example.org/');
    expect(parseCurie('EX:name', ex)).toEqual({ kind: 'iri', value: 'http://example.org/name' });
    expect(parseCurie('ex:thing', prefixes)).toBeUndefined();
  });

  it('rejects malformed prefixes and references', () => {
    expect(parseCurie('no_colon', prefixes)).toBeUndefined();
    expect(parseCurie('_:', prefixes)).toBeDefined();
    expect(parseCurie('1bad:x', prefixes)).toBeUndefined();
    expect(parseCurie('xmlzzz:test', prefixes)).toBeUndefined();
    expect(parseCurie('ex://double', prefixes)).toBeUndefined();
    expect(parseCurie('ex:a b', prefixes)).toBeUndefined();
    expect(parseCurie('ex:a<b', prefixes)).toBeUndefined();
  });

  it('resolves CURIE terms against the document base, not a redirected base', () => {
    const ctx = context({
      base: 'http://example.org/other/',
      documentBase: 'http://example.org/doc.html',
      prefixes: new Map([['rel', 'relative/']]),
    });
    expect(resolveSafeCurieOrIri('[rel:x]', ctx)).toEqual({
      kind: 'iri',
      value: 'http://example.org/relative/x',
    });
    expect(resolveSafeCurieOrIri('[_:b]', ctx)).toEqual({ kind: 'blank', value: '_:b' });
    expect(resolveSafeCurieOrIri('[nope:x]', ctx)).toBeUndefined();
  });
});

describe('rdfa IRI resolution', () => {
  it('keeps absolute references (normalising dot segments) and resolves relative ones', () => {
    expect(resolveIriTerm('http://example.org/foo/..', undefined)).toEqual({
      kind: 'iri',
      value: 'http://example.org/',
    });
    expect(resolveIriTerm('mailto:me@example.org', undefined)).toEqual({
      kind: 'iri',
      value: 'mailto:me@example.org',
    });
    expect(resolveIriTerm('a/b', BASE)).toEqual({ kind: 'iri', value: 'http://example.org/a/b' });
    expect(resolveIriTerm('a/b', undefined)).toBeUndefined();
  });

  it('resolves safe CURIE or IRI values in @about and @resource positions', () => {
    const ctx = context();
    expect(resolveSafeCurieOrIri('', ctx)).toEqual({ kind: 'iri', value: BASE });
    expect(resolveSafeCurieOrIri('  ', ctx)).toEqual({ kind: 'iri', value: BASE });
    expect(resolveSafeCurieOrIri('[]', ctx)).toBeUndefined();
    expect(resolveSafeCurieOrIri('[ :next ]', ctx)).toEqual({ kind: 'iri', value: `${XHV}next` });
    expect(resolveSafeCurieOrIri('[_:a]', ctx)).toEqual({ kind: 'blank', value: '_:a' });
    expect(resolveSafeCurieOrIri('[nope:x]', ctx)).toBeUndefined();
    expect(resolveSafeCurieOrIri('[:x]', ctx)).toEqual({ kind: 'iri', value: `${XHV}x` });
    expect(resolveSafeCurieOrIri('dc:title', ctx)).toEqual({
      kind: 'iri',
      value: 'http://purl.org/dc/terms/title',
    });
    expect(resolveSafeCurieOrIri('relative', ctx)).toEqual({
      kind: 'iri',
      value: 'http://example.org/relative',
    });
  });
});

describe('rdfa term, CURIE or IRI resolution', () => {
  it('prefers the default vocabulary, then exact and case-insensitive terms', () => {
    expect(
      resolveTermOrCurieOrIri('name', context({ vocab: 'http://example.org/vocab#' })),
    ).toEqual({
      kind: 'iri',
      value: 'http://example.org/vocab#name',
    });
    expect(resolveTermOrCurieOrIri('license', context())).toEqual({
      kind: 'iri',
      value: `${XHV}license`,
    });
    expect(resolveTermOrCurieOrIri('LICENSE', context())).toEqual({
      kind: 'iri',
      value: `${XHV}license`,
    });
    expect(resolveTermOrCurieOrIri('unknown', context())).toBeUndefined();
    expect(resolveTermOrCurieOrIri('dc:title', context())).toEqual({
      kind: 'iri',
      value: 'http://purl.org/dc/terms/title',
    });
    expect(resolveTermOrCurieOrIri('http://example.org/p', context())).toEqual({
      kind: 'iri',
      value: 'http://example.org/p',
    });
    expect(resolveTermOrCurieOrIri('nope:x', context())).toEqual({ kind: 'iri', value: 'nope:x' });
    expect(resolveTermOrCurieOrIri('1bad', context())).toBeUndefined();
  });

  it('collects only resolved IRI tokens of a predicate list', () => {
    expect(resolveTermList('dc:title foaf:name unknown :next', context())).toEqual([
      'http://purl.org/dc/terms/title',
      'http://xmlns.com/foaf/0.1/name',
      `${XHV}next`,
    ]);
    expect(resolveTermList('', context())).toEqual([]);
  });

  it('maps role tokens to CURIEs, absolute IRIs or XHTML vocabulary terms', () => {
    expect(resolveRoleToken('dc:title', context())).toEqual({
      kind: 'iri',
      value: 'http://purl.org/dc/terms/title',
    });
    expect(resolveRoleToken('http://example.org/r', context())).toEqual({
      kind: 'iri',
      value: 'http://example.org/r',
    });
    expect(resolveRoleToken('navigation', context())).toEqual({
      kind: 'iri',
      value: `${XHV}navigation`,
    });
  });
});
