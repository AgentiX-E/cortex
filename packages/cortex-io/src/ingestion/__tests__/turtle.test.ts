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
        source: '<urn:s> <urn:p> [ <urn:q> <urn:o>',
        message: 'expected "]" after a blank node property list at end of source',
      },
      {
        source: '<urn:s> <urn:p> [ <urn:q> <urn:o> ]',
        message: 'expected "." after the statement at end of source',
      },
      {
        source: '<urn:s> <urn:p> [ <urn:q> <urn:o> ] <urn:r>',
        message: 'expected "." after the statement at code point 36',
      },
      {
        source: '<urn:s> <urn:p> ( <urn:q> <urn:o>',
        message: 'unclosed collection opened at code point 16',
      },
      { source: '<urn:s> <urn:p> [', message: 'expected a predicate at end of source' },
      {
        source: '<urn:s> <urn:p> [ <urn:q> <urn:o> ) ]',
        message: 'expected "]" after a blank node property list at code point 34',
      },
      {
        source: '[ <urn:q> <urn:o> ] ,',
        message: 'expected a predicate at code point 20',
      },
      { source: '( 1 ) .', message: 'expected a predicate at code point 6' },
      { source: '[] .', message: 'expected a predicate at code point 3' },
      {
        source: '[ <urn:p> <urn:o> ]',
        message: 'expected "." after the statement at end of source',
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
      { source: '"""abc', message: 'unterminated long string at code point 0' },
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
      {
        source: 'ex:a\\q <urn:p> <urn:o> .',
        message: 'invalid escape in prefixed name at code point 4',
      },
      { source: 'ex:a%zz <urn:p> <urn:o> .', message: 'unexpected character "%" at code point 4' },
      { source: '_:·x <urn:p> <urn:o> .', message: 'invalid blank node label at code point 0' },
    ];
    for (const failure of failures) {
      const outcome = decoder.decode(blobOf(failure.source), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([
        { reason: 'decode-failed', detail: `turtle: ${failure.message}` },
      ]);
    }
  });

  it('decodes long strings with escapes, quotes and raw newlines', () => {
    const document =
      '@prefix ex: <http://example.org/> .\n' +
      'ex:a ex:p """line1\nline "2" \\"end\\" \\u0041""" .\n' +
      "ex:b ex:q '''single 'x' \\'y\\'''' .\n" +
      'ex:c ex:r """""" .\n';
    const outcome = decoder.decode(blobOf(document), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels?.object)).toEqual([
      'line1\nline "2" "end" A',
      "single 'x' 'y'",
      '',
    ]);
    for (const chunk of outcome.chunks) {
      expect(chunk.labels?.objectKind).toBe('literal');
      expect(sliceCodePoints(document, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
  });

  it('refuses a fourth trailing quote after a long string', () => {
    const source = '@prefix ex: <http://example.org/> .\nex:s ex:p """abc""""@en .\n';
    const outcome = decoder.decode(blobOf(source), ctx);
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: expect.stringContaining('turtle: ') as string },
    ]);
  });

  it('expands blank node property lists as object, subject and standalone statement', () => {
    const document =
      '@prefix ex: <http://example.org/> .\n' +
      'ex:s ex:p [ ex:q ex:o ; ex:r ex:o2 ] .\n' +
      '[ ex:a ex:b ] .\n' +
      '[ ex:c [ ex:d "x" ] ] ex:e ex:f .\n' +
      'ex:s ex:empty [ ] .\n';
    const outcome = decoder.decode(blobOf(document), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: '_:anon1',
        predicate: 'http://example.org/q',
        object: 'http://example.org/o',
        objectKind: 'iri',
      },
      {
        subject: '_:anon1',
        predicate: 'http://example.org/r',
        object: 'http://example.org/o2',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/p',
        object: '_:anon1',
        objectKind: 'blank',
      },
      {
        subject: '_:anon2',
        predicate: 'http://example.org/a',
        object: 'http://example.org/b',
        objectKind: 'iri',
      },
      {
        subject: '_:anon4',
        predicate: 'http://example.org/d',
        object: 'x',
        objectKind: 'literal',
      },
      {
        subject: '_:anon3',
        predicate: 'http://example.org/c',
        object: '_:anon4',
        objectKind: 'blank',
      },
      {
        subject: '_:anon3',
        predicate: 'http://example.org/e',
        object: 'http://example.org/f',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/empty',
        object: '_:anon5',
        objectKind: 'blank',
      },
    ]);
    expect(outcome.chunks[0]?.text).toBe('[ ex:q ex:o ; ex:r ex:o2 ]');
    expect(outcome.chunks[2]?.text).toBe('ex:s ex:p [ ex:q ex:o ; ex:r ex:o2 ]');
    expect(outcome.chunks[3]?.text).toBe('[ ex:a ex:b ]');
    expect(outcome.chunks[6]?.text).toBe('[ ex:c [ ex:d "x" ] ] ex:e ex:f');
    expect(outcome.chunks[7]?.text).toBe('ex:s ex:empty [ ]');
    const trailing = decoder.decode(
      blobOf('@prefix ex: <http://example.org/> .\nex:s ex:p [ ex:q ex:o ; ] .\n'),
      ctx,
    );
    expect(trailing.refusals).toEqual([]);
    expect(trailing.chunks).toHaveLength(2);
    for (const chunk of outcome.chunks) {
      expect(sliceCodePoints(document, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
  });

  it('expands collections into rdf:first/rdf:rest chains, nested and in subject position', () => {
    const document =
      '@prefix ex: <http://example.org/> .\n' +
      'ex:s ex:p ( ex:a "b" ( ex:c ) ) .\n' +
      '( ex:x ex:y ) ex:q ex:r .\n' +
      'ex:s ex:empty ( ) .\n';
    const outcome = decoder.decode(blobOf(document), ctx);
    expect(outcome.refusals).toEqual([]);
    const FIRST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#first';
    const REST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest';
    const NIL = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil';
    const triples = outcome.chunks.map((chunk) => [
      chunk.labels?.subject,
      chunk.labels?.predicate,
      chunk.labels?.object,
    ]);
    expect(triples).toEqual([
      ['_:anon2', FIRST, 'http://example.org/a'],
      ['_:anon2', REST, '_:anon3'],
      ['_:anon3', FIRST, 'b'],
      ['_:anon3', REST, '_:anon4'],
      ['_:anon1', FIRST, 'http://example.org/c'],
      ['_:anon1', REST, NIL],
      ['_:anon4', FIRST, '_:anon1'],
      ['_:anon4', REST, NIL],
      ['http://example.org/s', 'http://example.org/p', '_:anon2'],
      ['_:anon5', FIRST, 'http://example.org/x'],
      ['_:anon5', REST, '_:anon6'],
      ['_:anon6', FIRST, 'http://example.org/y'],
      ['_:anon6', REST, NIL],
      ['_:anon5', 'http://example.org/q', 'http://example.org/r'],
      ['http://example.org/s', 'http://example.org/empty', NIL],
    ]);
    expect(outcome.chunks[0]?.text).toBe('( ex:a "b" ( ex:c ) )');
    expect(outcome.chunks[4]?.text).toBe('( ex:c )');
    expect(outcome.chunks[8]?.text).toBe('ex:s ex:p ( ex:a "b" ( ex:c ) )');
    expect(outcome.chunks[13]?.text).toBe('( ex:x ex:y ) ex:q ex:r');
    for (const chunk of outcome.chunks) {
      expect(sliceCodePoints(document, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
  });

  it('resolves references against the base with RFC 3986 rules', () => {
    const bases = [
      ['http://a/bb/ccc/d;p?q', 'g', 'http://a/bb/ccc/g'],
      ['http://a/bb/ccc/d;p?q', '/g', 'http://a/g'],
      ['http://a/bb/ccc/d;p?q', '//g', 'http://g'],
      ['http://a/bb/ccc/d;p?q', '?y', 'http://a/bb/ccc/d;p?y'],
      ['http://a/bb/ccc/d;p?q', '#s', 'http://a/bb/ccc/d;p?q#s'],
      ['http://a/bb/ccc/d;p?q', 'g?y#f', 'http://a/bb/ccc/g?y#f'],
      ['http://a/bb/ccc/d;p?q', '', 'http://a/bb/ccc/d;p?q'],
      ['http://a/bb/ccc/d;p?q', '../g', 'http://a/bb/g'],
      ['http://a/bb/ccc/d;p?q', './g', 'http://a/bb/ccc/g'],
      ['http://a/bb/ccc/d;p?q', 'g;x', 'http://a/bb/ccc/g;x'],
      ['http://a/bb/ccc/d;p?q', '.', 'http://a/bb/ccc/'],
      ['http://a/bb/ccc/d;p?q', '..', 'http://a/bb/'],
      ['http://a/bb/ccc/d;p?q', '../../g', 'http://a/g'],
      ['http://a/bb/ccc/d;p?q', '//g/x', 'http://g/x'],
      ['http://a', 'g', 'http://a/g'],
      ['http://a', '', 'http://a'],
      ['urn:abc', 'def', 'urn:def'],
      ['urn:abc', '../x', 'urn:x'],
      ['urn:abc', './x', 'urn:x'],
      ['urn:abc', '.', 'urn:'],
      ['http://abc/def/ghi', '..?a=b', 'http://abc/?a=b'],
    ];
    for (const [base, ref, expected] of bases) {
      const document = `@base <${base}> .\n<urn:s> <urn:p> <${ref}> .\n`;
      const outcome = decoder.decode(blobOf(document), ctx);
      expect(outcome.refusals).toEqual([]);
      expect(outcome.chunks[0]?.labels?.object).toBe(expected);
    }
  });

  it('resolves a relative @base against the previous base', () => {
    const document = '@base <http://a/b/c/d;p?q> .\n@base <../x> .\n<urn:s> <urn:p> <g> .\n';
    const outcome = decoder.decode(blobOf(document), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels?.object).toBe('http://a/b/g');
  });

  it('accepts unicode PN_CHARS names, percent escapes, local escapes and unicode blank labels', () => {
    const document =
      '@prefix ex: <http://example.org/> .\n' +
      '@prefix a·̀ͯ‿.⁀: <http://u.example/> .\n' +
      'ex:0 ex:p ex:_x ; ex:percent ex:%25 ; ex:esc ex:foo\\,bar ;\n' +
      '  ex:slash ex:a\\/b ; ex:dash ex:\\-x ; ex:mid ex:a.b ;\n' +
      '  ex:uni ex:ÀÖø ; ex:uni ex:a·̀ͯ‿.⁀ ; ex:blank _:a·̀ͯ‿.⁀ .\n' +
      'a·̀ͯ‿.⁀:s a·̀ͯ‿.⁀:o a·̀ͯ‿.⁀:p .\n';
    const outcome = decoder.decode(blobOf(document), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels?.object)).toEqual([
      'http://example.org/_x',
      'http://example.org/%25',
      'http://example.org/foo,bar',
      'http://example.org/a/b',
      'http://example.org/-x',
      'http://example.org/a.b',
      'http://example.org/ÀÖø',
      'http://example.org/a·̀ͯ‿.⁀',
      '_:a·̀ͯ‿.⁀',
      'http://u.example/p',
    ]);
  });

  it('scans decimal, double and signed numeric literals including trailing-dot statements', () => {
    const document =
      '@prefix ex: <http://example.org/> .\n' +
      'ex:s ex:a .5 ; ex:b 1.e3 ; ex:c .5e2 ; ex:d +3 ; ex:e 1.\n' +
      'ex:s ex:f 1E3 ; ex:g 2e+4 .\n';
    const outcome = decoder.decode(blobOf(document), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(
      outcome.chunks.map((chunk) => [chunk.labels?.object, chunk.labels?.objectDatatype]),
    ).toEqual([
      ['.5', `${XSD}decimal`],
      ['1.e3', `${XSD}double`],
      ['.5e2', `${XSD}double`],
      ['+3', `${XSD}integer`],
      ['1', `${XSD}integer`],
      ['1E3', `${XSD}double`],
      ['2e+4', `${XSD}double`],
    ]);
  });
});
