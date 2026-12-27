/**
 * The turtle adapter: probing, tokenisation, triple chunks with code-point spans and resolved
 * labels, and every named refusal the subset promises.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { turtleAdapter } from '../adapters/structured/turtle.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.ttl', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (turtleAdapter.detector === undefined || turtleAdapter.decoder === undefined) {
    throw new Error('turtle adapter fixture is incomplete');
  }
  return { detector: turtleAdapter.detector, decoder: turtleAdapter.decoder };
}

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

describe('turtle adapter probe', () => {
  const { detector } = entry();

  it('recognises by hint, extension and content, and refuses the rest', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'TURTLE' })).toMatchObject({
      ok: true,
      formatId: 'turtle',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'graph.TTL' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('x'), { uri: 'lake/data.turtle' })).toMatchObject({ ok: true });
    for (const source of [
      '@prefix ex: <http://example.org/> .',
      '@base <http://example.org/> .',
      'PREFIX ex: <http://example.org/>',
      'BASE <http://example.org/>',
      '<http://example.org/s> <http://example.org/p> "o" .',
      '_:b0 <http://example.org/p> "o" .',
    ]) {
      expect(detector.probe(bytesOf(source), {})).toMatchObject({ ok: true, confidence: 0.85 });
    }
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('<http://example.org/s> "literal" .'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf('   '), {})).toMatchObject({ ok: false });
  });
});

describe('turtle adapter decode', () => {
  const { decoder } = entry();

  it('emits one symbol chunk per triple with resolved labels and exact spans', () => {
    const text =
      '# a comment\n' +
      '@prefix ex: <http://example.org/> .\n' +
      'ex:alice a ex:Person ;\n' +
      '  ex:name "Alice", "Ali" ;\n' +
      '  ex:knows ex:bob .\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'triple-1',
      'triple-2',
      'triple-3',
      'triple-4',
    ]);
    expect(outcome.chunks.map((chunk) => chunk.kind)).toEqual([
      'symbol',
      'symbol',
      'symbol',
      'symbol',
    ]);
    expect(outcome.chunks[0]).toMatchObject({
      text: 'ex:alice a ex:Person',
      labels: {
        subject: 'http://example.org/alice',
        predicate: RDF_TYPE,
        object: 'http://example.org/Person',
        objectKind: 'iri',
      },
    });
    expect(outcome.chunks[1]?.text).toBe('ex:name "Alice"');
    expect(outcome.chunks[1]?.labels).toEqual({
      subject: 'http://example.org/alice',
      predicate: 'http://example.org/name',
      object: 'Alice',
      objectKind: 'literal',
    });
    expect(outcome.chunks[2]?.text).toBe('"Ali"');
    expect(outcome.chunks[2]?.labels).toEqual({
      subject: 'http://example.org/alice',
      predicate: 'http://example.org/name',
      object: 'Ali',
      objectKind: 'literal',
    });
    expect(outcome.chunks[3]?.text).toBe('ex:knows ex:bob');
    for (const chunk of outcome.chunks) {
      expect(sliceCodePoints(text, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
  });

  it('writes labels for typed, tagged, numeric and boolean literals and blank nodes', () => {
    const document =
      '@prefix ex: <http://example.org/> .\n' +
      'ex:s ex:int 30 ; ex:neg -2 ; ex:dec 1.75 ; ex:dbl 1e3 ; ex:flag false ;\n' +
      '  ex:tag "x"^^ex:Tag ; ex:lang "bonjour"@fr ; ex:blank _:b0 ; ex:anon [] ; ex:empty [] .\n';
    const outcome = decoder.decode(blobOf(document), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/int',
        object: '30',
        objectKind: 'literal',
        objectDatatype: `${XSD}integer`,
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/neg',
        object: '-2',
        objectKind: 'literal',
        objectDatatype: `${XSD}integer`,
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/dec',
        object: '1.75',
        objectKind: 'literal',
        objectDatatype: `${XSD}decimal`,
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/dbl',
        object: '1e3',
        objectKind: 'literal',
        objectDatatype: `${XSD}double`,
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/flag',
        object: 'false',
        objectKind: 'literal',
        objectDatatype: `${XSD}boolean`,
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/tag',
        object: 'x',
        objectKind: 'literal',
        objectDatatype: 'http://example.org/Tag',
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/lang',
        object: 'bonjour',
        objectKind: 'literal',
        objectLanguage: 'fr',
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/blank',
        object: '_:b0',
        objectKind: 'blank',
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/anon',
        object: '_:anon1',
        objectKind: 'blank',
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/empty',
        object: '_:anon2',
        objectKind: 'blank',
      },
    ]);
  });

  it('decodes escapes in strings and IRIs and keeps astral code points exact', () => {
    const text = String.raw`@prefix ex: <http://example.org/> .
ex:s ex:p "tab\there\nline\u0041\U0001F600\\\"\'\b\f\r" , 'single\ttab' ,
  <http://example.org/\u0061\U00000062> .
`;
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels?.object).toBe('tab\there\nlineA😀\\"\'\b\f\r');
    expect(outcome.chunks[1]?.labels?.object).toBe('single\ttab');
    expect(outcome.chunks[2]?.labels?.object).toBe('http://example.org/ab');
    const emojiDoc = '@prefix ex: <http://example.org/> .\nex:s ex:p "😀" .\n';
    const emoji = decoder.decode(blobOf(emojiDoc), ctx);
    const chunk = emoji.chunks[0];
    expect(chunk?.text).toBe('ex:s ex:p "😀"');
    expect(sliceCodePoints(emojiDoc, chunk!.span.start, chunk!.span.end)).toBe(chunk?.text);
    expect(chunk?.labels?.object).toBe('😀');
  });

  it('resolves prefixes, the default prefix, SPARQL directives and a base', () => {
    const text =
      'PREFIX ex: <http://example.org/>\n' +
      '@prefix : <http://default.example/> .\n' +
      'BASE <http://base.example/dir/>\n' +
      '@base <http://other.example/doc#part> .\n' +
      ':s ex:p <x> .\n' +
      '<#frag> ex:p :o .\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://default.example/s',
        predicate: 'http://example.org/p',
        object: 'http://other.example/x',
        objectKind: 'iri',
      },
      {
        subject: 'http://other.example/doc#frag',
        predicate: 'http://example.org/p',
        object: 'http://default.example/o',
        objectKind: 'iri',
      },
    ]);
    const fragment = decoder.decode(
      blobOf('@base <http://example.org/doc> .\n<#frag> <p> "v" .\n'),
      ctx,
    );
    expect(fragment.chunks[0]?.labels?.subject).toBe('http://example.org/doc#frag');
    const nested = decoder.decode(
      blobOf('@base <http://example.org/dir/> .\nBASE <sub/>\n<a> <p> "v" .\n'),
      ctx,
    );
    expect(nested.chunks[0]?.labels).toEqual({
      subject: 'http://example.org/dir/sub/a',
      predicate: 'http://example.org/dir/sub/p',
      object: 'v',
      objectKind: 'literal',
    });
    const relativePrefix = decoder.decode(
      blobOf('@base <http://example.org/dir/> .\n@prefix ex: <vocab#> .\nex:a ex:p ex:b .\n'),
      ctx,
    );
    expect(relativePrefix.chunks[0]?.labels?.subject).toBe('http://example.org/dir/vocab#a');
  });

  it('accepts blank subjects, anonymous subjects, predicate lists, trailing semicolons and dotted names', () => {
    const text =
      '@prefix ex: <http://example.org/> .\n' +
      '_:anon1 ex:p ex:o .\n' +
      '[] ex:p ex:o .\n' +
      'ex:a.b ex:p ex:o ; ; ex:q ex:r ; .\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: '_:anon1',
        predicate: 'http://example.org/p',
        object: 'http://example.org/o',
        objectKind: 'iri',
      },
      {
        subject: '_:anon2',
        predicate: 'http://example.org/p',
        object: 'http://example.org/o',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/a.b',
        predicate: 'http://example.org/p',
        object: 'http://example.org/o',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/a.b',
        predicate: 'http://example.org/q',
        object: 'http://example.org/r',
        objectKind: 'iri',
      },
    ]);
    expect(outcome.chunks.map((chunk) => chunk.text)).toEqual([
      '_:anon1 ex:p ex:o',
      '[] ex:p ex:o',
      'ex:a.b ex:p ex:o',
      'ex:q ex:r',
    ]);
  });

  it('accepts internal dots and colons in prefixed names and dots in blank labels', () => {
    const text =
      '@prefix e.g: <http://x/> .\n' +
      '@prefix : <http://d/> .\n' +
      'e.g:s.1 e.g:p e.g:o..2 .\n' +
      ':a:b:c :::: :3.s .\n' +
      '_:b.0 :p :o.1 .\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://x/s.1',
        predicate: 'http://x/p',
        object: 'http://x/o..2',
        objectKind: 'iri',
      },
      {
        subject: 'http://d/a:b:c',
        predicate: 'http://d/:::',
        object: 'http://d/3.s',
        objectKind: 'iri',
      },
      {
        subject: '_:b.0',
        predicate: 'http://d/p',
        object: 'http://d/o.1',
        objectKind: 'iri',
      },
    ]);
  });

  it('reads SPARQL keywords case-insensitively and seeds the base from an absolute source uri', () => {
    const text = 'pReFiX ex: <http://x/>\nBaSe <http://b.example/dir/>\n<s> ex:p <o> .\n';
    const blob: SourceBlob = {
      ref: { uri: 'https://w3c.example/dir/doc.ttl', tenant: 'T', workspace: 'W' },
      bytes: bytesOf('prefix ex: <http://x/>\n<s> ex:p <o> .\n'),
    };
    const outcome = decoder.decode(blob, ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels).toEqual({
      subject: 'https://w3c.example/dir/s',
      predicate: 'http://x/p',
      object: 'https://w3c.example/dir/o',
      objectKind: 'iri',
    });
    const overridden = decoder.decode(
      {
        ref: { uri: 'https://w3c.example/dir/doc.ttl', tenant: 'T', workspace: 'W' },
        bytes: bytesOf(text),
      },
      ctx,
    );
    expect(overridden.refusals).toEqual([]);
    expect(overridden.chunks[0]?.labels).toMatchObject({
      subject: 'http://b.example/dir/s',
      object: 'http://b.example/dir/o',
    });
  });

  it('refuses a dash-start local part and an IRI escape that decodes to a forbidden character', () => {
    expect(decoder.decode(blobOf('@prefix ex: <http://x/> .\nex:-x ex:p ex:o .'), ctx)).toEqual({
      chunks: [],
      refusals: [
        {
          reason: 'decode-failed',
          detail: expect.stringContaining(
            'turtle: invalid prefixed name local part at code point 29',
          ) as string,
        },
      ],
    });
    for (const escape of ['\\u0020', '\\u003C', '\\u003E']) {
      const outcome = decoder.decode(blobOf(`<http://x/${escape}> <p> <o> .`), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals[0]).toEqual({
        reason: 'decode-failed',
        detail: expect.stringContaining(
          'turtle: escaped character is not allowed in an IRI at code point 10',
        ) as string,
      });
    }
  });

  it('reports empty sources when there is no content, no tokens or no triples', () => {
    expect(decoder.decode(blobOf('  \n\t'), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'turtle source has no content' }],
    });
    expect(decoder.decode(blobOf('# only a comment\n# another'), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'turtle source has no triples' }],
    });
    expect(decoder.decode(blobOf('@prefix ex: <http://example.org/> .\n'), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'turtle source has no triples' }],
    });
  });

  it('refuses a bad statement as a unit and continues with the next one', () => {
    const text =
      '@prefix ex: <http://example.org/> .\n' +
      'ex:bad ex:p .\n' +
      'ex:good ex:p "ok" .\n' +
      '@prefix ex: <http://second.example/> .\n' +
      'ex:tail ex:q ex:r .\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: expect.stringContaining('turtle: expected an object at code point') as string,
      },
    ]);
    expect(outcome.chunks.map((chunk) => chunk.labels?.subject)).toEqual([
      'http://example.org/good',
      'http://second.example/tail',
    ]);
    expect(outcome.chunks[0]?.text).toBe('ex:good ex:p "ok"');
    const endOfSource = decoder.decode(
      blobOf('@prefix ex: <http://example.org/> .\nex:s ex:p'),
      ctx,
    );
    expect(endOfSource.chunks).toEqual([]);
    expect(endOfSource.refusals).toEqual([
      { reason: 'decode-failed', detail: 'turtle: expected an object at end of source' },
    ]);
  });

  it('refuses parser errors with named details', () => {
    const failures: { source: string; message: string }[] = [
      { source: '"lit" <p> <o> .', message: 'expected a subject at code point 0' },
      { source: 'a <p> <o> .', message: 'expected a subject at code point 0' },
      { source: '<urn:s> "x" <urn:o> .', message: 'expected a predicate at code point 8' },
      { source: '<urn:s> <urn:p> , <urn:o> .', message: 'expected an object at code point 16' },
      {
        source: '<urn:s> <urn:p> <urn:o>',
        message: 'expected "." after the statement at end of source',
      },
      {
        source: '<urn:s> <urn:p> <urn:o> <urn:q>',
        message: 'expected "." after the statement at code point 24',
      },
      { source: '<urn:s> <urn:p> <urn:o> ;', message: 'expected a predicate at end of source' },
      {
        source: '<urn:s> <urn:p> <urn:o> ; ; <urn:q>',
        message: 'expected an object at end of source',
      },
      {
        source: '<urn:s> <urn:p> ( ) .',
        message: 'collections are not supported at code point 16',
      },
      {
        source: '<urn:s> <urn:p> [ <urn:q> <urn:o> ] .',
        message: 'only an empty [] blank node is supported at code point 16',
      },
      {
        source: '<urn:s> <urn:p> [',
        message: 'only an empty [] blank node is supported at code point 16',
      },
      { source: '<urn:s> <urn:p> "x"^^"y" .', message: 'expected an IRI at code point 21' },
      { source: '<urn:s> <urn:p> "x"^^', message: 'expected a datatype after ^^ at end of source' },
      { source: 'ex:s <p> <o> .', message: 'unknown prefix "ex" at code point 0' },
      { source: '<rel> <p> <o> .', message: 'relative IRI "rel" without a base at code point 0' },
      {
        source: '@prefix <p> <o> .',
        message: 'expected a bare prefix name after @prefix at code point 8',
      },
    ];
    for (const failure of failures) {
      const outcome = decoder.decode(blobOf(failure.source), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([
        { reason: 'decode-failed', detail: expect.stringContaining(failure.message) as string },
      ]);
    }
  });

  it('refuses directive errors and unsupported relative bases', () => {
    const failures: { source: string; message: string }[] = [
      { source: '@prefix', message: 'expected a prefix name after @prefix at end of source' },
      {
        source: '@prefix 1 <http://x/> .',
        message: 'expected a bare prefix name after @prefix at code point 8',
      },
      {
        source: '@prefix ex:a <http://x/> .',
        message: 'expected a bare prefix name after @prefix at code point 8',
      },
      { source: '@prefix ex:', message: 'expected a namespace IRI after @prefix at end of source' },
      {
        source: '@prefix ex: "x" .',
        message: 'expected a namespace IRI after @prefix at code point 12',
      },
      { source: '@prefix ex: <http://x/>', message: 'expected "." after @prefix at end of source' },
      {
        source: '@prefix ex: <http://x/> ex:a',
        message: 'expected "." after @prefix at code point 24',
      },
      { source: '@base', message: 'expected a base IRI after @base at end of source' },
      { source: '@base ex:x', message: 'expected a base IRI after @base at code point 6' },
      { source: '@base <http://x/>', message: 'expected "." after @base at end of source' },
      {
        source: '@base <relative/> .',
        message: 'relative IRI "relative/" without a base at code point 6',
      },
      {
        source: '@base <http://x/> .\n</abs> <p> "v" .',
        message: 'absolute-path IRI "/abs" is not supported at code point 20',
      },
    ];
    for (const failure of failures) {
      const outcome = decoder.decode(blobOf(failure.source), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([
        { reason: 'decode-failed', detail: expect.stringContaining(failure.message) as string },
      ]);
    }
  });

  it('stops a prefixed name before a trailing dot at end of source', () => {
    const outcome = decoder.decode(blobOf('@prefix ex: <http://x/> .\nex:a.'), ctx);
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'turtle: expected a predicate at code point 30' },
    ]);
  });

  it('refuses tokenizer failures as a whole source by name', () => {
    const failures: { source: string; message: string }[] = [
      { source: '<http://x', message: 'unterminated IRI at code point 0' },
      { source: '<http://x y>', message: 'illegal character in IRI at code point 9' },
      { source: '<http://x{y}>', message: 'illegal character in IRI at code point 9' },
      { source: '<http://x/\\q>', message: 'invalid escape sequence at code point 10' },
      { source: '<http://x/\\', message: 'unterminated escape at code point 10' },
      { source: '<http://x/\\u12G4>', message: 'invalid unicode escape at code point 10' },
      { source: '"abc', message: 'unterminated string at code point 0' },
      { source: '"a\nb"', message: 'newline in string at code point 2' },
      { source: '"""long"""', message: 'long strings are not supported at code point 0' },
      { source: '"\\q"', message: 'invalid escape sequence at code point 1' },
      { source: '"\\', message: 'unterminated escape at code point 1' },
      { source: '"\\u12"', message: 'invalid unicode escape at code point 1' },
      { source: '"\\uD800"', message: 'invalid code point in escape at code point 1' },
      { source: '"\\U00110000"', message: 'invalid code point in escape at code point 1' },
      { source: '_x', message: 'invalid blank node label at code point 0' },
      { source: '<urn:s> <urn:p> _: .', message: 'invalid blank node label at code point 16' },
      { source: 'ex. <urn:p> <urn:o> .', message: 'unexpected word "ex" at code point 0' },
      { source: '_:b.', message: 'expected a predicate at code point 3' },
      { source: '_ :', message: 'invalid blank node label at code point 0' },
      { source: '_:-x', message: 'invalid blank node label at code point 0' },
      { source: 'foo', message: 'unexpected word "foo" at code point 0' },
      { source: '@1', message: 'invalid @ token at code point 0' },
      { source: '^', message: 'stray "^" at code point 0' },
      { source: '$', message: 'unexpected character "$" at code point 0' },
      { source: 'ex:s ex:p + .', message: 'unexpected character "+" at code point 10' },
    ];
    for (const failure of failures) {
      const outcome = decoder.decode(blobOf(failure.source), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([
        { reason: 'decode-failed', detail: `turtle: ${failure.message}` },
      ]);
    }
  });
});
