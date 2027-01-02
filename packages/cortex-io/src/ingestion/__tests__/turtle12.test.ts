/**
 * The RDF 1.2 surface syntax of the shared Turtle/TriG reader: triple terms (`<<( s p o )>>`),
 * reified triples (`<< s p o ~ r >>`), annotation blocks (`{| po |}`), directional language
 * tags (`@en--ltr`), version directives, and every named refusal the grammar states.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, NormalisedChunk, SourceBlob } from '../spi/contracts.js';
import { trigAdapter, turtleAdapter } from '../adapters/structured/turtle.js';
import { tokenize } from '../rdf/turtle.js';
import {
  formatTermText,
  readLanguageTag,
  tripleLabelJson,
  type RdfTermLabel,
} from '../rdf/term-label.js';

const utf8 = new TextEncoder();
const ctx = { sourceHash: 'h', graph: 'g' };
const RDF_REIFIES = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#reifies';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const RDF_DIR_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString';

function decoderOf(adapter: typeof turtleAdapter) {
  if (adapter.decoder === undefined) throw new Error('adapter fixture is incomplete');
  return adapter.decoder;
}

function decodeTurtle(text: string): DecodeOutcome {
  const blob: SourceBlob = {
    ref: { uri: 'in/memory.ttl', tenant: 'T', workspace: 'W' },
    bytes: utf8.encode(text),
  };
  return decoderOf(turtleAdapter).decode(blob, ctx);
}

function decodeTrig(text: string): DecodeOutcome {
  const blob: SourceBlob = {
    ref: { uri: 'in/memory.trig', tenant: 'T', workspace: 'W' },
    bytes: utf8.encode(text),
  };
  return decoderOf(trigAdapter).decode(blob, ctx);
}

function labelsOf(chunks: readonly NormalisedChunk[], index: number): Record<string, string> {
  const chunk = chunks[index];
  if (chunk === undefined || chunk.labels === undefined) {
    throw new Error(`chunk ${index} has no labels`);
  }
  return chunk.labels;
}

function refusalText(outcome: DecodeOutcome): string {
  return outcome.refusals.map((refusal) => refusal.detail).join(' | ');
}

describe('term label helpers', () => {
  it('labels every term shape and keeps field order stable', () => {
    const directional: RdfTermLabel = {
      kind: 'literal',
      text: 'Hello',
      language: 'en',
      direction: 'rtl',
    };
    const typed: RdfTermLabel = {
      kind: 'literal',
      text: '7',
      datatype: 'http://www.w3.org/2001/XMLSchema#integer',
    };
    expect(formatTermText(typed)).toBe('"7"^^<http://www.w3.org/2001/XMLSchema#integer>');
    expect(formatTermText(directional)).toBe('"Hello"@en--rtl');
    expect(formatTermText({ kind: 'literal', text: 'plain' })).toBe('"plain"');
    expect(formatTermText({ kind: 'iri', text: 'http://x/s' })).toBe('<http://x/s>');
    expect(formatTermText({ kind: 'blank', text: '_:b0' })).toBe('_:b0');
    const triple: RdfTermLabel = {
      kind: 'triple',
      text: 'ignored',
      triple: {
        subject: { kind: 'iri', text: 'http://x/s' },
        predicate: { kind: 'iri', text: 'http://x/p' },
        object: directional,
      },
    };
    expect(formatTermText(triple)).toBe('<<( <http://x/s> <http://x/p> "Hello"@en--rtl )>>');
    expect(JSON.parse(tripleLabelJson(triple.triple!))).toEqual(triple.triple);
  });

  it('reads language tags with an optional base direction and refuses the rest', () => {
    expect(readLanguageTag('en')).toEqual({ language: 'en' });
    expect(readLanguageTag('en-US')).toEqual({ language: 'en-US' });
    expect(readLanguageTag('ar--rtl')).toEqual({ language: 'ar', direction: 'rtl' });
    expect(readLanguageTag('he-il--ltr')).toEqual({ language: 'he-il', direction: 'ltr' });
    for (const bad of [
      '',
      'en--',
      'en--unk',
      'en--LTR',
      'cantbethislong',
      'en-',
      '-en',
      'en--ltrx',
    ]) {
      expect(readLanguageTag(bad)).toBeUndefined();
    }
  });
});

describe('turtle 1.2 triple terms', () => {
  it('labels a triple-term object with its nested term structure', () => {
    const outcome = decodeTurtle('PREFIX : <http://example/>\n:s :p <<( :a :b "c" )>> .\n');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(1);
    const labels = labelsOf(outcome.chunks, 0);
    expect(labels).toEqual({
      subject: 'http://example/s',
      predicate: 'http://example/p',
      object: '<<( <http://example/a> <http://example/b> "c" )>>',
      objectKind: 'triple',
      objectTriple: JSON.stringify({
        subject: { kind: 'iri', text: 'http://example/a' },
        predicate: { kind: 'iri', text: 'http://example/b' },
        object: { kind: 'literal', text: 'c' },
      }),
    });
    expect(JSON.parse(labels['objectTriple'] as string)).toEqual({
      subject: { kind: 'iri', text: 'http://example/a' },
      predicate: { kind: 'iri', text: 'http://example/b' },
      object: { kind: 'literal', text: 'c' },
    });
  });

  it('accepts nested triple terms without whitespace and typed literal objects', () => {
    const outcome = decodeTurtle(
      'PREFIX : <http://example/>\n:s :p <<(:a :b <<(:c :d "5"^^<http://www.w3.org/2001/XMLSchema#integer>)>>)>> .\n',
    );
    expect(outcome.refusals).toEqual([]);
    const labels = labelsOf(outcome.chunks, 0);
    expect(labels['objectKind']).toBe('triple');
    const triple = JSON.parse(labels['objectTriple'] as string) as {
      object: { kind: string; triple: { object: { text: string; datatype: string } } };
    };
    expect(triple.object.kind).toBe('triple');
    expect(triple.object.triple.object).toMatchObject({
      kind: 'literal',
      text: '5',
      datatype: 'http://www.w3.org/2001/XMLSchema#integer',
    });
  });

  it('refuses a triple term in subject or predicate position and malformed terms', () => {
    for (const [text, detail] of [
      ['PREFIX : <http://example/>\n<<( :s :p :o )>> :q :z .\n', 'expected a subject'],
      ['PREFIX : <http://example/>\n:s <<( :a :b :c )>> :z .\n', 'expected a predicate'],
      ['PREFIX : <http://example/>\n:s :p <<( "lit" :b :c )>> .\n', 'expected'],
      ['PREFIX : <http://example/>\n:s :p <<( :a "p" :c )>> .\n', 'expected a predicate'],
      ['PREFIX : <http://example/>\n:s :p <<( :a :b :c .\n', 'expected'],
    ] as const) {
      const outcome = decodeTurtle(text);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toHaveLength(1);
      expect(outcome.refusals[0]?.reason).toBe('decode-failed');
      expect(outcome.refusals[0]?.detail).toContain(detail);
    }
  });
});

describe('turtle 1.2 reified triples', () => {
  it('expands a reified-triple object into a fresh reifier and a reifies triple', () => {
    const outcome = decodeTurtle('PREFIX : <http://example/>\n:s :p << :a :b :c >> .\n');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(2);
    expect(labelsOf(outcome.chunks, 0)).toMatchObject({
      subject: '_:anon1',
      predicate: RDF_REIFIES,
      objectKind: 'triple',
    });
    expect(JSON.parse(labelsOf(outcome.chunks, 0)['objectTriple'] as string)).toEqual({
      subject: { kind: 'iri', text: 'http://example/a' },
      predicate: { kind: 'iri', text: 'http://example/b' },
      object: { kind: 'iri', text: 'http://example/c' },
    });
    expect(labelsOf(outcome.chunks, 1)).toEqual({
      subject: 'http://example/s',
      predicate: 'http://example/p',
      object: '_:anon1',
      objectKind: 'blank',
    });
  });

  it('uses an explicit reifier after ~ and a fresh blank for a bare ~', () => {
    const named = decodeTurtle('PREFIX : <http://example/>\n:s :p << :a :b :c ~ :r >> .\n');
    expect(named.refusals).toEqual([]);
    expect(labelsOf(named.chunks, 0)).toMatchObject({ subject: 'http://example/r' });
    expect(labelsOf(named.chunks, 1)).toEqual({
      subject: 'http://example/s',
      predicate: 'http://example/p',
      object: 'http://example/r',
      objectKind: 'iri',
    });
    const bare = decodeTurtle('PREFIX : <http://example/>\n:s :p << :a :b :c ~ >> .\n');
    expect(bare.refusals).toEqual([]);
    expect(labelsOf(bare.chunks, 0)).toMatchObject({ subject: '_:anon1', predicate: RDF_REIFIES });
    expect(labelsOf(bare.chunks, 1)).toMatchObject({ object: '_:anon1', objectKind: 'blank' });
    const blankId = decodeTurtle('PREFIX : <http://example/>\n:s :p << :a :b :c ~_:r >> .\n');
    expect(blankId.refusals).toEqual([]);
    expect(labelsOf(blankId.chunks, 0)).toMatchObject({ subject: '_:r', predicate: RDF_REIFIES });
  });

  it('accepts a reified triple as statement subject, alone or with a predicate list', () => {
    const withList = decodeTurtle('PREFIX : <http://example/>\n<< :a :b :c >> :q 1 .\n');
    expect(withList.refusals).toEqual([]);
    expect(withList.chunks).toHaveLength(2);
    expect(labelsOf(withList.chunks, 1)).toEqual({
      subject: '_:anon1',
      predicate: 'http://example/q',
      object: '1',
      objectKind: 'literal',
      objectDatatype: 'http://www.w3.org/2001/XMLSchema#integer',
    });
    const alone = decodeTurtle('PREFIX : <http://example/>\n<< :a :b :c >> .\n');
    expect(alone.refusals).toEqual([]);
    expect(alone.chunks).toHaveLength(1);
    expect(labelsOf(alone.chunks, 0)).toMatchObject({ predicate: RDF_REIFIES });
  });

  it('nests reified triples in subject and object position', () => {
    const outcome = decodeTurtle(
      'PREFIX : <http://example/>\n:x :r :z .\n<< << :x :r :z >> :p << :a :b :c >> >> :q :o .\n',
    );
    expect(outcome.refusals).toEqual([]);
    const subjects = outcome.chunks.map((chunk) => chunk.labels?.subject);
    // Two nested reifiers plus the outer one; the last chunk states the outer triple under it.
    expect(subjects.filter((subject) => subject?.startsWith('_:anon'))).toHaveLength(4);
    const outer = outcome.chunks[outcome.chunks.length - 1];
    expect(outer?.labels).toEqual({
      subject: '_:anon3',
      predicate: 'http://example/q',
      object: 'http://example/o',
      objectKind: 'iri',
    });
  });

  it('refuses malformed reified triples by name', () => {
    for (const [text, detail] of [
      ['PREFIX : <http://example/>\n:s :p << "lit" :b :c >> .\n', 'expected a blank node or IRI'],
      ['PREFIX : <http://example/>\n:s :p << :a "lit" :c >> .\n', 'expected a predicate'],
      ['PREFIX : <http://example/>\n:s :p << :a :b :c :d >> .\n', 'expected ">>"'],
      ['PREFIX : <http://example/>\n:s :p << :a :b >> .\n', 'expected an object'],
      ['PREFIX : <http://example/>\n:s :p << :a [] :c >> .\n', 'expected a predicate'],
      ['PREFIX : <http://example/>\n:s :p << :a :b [ :x :y ] >> .\n', 'expected an object'],
      ['PREFIX : <http://example/>\n:s :p << :a :b ("x") >> .\n', 'expected an object'],
      ['PREFIX : <http://example/>\n<< :a :b :c >> 123 .\n', 'expected a predicate'],
    ] as const) {
      const outcome = decodeTurtle(text);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toHaveLength(1);
      expect(outcome.refusals[0]?.detail).toContain(detail);
    }
  });
});

describe('turtle 1.2 annotations', () => {
  it('allocates a fresh reifier for each annotation block and attaches its triples', () => {
    const outcome = decodeTurtle('PREFIX : <http://example/>\n:s :p :o {| :r :z |} .\n');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(3);
    expect(labelsOf(outcome.chunks, 0)).toEqual({
      subject: 'http://example/s',
      predicate: 'http://example/p',
      object: 'http://example/o',
      objectKind: 'iri',
    });
    expect(labelsOf(outcome.chunks, 1)).toMatchObject({
      subject: '_:anon1',
      predicate: RDF_REIFIES,
      objectKind: 'triple',
    });
    expect(labelsOf(outcome.chunks, 2)).toEqual({
      subject: '_:anon1',
      predicate: 'http://example/r',
      object: 'http://example/z',
      objectKind: 'iri',
    });
  });

  it('attaches an annotation to the preceding ~ reifier and keeps earlier reifiers bare', () => {
    const one = decodeTurtle('PREFIX : <http://example/>\n:s :p :o ~ :e {| :q :r |} .\n');
    expect(one.refusals).toEqual([]);
    expect(labelsOf(one.chunks, 1)).toMatchObject({
      subject: 'http://example/e',
      predicate: RDF_REIFIES,
    });
    expect(labelsOf(one.chunks, 2)).toEqual({
      subject: 'http://example/e',
      predicate: 'http://example/q',
      object: 'http://example/r',
      objectKind: 'iri',
    });
    const two = decodeTurtle('PREFIX : <http://example/>\n:s :p :o ~ :i1 ~:i2 {| :r :z |} .\n');
    expect(two.refusals).toEqual([]);
    expect(two.chunks.map((chunk) => chunk.labels?.subject)).toEqual([
      'http://example/s',
      'http://example/i1',
      'http://example/i2',
      'http://example/i2',
    ]);
  });

  it('lets a reifier follow an annotation without inheriting it, and allows several blocks', () => {
    const after = decodeTurtle('PREFIX : <http://example/>\n:s :p :o {| :r :z |} ~ :i .\n');
    expect(after.refusals).toEqual([]);
    expect(after.chunks.map((chunk) => [chunk.labels?.subject, chunk.labels?.predicate])).toEqual([
      ['http://example/s', 'http://example/p'],
      ['_:anon1', RDF_REIFIES],
      ['_:anon1', 'http://example/r'],
      ['http://example/i', RDF_REIFIES],
    ]);
    const blocks = decodeTurtle(
      'PREFIX : <http://example/>\n:s :p :o {| :r1 :z1 |} {| :r2 :z2 |} .\n',
    );
    expect(blocks.refusals).toEqual([]);
    expect(blocks.chunks.map((chunk) => chunk.labels?.subject)).toEqual([
      'http://example/s',
      '_:anon1',
      '_:anon1',
      '_:anon2',
      '_:anon2',
    ]);
  });

  it('annotates only the object it follows, allows trailing semicolons and bare ~', () => {
    const outcome = decodeTurtle(
      'PREFIX : <http://example/>\n:s :p :o1, :o2 {| :a :b ; |} ; :q :r .\n',
    );
    expect(outcome.refusals).toEqual([]);
    const reified = outcome.chunks.filter((chunk) => chunk.labels?.objectKind === 'triple');
    expect(reified).toHaveLength(1);
    expect(JSON.parse(reified[0]?.labels?.objectTriple as string)).toMatchObject({
      object: { kind: 'iri', text: 'http://example/o2' },
    });
    const bare = decodeTurtle('PREFIX : <http://example/>\n:s :p :o ~ .\n');
    expect(bare.refusals).toEqual([]);
    expect(labelsOf(bare.chunks, 1)).toMatchObject({ subject: '_:anon1', predicate: RDF_REIFIES });
  });

  it('nests an annotation inside an annotation and supports a blank-node target', () => {
    const nested = decodeTurtle(
      'PREFIX : <http://example/>\n:s :p :o {| :a :b {| :a2 :b2 |} |} .\n',
    );
    expect(nested.refusals).toEqual([]);
    expect(nested.chunks).toHaveLength(5);
    expect(labelsOf(nested.chunks, 2)).toEqual({
      subject: '_:anon1',
      predicate: 'http://example/a',
      object: 'http://example/b',
      objectKind: 'iri',
    });
    expect(labelsOf(nested.chunks, 3)).toMatchObject({
      subject: '_:anon2',
      predicate: RDF_REIFIES,
      objectKind: 'triple',
    });
    expect(labelsOf(nested.chunks, 4)).toEqual({
      subject: '_:anon2',
      predicate: 'http://example/a2',
      object: 'http://example/b2',
      objectKind: 'iri',
    });
  });

  it('refuses an empty annotation block and an annotation under a literal target', () => {
    const empty = decodeTurtle('PREFIX : <http://example/>\n:s :p :o {| |} .\n');
    expect(empty.chunks).toEqual([]);
    expect(empty.refusals[0]?.detail).toContain('empty annotation');
    const unclosed = decodeTurtle('PREFIX : <http://example/>\n:s :p :o {| :a :b .\n');
    expect(unclosed.chunks).toEqual([]);
    expect(unclosed.refusals[0]?.detail).toContain('|');
  });
});

describe('turtle 1.2 directional language tags', () => {
  it('labels language-tagged literals with a base direction', () => {
    const outcome = decodeTurtle(
      'PREFIX : <http://example/>\n:s :p "Hello"@en--ltr ; :q \'x\'@en-US--rtl .\n',
    );
    expect(outcome.refusals).toEqual([]);
    expect(labelsOf(outcome.chunks, 0)).toEqual({
      subject: 'http://example/s',
      predicate: 'http://example/p',
      object: 'Hello',
      objectKind: 'literal',
      objectLanguage: 'en',
      objectDirection: 'ltr',
    });
    expect(labelsOf(outcome.chunks, 1)).toEqual({
      subject: 'http://example/s',
      predicate: 'http://example/q',
      object: 'x',
      objectKind: 'literal',
      objectLanguage: 'en-US',
      objectDirection: 'rtl',
    });
  });

  it('refuses unknown or upper-case directions, over-long tags and the language datatypes', () => {
    for (const text of [
      'PREFIX : <http://example/>\n:s :p "Hello"@en--unk .\n',
      'PREFIX : <http://example/>\n:s :p "Hello"@en--LTR .\n',
      'PREFIX : <http://example/>\n:s :p "Hello"@cantbethislong .\n',
    ]) {
      const outcome = decodeTurtle(text);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals[0]?.reason).toBe('decode-failed');
    }
    for (const datatype of [RDF_LANG_STRING, RDF_DIR_LANG_STRING]) {
      const outcome = decodeTurtle(`PREFIX : <http://example/>\n:s :p "Hello"^^<${datatype}> .\n`);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals[0]?.detail).toContain('cannot be written with ^^');
    }
  });

  it('refuses unpaired surrogate escapes and raw unpaired surrogates', () => {
    const escaped = decodeTurtle('PREFIX : <http://example/>\n:s :p "\\uD83C\\uDCA1" .\n');
    expect(escaped.chunks).toEqual([]);
    expect(escaped.refusals[0]?.detail).toContain('invalid code point in escape');
    // A lone surrogate cannot survive UTF-8 bytes; the tokenizer still refuses one directly.
    expect(() => tokenize(['\uD83C'])).toThrow(/unpaired surrogate/);
    const pairInString = decodeTurtle('PREFIX : <http://example/>\n:s :p "\u{1F600}" .\n');
    expect(pairInString.refusals).toEqual([]);
    expect(pairInString.chunks[0]?.labels?.object).toBe('\u{1F600}');
  });
});

describe('turtle 1.2 version directives', () => {
  it('accepts VERSION and @version in either quote, in any case, before or between statements', () => {
    const outcome = decodeTurtle(
      'VERSION "1.2"\n' +
        'version "1.2"\n' +
        "@version '1.2' .\n" +
        'PREFIX : <http://example/>\n' +
        ':s :p 1 .\n' +
        'VERSION "1.2-basic"\n' +
        ':s :p 2 .\n',
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels?.object)).toEqual(['1', '2']);
  });

  it('refuses a non-string, long-string or dotted VERSION form', () => {
    for (const text of [
      'VERSION 1.2\n',
      'VERSION """1.2"""\n',
      "VERSION '''1.2'''\n",
      '@version 1.2 .\n',
      '@version """1.2""" .\n',
    ]) {
      const outcome = decodeTurtle(text);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals.length).toBeGreaterThan(0);
    }
  });
});

describe('trig 1.2 over the shared reader', () => {
  it('carries triple terms, annotations and directions inside graph blocks', () => {
    const outcome = decodeTrig(
      'PREFIX : <http://example/>\n' +
        ':G { :s :p <<( :a :b "x"@en--ltr )>> ; :q :o {| :m :n |} . }\n',
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(4);
    expect(labelsOf(outcome.chunks, 0)).toMatchObject({
      subject: 'http://example/s',
      predicate: 'http://example/p',
      objectKind: 'triple',
      graph: 'http://example/G',
    });
    expect(labelsOf(outcome.chunks, 2)).toMatchObject({
      subject: '_:anon1',
      predicate: RDF_REIFIES,
      graph: 'http://example/G',
    });
  });
});

describe('turtle 1.1 behaviour is unchanged by the 1.2 grammar', () => {
  it('still decodes the ordinary forms and reports stray characters as token failures', () => {
    const outcome = decodeTurtle(
      '@prefix ex: <http://example.org/> .\nex:s ex:p "o"@en ; ex:q [] .\n',
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(2);
    const stray = decodeTurtle('@prefix ex: <http://example.org/> .\nex:s ex:p @en .\n');
    expect(stray.chunks).toEqual([]);
    expect(refusalText(stray)).toContain('expected an object');
    const danglingArrow = decodeTurtle('PREFIX : <http://example/>\n:s :p :o > .\n');
    expect(danglingArrow.chunks).toEqual([]);
  });
});
