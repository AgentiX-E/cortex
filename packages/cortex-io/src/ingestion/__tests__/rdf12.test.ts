/**
 * RDF 1.2 surface syntax of the N-Triples and N-Quads line readers: triple-term objects, literal
 * base directions, the VERSION announcement, and the grammar the line formats still refuse
 * (reified-triple shorthand, annotations, triple terms in subject or predicate position).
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
const ctx = { sourceHash: 'h', graph: 'g' };

function decodeWith(
  which: { decoder: { decode(blob: SourceBlob, context: typeof ctx): DecodeOutcome } },
  text: string,
): DecodeOutcome {
  return which.decoder.decode(
    { ref: { uri: 'data.nt', tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) },
    ctx,
  );
}

function refusalOf(text: string, which = nt): string {
  const outcome = decodeWith(which, text);
  expect(outcome.chunks).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  expect(outcome.refusals[0]?.reason).toBe('decode-failed');
  return outcome.refusals[0]?.detail ?? '';
}

describe('n-triples 1.2 statements', () => {
  it('labels a triple-term object and its nested structure', () => {
    const outcome = decodeWith(
      nt,
      '<http://a/s> <http://a/p> <<( <http://a/x> <http://a/y> "z" )>> .\n',
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]?.labels).toEqual({
      subject: 'http://a/s',
      predicate: 'http://a/p',
      object: '<<( <http://a/x> <http://a/y> "z" )>>',
      objectKind: 'triple',
      objectTriple: JSON.stringify({
        subject: { kind: 'iri', text: 'http://a/x' },
        predicate: { kind: 'iri', text: 'http://a/y' },
        object: { kind: 'literal', text: 'z' },
      }),
    });
  });

  it('accepts nested triple terms without whitespace and a blank node inside one', () => {
    const nested = decodeWith(
      nt,
      '<http://a/s><http://a/p><<(<http://a/s2><http://a/p2><<(<http://a/s3><http://a/p3><http://a/o3>)>>)>>.\n',
    );
    expect(nested.refusals).toEqual([]);
    expect(nested.chunks[0]?.labels?.objectKind).toBe('triple');
    const blank = decodeWith(
      nt,
      '_:b0 <http://a/p> <http://a/o> .\n_:b1 <http://a/reifies> <<( _:b0 <http://a/p> <http://a/o> )>> .\n',
    );
    expect(blank.refusals).toEqual([]);
    expect(blank.chunks).toHaveLength(2);
    expect(JSON.parse(blank.chunks[1]?.labels?.objectTriple as string)).toEqual({
      subject: { kind: 'blank', text: '_:b0' },
      predicate: { kind: 'iri', text: 'http://a/p' },
      object: { kind: 'iri', text: 'http://a/o' },
    });
  });

  it('labels directional language literals', () => {
    const outcome = decodeWith(
      nt,
      '<http://a/s> <http://a/p> "Hello"@en--ltr .\n<http://a/s> <http://a/p> "Hi"@en-US--rtl .\n',
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels).toEqual({
      subject: 'http://a/s',
      predicate: 'http://a/p',
      object: 'Hello',
      objectKind: 'literal',
      objectLanguage: 'en',
      objectDirection: 'ltr',
    });
    expect(outcome.chunks[1]?.labels).toEqual({
      subject: 'http://a/s',
      predicate: 'http://a/p',
      object: 'Hi',
      objectKind: 'literal',
      objectLanguage: 'en-US',
      objectDirection: 'rtl',
    });
  });

  it('skips a VERSION announcement line and still sniffs documents that open with one', () => {
    const outcome = decodeWith(nt, 'VERSION "1.2"\n<http://a/s> <http://a/p> "o" .\n');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(1);
    expect(
      nt.detector.probe(utf8.encode('VERSION "1.2"\n<http://a/s> <http://a/p> "o" .\n'), {}),
    ).toMatchObject({ ok: true, formatId: 'ntriples' });
  });

  it('refuses the 1.2 forms N-Triples does not have', () => {
    expect(
      refusalOf('<http://a/s> <http://a/p> << <http://a/x> <http://a/y> <http://a/z> >> .\n'),
    ).toContain('reified');
    expect(
      refusalOf('<< <http://a/x> <http://a/y> <http://a/z> >> <http://a/q> <http://a/w> .\n'),
    ).toContain('reified');
    expect(
      refusalOf('<http://a/q> <http://a/reifies> << "XYZ" <http://a/p> <http://a/o> )>> .\n'),
    ).toContain('reified');
    expect(
      refusalOf('<http://a/q> <http://a/reifies> <<( "XYZ" <http://a/p> <http://a/o> )>> .\n'),
    ).toContain('where a subject was expected');
    expect(
      refusalOf('<http://a/q> <http://a/reifies> <<( <http://a/s> _:label <http://a/o> )>> .\n'),
    ).toContain('predicate');
    expect(
      refusalOf('<http://a/s> <<( <http://a/x> <http://a/y> <http://a/z> )>> <http://a/o> .\n'),
    ).toContain('predicate');
    expect(
      refusalOf('<http://a/s> <http://a/p> <http://a/o> {| <http://a/q> "1" |} .\n'),
    ).toContain('annotation syntax is not allowed');
    expect(
      refusalOf('<http://a/s> <http://a/p> <<( <http://a/x> <http://a/y> <http://a/z> .\n'),
    ).toContain('")>>"');
  });

  it('refuses bad directions, bad language tags and the language datatypes', () => {
    for (const tag of ['en--unk', 'en--LTR', 'cantbethislong']) {
      expect(refusalOf(`<http://a/s> <http://a/p> "Hello"@${tag} .\n`)).toContain('language tag');
    }
    for (const datatype of [
      'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString',
      'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString',
    ]) {
      expect(refusalOf(`<http://a/s> <http://a/p> "Hello"^^<${datatype}> .\n`)).toContain(
        'cannot be written with ^^',
      );
    }
  });

  it('refuses malformed VERSION announcements on their own line only', () => {
    for (const [line, detail] of [
      ['version "1.2"', 'subject'],
      ['VERSION 1.2', 'VERSION'],
      ['VERSION <http://example.org/version-1.2>', 'VERSION'],
      ['@version "1.2" .', 'unexpected character'],
      ['VERSION """1.2"""', 'VERSION'],
      ['VERSION "1.2', 'VERSION'],
    ] as const) {
      const outcome = decodeWith(nt, `${line}\n<http://a/s> <http://a/p> "o" .\n`);
      expect(outcome.refusals).toHaveLength(1);
      expect(outcome.refusals[0]?.detail).toContain(detail);
      // A malformed announcement costs its own line, not the statement after it.
      expect(outcome.chunks).toHaveLength(1);
    }
  });
});

describe('n-quads 1.2 statements', () => {
  it('carries triple terms and directions beside a graph label', () => {
    const outcome = decodeWith(
      nq,
      '<http://a/s> <http://a/p> <<( <http://a/x> <http://a/y> "z"@en--rtl )>> <http://a/g> .\n',
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels).toMatchObject({
      objectKind: 'triple',
      graph: 'http://a/g',
      graphKind: 'iri',
    });
    expect(JSON.parse(outcome.chunks[0]?.labels?.objectTriple as string)).toEqual({
      subject: { kind: 'iri', text: 'http://a/x' },
      predicate: { kind: 'iri', text: 'http://a/y' },
      object: { kind: 'literal', text: 'z', language: 'en', direction: 'rtl' },
    });
  });

  it('refuses a triple term as graph label and accepts a VERSION line before quads', () => {
    expect(
      refusalOf(
        '<http://a/s> <http://a/p> <http://a/o> <<( <http://a/x> <http://a/y> <http://a/z> )>> .\n',
        nq,
      ),
    ).toContain('not allowed as a graph');
    const ok = decodeWith(nq, 'VERSION "1.2"\n<http://a/s> <http://a/p> "o" <http://a/g> .\n');
    expect(ok.refusals).toEqual([]);
    expect(ok.chunks).toHaveLength(1);
  });
});
