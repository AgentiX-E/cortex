import { describe, expect, it } from 'vitest';
import { iri, literal, type Quad, type Term } from '@agentix-e/cortex-core/ontology';
import { exportKnowledge, exportMetadata, ExportError, type GraphInput } from '../index.js';
import { DEFAULT_PREFIXES } from '../prefixes.js';
import { turtlePrefixed } from '../terms.js';
import { jsonldDocument } from '../formats/jsonld.js';
import { rdfxmlDocument } from '../formats/rdfxml.js';
import { trigExporter } from '../formats/turtle.js';

const EX = 'http://example.org/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_LANG = `${RDF}langString`;

const b0 = (label = 'b0'): Term => ({ kind: 'blank', label });
const lang = (value: string, language: string): Term => ({
  kind: 'literal',
  value,
  datatype: RDF_LANG,
  language,
});

const graph: Quad[] = [
  { s: iri(EX + 'alice'), p: iri(`${RDF}type`), o: iri(EX + 'Person') },
  { s: iri(EX + 'alice'), p: iri(EX + 'name'), o: literal('Alice "A"') },
  { s: iri(EX + 'alice'), p: iri(EX + 'age'), o: literal('30', `${XSD}integer`) },
  { s: iri(EX + 'alice'), p: iri(EX + 'knows'), o: iri(EX + 'bob') },
  { s: iri(EX + 'alice'), p: iri(EX + 'note'), o: lang('bonjour', 'fr') },
  { s: iri(EX + 'alice'), p: iri(EX + 'addr'), o: b0() },
  { s: b0(), p: iri(EX + 'city'), o: literal('Paris') },
];

const graphInput = (extra: Partial<GraphInput> = {}): GraphInput => ({
  kind: 'graph',
  quads: graph,
  ...extra,
});

describe('turtle', () => {
  it('writes compact Turtle with prefix header, shorthand and predicate lists', () => {
    const artifact = exportKnowledge(graphInput({ prefixes: { ex: EX } }), 'turtle');
    expect(artifact.extension).toBe('ttl');
    expect(artifact.entry).toBe('output.ttl');
    expect(artifact.text).toBe(
      [
        `@prefix ex: <${EX}> .`,
        '',
        `_:b0 ex:city "Paris" .`,
        `ex:alice ex:addr _:b0`,
        '    ; ex:age 30',
        '    ; ex:knows ex:bob',
        '    ; ex:name "Alice \\"A\\""',
        '    ; ex:note "bonjour"@fr',
        '    ; a ex:Person .',
        '',
      ].join('\n'),
    );
  });

  it('writes the full variant with every IRI and datatype spelled out', () => {
    const artifact = exportKnowledge({ kind: 'graph', quads: graph }, 'turtle', {
      variant: 'full',
    });
    expect(artifact.variant).toBe('full');
    expect(artifact.text).toContain(`<${EX}age> "30"^^<${XSD}integer>`);
    expect(artifact.text).toContain(`<${EX}alice> <${EX}addr> _:b0`);
    expect(artifact.text).not.toContain('@prefix');
  });

  it('takes prefixes from the graph input when none are passed as options', () => {
    const artifact = exportKnowledge(graphInput({ prefixes: { ex: EX } }), 'turtle');
    expect(artifact.text).toContain('ex:alice');
    const overridden = exportKnowledge(graphInput({ prefixes: { ex: EX } }), 'turtle', {
      prefixes: { other: EX },
    });
    expect(overridden.text).toContain('other:alice');
  });

  it('declares only the prefixes the document uses and keeps xsd for explicit datatypes', () => {
    const explicit: Quad[] = [
      { s: iri(EX + 'a'), p: iri(EX + 'n'), o: literal('thirty', `${XSD}integer`) },
    ];
    const text = exportKnowledge(
      { kind: 'graph', quads: explicit, prefixes: { ex: EX } },
      'turtle',
    ).text;
    expect(text).toContain(`@prefix ex: <${EX}> .`);
    expect(text).toContain(`@prefix xsd: <${XSD}> .`);
    expect(text).toContain('"thirty"^^xsd:integer');
    const onlyType: Quad[] = [{ s: iri(EX + 'a'), p: iri(`${RDF}type`), o: iri(EX + 'T') }];
    const typeText = exportKnowledge({ kind: 'graph', quads: onlyType }, 'turtle').text;
    expect(typeText).not.toContain('@prefix');
    expect(typeText).toBe(`<${EX}a> a <${EX}T> .\n`);
  });

  it('writes an empty document for an empty graph', () => {
    expect(exportKnowledge({ kind: 'graph', quads: [] }, 'turtle').text).toBe('');
  });

  it('shortens IRIs when the namespace list is given longest-first or shortest-first', () => {
    const longestFirst = { b: `${EX}ns/`, a: EX };
    expect(turtlePrefixed(`${EX}ns/thing`, longestFirst)).toBe('b:thing');
    expect(turtlePrefixed(`${EX}ns/thing`, { a: EX, b: `${EX}ns/` })).toBe('b:thing');
  });

  it('refuses a non-graph input and an unknown variant by name', () => {
    expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'turtle')).toThrow(
      ExportError,
    );
    try {
      exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'turtle');
    } catch (error) {
      expect((error as ExportError).code).toBe('input-mismatch');
    }
    expect(() =>
      exportKnowledge({ kind: 'graph', quads: [] }, 'turtle', { variant: 'fancy' }),
    ).toThrow('format "turtle" has no variant "fancy" (known: compact, full)');
  });
});

describe('RDF 1.2 export', () => {
  const RDF_DIR = `${RDF}dirLangString`;
  const directed: Term = {
    kind: 'literal',
    value: 'bonjour',
    datatype: RDF_DIR,
    language: 'fr',
    direction: 'ltr',
  };
  const triple: Term = {
    kind: 'triple',
    subject: iri(EX + 'a'),
    predicate: iri(EX + 'b'),
    object: directed,
  };
  const full12: Quad[] = [
    { s: iri(EX + 's'), p: iri(EX + 'claims'), o: triple },
    { s: iri(EX + 's'), p: iri(EX + 'note'), o: directed },
  ];

  it('writes a Turtle 1.2 document with @version before the prefix header', () => {
    const text = exportKnowledge(
      { kind: 'graph', quads: full12, prefixes: { ex: EX } },
      'turtle',
    ).text;
    expect(text).toBe(
      [
        '@version "1.2" .',
        `@prefix ex: <${EX}> .`,
        '',
        `ex:s ex:claims <<( ex:a ex:b "bonjour"@fr--ltr )>>`,
        '    ; ex:note "bonjour"@fr--ltr .',
        '',
      ].join('\n'),
    );
  });

  it('announces 1.2-basic for a directional string alone and keeps RDF 1.1 byte-identical', () => {
    const directedOnly = exportKnowledge(
      { kind: 'graph', quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: directed }] },
      'turtle',
    ).text;
    expect(directedOnly).toBe(`@version "1.2-basic" .\n\n<${EX}s> <${EX}p> "bonjour"@fr--ltr .\n`);
    const plain = exportKnowledge(
      { kind: 'graph', quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: literal('x') }] },
      'turtle',
    ).text;
    expect(plain).toBe(`<${EX}s> <${EX}p> "x" .\n`);
    expect(plain).not.toContain('@version');
  });

  it('writes the full variant with the version directive and no prefix header', () => {
    const text = exportKnowledge({ kind: 'graph', quads: full12 }, 'turtle', {
      variant: 'full',
    }).text;
    expect(text).toContain('@version "1.2" .\n\n');
    expect(text).toContain(`<${EX}s> <${EX}claims> <<( <${EX}a> <${EX}b> "bonjour"@fr--ltr )>>`);
    expect(text).not.toContain('@prefix');
  });

  it('declares the RDF prefix a triple term predicate needs to shorten', () => {
    const typed: Quad[] = [
      {
        s: iri(EX + 's'),
        p: iri(EX + 'claims'),
        o: {
          kind: 'triple',
          subject: iri(EX + 'a'),
          predicate: iri(`${RDF}type`),
          object: iri(EX + 'T'),
        },
      },
    ];
    const text = exportKnowledge(
      { kind: 'graph', quads: typed, prefixes: { ex: EX } },
      'turtle',
    ).text;
    expect(text).toContain(`@prefix rdf: <${RDF}> .`);
    expect(text).toContain('<<( ex:a rdf:type ex:T )>>');
  });

  it('writes N-Triples and N-Quads with a leading VERSION line', () => {
    expect(exportKnowledge({ kind: 'graph', quads: full12 }, 'ntriples').text).toBe(
      [
        'VERSION "1.2"',
        `<${EX}s> <${EX}claims> <<( <${EX}a> <${EX}b> "bonjour"@fr--ltr )>> .`,
        `<${EX}s> <${EX}note> "bonjour"@fr--ltr .`,
        '',
      ].join('\n'),
    );
    const named = [{ name: `${EX}g`, quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: triple }] }];
    expect(exportKnowledge({ kind: 'graph', quads: [], graphs: named }, 'nquads').text).toBe(
      [
        'VERSION "1.2"',
        `<${EX}s> <${EX}p> <<( <${EX}a> <${EX}b> "bonjour"@fr--ltr )>> <${EX}g> .`,
        '',
      ].join('\n'),
    );
    const directedOnly = exportKnowledge(
      { kind: 'graph', quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: directed }] },
      'ntriples',
    ).text;
    expect(directedOnly).toBe(`VERSION "1.2-basic"\n<${EX}s> <${EX}p> "bonjour"@fr--ltr .\n`);
  });

  it('writes a TriG 1.2 document with the version header above the blocks', () => {
    const text = exportKnowledge(
      {
        kind: 'graph',
        quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: directed }],
        graphs: [{ name: `${EX}g`, quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: triple }] }],
        prefixes: { ex: EX },
      },
      'trig',
    ).text;
    expect(text).toBe(
      [
        '@version "1.2" .',
        `@prefix ex: <${EX}> .`,
        '',
        `ex:s ex:p "bonjour"@fr--ltr .`,
        '',
        `ex:g {`,
        `  ex:s ex:p <<( ex:a ex:b "bonjour"@fr--ltr )>> .`,
        `}`,
        '',
      ].join('\n'),
    );
  });

  it('refuses a triple term in subject position in every RDF 1.2 writer', () => {
    const quads: Quad[] = [
      { s: triple, p: iri(EX + 'p'), o: literal('x') },
      { s: iri(EX + 's'), p: iri(EX + 'p'), o: triple },
    ];
    for (const format of ['turtle', 'trig', 'ntriples', 'nquads'] as const) {
      expect(() => exportKnowledge({ kind: 'graph', quads }, format)).toThrow(
        `a triple term is not written as a subject by the ${format} exporter`,
      );
    }
  });

  it('keeps RDF/XML and JSON-LD refusing RDF 1.2 terms', () => {
    for (const format of ['rdfxml', 'jsonld'] as const) {
      expect(() => exportKnowledge({ kind: 'graph', quads: full12 }, format)).toThrow(ExportError);
    }
  });
});

describe('trig', () => {
  const named = [
    { name: `${EX}b`, quads: [{ s: iri(EX + 'x'), p: iri(EX + 'p'), o: literal('y') }] },
    { name: `${EX}a`, quads: [{ s: iri(EX + 'q'), p: iri(EX + 'p'), o: literal('z') }] },
    { name: `${EX}a`, quads: [{ s: iri(EX + 'r'), p: iri(EX + 'p'), o: literal('w') }] },
  ];

  it('writes a default block and sorted named graph blocks', () => {
    const artifact = exportKnowledge(
      { kind: 'graph', quads: graph.slice(0, 1), graphs: named, prefixes: { ex: EX } },
      'trig',
    );
    expect(artifact.extension).toBe('trig');
    expect(artifact.text).toContain(`ex:a {`);
    expect(artifact.text.indexOf('ex:a {')).toBeLessThan(artifact.text.indexOf('ex:b {'));
    expect(artifact.text).toContain('  ex:x ex:p "y" .');
    expect(artifact.text).toContain('ex:alice a ex:Person .');
  });

  it('writes only named graph blocks when the default graph is empty and no header when nothing is used', () => {
    const artifact = exportKnowledge(
      { kind: 'graph', quads: [], graphs: named.slice(0, 1) },
      'trig',
    );
    expect(artifact.text).not.toContain('@prefix');
    expect(artifact.text.startsWith(`<${EX}b> {\n  <${EX}x> <${EX}p> "y" .\n}\n`)).toBe(true);
    expect(exportKnowledge({ kind: 'graph', quads: [] }, 'trig').text).toBe('');
  });

  it('writes a blank-node graph name as a blank node block', () => {
    const blankNamed = [
      { name: '_:b1', quads: [{ s: iri(EX + 'x'), p: iri(EX + 'p'), o: literal('y') }] },
    ];
    const text = exportKnowledge({ kind: 'graph', quads: [], graphs: blankNamed }, 'trig').text;
    expect(text).toBe('_:b1 {\n  <http://example.org/x> <http://example.org/p> "y" .\n}\n');
  });

  it('supports the full variant and a direct renderer call', () => {
    const artifact = trigExporter.render(graphInput({ graphs: named.slice(0, 1) }), {
      variant: 'full',
    });
    expect(artifact.text).not.toContain('@prefix');
    expect(artifact.text).toContain(`<${EX}x> <${EX}p> "y" .`);
    expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'trig')).toThrow(
      'the trig exporter reads a graph input',
    );
  });
});

describe('ntriples and nquads', () => {
  it('writes canonical N-Triples with explicit datatypes', () => {
    const text = exportKnowledge({ kind: 'graph', quads: graph }, 'ntriples').text;
    const lines = text.trimEnd().split('\n');
    expect(lines).toHaveLength(graph.length);
    expect(lines[0]).toContain('_:b0');
    expect(exportKnowledge({ kind: 'graph', quads: [...graph].reverse() }, 'ntriples').text).toBe(
      text,
    );
    expect(text).toContain(`<${EX}alice> <${EX}age> "30"^^<${XSD}integer> .`);
    expect(text).toContain(`<${EX}alice> <${EX}note> "bonjour"@fr .`);
    expect(text).toContain(`<${EX}alice> <${EX}name> "Alice \\"A\\"" .`);
    expect(exportKnowledge({ kind: 'graph', quads: [] }, 'ntriples').text).toBe('');
  });

  it('writes a blank-node graph name as a blank node label in N-Quads', () => {
    const text = exportKnowledge(
      {
        kind: 'graph',
        quads: [],
        graphs: [
          { name: '_:b1', quads: [{ s: iri(EX + 'x'), p: iri(EX + 'p'), o: literal('y') }] },
        ],
      },
      'nquads',
    ).text;
    expect(text).toBe('<http://example.org/x> <http://example.org/p> "y" _:b1 .\n');
    expect(() =>
      exportKnowledge(
        { kind: 'graph', quads: [], graphs: [{ name: '_:bad label', quads: [] }] },
        'nquads',
      ),
    ).toThrow('blank node label "bad label" is not a legal label');
  });

  it('writes N-Quads with graph names sorted after default-graph lines', () => {
    const named = [
      { name: `${EX}b`, quads: [{ s: iri(EX + 'x'), p: iri(EX + 'p'), o: literal('y') }] },
      { name: `${EX}a`, quads: [{ s: iri(EX + 'x'), p: iri(EX + 'p'), o: literal('y') }] },
      { name: `${EX}a`, quads: [{ s: iri(EX + 'y'), p: iri(EX + 'p'), o: literal('y') }] },
    ];
    const text = exportKnowledge(
      { kind: 'graph', quads: [graph[0] as Quad], graphs: named },
      'nquads',
    ).text;
    const lines = text.trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(`<${EX}alice> <${RDF}type> <${EX}Person> .`);
    expect(
      lines.slice(1).every((line) => line.endsWith(`<${EX}a> .`) || line.endsWith(`<${EX}b> .`)),
    ).toBe(true);
    expect(exportKnowledge({ kind: 'graph', quads: [] }, 'nquads').text).toBe('');
    expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'nquads')).toThrow(
      'the nquads exporter reads a graph input',
    );
  });
});

describe('rdfxml', () => {
  const prefixes = { ex: EX, xsd: XSD };

  it('writes striped RDF/XML with qnames, namespaces and every object form', () => {
    const text = rdfxmlDocument(graph, prefixes);
    expect(text).toBe(
      [
        '<?xml version="1.0" encoding="utf-8"?>',
        `<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}">`,
        '  <rdf:Description rdf:nodeID="b0">',
        '    <ex:city>Paris</ex:city>',
        '  </rdf:Description>',
        `  <rdf:Description rdf:about="${EX}alice">`,
        '    <ex:addr rdf:nodeID="b0"/>',
        '    <ex:age rdf:datatype="http://www.w3.org/2001/XMLSchema#integer">30</ex:age>',
        '    <ex:knows rdf:resource="http://example.org/bob"/>',
        '    <ex:name>Alice &quot;A&quot;</ex:name>',
        '    <ex:note xml:lang="fr">bonjour</ex:note>',
        '    <rdf:type rdf:resource="http://example.org/Person"/>',
        '  </rdf:Description>',
        '</rdf:RDF>',
        '',
      ].join('\n'),
    );
    expect(text).toContain('&quot;A&quot;');
  });

  it('escapes markup characters in text and attributes', () => {
    const text = rdfxmlDocument(
      [{ s: iri(EX + 'a&b<c>'), p: iri(EX + 'p'), o: literal('<x & "y">') }],
      prefixes,
    );
    expect(text).toContain('rdf:about="http://example.org/a&amp;b&lt;c&gt;"');
    expect(text).toContain('<ex:p>&lt;x &amp; &quot;y&quot;&gt;</ex:p>');
  });

  it('allocates generated prefixes for unseen namespaces and avoids collisions', () => {
    const quads: Quad[] = [
      { s: iri('http://brand.new/thing'), p: iri('http://brand.new/other'), o: literal('a') },
      { s: iri('http://brand.new/thing'), p: iri('http://brand.new/more'), o: literal('c') },
      { s: iri('http://brand.new/thing'), p: iri('http://elsewhere.new/p'), o: literal('b') },
    ];
    const text = rdfxmlDocument(quads, { ...prefixes, ns1: 'http://collide.org/' });
    expect(text).toContain('xmlns:ns2="http://brand.new/"');
    expect(text).toContain('xmlns:ns3="http://elsewhere.new/"');
    expect(text).toContain('<ns2:other>a</ns2:other>');
    expect(text).toContain('<ns2:more>c</ns2:more>');
    expect(text).toContain('<ns3:p>b</ns3:p>');
  });

  it('picks the longest matching prefix and skips a prefix whose local part is not an NCName', () => {
    const text = rdfxmlDocument([{ s: iri(EX + 'a/b'), p: iri(EX + 'a/b'), o: literal('x') }], {
      a: EX,
      b: `${EX}a/`,
      c: EX + 'a',
    });
    expect(text).toContain('<b:b>x</b:b>');
    const noMatch: Quad[] = [{ s: iri(EX + 'n'), p: iri(EX + 'p'), o: literal('x') }];
    expect(rdfxmlDocument(noMatch, { other: 'http://other.net/' })).toContain('<ns1:p>x</ns1:p>');
  });

  it('writes an empty root element for an empty graph', () => {
    expect(rdfxmlDocument([], prefixes)).toBe(
      `<?xml version="1.0" encoding="utf-8"?>\n<rdf:RDF xmlns:rdf="${RDF}"/>\n`,
    );
  });

  it('refuses IRIs that cannot be qualified names, illegal XML controls, bad blank labels and non-IRI predicates', () => {
    expect(() =>
      rdfxmlDocument([{ s: iri(EX + 's'), p: iri(EX + 'bad name'), o: literal('x') }], prefixes),
    ).toThrow('IRI "http://example.org/bad name" cannot be written as an XML qualified name');
    expect(() =>
      rdfxmlDocument(
        [{ s: iri(EX + 's'), p: iri('http://example.org/1name'), o: literal('x') }],
        prefixes,
      ),
    ).toThrow('cannot be written as an XML qualified name');
    expect(() =>
      rdfxmlDocument([{ s: iri(EX + 's'), p: iri('urn:ex:'), o: literal('x') }], prefixes),
    ).toThrow('cannot be written as an XML qualified name');
    expect(
      rdfxmlDocument([{ s: iri(EX + 's'), p: iri('urn:ex:p'), o: literal('x') }], prefixes),
    ).toBe(
      `<?xml version="1.0" encoding="utf-8"?>\n` +
        `<rdf:RDF xmlns:rdf="${RDF}" xmlns:ns1="urn:ex:">\n` +
        `  <rdf:Description rdf:about="${EX}s">\n` +
        `    <ns1:p>x</ns1:p>\n` +
        `  </rdf:Description>\n` +
        `</rdf:RDF>\n`,
    );
    expect(() =>
      rdfxmlDocument([{ s: iri(EX + 's'), p: iri(EX + 'p'), o: literal('bad\u0001') }], prefixes),
    ).toThrow('text contains U+0001, which XML 1.0 cannot carry');
    expect(
      rdfxmlDocument([{ s: iri(EX + 's'), p: iri(EX + 'p'), o: literal('a\tb\nc') }], prefixes),
    ).toContain('a\tb\nc');
    expect(
      rdfxmlDocument([{ s: iri(EX + 's'), p: iri(EX + 'p'), o: literal('a\rb') }], prefixes),
    ).toContain('a&#13;b');
    expect(() =>
      rdfxmlDocument([{ s: b0('1bad'), p: iri(EX + 'p'), o: literal('x') }], prefixes),
    ).toThrow('blank node label "1bad" is not an XML NCName');
    expect(() =>
      rdfxmlDocument([{ s: iri(EX + 's'), p: iri(EX + 'p'), o: b0('1bad') }], prefixes),
    ).toThrow('blank node label "1bad" is not an XML NCName');
    expect(() =>
      rdfxmlDocument([{ s: iri(EX + 's'), p: b0('p'), o: literal('x') }], prefixes),
    ).toThrow('an RDF/XML predicate must be an IRI');
    expect(() =>
      rdfxmlDocument([{ s: literal('lit'), p: iri(EX + 'p'), o: literal('x') }], prefixes),
    ).toThrow('an RDF/XML subject cannot be a literal');
  });

  it('refuses triple terms and directional literals through the shared term check', () => {
    const triple: Term = {
      kind: 'triple',
      subject: iri(EX),
      predicate: iri(EX + 'p'),
      object: iri(EX + 'o'),
    };
    expect(() => rdfxmlDocument([{ s: iri(EX), p: triple, o: literal('x') }], prefixes)).toThrow(
      ExportError,
    );
    const directed: Term = {
      kind: 'literal',
      value: 'x',
      datatype: RDF_LANG,
      language: 'ar',
      direction: 'rtl',
    };
    expect(() => rdfxmlDocument([{ s: iri(EX), p: iri(EX + 'p'), o: directed }], prefixes)).toThrow(
      'directional language literals',
    );
    expect(() =>
      exportKnowledge(
        { kind: 'graph', quads: [{ s: iri(EX), p: iri(EX + 'p'), o: triple }] },
        'rdfxml',
      ),
    ).toThrow(ExportError);
  });
});

describe('jsonld', () => {
  it('writes expanded JSON-LD with @type, @value, @language, @type datatype and blank nodes', () => {
    const parsed = JSON.parse(exportKnowledge(graphInput(), 'jsonld').text) as Record<
      string,
      unknown
    >[];
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ '@id': '_:b0', [`${EX}city`]: [{ '@value': 'Paris' }] });
    expect(parsed[1]?.['@id']).toBe(`${EX}alice`);
    expect(parsed[1]?.['@type']).toEqual([`${EX}Person`]);
    expect(parsed[1]?.[`${EX}age`]).toEqual([{ '@value': '30', '@type': `${XSD}integer` }]);
    expect(parsed[1]?.[`${EX}note`]).toEqual([{ '@value': 'bonjour', '@language': 'fr' }]);
    expect(parsed[1]?.[`${EX}name`]).toEqual([{ '@value': 'Alice "A"' }]);
    expect(parsed[1]?.[`${EX}knows`]).toEqual([{ '@id': `${EX}bob` }]);
    expect(parsed[1]?.[`${EX}addr`]).toEqual([{ '@id': '_:b0' }]);
  });

  it('writes an empty array for an empty graph and named graphs under @graph', () => {
    expect(exportKnowledge({ kind: 'graph', quads: [] }, 'jsonld').text).toBe('[]\n');
    const named = [
      { name: `${EX}b`, quads: [{ s: iri(EX + 'x'), p: iri(EX + 'p'), o: literal('y') }] },
      { name: `${EX}a`, quads: [{ s: iri(EX + 'q'), p: iri(EX + 'p'), o: literal('z') }] },
      { name: `${EX}a`, quads: [{ s: iri(EX + 'r'), p: iri(EX + 'p'), o: literal('w') }] },
    ];
    const parsed = JSON.parse(
      exportKnowledge({ kind: 'graph', quads: [], graphs: named }, 'jsonld').text,
    ) as Record<string, unknown>[];
    expect(parsed).toHaveLength(3);
    expect(parsed[0]?.['@id']).toBe(`${EX}a`);
    expect(parsed[0]?.['@graph']).toHaveLength(1);
    expect(parsed[2]?.['@id']).toBe(`${EX}b`);
  });

  it('keeps a non-IRI rdf:type object as a property and refuses a literal subject and a non-IRI property', () => {
    const typedLiteral = jsonldDocument(
      [{ s: iri(EX + 'a'), p: iri(`${RDF}type`), o: literal('kind') }],
      [],
    );
    expect(JSON.parse(typedLiteral)[0]?.[`${RDF}type`]).toEqual([{ '@value': 'kind' }]);
    expect(() =>
      jsonldDocument([{ s: literal('lit'), p: iri(EX + 'p'), o: literal('x') }], []),
    ).toThrow('a JSON-LD subject cannot be a literal');
    expect(() => jsonldDocument([{ s: iri(EX + 'a'), p: b0('p'), o: literal('x') }], [])).toThrow(
      'a JSON-LD property key must be an IRI',
    );
  });

  it('refuses a non-graph input and a triple term', () => {
    expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'jsonld')).toThrow(
      'the jsonld exporter reads a graph input',
    );
    const triple: Term = {
      kind: 'triple',
      subject: iri(EX),
      predicate: iri(EX + 'p'),
      object: iri(EX + 'o'),
    };
    expect(() =>
      exportKnowledge(
        { kind: 'graph', quads: [{ s: iri(EX), p: iri(EX + 'p'), o: triple }] },
        'jsonld',
      ),
    ).toThrow(ExportError);
  });
});

describe('default prefixes', () => {
  it('covers the vocabularies the ontology layer uses', () => {
    expect(DEFAULT_PREFIXES['xsd']).toBe(XSD);
    expect(DEFAULT_PREFIXES['skos']).toBe('http://www.w3.org/2004/02/skos/core#');
  });
});

describe('canonical N-Triples and N-Quads', () => {
  const RDF_DIR = `${RDF}dirLangString`;
  const directed: Term = {
    kind: 'literal',
    value: 'chat',
    datatype: RDF_DIR,
    language: 'EN-gb',
    direction: 'ltr',
  };
  const triple: Term = {
    kind: 'triple',
    subject: iri(EX + 'a'),
    predicate: iri(EX + 'p'),
    object: directed,
  };

  it('writes the W3C canonical form in the given statement order without a VERSION line', () => {
    const quads: Quad[] = [
      { s: iri(EX + 's'), p: iri(EX + 'p'), o: literal('o') },
      { s: iri(EX + 's'), p: iri(EX + 'q'), o: literal('b', `${XSD}boolean`) },
      { s: iri(EX + 's'), p: iri(EX + 'r'), o: directed },
      { s: iri(EX + 's'), p: iri(EX + 't'), o: triple },
    ];
    const artifact = exportKnowledge({ kind: 'graph', quads }, 'ntriples', {
      variant: 'canonical',
    });
    expect(artifact.variant).toBe('canonical');
    expect(artifact.extension).toBe('nt');
    expect(artifact.entry).toBe('output.nt');
    expect(artifact.text).toBe(
      [
        `<${EX}s> <${EX}p> "o" .`,
        `<${EX}s> <${EX}q> "b"^^<${XSD}boolean> .`,
        `<${EX}s> <${EX}r> "chat"@en-gb--ltr .`,
        `<${EX}s> <${EX}t> <<( <${EX}a> <${EX}p> "chat"@en-gb--ltr )>> .`,
        '',
      ].join('\n'),
    );
    expect(artifact.text).not.toContain('VERSION');
  });

  it('keeps duplicates and reverses of the input order instead of sorting', () => {
    const one: Quad = { s: iri(EX + 's'), p: iri(EX + 'p'), o: literal('2') };
    const two: Quad = { s: iri(EX + 's'), p: iri(EX + 'p'), o: literal('1') };
    const forward = exportKnowledge({ kind: 'graph', quads: [one, two, one] }, 'ntriples', {
      variant: 'canonical',
    }).text;
    expect(forward).toBe(
      [`<${EX}s> <${EX}p> "2" .`, `<${EX}s> <${EX}p> "1" .`, `<${EX}s> <${EX}p> "2" .`, ''].join(
        '\n',
      ),
    );
    const reversed = exportKnowledge({ kind: 'graph', quads: [two, one] }, 'ntriples', {
      variant: 'canonical',
    }).text;
    expect(reversed).toBe([`<${EX}s> <${EX}p> "1" .`, `<${EX}s> <${EX}p> "2" .`, ''].join('\n'));
  });

  it('writes escaped literals and IRIs with the canonical spellings', () => {
    const quads: Quad[] = [
      {
        s: iri(`${EX}a b`),
        p: iri(EX + 'p'),
        o: literal('\u0000\u000b\u007f\u0080\uffff'),
      },
    ];
    expect(
      exportKnowledge({ kind: 'graph', quads }, 'ntriples', { variant: 'canonical' }).text,
    ).toBe(`<${EX}a\\u0020b> <${EX}p> "\\u0000\\u000B\\u007F\u0080\\uFFFF" .\n`);
  });

  it('writes canonical N-Quads with the default graph first and the named graphs in order', () => {
    const named = [
      { name: `${EX}g`, quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: triple }] },
      { name: '_:b', quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: directed }] },
    ];
    const artifact = exportKnowledge(
      {
        kind: 'graph',
        quads: [{ s: iri(EX + 's'), p: iri(EX + 'p'), o: literal('o') }],
        graphs: named,
      },
      'nquads',
      { variant: 'canonical' },
    );
    expect(artifact.extension).toBe('nq');
    expect(artifact.text).toBe(
      [
        `<${EX}s> <${EX}p> "o" .`,
        `<${EX}s> <${EX}p> <<( <${EX}a> <${EX}p> "chat"@en-gb--ltr )>> <${EX}g> .`,
        `<${EX}s> <${EX}p> "chat"@en-gb--ltr _:b .`,
        '',
      ].join('\n'),
    );
    expect(artifact.text).not.toContain('VERSION');
  });

  it('writes an empty document for an empty graph and refuses a triple term subject', () => {
    expect(
      exportKnowledge({ kind: 'graph', quads: [] }, 'ntriples', { variant: 'canonical' }).text,
    ).toBe('');
    expect(
      exportKnowledge({ kind: 'graph', quads: [], graphs: [] }, 'nquads', { variant: 'canonical' })
        .text,
    ).toBe('');
    const bad: Quad[] = [{ s: triple, p: iri(EX + 'p'), o: literal('x') }];
    expect(() =>
      exportKnowledge({ kind: 'graph', quads: bad }, 'ntriples', { variant: 'canonical' }),
    ).toThrow('a triple term is not written as a subject by the ntriples exporter');
    expect(() =>
      exportKnowledge({ kind: 'graph', quads: bad }, 'nquads', { variant: 'canonical' }),
    ).toThrow('a triple term is not written as a subject by the nquads exporter');
  });

  it('lists the canonical variant in the export catalog', () => {
    const rows = exportMetadata();
    for (const format of ['ntriples', 'nquads'] as const) {
      const row = rows.find((candidate) => candidate.format === format);
      expect(row?.variants).toEqual(['standard', 'canonical']);
      expect(row?.description).toContain('canonical variant');
    }
  });
});
