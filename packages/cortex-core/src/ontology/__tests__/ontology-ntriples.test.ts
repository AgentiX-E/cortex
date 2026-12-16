/**
 * The N-Triples boundary.
 *
 * The parser exists so a conformance suite can be handed to the validator as RDF rather than as a
 * JavaScript literal. The failures worth a test are the ones that make a graph *smaller* without
 * saying so: an undecoded escape turns one term into two, a skipped line turns one statement into
 * none, and a merged blank label turns two documents into one graph. Every one of those produces
 * fewer validation results, which is indistinguishable from a validator that agrees.
 */

import { describe, expect, it } from 'vitest';

import { parseNTriples, serializeNTriples } from '../ntriples.js';
import {
  RDF,
  XSD,
  blankNode,
  canonicalQuads,
  dirLangLiteral,
  iri,
  langLiteral,
  literal,
  quadKey,
  termKey,
  tripleTerm,
  type Quad,
} from '../terms.js';

const EX = 'https://example.test/';

describe('parsing', () => {
  it('reads a statement of each term kind', () => {
    const quads = parseNTriples(
      [
        `<${EX}s> <${EX}p> <${EX}o> .`,
        `<${EX}s> <${EX}p> "text" .`,
        `<${EX}s> <${EX}p> "text"@en-GB .`,
        `<${EX}s> <${EX}p> "1"^^<${XSD}integer> .`,
        `<${EX}s> <${EX}p> _:node .`,
      ].join('\n'),
    );
    // Canonical order, which is the term key's order: `B_` < `I<` < `L"`, and inside the literals
    // by text and then datatype. The list is written in that order so a reader can see the rule.
    expect(quads).toEqual([
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: blankNode('node') },
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: iri(`${EX}o`) },
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: literal('1', `${XSD}integer`) },
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: langLiteral('text', 'en-GB') },
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: literal('text') },
    ]);
  });

  it('decodes an escape into the text a reader would see', () => {
    // `"a\u0062"` and `"ab"` must be one term, or every comparison downstream sees two strings.
    const quads = parseNTriples(`<${EX}s> <${EX}p> "a\\u0062\\tc\\"d\\\\e" .`);
    expect(quads[0]?.o).toEqual(literal('ab\tc"d\\e'));
    expect(quads[0]?.o).toEqual(parseNTriples(`<${EX}s> <${EX}p> "ab\\tc\\"d\\\\e" .`)[0]?.o);
  });

  it('decodes an escape inside an IRI', () => {
    expect(parseNTriples(`<${EX}a\\u0062c> <${EX}p> <${EX}o> .`)[0]?.s).toEqual(iri(`${EX}abc`));
  });

  it('lower-cases a language tag, because RDF compares them case-insensitively', () => {
    const quads = parseNTriples(`<${EX}s> <${EX}p> "a"@EN-Latn-GB .`);
    expect(quads[0]?.o).toEqual({
      kind: 'literal',
      value: 'a',
      datatype: `${RDF}langString`,
      language: 'en-latn-gb',
    });
  });

  it('skips comments and blank lines without losing the statement after them', () => {
    const text = [
      '# provenance',
      '',
      `<${EX}s> <${EX}p> <${EX}o> . # trailing`,
      '   ',
      `<${EX}t> <${EX}p> <${EX}o> .`,
    ].join('\n');
    expect(parseNTriples(text)).toHaveLength(2);
  });

  it('collapses duplicate statements and orders the result canonically', () => {
    const text = [
      `<${EX}t> <${EX}p> <${EX}o> .`,
      `<${EX}s> <${EX}p> <${EX}o> .`,
      `<${EX}s> <${EX}p> <${EX}o> .`,
    ].join('\n');
    const quads = parseNTriples(text);
    expect(quads).toHaveLength(2);
    expect(quads.map((quad) => (quad.s.kind === 'iri' ? quad.s.value : ''))).toEqual([
      `${EX}s`,
      `${EX}t`,
    ]);
  });

  it("keeps one document's blank labels apart from another's", () => {
    const first = parseNTriples(`_:a <${EX}p> "1" .`, { scope: 'data' });
    const second = parseNTriples(`_:a <${EX}p> "2" .`, { scope: 'shapes' });
    expect(first[0]?.s.kind === 'blank' && first[0].s.label).toBe('data_a');
    expect(second[0]?.s.kind === 'blank' && second[0].s.label).toBe('shapes_a');
  });

  it('turns a scope with characters a label cannot hold into one it can', () => {
    // The scope is a file name; `core/targets/node.ttl` is not a legal blank label.
    const quads = parseNTriples(`_:a <${EX}p> "1" .`, { scope: 'core/targets/node' });
    expect(quads[0]?.s.kind === 'blank' && quads[0].s.label).toBe('core-targets-node_a');
    expect(serializeNTriples(quads)).toContain(`_:core-targets-node_a`);
  });
});

describe('refusing what it cannot read', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['a statement with no full stop', `<${EX}s> <${EX}p> <${EX}o>`],
    ['a literal in the subject position', `"s" <${EX}p> <${EX}o> .`],
    ['a blank node as a predicate', `<${EX}s> _:p <${EX}o> .`],
    ['an unterminated literal', `<${EX}s> <${EX}p> "o .`],
    ['an unknown escape', `<${EX}s> <${EX}p> "\\q" .`],
    ['a bad language tag', `<${EX}s> <${EX}p> "o"@1 .`],
    ['a bad blank label', `<${EX}s> <${EX}p> _:o! .`],
  ];

  for (const [label, text] of cases) {
    it(`throws on ${label}`, () => {
      expect(() => parseNTriples(text)).toThrow(/line 1/);
    });
  }

  // The grammar's own edges, one line each. Every one of these is a branch the parser must take
  // deliberately: a reader that accepted `"a\\u12G4"` or an IRI containing a raw quote would produce
  // a graph the file does not contain, and the fixture pipeline would agree with it.
  const edges: readonly (readonly [string, string, RegExp])[] = [
    [
      'an escape cut off by the end of the file',
      `<${EX}s> <${EX}p> "o\\`,
      /unexpected end of input/,
    ],
    ['a \\u escape with a non-hex digit', `<${EX}s> <${EX}p> "\\u12G4" .`, /4 hex digits/],
    ['a \\U escape above the last code point', `<${EX}s> <${EX}p> "\\U00110000" .`, /out of range/],
    [
      'a single-character escape inside an IRI',
      `<${EX}s> <${EX}p> <${EX}o\\n> .`,
      /not allowed in an IRI/,
    ],
    ['an IRI with no closing bracket', `<${EX}s> <${EX}p> <${EX}o`, /unterminated IRI/],
    ['a raw quote inside an IRI', `<${EX}s> <${EX}p> <${EX}a"b> .`, /raw " in IRI/],
    [
      'a control character inside an IRI',
      `<${EX}s> <${EX}p> <${EX}a\u0001b> .`,
      /control character in IRI/,
    ],
    ['a blank node with no label', `<${EX}s> <${EX}p> _: .`, /bad blank label|expected/],
    ['two underscores where a colon belongs', `<${EX}s> <${EX}p> __o .`, /expected : after _/],
    ['a raw newline inside a literal', `<${EX}s> <${EX}p> "a\nb" .`, /raw newline in literal/],
    [
      'a datatype marker with one caret',
      `<${EX}s> <${EX}p> "1"^<${XSD}integer> .`,
      /expected \^\^/,
    ],
    ['a term that starts with neither', `<${EX}s> <${EX}p> = .`, /expected a term/],
    [
      'an object cut off by the end of the file',
      `<${EX}s> <${EX}p>`,
      /expected a term, found end of input/,
    ],
  ];

  for (const [label, text, pattern] of edges) {
    it(`refuses ${label}`, () => {
      expect(() => parseNTriples(text)).toThrow(pattern);
    });
  }

  it('decodes every single-character escape the grammar allows', () => {
    // Written through `String.fromCharCode` because the point is the escaped byte, and a test that
    // wrote the characters directly would be testing the editor.
    const escaped = String.fromCharCode(9, 8, 10, 13, 12, 34, 39, 92);
    const text = `<${EX}s> <${EX}p> "\\t\\b\\n\\r\\f\\"\\'\\\\" .`;
    expect(parseNTriples(text)[0]?.o).toEqual(literal(escaped));
  });

  it('writes back the escapes it cannot leave raw', () => {
    const nasty = `a"b\\c${String.fromCharCode(10)}d${String.fromCharCode(9)}e${String.fromCharCode(13)}f${String.fromCharCode(8)}g${String.fromCharCode(12)}h`;
    const text = serializeNTriples([{ s: iri(`${EX}s`), p: iri(`${EX}p`), o: literal(nasty) }]);
    expect(text).toContain('\\"');
    expect(parseNTriples(text)[0]?.o).toEqual(literal(nasty));
    // An IRI that needs escaping gets the four-digit form, and the round trip restores the byte: a
    // space in an IRI is legal as `\\u0020` and illegal raw, which is the whole reason to escape it.
    const wide = serializeNTriples([{ s: iri(`${EX}a b`), p: iri(`${EX}p`), o: iri(`${EX}o`) }]);
    expect(wide).toContain('\\u0020');
    expect(parseNTriples(wide)[0]?.s).toEqual(iri(`${EX}a b`));
  });

  it('refuses a datatype marker that is not an IRI', () => {
    expect(() => parseNTriples(`<${EX}s> <${EX}p> "1"^^oops .`)).toThrow(/expected </);
  });

  it('reads a blank label that contains a dot, and one that ends before it', () => {
    // `rdf:type`-style labels may contain dots; the one before the statement's full stop may not be
    // taken as part of the label, which is the difference between `_:a.b` and `_:a.`
    const quads = parseNTriples(
      [`_:a.b <${EX}p> <${EX}o> .`, `_:a.c <${EX}p> <${EX}o> .`, `<${EX}s> <${EX}p> _:z.`].join(
        '\n',
      ),
    );
    // Canonical order is by term key, and `B_` sorts before `I<`: the two blank subjects come first.
    expect(
      quads.map((quad) =>
        quad.s.kind === 'blank' ? quad.s.label : quad.s.kind === 'iri' ? quad.s.value : '',
      ),
    ).toEqual(['a.b', 'a.c', `${EX}s`]);
  });

  it('refuses a language tag cut off by the end of the file', () => {
    expect(() => parseNTriples(`<${EX}s> <${EX}p> "a"@`)).toThrow(/bad language tag/);
  });

  it('serialises an empty graph as no text at all', () => {
    expect(serializeNTriples([])).toBe('');
  });

  it('reports the line a defect is on, not the line the file starts at', () => {
    expect(() =>
      parseNTriples(`<${EX}s> <${EX}p> "1" .\n<${EX}s> <${EX}p> "2" .\n<${EX}s> <${EX}p> "3"`),
    ).toThrow(/line 3/);
  });
});

describe('serialising', () => {
  it('round-trips a graph through text without changing it', () => {
    const quads: readonly Quad[] = [
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: iri(`${EX}o`) },
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: literal('a\nb\tc"d\\e') },
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: langLiteral('a', 'fr') },
      { s: iri(`${EX}s`), p: iri(`${EX}p`), o: literal('1', `${XSD}integer`) },
      { s: blankNode('b'), p: iri(`${EX}p`), o: literal('x') },
    ];
    const text = serializeNTriples(quads);
    expect(parseNTriples(text)).toEqual(canonicalQuads(quads));
  });

  it('leaves xsd:string implicit, because the two spellings are one term', () => {
    expect(serializeNTriples([{ s: iri(`${EX}s`), p: iri(`${EX}p`), o: literal('a') }])).toBe(
      `<${EX}s> <${EX}p> "a" .\n`,
    );
  });

  it('refuses a blank label the grammar cannot carry', () => {
    // There is no escape for a blank label, so the only honest outcomes are a legal label or an
    // error naming the one that was refused.
    expect(() =>
      serializeNTriples([{ s: blankNode('not a label'), p: iri(`${EX}p`), o: literal('x') }]),
    ).toThrow(/not serialisable/);
  });

  it('produces text whose canonical form is stable across two runs', () => {
    const quads: readonly Quad[] = [
      { s: iri(`${EX}b`), p: iri(`${EX}p`), o: literal('2') },
      { s: iri(`${EX}a`), p: iri(`${EX}p`), o: literal('1') },
    ];
    const first = serializeNTriples(canonicalQuads(quads));
    const second = serializeNTriples(canonicalQuads([...quads].reverse()));
    expect(first).toBe(second);
    expect(parseNTriples(first).map(quadKey)).toEqual(parseNTriples(second).map(quadKey));
  });
});

describe('RDF 1.2 terms', () => {
  it('parses a triple term as an object and serialises it back', () => {
    const text = `<${EX}s> <${RDF}reifies> <<( <${EX}a> <${EX}p> "23"^^<${XSD}integer> )>> .`;
    const quads = parseNTriples(text);
    const expected = tripleTerm(iri(`${EX}a`), iri(`${EX}p`), literal('23', `${XSD}integer`));
    expect(quads).toEqual([{ s: iri(`${EX}s`), p: iri(`${RDF}reifies`), o: expected }]);
    expect(serializeNTriples(quads)).toBe(text + '\n');
    expect(parseNTriples(serializeNTriples(quads))).toEqual(quads);
  });

  it('keeps nested triple terms distinct in a term key', () => {
    const plain = tripleTerm(iri(`${EX}a`), iri(`${EX}p`), iri(`${EX}b`));
    const nested = tripleTerm(iri(`${EX}a`), iri(`${EX}p`), plain);
    expect(termKey(plain)).not.toBe(termKey(nested));
    expect(termKey(nested)).toContain(termKey(plain));
  });

  it('parses directional language tags as rdf:dirLangString literals', () => {
    const quads = parseNTriples(`<${EX}s> <${EX}p> "A"@ar--ltr .\n<${EX}s> <${EX}p> "A"@ar--rtl .`);
    expect(quads.map((quad) => quad.o)).toEqual([
      dirLangLiteral('A', 'ar', 'ltr'),
      dirLangLiteral('A', 'ar', 'rtl'),
    ]);
    expect(quads[0]?.o).toMatchObject({ datatype: `${RDF}dirLangString` });
    expect(serializeNTriples(quads)).toBe(
      `<${EX}s> <${EX}p> "A"@ar--ltr .\n<${EX}s> <${EX}p> "A"@ar--rtl .\n`,
    );
  });

  it('refuses malformed triple terms and directional tags with a line name', () => {
    expect(() => parseNTriples(`<${EX}s> <${EX}p> <<( "a" <${EX}p> <${EX}o> )>> .`)).toThrow(
      /line 1: literal in triple term subject position/,
    );
    expect(() => parseNTriples(`<${EX}s> <${EX}p> <<( <${EX}a> "p" <${EX}o> )>> .`)).toThrow(
      /line 1: predicate in a triple term must be an IRI/,
    );
    expect(() => parseNTriples(`<${EX}s> <${EX}p> <<( <${EX}a> <${EX}p> <${EX}o> .`)).toThrow(
      /line 1: expected \) in a triple term/,
    );
    expect(() => parseNTriples(`<${EX}s> <${EX}p> "A"@ar--sideways .`)).toThrow(
      /line 1: bad language tag/,
    );
  });
});
