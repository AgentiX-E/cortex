import { describe, expect, it } from 'vitest';
import { iri, literal, type Quad, type Term } from '@agentix-e/cortex-core/ontology';
import {
  blankTerm,
  canonicalTerm,
  escapeString,
  flatTerm,
  groupQuads,
  iriRef,
  ntTerm,
  qnameLocal,
  rdf12VersionOf,
  shorthand,
  sparqlCsvTerm,
  tsvTerm,
  turtlePrefixed,
  turtleTerm,
} from '../terms.js';
import { ExportError } from '../model.js';
import { checkPrefixes, mergePrefixes } from '../prefixes.js';

const EX = 'http://example.org/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_LANG = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const RDF_DIR_LANG = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString';

const lang = (value: string, language: string): Term => ({
  kind: 'literal',
  value,
  datatype: RDF_LANG,
  language,
});

describe('prefix validation', () => {
  it('merges caller prefixes over the defaults and keeps the defaults otherwise', () => {
    expect(mergePrefixes(undefined)['rdf']).toBe('http://www.w3.org/1999/02/22-rdf-syntax-ns#');
    const merged = mergePrefixes({ ex: EX });
    expect(merged['ex']).toBe(EX);
    expect(merged['owl']).toBe('http://www.w3.org/2002/07/owl#');
  });

  it('refuses a prefix name that is not an NCName and an empty namespace', () => {
    expect(() => checkPrefixes({ '1bad': EX })).toThrow(ExportError);
    try {
      checkPrefixes({ '1bad': EX });
    } catch (error) {
      expect((error as ExportError).code).toBe('invalid-input');
      expect((error as Error).message).toContain('prefix name "1bad" is not a legal prefix');
    }
    expect(() => mergePrefixes({ ex: '' })).toThrow('prefix "ex" has an empty namespace');
  });
});

describe('term escaping', () => {
  it('escapes every control escape and non-ASCII control C1 ranges', () => {
    expect(escapeString('a\\b"c\nd\re\tf\bg\fh')).toBe('a\\\\b\\"c\\nd\\re\\tf\\bg\\fh');
    expect(escapeString('\u0001')).toBe('\\u0001');
    expect(escapeString('\u0085')).toBe('\\u0085');
    expect(escapeString('é 😀')).toBe('é 😀');
  });

  it('writes forbidden IRI characters as code point escapes and keeps the rest', () => {
    expect(iriRef('http://example.org/a b')).toBe('<http://example.org/a\\u0020b>');
    expect(iriRef('http://example.org/a<>"{}|^`\\')).toBe(
      '<http://example.org/a\\u003C\\u003E\\u0022\\u007B\\u007D\\u007C\\u005E\\u0060\\u005C>',
    );
    expect(iriRef('http://example.org/é')).toBe('<http://example.org/é>');
  });

  it('refuses a blank node label that would not parse, and accepts a legal one', () => {
    expect(blankTerm({ kind: 'blank', label: 'b0' })).toBe('_:b0');
    expect(() => blankTerm({ kind: 'blank', label: 'has space' })).toThrow(
      'blank node label "has space" is not a legal label',
    );
    expect(() => blankTerm({ kind: 'blank', label: 'trail.' })).toThrow('not a legal label');
  });

  it('checks XML NCName local parts', () => {
    expect(qnameLocal('name')).toBe(true);
    expect(qnameLocal('a-b.c_1')).toBe(true);
    expect(qnameLocal('1name')).toBe(false);
    expect(qnameLocal('has space')).toBe(false);
    expect(qnameLocal('trail.')).toBe(false);
  });

  it('shortens IRIs at the longest namespace boundary only when the local part fits', () => {
    const prefixes = { a: 'http://example.org/', b: 'http://example.org/ns/' };
    expect(turtlePrefixed('http://example.org/ns/thing', prefixes)).toBe('b:thing');
    expect(turtlePrefixed('http://example.org/other', prefixes)).toBe('a:other');
    expect(turtlePrefixed('http://example.org/x y', prefixes)).toBe(
      '<http://example.org/x\\u0020y>',
    );
    expect(turtlePrefixed('http://example.org/trail.', prefixes)).toBe(
      '<http://example.org/trail.>',
    );
    expect(turtlePrefixed('http://elsewhere.org/x', prefixes)).toBe('<http://elsewhere.org/x>');
    // A shorter namespace that matches after a longer one must not win.
    expect(turtlePrefixed('http://example.org/ns/a', prefixes)).toBe('b:a');
    // The loop skips a namespace whose match is shorter than the best so far.
    expect(turtlePrefixed('http://example.org/ns/b/c', prefixes)).toBe(
      '<http://example.org/ns/b/c>',
    );
  });
});

describe('term kinds', () => {
  it('refuses RDF 1.2 triple terms and directional literals with unsupported-term', () => {
    const directed: Term = {
      kind: 'literal',
      value: 'x',
      datatype: RDF_LANG,
      language: 'ar',
      direction: 'rtl',
    };
    const triple: Term = {
      kind: 'triple',
      subject: iri(EX),
      predicate: iri(EX + 'p'),
      object: iri(EX + 'o'),
    };
    expect(() => flatTerm(directed, 'turtle')).toThrow(
      'directional language literals (RDF 1.2) are not written by the turtle exporter',
    );
    expect(() => flatTerm(triple, 'turtle')).toThrow(
      'triple terms are not written by the turtle exporter',
    );
    expect(flatTerm(iri(EX), 'turtle')).toEqual(iri(EX));
    try {
      flatTerm(triple, 'turtle');
    } catch (error) {
      expect((error as ExportError).code).toBe('unsupported-term');
    }
  });

  it('offers numeric and boolean shorthand only for matching lexical forms', () => {
    expect(shorthand(literal('42', `${XSD}integer`))).toBe('42');
    expect(shorthand(literal('01', `${XSD}integer`))).toBe('01');
    expect(shorthand(literal('x', `${XSD}integer`))).toBeUndefined();
    expect(shorthand(literal('-1.5', `${XSD}decimal`))).toBe('-1.5');
    expect(shorthand(literal('1', `${XSD}decimal`))).toBeUndefined();
    expect(shorthand(literal('1.5e3', `${XSD}double`))).toBe('1.5e3');
    expect(shorthand(literal('1e', `${XSD}double`))).toBeUndefined();
    expect(shorthand(literal('true', `${XSD}boolean`))).toBe('true');
    expect(shorthand(literal('false', `${XSD}boolean`))).toBe('false');
    expect(shorthand(literal('yes', `${XSD}boolean`))).toBeUndefined();
    expect(shorthand(literal('text'))).toBeUndefined();
  });

  it('renders Turtle terms with and without compaction', () => {
    const compact = {
      iri: (v: string) => turtlePrefixed(v, { ex: EX, xsd: XSD }),
      compactLiterals: true,
    };
    const full = { iri: iriRef, compactLiterals: false };
    expect(turtleTerm(iri(EX + 'a'), compact, 'turtle')).toBe('ex:a');
    expect(turtleTerm({ kind: 'blank', label: 'b0' }, compact, 'turtle')).toBe('_:b0');
    expect(turtleTerm(literal('text'), compact, 'turtle')).toBe('"text"');
    expect(turtleTerm(lang('bonjour', 'fr'), compact, 'turtle')).toBe('"bonjour"@fr');
    expect(turtleTerm(literal('30', `${XSD}integer`), compact, 'turtle')).toBe('30');
    expect(turtleTerm(literal('30', `${XSD}integer`), full, 'turtle')).toBe(
      `"30"^^<${XSD}integer>`,
    );
    expect(turtleTerm(literal('01', `${XSD}integer`), compact, 'turtle')).toBe('01');
    expect(turtleTerm(literal('thirty', `${XSD}integer`), compact, 'turtle')).toBe(
      '"thirty"^^xsd:integer',
    );
    expect(turtleTerm(literal('10', `${XSD}decimal`), compact, 'turtle')).toBe('"10"^^xsd:decimal');
  });

  it('renders N-Triples terms with explicit datatypes and no shorthand', () => {
    expect(ntTerm(iri(EX + 'a'), 'ntriples')).toBe(`<${EX}a>`);
    expect(ntTerm({ kind: 'blank', label: 'b0' }, 'ntriples')).toBe('_:b0');
    expect(ntTerm(literal('text'), 'ntriples')).toBe('"text"');
    expect(ntTerm(lang('bonjour', 'fr'), 'ntriples')).toBe('"bonjour"@fr');
    expect(ntTerm(literal('30', `${XSD}integer`), 'ntriples')).toBe(`"30"^^<${XSD}integer>`);
  });

  it('renders TSV terms with shorthand and SPARQL CSV terms as plain strings', () => {
    expect(tsvTerm(iri(EX + 'a'))).toBe(`<${EX}a>`);
    expect(tsvTerm({ kind: 'blank', label: 'b0' })).toBe('_:b0');
    expect(tsvTerm(literal('text'))).toBe('"text"');
    expect(tsvTerm(lang('bonjour', 'fr'))).toBe('"bonjour"@fr');
    expect(tsvTerm(literal('30', `${XSD}integer`))).toBe('30');
    expect(tsvTerm(literal('thirty', `${XSD}integer`))).toBe(`"thirty"^^<${XSD}integer>`);
    expect(sparqlCsvTerm(iri(EX + 'a'))).toBe(`${EX}a`);
    expect(sparqlCsvTerm({ kind: 'blank', label: 'b0' })).toBe('_:b0');
    expect(sparqlCsvTerm(literal('text'))).toBe('text');
  });
});

describe('RDF 1.2 term rendering', () => {
  const directed: Term = {
    kind: 'literal',
    value: 'مرحبا',
    datatype: RDF_DIR_LANG,
    language: 'ar',
    direction: 'rtl',
  };
  const triple: Term = {
    kind: 'triple',
    subject: iri(EX + 'a'),
    predicate: iri(EX + 'p'),
    object: directed,
  };
  const compact = {
    iri: (v: string) => turtlePrefixed(v, { ex: EX, xsd: XSD }),
    compactLiterals: true,
    rdf12: true,
  };

  it('picks the minimum version a graph needs and none for RDF 1.1 terms', () => {
    expect(rdf12VersionOf([{ s: iri(EX), p: iri(EX + 'p'), o: literal('x') }])).toBeUndefined();
    expect(rdf12VersionOf([{ s: iri(EX), p: iri(EX + 'p'), o: directed }])).toBe('1.2-basic');
    expect(rdf12VersionOf([{ s: iri(EX), p: iri(EX + 'p'), o: triple }])).toBe('1.2');
    // A triple term wins over a directional literal in the same graph.
    expect(
      rdf12VersionOf([
        { s: iri(EX), p: iri(EX + 'p'), o: directed },
        { s: iri(EX), p: iri(EX + 'q'), o: triple },
      ]),
    ).toBe('1.2');
  });

  it('renders directional literals and triple terms in Turtle and N-Triples', () => {
    expect(turtleTerm(directed, compact, 'turtle')).toBe('"مرحبا"@ar--rtl');
    expect(turtleTerm(triple, compact, 'turtle')).toBe('<<( ex:a ex:p "مرحبا"@ar--rtl )>>');
    expect(turtleTerm(triple, { iri: iriRef, compactLiterals: false, rdf12: true }, 'turtle')).toBe(
      `<<( <${EX}a> <${EX}p> "مرحبا"@ar--rtl )>>`,
    );
    expect(ntTerm(directed, 'ntriples', true)).toBe('"مرحبا"@ar--rtl');
    expect(ntTerm(triple, 'ntriples', true)).toBe(`<<( <${EX}a> <${EX}p> "مرحبا"@ar--rtl )>>`);
    const nested: Term = {
      kind: 'triple',
      subject: { kind: 'blank', label: 'b0' },
      predicate: iri(EX + 'q'),
      object: triple,
    };
    expect(ntTerm(nested, 'ntriples', true)).toBe(
      `<<( _:b0 <${EX}q> <<( <${EX}a> <${EX}p> "مرحبا"@ar--rtl )>> )>>`,
    );
    // Without the RDF 1.2 flag the RDF 1.1 refusal stands.
    expect(() => ntTerm(triple, 'ntriples')).toThrow('triple terms are not written');
    expect(() => turtleTerm(directed, { iri: iriRef, compactLiterals: false }, 'turtle')).toThrow(
      'directional language literals',
    );
  });

  it('refuses malformed RDF 1.2 terms instead of writing something else', () => {
    const noLanguage: Term = {
      kind: 'literal',
      value: 'x',
      datatype: RDF_DIR_LANG,
      direction: 'ltr',
    };
    const wrongDatatype: Term = {
      kind: 'literal',
      value: 'x',
      datatype: RDF_LANG,
      language: 'en',
      direction: 'ltr',
    };
    const noDirection: Term = {
      kind: 'literal',
      value: 'x',
      datatype: RDF_DIR_LANG,
      language: 'en',
    };
    const tripleSubject: Term = {
      kind: 'triple',
      subject: triple,
      predicate: iri(EX + 'p'),
      object: iri(EX + 'o'),
    };
    expect(() => turtleTerm(noLanguage, compact, 'turtle')).toThrow(
      'a directional literal without a language tag',
    );
    expect(() => turtleTerm(wrongDatatype, compact, 'turtle')).toThrow(
      'must carry the rdf:dirLangString datatype',
    );
    expect(() => turtleTerm(noDirection, compact, 'turtle')).toThrow(
      'an rdf:dirLangString literal needs a direction',
    );
    expect(() => ntTerm(wrongDatatype, 'ntriples', true)).toThrow(
      'must carry the rdf:dirLangString datatype',
    );
    expect(() => ntTerm(noDirection, 'ntriples', true)).toThrow(
      'an rdf:dirLangString literal needs a direction',
    );
    expect(() => turtleTerm(tripleSubject, compact, 'turtle')).toThrow(
      'a triple term subject must be an IRI or a blank node',
    );
  });
});

describe('canonical grouping', () => {
  it('groups quads by subject and predicate in canonical order regardless of input order', () => {
    const quads: Quad[] = [
      { s: iri(EX + 'b'), p: iri(EX + 'p'), o: literal('2') },
      { s: iri(EX + 'a'), p: iri(EX + 'p2'), o: literal('y') },
      { s: iri(EX + 'a'), p: iri(EX + 'p1'), o: literal('x') },
      { s: iri(EX + 'a'), p: iri(EX + 'p1'), o: literal('w') },
    ];
    const forward = groupQuads(quads);
    const backward = groupQuads([...quads].reverse());
    expect(forward).toEqual(backward);
    expect(forward).toHaveLength(2);
    expect(forward[0]?.subject).toEqual(iri(EX + 'a'));
    expect(forward[0]?.predicates.map((entry) => entry.predicate)).toEqual([
      iri(EX + 'p1'),
      iri(EX + 'p2'),
    ]);
    expect(forward[0]?.predicates[0]?.objects).toEqual([literal('w'), literal('x')]);
    expect(groupQuads([])).toEqual([]);
  });
});

describe('canonical N-Triples terms', () => {
  it('uses ECHAR short escapes and uppercase-hex UCHAR for the canonical literal ranges', () => {
    expect(canonicalTerm(literal('\b\t\n\f\r"\\'), 'ntriples')).toBe('"\\b\\t\\n\\f\\r\\"\\\\"');
    expect(
      canonicalTerm(literal(String.fromCharCode(0, 7, 0x0b, 0x0e, 0x1f, 0x7f)), 'ntriples'),
    ).toBe('"\\u0000\\u0007\\u000B\\u000E\\u001F\\u007F"');
    // U+0008, U+0009 and U+000A are already ECHAR cases and must not also get a UCHAR spelling.
    expect(canonicalTerm(literal('\u0008\u0009\u000a'), 'ntriples')).toBe('"\\b\\t\\n"');
    // Noncharacters and lone surrogates are outside XML 1.1 Char; C1, astral and ordinary text are not.
    expect(canonicalTerm(literal('\ufffe\uffff'), 'ntriples')).toBe('"\\uFFFE\\uFFFF"');
    expect(canonicalTerm(literal('\ud800'), 'ntriples')).toBe('"\\uD800"');
    expect(canonicalTerm(literal('\u0080\u009f\u00e9\ud83d\ude00'), 'ntriples')).toBe(
      '"\u0080\u009f\u00e9\ud83d\ude00"',
    );
  });

  it('escapes every character an IRIREF forbids and leaves the rest native', () => {
    const iriTerm = (value: string): Term => ({ kind: 'iri', value });
    expect(canonicalTerm(iriTerm(`${EX}a b<c>d"e{f}g|h^i\`j\\k`), 'ntriples')).toBe(
      `<${EX}a\\u0020b\\u003Cc\\u003Ed\\u0022e\\u007Bf\\u007Dg\\u007Ch\\u005Ei\\u0060j\\u005Ck>`,
    );
    expect(canonicalTerm(iriTerm(`${EX}a\u0001b`), 'ntriples')).toBe(`<${EX}a\\u0001b>`);
    expect(canonicalTerm(iriTerm(`${EX}ok#?[]~`), 'ntriples')).toBe(`<${EX}ok#?[]~>`);
  });

  it('writes canonical literals by dropping xsd:string and lower-casing the tag and direction', () => {
    expect(canonicalTerm(literal('x'), 'ntriples')).toBe('"x"');
    expect(
      canonicalTerm(
        { kind: 'literal', value: 'x', datatype: RDF_LANG, language: 'EN-gb' },
        'ntriples',
      ),
    ).toBe('"x"@en-gb');
    expect(
      canonicalTerm(
        {
          kind: 'literal',
          value: 'x',
          datatype: RDF_DIR_LANG,
          language: 'AR',
          direction: 'RTL' as 'rtl',
        },
        'ntriples',
      ),
    ).toBe('"x"@ar--rtl');
    expect(canonicalTerm(literal('2', `${XSD}integer`), 'ntriples')).toBe(`"2"^^<${XSD}integer>`);
    expect(canonicalTerm({ kind: 'blank', label: 'b0' }, 'ntriples')).toBe('_:b0');
    expect(canonicalTerm(iri(`${EX}e f`), 'ntriples')).toBe(`<${EX}e\\u0020f>`);
    expect(canonicalTerm(literal('é'), 'ntriples')).toBe('"é"');
  });

  it('writes nested triple terms with canonical spacing and recursive spelling', () => {
    const directed: Term = {
      kind: 'literal',
      value: 'chat',
      datatype: RDF_DIR_LANG,
      language: 'EN',
      direction: 'ltr',
    };
    const inner: Term = {
      kind: 'triple',
      subject: { kind: 'blank', label: 'b0' },
      predicate: iri(EX + 'p'),
      object: directed,
    };
    const outer: Term = {
      kind: 'triple',
      subject: iri(EX + 'a'),
      predicate: iri(EX + 'q'),
      object: inner,
    };
    expect(canonicalTerm(outer, 'ntriples')).toBe(
      `<<( <${EX}a> <${EX}q> <<( _:b0 <${EX}p> "chat"@en--ltr )>> )>>`,
    );
  });

  it('refuses malformed canonical terms instead of writing something else', () => {
    expect(() =>
      canonicalTerm(
        { kind: 'literal', value: 'x', datatype: RDF_DIR_LANG, direction: 'ltr' },
        'ntriples',
      ),
    ).toThrow('a directional literal without a language tag');
    expect(() =>
      canonicalTerm(
        { kind: 'literal', value: 'x', datatype: RDF_LANG, language: 'en', direction: 'ltr' },
        'ntriples',
      ),
    ).toThrow('must carry the rdf:dirLangString datatype');
    expect(() =>
      canonicalTerm(
        { kind: 'literal', value: 'x', datatype: RDF_DIR_LANG, language: 'en' },
        'ntriples',
      ),
    ).toThrow('an rdf:dirLangString literal needs a direction');
    expect(() =>
      canonicalTerm(
        {
          kind: 'triple',
          subject: literal('s'),
          predicate: iri(EX + 'p'),
          object: iri(EX + 'o'),
        },
        'ntriples',
      ),
    ).toThrow('a triple term subject must be an IRI or a blank node');
    expect(() => canonicalTerm({ kind: 'blank', label: 'bad label' }, 'ntriples')).toThrow(
      'is not a legal label',
    );
  });
});
