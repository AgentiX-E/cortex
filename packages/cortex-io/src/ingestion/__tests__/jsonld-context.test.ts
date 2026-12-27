/**
 * Context processing and IRI expansion: every member of a term definition, context-level
 * keywords, remote contexts, protected terms and the accessors expansion reads through.
 */
import { describe, expect, it } from 'vitest';
import {
  expandIri,
  getContainer,
  getDirection,
  getIndexName,
  getLanguage,
  getScopedContext,
  getTypeMapping,
  initialContext,
  isAbsoluteJsonLdIri,
  isKeyword,
  processContext,
  resolveAgainstBase,
  type ActiveContext,
  type ProcessOptions,
  type Runtime,
} from '../jsonld/context.js';
import { JsonLdFailure } from '../jsonld/types.js';

function makeRuntime(overrides: Partial<Runtime> = {}): Runtime {
  return {
    documentBase: undefined,
    initialMode: 'json-ld-1.1',
    documents: {},
    parsedDocuments: new Map(),
    resolvedContexts: new Map(),
    ...overrides,
  };
}

function process(
  context: Parameters<typeof processContext>[2],
  runtime: Runtime = makeRuntime(),
  options?: ProcessOptions,
): ActiveContext {
  return processContext(runtime, initialContext(runtime), context, options);
}

function failureOf(run: () => unknown): JsonLdFailure {
  try {
    run();
  } catch (error) {
    if (error instanceof JsonLdFailure) return error;
    throw error;
  }
  throw new Error('expected a JsonLdFailure');
}

describe('IRI helpers', () => {
  it('recognises keywords and absolute JSON-LD IRIs', () => {
    expect(isKeyword('@id')).toBe(true);
    expect(isKeyword('@list')).toBe(true);
    expect(isKeyword('@unknown')).toBe(false);
    expect(isKeyword(5)).toBe(false);
    expect(isAbsoluteJsonLdIri('_:b0')).toBe(true);
    expect(isAbsoluteJsonLdIri('http://example.org/x')).toBe(true);
    expect(isAbsoluteJsonLdIri('ex:term')).toBe(true);
    expect(isAbsoluteJsonLdIri('relative')).toBe(false);
    expect(isAbsoluteJsonLdIri('has space')).toBe(false);
  });

  it('resolves relative references only against an absolute base', () => {
    expect(resolveAgainstBase('http://example.org/a/', 'b')).toBe('http://example.org/a/b');
    expect(resolveAgainstBase(undefined, 'b')).toBe('b');
    expect(resolveAgainstBase('relative-base', 'b')).toBe('b');
    expect(resolveAgainstBase('http://example.org/a/', 'http://other/x')).toBe('http://other/x');
  });
});

describe('context accessors', () => {
  const runtime = makeRuntime();
  const active = process(
    {
      '@vocab': 'http://example.org/v#',
      '@language': 'en',
      '@direction': 'rtl',
      typed: { '@id': 'http://example.org/typed', '@type': '@id' },
      tagged: { '@id': 'http://example.org/tagged', '@language': null },
      directed: { '@id': 'http://example.org/directed', '@direction': null },
      left: { '@id': 'http://example.org/left', '@direction': 'ltr' },
      indexed: { '@id': 'http://example.org/idx', '@container': '@index', '@index': 'position' },
      scoped: {
        '@id': 'http://example.org/scoped',
        '@context': { inner: 'http://example.org/inner' },
      },
    },
    runtime,
  );

  it('answers null-term lookups with defaults and term lookups with overrides', () => {
    expect(getContainer(active, null)).toEqual([]);
    expect(getContainer(active, 'typed')).toEqual([]);
    expect(getContainer(active, 'indexed')).toEqual(['@index']);
    expect(getContainer(active, 'missing')).toEqual([]);
    expect(getTypeMapping(active, null)).toBeNull();
    expect(getTypeMapping(active, 'typed')).toBe('@id');
    expect(getTypeMapping(active, 'missing')).toBeNull();
    expect(getLanguage(active, null)).toBe('en');
    expect(getLanguage(active, 'plain')).toBe('en');
    expect(getLanguage(active, 'tagged')).toBeNull();
    expect(getDirection(active, null)).toBe('rtl');
    expect(getDirection(active, 'plain')).toBe('rtl');
    expect(getDirection(active, 'directed')).toBeNull();
    expect(getDirection(active, 'left')).toBe('ltr');
    expect(getScopedContext(active, null)).toBeUndefined();
    expect(getScopedContext(active, 'typed')).toBeUndefined();
    expect(getScopedContext(active, 'scoped')).toEqual({ inner: 'http://example.org/inner' });
    expect(getIndexName(active, null)).toBeNull();
    expect(getIndexName(active, 'indexed')).toBe('position');
    expect(getIndexName(active, 'typed')).toBeNull();
  });

  it('honours per-term language and direction when the context has none', () => {
    const local = process({
      '@language': 'fr',
      '@direction': 'ltr',
      bare: { '@id': 'http://example.org/bare' },
      untagged: { '@id': 'http://example.org/untagged', '@language': null, '@direction': null },
    });
    expect(getLanguage(local, 'bare')).toBe('fr');
    expect(getLanguage(local, 'untagged')).toBeNull();
    expect(getDirection(local, 'bare')).toBe('ltr');
    expect(getDirection(local, 'untagged')).toBeNull();
  });
});

describe('expandIri', () => {
  let runtime = makeRuntime();
  let base = initialContext(runtime);

  it('returns keywords, drops reserved @-forms and auto-defines local terms', () => {
    runtime = makeRuntime();
    base = initialContext(runtime);
    expect(expandIri(runtime, base, '@id', { vocab: true })).toBe('@id');
    expect(expandIri(runtime, base, '@nope', { vocab: true })).toBeNull();

    const localCtx = { term: 'http://example.org/term' };
    const defined = new Map<string, boolean>();
    expect(expandIri(runtime, base, 'term', { vocab: true }, localCtx, defined)).toBe(
      'http://example.org/term',
    );
    expect(defined.get('term')).toBe(true);
    const alreadyDefined = new Map<string, boolean>([['term', true]]);
    expect(expandIri(runtime, base, 'term', { vocab: true }, localCtx, alreadyDefined)).toBe(
      'http://example.org/term',
    );
  });

  it('expands compact IRIs through prefix mappings', () => {
    runtime = makeRuntime();
    const ctx = process(
      { ex: 'http://example.org/', legacy: { '@id': 'http://legacy.example/' } },
      runtime,
    );
    expect(expandIri(runtime, ctx, 'ex:a', { vocab: true })).toBe('http://example.org/a');
    // A term definition written as an object is not a prefix in 1.1: the compact IRI keeps its form.
    expect(expandIri(runtime, ctx, 'legacy:a', { vocab: true })).toBe('legacy:a');
    // In 1.0 any string IRI mapping may act as a prefix.
    const legacyRuntime = makeRuntime({ initialMode: 'json-ld-1.0' });
    const legacyCtx = process({ legacy: { '@id': 'http://legacy.example/' } }, legacyRuntime);
    expect(expandIri(legacyRuntime, legacyCtx, 'legacy:a', { vocab: true })).toBe(
      'http://legacy.example/a',
    );
    expect(expandIri(runtime, ctx, '_:b', { vocab: true })).toBe('_:b');
    expect(expandIri(runtime, ctx, 'http://other/x', { vocab: true })).toBe('http://other/x');
    expect(expandIri(runtime, ctx, 'urn:x', { vocab: true })).toBe('urn:x');
    expect(expandIri(runtime, ctx, '9bad:x', { vocab: true })).toBe('9bad:x');
    expect(expandIri(runtime, ctx, '1a:b', { vocab: true })).toBe('1a:b');
  });

  it('uses mapped terms first and treats a null mapping as an explicit drop', () => {
    runtime = makeRuntime();
    const ctx = process(
      { a: 'http://example.org/a', gone: null, '@vocab': 'http://example.org/v#' },
      runtime,
    );
    expect(expandIri(runtime, ctx, 'a', { vocab: true })).toBe('http://example.org/a');
    expect(expandIri(runtime, ctx, 'gone', { vocab: true })).toBeNull();
    expect(expandIri(runtime, ctx, 'other', { vocab: true })).toBe('http://example.org/v#other');
    expect(expandIri(runtime, ctx, 'other', { vocab: true, base: true })).toBe(
      'http://example.org/v#other',
    );
    expect(expandIri(runtime, ctx, '1a:b', { vocab: true })).toBe('http://example.org/v#1a:b');
  });

  it('resolves against context and document bases', () => {
    runtime = makeRuntime({ documentBase: 'http://example.org/dir/doc.jsonld' });
    base = initialContext(runtime);
    expect(expandIri(runtime, base, 'rel', { base: true })).toBe('http://example.org/dir/rel');
    const nullBase = process({ '@base': null }, runtime);
    expect(expandIri(runtime, nullBase, 'rel', { base: true })).toBe('rel');
    const absoluteBase = process({ '@base': 'http://example.org/root/' }, runtime);
    expect(expandIri(runtime, absoluteBase, 'rel', { base: true })).toBe(
      'http://example.org/root/rel',
    );
    const relativeBase = process({ '@base': 'sub/' }, runtime);
    expect(expandIri(runtime, relativeBase, 'rel', { base: true })).toBe(
      'http://example.org/dir/sub/rel',
    );
    const relativeWithoutDocument = process({ '@base': 'sub/' }, makeRuntime());
    expect(expandIri(makeRuntime(), relativeWithoutDocument, 'rel', { base: true })).toBe('rel');
    expect(expandIri(runtime, base, 'rel', {})).toBe('rel');
  });

  it('uses a prefix definition supplied alongside the local context', () => {
    runtime = makeRuntime();
    const localCtx = { p: 'http://p.example/' };
    const defined = new Map<string, boolean>();
    expect(expandIri(runtime, base, 'p:x', { vocab: true }, localCtx, defined)).toBe(
      'http://p.example/x',
    );
    expect(defined.get('p')).toBe(true);
  });
});

describe('term definitions', () => {
  it('refuses cyclic IRI mappings', () => {
    const error = failureOf(() => process({ a: 'b', b: 'a' }));
    expect(error.code).toBe('cyclic IRI mapping');
  });

  it('refuses empty terms and non-object definitions', () => {
    expect(failureOf(() => process({ '': 'http://example.org/x' })).code).toBe(
      'invalid term definition',
    );
    expect(failureOf(() => process({ a: 5 })).code).toBe('invalid term definition');
  });

  it('handles null and null-valued mappings', () => {
    const runtime = makeRuntime();
    const ctx = process({ gone: null, explicit: { '@id': null } }, runtime);
    expect(expandIri(runtime, ctx, 'gone', { vocab: true })).toBeNull();
    expect(expandIri(runtime, ctx, 'explicit', { vocab: true })).toBeNull();
  });

  it('drops reserved @-forms in @id and @reverse definitions while restoring prior mappings', () => {
    const runtime = makeRuntime();
    const droppedId = process([{ a: 'http://example.org/a' }, { a: { '@id': '@nope' } }], runtime);
    expect(expandIri(runtime, droppedId, 'a', { vocab: true })).toBe('http://example.org/a');
    const droppedReverse = process(
      [{ a: 'http://example.org/a' }, { a: { '@reverse': '@nope' } }],
      runtime,
    );
    expect(expandIri(runtime, droppedReverse, 'a', { vocab: true })).toBe('http://example.org/a');
    const fresh = process({ b: { '@id': '@nope' } }, runtime);
    expect(fresh.mappings.has('b')).toBe(false);
    expect(expandIri(runtime, fresh, 'b', { vocab: true })).toBe('b');
  });

  it('refuses malformed @id and @reverse values', () => {
    expect(failureOf(() => process({ a: { '@id': 5 } })).code).toBe('invalid IRI mapping');
    expect(failureOf(() => process({ a: { '@id': 'relative' } })).code).toBe('invalid IRI mapping');
    expect(failureOf(() => process({ a: { '@reverse': 'relative' } })).code).toBe(
      'invalid IRI mapping',
    );
    expect(failureOf(() => process({ a: { '@reverse': 5 } })).code).toBe('invalid IRI mapping');
  });

  it('rejects terms that collide with aliased keywords', () => {
    expect(failureOf(() => process({ a: { '@id': '@preserve' } })).code).toBe(
      'invalid keyword alias',
    );
    expect(failureOf(() => process({ a: { '@id': '@context' } })).code).toBe(
      'invalid keyword alias',
    );
  });

  it('expands compact terms through their prefixes and keeps unmapped prefixes', () => {
    const runtime = makeRuntime();
    const ctx = process(
      {
        ex: 'http://example.org/',
        'ex:local': {},
        'bare:local': {},
        nullPrefix: null,
        'nullPrefix:item': {},
      },
      runtime,
    );
    expect(expandIri(runtime, ctx, 'ex:local', { vocab: true })).toBe('http://example.org/local');
    expect(expandIri(runtime, ctx, 'bare:local', { vocab: true })).toBe('bare:local');
    expect(expandIri(runtime, ctx, 'nullPrefix:item', { vocab: true })).toBe('item');
    const emptyPrefix = process({ 'p:x': {} }, runtime);
    expect(expandIri(runtime, emptyPrefix, 'p:x', { vocab: true })).toBe('p:x');
  });

  it('maps terms without @id to @vocab, to @type or refuses when neither exists', () => {
    expect(failureOf(() => process({ a: {} })).code).toBe('invalid IRI mapping');
    const runtime = makeRuntime();
    const vocabCtx = process({ '@vocab': 'http://example.org/v#' }, runtime);
    expect(expandIri(runtime, vocabCtx, 'a', { vocab: true })).toBe('http://example.org/v#a');
    const keywordAlias = process({ a: { '@id': '@type' } }, runtime);
    expect(expandIri(runtime, keywordAlias, 'a', { vocab: true })).toBe('@type');
    const typeAlias = process({ '@type': { '@container': '@set' } }, runtime);
    expect(typeAlias.mappings.get('@type')?.id).toBe('@type');
    expect(typeAlias.mappings.get('@type')?.container).toEqual(['@set']);
  });

  it('refuses keyword redefinitions including malformed @type definitions', () => {
    expect(failureOf(() => process({ '@id': 'http://example.org/x' })).code).toBe(
      'keyword redefinition',
    );
    expect(failureOf(() => process({ '@type': {} })).code).toBe('keyword redefinition');
    expect(failureOf(() => process({ '@type': { '@language': 'en' } })).code).toBe(
      'keyword redefinition',
    );
    expect(failureOf(() => process({ '@type': { '@container': '@list' } })).code).toBe(
      'keyword redefinition',
    );
  });

  it('validates @type mappings', () => {
    const runtime = makeRuntime();
    expect(
      process({ a: { '@id': 'http://example.org/a', '@type': '@vocab' } }, runtime).mappings.get(
        'a',
      )?.type,
    ).toBe('@vocab');
    expect(
      process({ a: { '@id': 'http://example.org/a', '@type': '@none' } }, runtime).mappings.get('a')
        ?.type,
    ).toBe('@none');
    expect(
      failureOf(() => process({ a: { '@id': 'http://example.org/a', '@type': 5 } })).code,
    ).toBe('invalid type mapping');
    expect(
      failureOf(() => process({ a: { '@id': 'http://example.org/a', '@type': '@nope' } })).code,
    ).toBe('invalid type mapping');
    expect(
      failureOf(() =>
        process(
          { a: { '@id': 'http://example.org/a', '@type': '@json' } },
          makeRuntime({ initialMode: 'json-ld-1.0' }),
        ),
      ).code,
    ).toBe('invalid type mapping');
    expect(
      failureOf(() =>
        process(
          { a: { '@id': 'http://example.org/a', '@type': '@none' } },
          makeRuntime({ initialMode: 'json-ld-1.0' }),
        ),
      ).code,
    ).toBe('invalid type mapping');
    expect(
      failureOf(() => process({ a: { '@id': 'http://example.org/a', '@type': '_:blank' } })).code,
    ).toBe('invalid type mapping');
  });

  it('covers every @container combination', () => {
    const containers: [string | string[], string[]][] = [
      ['@set', ['@set']],
      ['@index', ['@index']],
      ['@language', ['@language']],
      ['@list', ['@list']],
      ['@graph', ['@graph']],
      ['@id', ['@id']],
      ['@type', ['@type']],
      [
        ['@set', '@index'],
        ['@set', '@index'],
      ],
      [
        ['@graph', '@id'],
        ['@graph', '@id'],
      ],
      [
        ['@graph', '@set'],
        ['@graph', '@set'],
      ],
    ];
    for (const [container, expected] of containers) {
      const mapping = process({
        a: { '@id': 'http://example.org/a', '@container': container },
      }).mappings.get('a');
      expect(mapping?.container).toEqual(expected);
    }
    expect(failureOf(() => process({ a: { '@id': 'http://e/a', '@container': 5 } })).code).toBe(
      'invalid container mapping',
    );
    expect(
      failureOf(() => process({ a: { '@id': 'http://e/a', '@container': ['@set', 1] } })).code,
    ).toBe('invalid container mapping');
    expect(
      failureOf(() => process({ a: { '@id': 'http://e/a', '@container': ['@list', '@set'] } }))
        .code,
    ).toBe('invalid container mapping');
    expect(
      failureOf(() =>
        process({ a: { '@id': 'http://e/a', '@container': ['@graph', '@language'] } }),
      ).code,
    ).toBe('invalid container mapping');
    expect(
      failureOf(() => process({ a: { '@id': 'http://e/a', '@container': ['@id', '@type'] } })).code,
    ).toBe('invalid container mapping');
    expect(
      failureOf(() =>
        process(
          { a: { '@id': 'http://e/a', '@container': ['@set'] } },
          makeRuntime({ initialMode: 'json-ld-1.0' }),
        ),
      ).code,
    ).toBe('invalid container mapping');
    expect(
      failureOf(() =>
        process({ a: { '@id': 'http://e/a', '@container': '@set', '@index': 'idx' } }),
      ).code,
    ).toBe('invalid term definition');
    expect(
      failureOf(() =>
        process({ a: { '@id': 'http://e/a', '@container': '@index', '@index': '@id' } }),
      ).code,
    ).toBe('invalid term definition');
    expect(
      failureOf(() => process({ a: { '@id': 'http://e/a', '@container': '@index', '@index': 5 } }))
        .code,
    ).toBe('invalid term definition');
    expect(
      process({
        a: { '@id': 'http://e/a', '@container': '@index', '@index': 'slot' },
      }).mappings.get('a')?.index,
    ).toBe('slot');
  });

  it('requires @container @type to agree with the @type mapping', () => {
    const defaulted = process({ a: { '@id': 'http://e/a', '@container': '@type' } }).mappings.get(
      'a',
    );
    expect(defaulted?.type).toBe('@id');
    expect(
      process({
        a: { '@id': 'http://e/a', '@container': '@type', '@type': '@vocab' },
      }).mappings.get('a')?.type,
    ).toBe('@vocab');
    expect(
      failureOf(() =>
        process({ a: { '@id': 'http://e/a', '@container': '@type', '@type': 'http://e/t' } }),
      ).code,
    ).toBe('invalid type mapping');
  });

  it('restricts reverse terms to index and set containers', () => {
    expect(
      process({ a: { '@reverse': 'http://e/a', '@container': ['@index', '@set'] } }).mappings.get(
        'a',
      )?.reverse,
    ).toBe(true);
    expect(
      process({ a: { '@reverse': 'http://e/a', '@container': '@set' } }).mappings.get('a')
        ?.container,
    ).toEqual(['@set']);
    expect(
      failureOf(() => process({ a: { '@reverse': 'http://e/a', '@container': '@language' } })).code,
    ).toBe('invalid reverse property');
  });

  it('validates language, direction, prefix and nest members', () => {
    expect(
      process({ a: { '@id': 'http://e/a', '@language': 'EN' } }).mappings.get('a')?.language,
    ).toBe('en');
    expect(
      process({ a: { '@id': 'http://e/a', '@language': null } }).mappings.get('a')?.language,
    ).toBeNull();
    expect(failureOf(() => process({ a: { '@id': 'http://e/a', '@language': 5 } })).code).toBe(
      'invalid language mapping',
    );
    expect(
      process({ a: { '@id': 'http://e/a', '@direction': 'rtl' } }).mappings.get('a')?.direction,
    ).toBe('rtl');
    expect(
      process({ a: { '@id': 'http://e/a', '@direction': null } }).mappings.get('a')?.direction,
    ).toBeNull();
    expect(failureOf(() => process({ a: { '@id': 'http://e/a', '@direction': 'up' } })).code).toBe(
      'invalid base direction',
    );
    expect(
      process({ ex: { '@id': 'http://e.org/', '@prefix': true } }).mappings.get('ex')?.prefix,
    ).toBe(true);
    expect(
      process({ ex: { '@id': 'http://e.org/', '@prefix': false } }).mappings.get('ex')?.prefix,
    ).toBe(false);
    expect(failureOf(() => process({ a: { '@id': '@id', '@prefix': true } })).code).toBe(
      'invalid term definition',
    );
    expect(process({ a: { '@id': 'http://e/a', '@nest': '@nest' } }).mappings.get('a')?.nest).toBe(
      '@nest',
    );
    expect(
      process({ a: { '@id': 'http://e/a', '@nest': 'details' } }).mappings.get('a')?.nest,
    ).toBe('details');
    expect(failureOf(() => process({ a: { '@id': 'http://e/a', '@nest': '@id' } })).code).toBe(
      'invalid @nest value',
    );
  });

  it('rejects 1.0-only term definition keys in 1.0 mode', () => {
    const runtime = makeRuntime({ initialMode: 'json-ld-1.0' });
    for (const definition of [
      { '@id': 'http://e/a', '@context': { x: 'http://e/x' } },
      { '@id': 'http://e/a', '@index': 'slot' },
      { '@id': 'http://e/a', '@protected': true },
    ]) {
      expect(failureOf(() => process({ a: definition }, runtime)).code).toBe(
        'invalid term definition',
      );
    }
  });

  it('protects terms through @protected and allows identical redefinitions', () => {
    const runtime = makeRuntime();
    const protectedCtx = process(
      [
        {
          '@version': 1.1,
          '@protected': true,
          p: 'http://e/p',
          open: { '@id': 'http://e/open', '@protected': false },
        },
        { p: 'http://e/p' },
      ],
      runtime,
    );
    expect(protectedCtx.mappings.get('p')?.protected).toBe(true);
    expect(protectedCtx.mappings.get('open')?.protected).toBe(false);
    expect(
      failureOf(() =>
        process([{ '@version': 1.1, '@protected': true, p: 'http://e/p' }, { p: 'http://e/q' }]),
      ).code,
    ).toBe('protected term redefinition');
    expect(
      failureOf(() =>
        process([
          { '@version': 1.1, p: { '@id': 'http://e/p', '@protected': true } },
          { p: { '@id': 'http://e/p', '@type': '@id' } },
        ]),
      ).code,
    ).toBe('protected term redefinition');
  });
});

describe('context keywords and remote contexts', () => {
  it('compares @base values through absolute, relative and array forms', () => {
    const runtime = makeRuntime();
    expect(process({ '@base': 'http://e.org/root/' }, runtime).base).toBe('http://e.org/root/');
    expect(process({ '@base': null }, runtime).base).toBeNull();
    expect(process({ '@base': 'first/' }, runtime).base).toBe('first/');
    expect(process([{ '@base': 'first/' }, { '@base': 'second/' }], runtime).base).toBe('second/');
    expect(process([{ '@base': 'http://e.org/base/' }, { '@base': 'sub/' }], runtime).base).toBe(
      'http://e.org/base/sub/',
    );
    expect(failureOf(() => process({ '@base': 5 })).code).toBe('invalid base IRI');
  });

  it('accepts absolute @vocab in 1.0 and allows nulling @vocab', () => {
    const legacy = process(
      { '@vocab': 'http://e.org/v#' },
      makeRuntime({ initialMode: 'json-ld-1.0' }),
    );
    expect(legacy.vocab).toBe('http://e.org/v#');
    expect(process({ '@vocab': null }).vocab).toBeUndefined();
    expect(failureOf(() => process({ '@vocab': 5 })).code).toBe('invalid vocab mapping');
    expect(failureOf(() => process({ '@vocab': '@nope' })).code).toBe('invalid vocab mapping');
    expect(
      failureOf(() => process({ '@vocab': 'rel' }, makeRuntime({ initialMode: 'json-ld-1.0' })))
        .code,
    ).toBe('invalid vocab mapping');
  });

  it('handles @language and @direction defaults and their refusals', () => {
    expect(process({ '@language': 'GERMAN' }).language).toBe('german');
    expect(process({ '@language': null }).language).toBeUndefined();
    expect(failureOf(() => process({ '@language': 5 })).code).toBe('invalid default language');
    expect(process({ '@direction': 'ltr' }).direction).toBe('ltr');
    expect(process({ '@direction': null }).direction).toBeUndefined();
    expect(failureOf(() => process({ '@direction': 'up' })).code).toBe('invalid base direction');
    expect(
      failureOf(() => process({ '@direction': 'ltr' }, makeRuntime({ initialMode: 'json-ld-1.0' })))
        .code,
    ).toBe('invalid context entry');
  });

  it('accepts @version 1.1 and refuses unsupported versions', () => {
    const ctx = process({ '@version': 1.1 });
    expect(ctx.processingMode).toBe('json-ld-1.1');
    expect(failureOf(() => process({ '@version': 1.0 })).code).toBe('invalid @version value');
    expect(
      failureOf(() => process({ '@version': 1.1 }, makeRuntime({ initialMode: 'json-ld-1.0' })))
        .code,
    ).toBe('processing mode conflict');
  });

  it('handles @propagate and 1.0 refusals for 1.1 context keywords', () => {
    const runtime = makeRuntime();
    const propagated = process({ '@propagate': false, '@vocab': 'http://e.org/v#' }, runtime);
    expect(propagated.vocab).toBe('http://e.org/v#');
    expect(propagated.previous).toBeDefined();
    const legacy = makeRuntime({ initialMode: 'json-ld-1.0' });
    expect(failureOf(() => process({ '@propagate': true }, legacy)).code).toBe(
      'invalid context entry',
    );
    expect(failureOf(() => process({ '@import': 'http://e.org/ctx' }, legacy)).code).toBe(
      'invalid context entry',
    );
    expect(failureOf(() => process({ '@propagate': 'yes' })).code).toBe('invalid @propagate value');
  });

  it('propagates non-propagating contexts and retains the previous context', () => {
    const runtime = makeRuntime();
    const inner = process({ '@vocab': 'http://e.org/v#' }, runtime);
    const local = processContext(runtime, inner, {
      '@propagate': false,
      '@vocab': 'http://x.org/',
    });
    expect(local.vocab).toBe('http://x.org/');
    expect(local.previous).toBe(inner);
    expect(processContext(runtime, local, { more: 'http://e.org/m' }).vocab).toBe('http://x.org/');
  });

  it('returns the active context for empty arrays and empty resolved lists', () => {
    const runtime = makeRuntime();
    const base = initialContext(runtime);
    expect(processContext(runtime, base, [])).toBe(base);
    const emptyRemote = makeRuntime({
      documents: { 'http://e.org/empty': JSON.stringify({ '@context': [] }) },
    });
    const emptyBase = initialContext(emptyRemote);
    expect(processContext(emptyRemote, emptyBase, 'http://e.org/empty')).toBe(emptyBase);
  });

  it('loads remote contexts, caches them and resolves relative references inside them', () => {
    const runtime = makeRuntime({
      documentBase: 'http://e.org/dir/doc.jsonld',
      documents: {
        'http://e.org/dir/ctx.jsonld': JSON.stringify({
          '@context': [
            null,
            { a: 'http://e.org/a', nested: { '@id': 'http://e.org/n', '@context': 'deep.jsonld' } },
          ],
        }),
        'http://e.org/dir/deep.jsonld': JSON.stringify({ '@context': { b: 'http://e.org/b' } }),
      },
    });
    const ctx = processContext(runtime, initialContext(runtime), ['ctx.jsonld', 'ctx.jsonld']);
    expect(expandIri(runtime, ctx, 'a', { vocab: true })).toBe('http://e.org/a');
    expect(runtime.resolvedContexts.has('http://e.org/dir/ctx.jsonld')).toBe(true);
    expect(runtime.resolvedContexts.has('http://e.org/dir/deep.jsonld')).toBe(true);
    expect(ctx.mappings.get('nested')?.context).toEqual('http://e.org/dir/deep.jsonld');
  });

  it('resolves array and term-scoped contexts against the remote context URL', () => {
    const runtime = makeRuntime({
      documents: {
        'http://e.org/dir/outer.jsonld': JSON.stringify({
          '@context': {
            t: {
              '@id': 'http://e.org/t',
              '@context': [{ inner: 'http://e.org/inner' }, 'tail.jsonld', 5],
            },
            u: { '@id': 'http://e.org/u', '@context': { x: 'http://e.org/x' } },
            plain: 'http://e.org/plain',
          },
        }),
        'http://e.org/dir/tail.jsonld': JSON.stringify({ '@context': { y: 'http://e.org/y' } }),
      },
    });
    const error = failureOf(() =>
      processContext(runtime, initialContext(runtime), 'http://e.org/dir/outer.jsonld'),
    );
    expect(error.code).toBe('invalid scoped context');
    const clean = makeRuntime({
      documents: {
        'http://e.org/dir/outer.jsonld': JSON.stringify({
          '@context': {
            t: {
              '@id': 'http://e.org/t',
              '@context': [{ inner: 'http://e.org/inner' }, 'tail.jsonld'],
            },
            u: { '@id': 'http://e.org/u', '@context': { x: 'http://e.org/x' } },
          },
        }),
        'http://e.org/dir/tail.jsonld': JSON.stringify({ '@context': { y: 'http://e.org/y' } }),
      },
    });
    const ctx = processContext(clean, initialContext(clean), 'http://e.org/dir/outer.jsonld');
    expect(ctx.mappings.get('t')?.context).toEqual([
      { inner: 'http://e.org/inner' },
      'http://e.org/dir/tail.jsonld',
    ]);
    expect(ctx.mappings.get('u')?.context).toEqual({ x: 'http://e.org/x' });
  });

  it('merges @import and refuses invalid imports', () => {
    const runtime = makeRuntime({
      documents: {
        'http://e.org/import.jsonld': JSON.stringify({ '@context': { a: 'http://e.org/a' } }),
        'http://e.org/multi.jsonld': JSON.stringify({
          '@context': [{ a: 'http://e.org/a' }, { b: 'http://e.org/b' }],
        }),
        'http://e.org/null.jsonld': JSON.stringify({ '@context': null }),
        'http://e.org/nested.jsonld': JSON.stringify({
          '@context': { '@import': 'http://e.org/import.jsonld', c: 'http://e.org/c' },
        }),
      },
    });
    const ctx = processContext(runtime, initialContext(runtime), {
      '@import': 'http://e.org/import.jsonld',
      a: 'http://e.org/override',
      z: 'http://e.org/z',
    });
    expect(expandIri(runtime, ctx, 'a', { vocab: true })).toBe('http://e.org/override');
    expect(expandIri(runtime, ctx, 'z', { vocab: true })).toBe('http://e.org/z');
    expect(
      failureOf(() =>
        processContext(runtime, initialContext(runtime), {
          '@import': 'http://e.org/multi.jsonld',
        }),
      ).code,
    ).toBe('invalid remote context');
    expect(
      failureOf(() =>
        processContext(runtime, initialContext(runtime), { '@import': 'http://e.org/null.jsonld' }),
      ).code,
    ).toBe('invalid remote context');
    expect(
      failureOf(() =>
        processContext(runtime, initialContext(runtime), {
          '@import': 'http://e.org/nested.jsonld',
        }),
      ).code,
    ).toBe('invalid context entry');
    expect(
      failureOf(() => processContext(runtime, initialContext(runtime), { '@import': 5 })).code,
    ).toBe('invalid @import value');
  });

  it('refuses malformed remote context documents and missing documents', () => {
    const runtime = makeRuntime({
      documents: {
        'http://e.org/bad.jsonld': '{not json',
        'http://e.org/array.jsonld': '[1, 2]',
        'http://e.org/noctx.jsonld': JSON.stringify({ other: 1 }),
        'http://e.org/number.jsonld': JSON.stringify({ '@context': [true] }),
        'http://e.org/invalid.jsonld': JSON.stringify({ '@context': [{ a: 'http://e.org/a' }, 5] }),
        'http://e.org/relative.jsonld': JSON.stringify({ '@context': 'other.jsonld' }),
        'http://e.org/other.jsonld': JSON.stringify({ '@context': { o: 'http://e.org/o' } }),
      },
    });
    expect(
      failureOf(() =>
        processContext(runtime, initialContext(runtime), 'http://e.org/missing.jsonld'),
      ).code,
    ).toBe('loading remote context failed');
    expect(
      failureOf(() => processContext(runtime, initialContext(runtime), 'http://e.org/bad.jsonld'))
        .code,
    ).toBe('loading remote context failed');
    expect(
      failureOf(() => processContext(runtime, initialContext(runtime), 'http://e.org/array.jsonld'))
        .code,
    ).toBe('invalid remote context');
    expect(
      failureOf(() => processContext(runtime, initialContext(runtime), 'http://e.org/noctx.jsonld'))
        .code,
    ).toBe('invalid remote context');
    expect(
      failureOf(() =>
        processContext(runtime, initialContext(runtime), 'http://e.org/number.jsonld'),
      ).code,
    ).toBe('invalid local context');
    expect(
      failureOf(() =>
        processContext(runtime, initialContext(runtime), 'http://e.org/invalid.jsonld'),
      ).code,
    ).toBe('invalid local context');
    const relative = processContext(
      runtime,
      initialContext(runtime),
      'http://e.org/relative.jsonld',
    );
    expect(expandIri(runtime, relative, 'o', { vocab: true })).toBe('http://e.org/o');
  });

  it('parses null context entries and scalar contexts from remote documents', () => {
    const runtime = makeRuntime({
      documents: {
        'http://e.org/nullentry.jsonld': JSON.stringify({
          '@context': [null, { a: 'http://e.org/a' }],
        }),
        'http://e.org/scalar.jsonld': JSON.stringify({ '@context': 5 }),
        'http://e.org/boolean.jsonld': JSON.stringify({ '@context': [true] }),
      },
    });
    const ctx = processContext(runtime, initialContext(runtime), 'http://e.org/nullentry.jsonld');
    expect(expandIri(runtime, ctx, 'a', { vocab: true })).toBe('http://e.org/a');
    expect(
      failureOf(() =>
        processContext(runtime, initialContext(runtime), 'http://e.org/scalar.jsonld'),
      ).code,
    ).toBe('invalid local context');
    expect(
      failureOf(() =>
        processContext(runtime, initialContext(runtime), 'http://e.org/boolean.jsonld'),
      ).code,
    ).toBe('invalid local context');
  });

  it('drops cyclic scoped contexts and overwrites local entries', () => {
    const ctxUrl = 'http://e.org/scoped.jsonld';
    const runtime = makeRuntime({
      documents: {
        [ctxUrl]: JSON.stringify({
          '@context': {
            inner: { '@id': 'http://e.org/inner', '@context': ctxUrl },
          },
        }),
      },
    });
    const ctx = processContext(runtime, initialContext(runtime), {
      outer: { '@id': 'http://e.org/outer', '@context': ctxUrl },
    });
    expect(ctx.mappings.get('outer')?.context).toBe(ctxUrl);
  });

  it('nullifies contexts without protected terms and allows overrideProtected', () => {
    const runtime = makeRuntime();
    const plain = process({ a: 'http://e.org/a' }, runtime);
    const reset = processContext(runtime, plain, null);
    expect(reset.mappings.size).toBe(0);
    const protectedCtx = process(
      [{ '@version': 1.1, '@protected': true, a: 'http://e.org/a' }],
      runtime,
    );
    expect(failureOf(() => processContext(runtime, protectedCtx, null)).code).toBe(
      'invalid context nullification',
    );
    const overridden = processContext(runtime, protectedCtx, null, { overrideProtected: true });
    expect(overridden.mappings.size).toBe(0);
  });

  it('rejects context entries that are not strings, objects or null', () => {
    expect(
      failureOf(() => processContext(makeRuntime(), initialContext(makeRuntime()), 5)).code,
    ).toBe('invalid local context');
    expect(failureOf(() => process([1])).code).toBe('invalid local context');
  });
});
