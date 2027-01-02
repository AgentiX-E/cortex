/**
 * The N-Triples and N-Quads adapters over the RDF 1.1 line grammar: probing, term scanning,
 * literal and escape edges, graph labels, line-level recovery and every named refusal.
 *
 * The fixtures are literal RDF 1.1 statement lines; `tools/__tests__/test_export_interop.py` and
 * the W3C suite reading cross the producer boundary against `rdflib` and the published test set.
 */
import { describe, expect, it } from 'vitest';

import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { nquadsAdapter, ntriplesAdapter } from '../adapters/structured/rdf.js';

function entry(adapter: typeof ntriplesAdapter) {
  if (adapter.detector === undefined || adapter.decoder === undefined) {
    throw new Error('rdf adapter fixture is incomplete');
  }
  return { detector: adapter.detector, decoder: adapter.decoder };
}

const nt = entry(ntriplesAdapter);
const nq = entry(nquadsAdapter);
const utf8 = new TextEncoder();

function blobOf(text: string, fileName?: string): SourceBlob {
  return {
    ref: { uri: fileName ?? 'data.nt', tenant: 'T', workspace: 'W' },
    bytes: utf8.encode(text),
  };
}

const ctx = { sourceHash: 'h', graph: 'g' };

function decodeWith(
  which: { decoder: { decode(blob: SourceBlob, context: typeof ctx): DecodeOutcome } },
  text: string,
): DecodeOutcome {
  return which.decoder.decode(blobOf(text), ctx);
}

function failureOf(text: string, which = nt): string {
  const outcome = decodeWith(which, text);
  expect(outcome.chunks).toHaveLength(0);
  expect(outcome.refusals).toHaveLength(1);
  return `${outcome.refusals[0]?.reason}: ${outcome.refusals[0]?.detail}`;
}

function sliceCp(text: string, start: number, end: number): string {
  return [...text].slice(start, end).join('');
}

describe('ntriples and nquads probe', () => {
  it('accepts an empty probe, a hint, an extension and sniffed content', () => {
    expect(nt.detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(
      nt.detector.probe(utf8.encode('<http://x/s> <http://x/p> "o" .'), {
        formatHint: 'ntriples',
      }),
    ).toMatchObject({ ok: true, formatId: 'ntriples', confidence: 0.95 });
    expect(
      nt.detector.probe(utf8.encode('<http://x/s> <http://x/p> "o" .'), { fileName: 'a.nt' }),
    ).toMatchObject({ ok: true, formatId: 'ntriples', confidence: 0.95 });
    expect(
      nt.detector.probe(utf8.encode('# comment\n<http://x/s> <http://x/p> "o" .\n'), {}),
    ).toMatchObject({ ok: true, formatId: 'ntriples', confidence: 0.85 });
    expect(
      nq.detector.probe(utf8.encode('<http://x/s> <http://x/p> "o" <http://x/g> .'), {}),
    ).toMatchObject({ ok: true, formatId: 'nquads', confidence: 0.85 });
    expect(
      nq.detector.probe(utf8.encode('<http://x/s> <http://x/p> "o" .'), { fileName: 'a.nq' }),
    ).toMatchObject({ ok: true, formatId: 'nquads', confidence: 0.95 });
  });

  it('refuses content that belongs to the other line syntax or does not parse', () => {
    expect(
      nt.detector.probe(utf8.encode('<http://x/s> <http://x/p> "o" <http://x/g> .'), {}),
    ).toMatchObject({ ok: false, refusal: { reason: 'signature-mismatch' } });
    expect(nq.detector.probe(utf8.encode('<http://x/s> <http://x/p> "o" .'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(nt.detector.probe(utf8.encode('<http://x/s> broken\n'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(nt.detector.probe(utf8.encode('# only a comment\n'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(nq.detector.probe(utf8.encode('<http://x/s> bad\n'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });
});

describe('ntriples decode', () => {
  it('decodes IRIs, blank nodes, literals, comments and spans', () => {
    const text =
      '# header comment\n' +
      '\n' +
      '<http://x/s> <http://x/p> <http://x/o> . # trailing\n' +
      '_:b0 <http://x/p> "plain" .\n' +
      '<http://x/s> <http://x/p> "bonjour"@fr .\n' +
      '<http://x/s> <http://x/age> "30"^^<http://www.w3.org/2001/XMLSchema#integer> .\n';
    const outcome = decodeWith(nt, text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(4);
    const first = outcome.chunks[0];
    expect(first?.id).toBe('triple-1');
    expect(first?.kind).toBe('symbol');
    expect(first?.labels).toEqual({
      subject: 'http://x/s',
      predicate: 'http://x/p',
      object: 'http://x/o',
      objectKind: 'iri',
    });
    expect(first?.text).toBe('<http://x/s> <http://x/p> <http://x/o> .');
    expect(first?.span).toEqual({ start: 18, end: 58 });
    expect(outcome.chunks[1]?.labels).toEqual({
      subject: '_:b0',
      predicate: 'http://x/p',
      object: 'plain',
      objectKind: 'literal',
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      subject: 'http://x/s',
      predicate: 'http://x/p',
      object: 'bonjour',
      objectKind: 'literal',
      objectLanguage: 'fr',
    });
    expect(outcome.chunks[3]?.labels).toEqual({
      subject: 'http://x/s',
      predicate: 'http://x/age',
      object: '30',
      objectKind: 'literal',
      objectDatatype: 'http://www.w3.org/2001/XMLSchema#integer',
    });
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(sliceCp(text, chunk.span.start, chunk.span.end));
    }
  });

  it('decodes escapes in IRIs and literals', () => {
    const text = `<http://x/\\u00e9> <http://x/p> "a\\tb\\nc\\"d\\\\e\\u00e9\\U0001F600\\'" .`;
    const outcome = decodeWith(nt, text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels).toMatchObject({
      subject: 'http://x/é',
      object: 'a\tb\nc"d\\eé😀\'',
      objectKind: 'literal',
    });
  });

  it('allows white space between a literal and its language tag or datatype', () => {
    const text =
      '<http://x/s> <http://x/p> "Alice" @en .\n' +
      '<http://x/s> <http://x/p> "2"  ^^  <http://www.w3.org/2001/XMLSchema#integer> .\n';
    const outcome = decodeWith(nt, text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels).toMatchObject({ object: 'Alice', objectLanguage: 'en' });
    expect(outcome.chunks[1]?.labels).toMatchObject({
      object: '2',
      objectDatatype: 'http://www.w3.org/2001/XMLSchema#integer',
    });
    expect(failureOf('<http://x/s> <http://x/p> "2" ^^ "nope" .\n')).toContain(
      'expected a datatype IRI after ^^',
    );
  });

  it('refuses an IRI escape that decodes to a forbidden character', () => {
    expect(failureOf('<http://x/\\u0020> <http://x/p> "o" .\n')).toContain(
      'escaped character is not allowed in an IRI at code point 10',
    );
    expect(failureOf('<http://x/\\u003C> <http://x/p> "o" .\n')).toContain(
      'escaped character is not allowed in an IRI at code point 10',
    );
  });

  it('keeps good lines around a broken line and names the line', () => {
    const outcome = decodeWith(
      nt,
      '<http://x/a> <http://x/p> "ok" .\n<http://x/b broken\n<http://x/a> <http://x/p> "ok2" .\n',
    );
    expect(outcome.chunks.map((chunk) => chunk.labels?.object)).toEqual(['ok', 'ok2']);
    expect(outcome.refusals).toHaveLength(1);
    expect(outcome.refusals[0]?.reason).toBe('decode-failed');
    expect(outcome.refusals[0]?.detail).toMatch(/^ntriples: .+ at line 2$/);
  });

  it('reports empty for blank and comment-only sources', () => {
    expect(failureOf('')).toBe('empty: ntriples source has no content');
    expect(failureOf('   \n\t\n')).toBe('empty: ntriples source has no content');
    expect(failureOf('# one\n# two\n')).toBe('empty: ntriples source has no triples');
  });

  it('decodes N-Quads with an IRI or blank node graph label and without one', () => {
    const text =
      '<http://x/s> <http://x/p> "o" <http://x/g> .\n' +
      '<http://x/s> <http://x/p> "o2" _:g1 .\n' +
      '<http://x/s> <http://x/p> "o3" .\n';
    const outcome = decodeWith(nq, text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://x/s',
        predicate: 'http://x/p',
        object: 'o',
        objectKind: 'literal',
        graph: 'http://x/g',
        graphKind: 'iri',
      },
      {
        subject: 'http://x/s',
        predicate: 'http://x/p',
        object: 'o2',
        objectKind: 'literal',
        graph: '_:g1',
        graphKind: 'blank',
      },
      {
        subject: 'http://x/s',
        predicate: 'http://x/p',
        object: 'o3',
        objectKind: 'literal',
      },
    ]);
    expect(decodeWith(nq, '')).toMatchObject({ chunks: [], refusals: [{ reason: 'empty' }] });
    expect(
      decodeWith(
        nq,
        '<http://x/s> <http://x/p> "a" <http://x/g> .\n<http://x/s> <http://x/p> "b" .\n',
      ).chunks,
    ).toHaveLength(2);
  });

  it('refuses malformed terms by name', () => {
    const mixed = decodeWith(nt, '<http://x/s> <http://x/p> "o" .\n<x> <http://x/p> "o" .\n');
    expect(mixed.chunks).toHaveLength(1);
    expect(mixed.refusals[0]?.detail).toContain(
      'ntriples: relative IRI "x" is not allowed in this syntax',
    );
    expect(failureOf('<http://x/s\n')).toContain('unterminated IRI');
    expect(failureOf('<http://x/{a}> <http://x/p> "o" .\n')).toContain('illegal character in IRI');
    expect(failureOf('<http://x/\\q> <http://x/p> "o" .\n')).toContain('invalid escape sequence');
    expect(failureOf('<http://x/\\u12> <http://x/p> "o" .\n')).toContain('invalid unicode escape');
    expect(failureOf('<http://x/\\uD800> <http://x/p> "o" .\n')).toContain(
      'invalid code point in escape',
    );
    expect(failureOf('<http://x/s> <http://x/p> "o\\')).toContain('unterminated escape');
    expect(failureOf('<http://x/s> <http://x/p> "unterminated\n')).toContain('unterminated string');
    expect(failureOf('<http://x/s> <http://x/p> """long""" .\n')).toContain(
      'long strings are not supported',
    );
    expect(failureOf("<http://x/s> <http://x/p> 'single' .\n")).toContain(
      'unexpected character "\'"',
    );
    expect(failureOf('<http://x/s> <http://x/p> "o"@ .\n')).toContain('invalid language tag');
    expect(failureOf('<http://x/s> <http://x/p> "o"^^xsd:string .\n')).toContain(
      'expected a datatype IRI after ^^',
    );
    expect(failureOf('<http://x/s> <http://x/p> "o" ^ <http://x/d> .\n', nq)).toContain(
      'unexpected character "^"',
    );
    expect(failureOf('<http://x/s> _:p "o" .\n')).toContain('predicate must be an IRI');
    expect(failureOf('<http://x/s> <http://x/p> \n')).toContain('expected object at end of line');
    expect(failureOf('<http://x/s> <http://x/p> "o"')).toContain('expected "." at end of line');
    expect(failureOf('<http://x/s> <http://x/p> "o" x .\n')).toContain('a fourth term appears');
    expect(failureOf('<http://x/s> \n')).toContain('expected predicate at end of line');
    expect(failureOf('<http://x/s> <http://x/p> "o" "extra" .\n')).toContain(
      'a fourth term appears',
    );
    expect(failureOf('<http://x/s> <http://x/p> "o" . trailing\n')).toContain(
      'unexpected content after "."',
    );
  });

  it('decodes statements with no whitespace between terms and dotted blank labels', () => {
    const text =
      '<http://x/s><http://x/p><http://x/o>.\n' +
      '<http://x/s><http://x/p>_:o.\n' +
      '_:s<http://x/p>"Alice".\n' +
      '_:b.0<http://x/p><http://x/o>.\n' +
      '<http://x/s> <http://x/p> "o"<http://x/g>.\n';
    const outcome = decodeWith(nq, text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(5);
    expect(outcome.chunks[0]?.text).toBe('<http://x/s><http://x/p><http://x/o>.');
    expect(outcome.chunks[1]?.labels).toEqual({
      subject: 'http://x/s',
      predicate: 'http://x/p',
      object: '_:o',
      objectKind: 'blank',
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      subject: '_:s',
      predicate: 'http://x/p',
      object: 'Alice',
      objectKind: 'literal',
    });
    expect(outcome.chunks[3]?.labels).toMatchObject({ subject: '_:b.0' });
    expect(outcome.chunks[4]?.labels).toMatchObject({
      graph: 'http://x/g',
      graphKind: 'iri',
    });
  });

  it('refuses separator, blank-node and graph-label faults', () => {
    expect(failureOf('<http://x/s> <http://x/p> "o" "g" .\n', nq)).toContain(
      'unexpected character """ where a graph was expected',
    );
    expect(failureOf('_: <http://x/p> "o" .\n')).toContain('invalid blank node label');
    expect(failureOf('_x <http://x/p> "o" .\n')).toContain('invalid blank node label');
    expect(failureOf('<http://x/s> <http://x/p> "o" <http://x/g>\n', nq)).toContain(
      'expected "." at end of line',
    );
    expect(failureOf('<http://x/s> <http://x/p> "o" <http://x/g> x\n', nq)).toContain(
      'expected "." at code point',
    );
    expect(failureOf('_:é <http://x/p> "o" .\n')).toContain('invalid blank node label');
    expect(failureOf('_:a. <http://x/p> "o" .\n')).toContain('predicate must be an IRI');
    expect(failureOf('_:a.')).toContain('predicate must be an IRI at code point 3');
    expect(decodeWith(nt, '_:0 <http://x/p> "o" .\n').refusals).toEqual([]);
    expect(failureOf('?s <http://x/p> "o" .\n')).toContain(
      'unexpected character "?" where a subject was expected',
    );
  });
});
