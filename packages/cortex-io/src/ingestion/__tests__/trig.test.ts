/**
 * The TriG 1.1 adapter over the shared Turtle scanner: graph blocks, default graphs, prefixed
 * names, shared directives, optional trailing dots, graph-labelled chunks, recovery and refusals.
 */
import { describe, expect, it } from 'vitest';

import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { trigAdapter, turtleAdapter } from '../adapters/structured/turtle.js';

function entry() {
  if (trigAdapter.detector === undefined || trigAdapter.decoder === undefined) {
    throw new Error('trig adapter fixture is incomplete');
  }
  return { detector: trigAdapter.detector, decoder: trigAdapter.decoder };
}

const { detector, decoder } = entry();
const utf8 = new TextEncoder();

function blobOf(text: string, fileName?: string): SourceBlob {
  return {
    ref: { uri: fileName ?? 'data.trig', tenant: 'T', workspace: 'W' },
    bytes: utf8.encode(text),
  };
}

function decode(text: string): DecodeOutcome {
  return decoder.decode(blobOf(text), { sourceHash: 'h', graph: 'g' });
}

function sliceCp(text: string, start: number, end: number): string {
  return [...text].slice(start, end).join('');
}

describe('trig probe', () => {
  it('accepts a hint, an extension and tokenizable content with a block', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(utf8.encode('<http://x/g> {}'), { formatHint: 'trig' })).toMatchObject({
      ok: true,
      formatId: 'trig',
      confidence: 0.95,
    });
    expect(detector.probe(utf8.encode('<http://x/g> {}'), { fileName: 'x.trig' })).toMatchObject({
      ok: true,
      formatId: 'trig',
      confidence: 0.95,
    });
    expect(
      detector.probe(utf8.encode('@prefix ex: <http://x/> .\nex:g { ex:s ex:p ex:o }\n'), {}),
    ).toMatchObject({ ok: true, formatId: 'trig', confidence: 0.9 });
  });

  it('refuses content without a block or that does not tokenize', () => {
    expect(
      detector.probe(utf8.encode('@prefix ex: <http://x/> .\nex:s ex:p ex:o .\n'), {}),
    ).toMatchObject({ ok: false, refusal: { reason: 'signature-mismatch' } });
    expect(detector.probe(utf8.encode('<http://x/g> { "unterminated }\n'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });
});

describe('trig decode', () => {
  it('decodes default triples, labelled blocks, GRAPH wrappers and blank graph labels', () => {
    const text = [
      '@prefix ex: <http://x/> .',
      'ex:s ex:p ex:o .',
      'ex:g { ex:s ex:p "in g" ; ex:q ex:o2 . }',
      'GRAPH ex:g2 { ex:s ex:p "in g2" }',
      'graph ex:g3 { ex:s ex:p "in g3" }',
      '{ ex:s ex:p "default via braces" . }',
      '{ }',
      '_:bg { ex:s ex:p ex:o3 . }',
      'PREFIX ex2: <http://y/>',
      'ex2:g { ex2:s ex2:p ex2:o }',
      '_:anon1 { [] ex:p "spare" }',
      '[] { ex:s ex:p "anon graph" ; }',
      'GRAPH [] { ex:s ex:p "anon GRAPH" . }',
    ].join('\n');
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(11);
    expect(outcome.chunks[0]?.labels).toEqual({
      subject: 'http://x/s',
      predicate: 'http://x/p',
      object: 'http://x/o',
      objectKind: 'iri',
    });
    expect(outcome.chunks[1]?.labels).toEqual({
      subject: 'http://x/s',
      predicate: 'http://x/p',
      object: 'in g',
      objectKind: 'literal',
      graph: 'http://x/g',
      graphKind: 'iri',
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      subject: 'http://x/s',
      predicate: 'http://x/q',
      object: 'http://x/o2',
      objectKind: 'iri',
      graph: 'http://x/g',
      graphKind: 'iri',
    });
    expect(outcome.chunks[3]?.labels?.graph).toBe('http://x/g2');
    expect(outcome.chunks[4]?.labels?.graph).toBe('http://x/g3');
    expect(outcome.chunks[5]?.labels?.object).toBe('default via braces');
    expect(outcome.chunks[5]?.labels?.graph).toBeUndefined();
    expect(outcome.chunks[6]?.labels).toMatchObject({
      object: 'http://x/o3',
      graph: '_:bg',
      graphKind: 'blank',
    });
    expect(outcome.chunks[7]?.labels).toMatchObject({
      subject: 'http://y/s',
      object: 'http://y/o',
      graph: 'http://y/g',
    });
    expect(outcome.chunks[8]?.labels).toMatchObject({
      subject: '_:anon2',
      predicate: 'http://x/p',
      object: 'spare',
      graph: '_:anon1',
      graphKind: 'blank',
    });
    expect(outcome.chunks[9]?.labels).toMatchObject({
      subject: 'http://x/s',
      object: 'anon graph',
      graph: '_:anon3',
      graphKind: 'blank',
    });
    expect(outcome.chunks[10]?.labels).toMatchObject({
      subject: 'http://x/s',
      object: 'anon GRAPH',
      graph: '_:anon4',
      graphKind: 'blank',
    });
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(sliceCp(text, chunk.span.start, chunk.span.end));
    }
  });

  it('keeps later blocks after a broken block or statement', () => {
    const text = [
      '<http://x/g> {',
      '  <http://x/s> <http://x/p> "broken" <http://x/extra>',
      '  <http://x/s> <http://x/p> "still broken" }',
      '<http://x/g2> { <http://x/s> <http://x/p> "ok" . }',
      '<http://x/bad> { <http://x/s> }',
    ].join('\n');
    const outcome = decode(text);
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]?.labels).toMatchObject({
      object: 'ok',
      graph: 'http://x/g2',
    });
    expect(outcome.refusals.length).toBeGreaterThanOrEqual(1);
    for (const refusal of outcome.refusals) {
      expect(refusal.reason).toBe('decode-failed');
      expect(refusal.detail.startsWith('trig: ')).toBe(true);
    }
  });

  it('refuses wrapper, delimiter and block faults by name', () => {
    const detailOf = (text: string): string => {
      const outcome = decode(text);
      expect(outcome.chunks).toHaveLength(0);
      expect(outcome.refusals.length).toBeGreaterThanOrEqual(1);
      return outcome.refusals[0]?.detail as string;
    };
    expect(
      detailOf('<http://x/g> { <http://x/s> <http://x/p> <http://x/o> <http://x/o2> }'),
    ).toContain('expected "." or "}" after the statement');
    expect(detailOf('}')).toContain('unexpected "}"');
    expect(detailOf('GRAPH { <http://x/s> <http://x/p> <http://x/o> }')).toContain(
      'expected a graph label at code point 6',
    );
    expect(detailOf('GRAPH <http://x/g> {')).toContain('unclosed graph block');
    expect(detailOf('GRAPH <http://x/g> <http://x/s>')).toContain('expected "{" after GRAPH');
    expect(detailOf('GRAPH <http://x/g>')).toContain('expected "{" after GRAPH at end of source');
    expect(detailOf('GRAPH "not a label" { }')).toContain('expected a graph label');
    expect(detailOf('GRAPH')).toContain('expected a graph label at end of source');
    expect(detailOf('GRAPH [ <http://x/p> <http://x/o> ] { }')).toContain(
      'only an empty [] graph label',
    );
    expect(detailOf('<http://x/g> { } .')).toContain('expected a subject');
    expect(detailOf('{ <http://x/s> <http://x/p> <http://x/o>')).toContain('unclosed graph block');
    expect(detailOf('@prefix ex: <http://x/> . ex:g { ex:s ex:p ex:o } extra')).toContain(
      'unexpected word "extra"',
    );
  });

  it('accepts a bare property list and a dotless last statement inside a block', () => {
    const bare = decode('{ [ <http://x/p> <http://x/o> ] }');
    expect(bare.refusals).toEqual([]);
    expect(bare.chunks).toHaveLength(1);
    const dotless = decode('{ <http://x/s> <http://x/p> <http://x/o> }');
    expect(dotless.refusals).toEqual([]);
    expect(dotless.chunks[0]?.labels).toMatchObject({
      subject: 'http://x/s',
      predicate: 'http://x/p',
      object: 'http://x/o',
    });
  });

  it('seeds the base from an absolute source uri in TriG too', () => {
    const outcome = decoder.decode(
      {
        ref: { uri: 'https://w3c.example/dir/doc.trig', tenant: 'T', workspace: 'W' },
        bytes: utf8.encode('{ <s> <p> <o> . }\n'),
      },
      { sourceHash: 'h', graph: 'g' },
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels).toEqual({
      subject: 'https://w3c.example/dir/s',
      predicate: 'https://w3c.example/dir/p',
      object: 'https://w3c.example/dir/o',
      objectKind: 'iri',
    });
  });

  it('reports empty sources and tokenizer failures', () => {
    expect(decode('').refusals).toEqual([
      { reason: 'empty', detail: 'trig source has no content' },
    ]);
    expect(decode('# only a comment\n').refusals).toEqual([
      { reason: 'empty', detail: 'trig source has no triples' },
    ]);
    expect(decode('@prefix ex: <http://x/> .\n').refusals).toEqual([
      { reason: 'empty', detail: 'trig source has no triples' },
    ]);
    expect(
      decode('<http://x/g> { <http://x/s> <http://x/p> "unterminated }').refusals[0],
    ).toMatchObject({
      reason: 'decode-failed',
    });
  });

  it('leaves the Turtle adapter refusing braces instead of reading them as TriG', () => {
    const turtle = turtleAdapter.decoder;
    if (turtle === undefined) throw new Error('turtle decoder missing');
    const text = '<http://x/g> { <http://x/s> <http://x/p> <http://x/o> }';
    const outcome = turtle.decode(blobOf(text, 'data.ttl'), { sourceHash: 'h', graph: 'g' });
    expect(outcome.chunks).toHaveLength(0);
    expect(outcome.refusals[0]).toMatchObject({ reason: 'decode-failed' });
  });
});
