/**
 * RDFa 1.1 evaluation: bases, prefixes, vocabulary, language, property values, lists, incomplete
 * triples, property copying and the HTML tree repair.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome } from '../spi/contracts.js';
import { rdfaAdapter } from '../adapters/structured/rdfa.js';
import { evaluateRdfa } from '../rdfa/evaluate.js';
import { parseXml } from '../text/xml.js';
import { blankTerm, iriTerm, literalTerm, sameTerm } from '../rdfa/types.js';

function decoder() {
  if (rdfaAdapter.decoder === undefined) throw new Error('rdfa decoder missing');
  return rdfaAdapter.decoder;
}

const utf8 = new TextEncoder();
const URI = 'http://example.org/doc.html';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

function decode(text: string, uri = URI): DecodeOutcome {
  return decoder().decode(
    { ref: { uri, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) },
    { sourceHash: 'h', graph: 'g' },
  );
}

function triples(
  text: string,
  uri = URI,
): { s: string; p: string; o: string; labels: Record<string, string> }[] {
  const outcome = decode(text, uri);
  expect(outcome.refusals).toEqual([]);
  return outcome.chunks.map((chunk) => {
    const labels = chunk.labels as Record<string, string>;
    return {
      s: labels['subject'] as string,
      p: labels['predicate'] as string,
      o: labels['object'] as string,
      labels,
    };
  });
}

describe('rdfa base handling', () => {
  it('applies the first base href, strips its fragment and resolves it against the document', () => {
    const rows = triples(
      '<html><head><base href="sub/page.html#f"/></head><body><span property="dc:title">t</span></body></html>',
    );
    expect(rows[0]?.s).toBe('http://example.org/sub/page.html');
    const wrapped = triples(
      '<div><span><base href="sub/"/></span><p property="ex:p" xmlns:ex="http://example.org/ns#">v</p></div>',
    );
    expect(wrapped[0]?.s).toBe('http://example.org/sub/');
  });

  it('accepts an absolute base without a usable document IRI and ignores base in xml hosts', () => {
    const rows = triples(
      '<html><head><base href="http://base.example/x#f"/></head><body><span property="dc:title">t</span></body></html>',
      'relative.html',
    );
    expect(rows[0]?.s).toBe('http://base.example/x');
    const ignored = triples(
      '<html><head><base href="http://base.example/x"/></head><body><span property="dc:title">t</span></body></html>',
      'http://example.org/doc.xml',
    );
    expect(ignored[0]?.s).toBe('http://example.org/doc.xml');
    const noBase = triples(
      '<html><head><base/></head><body><span property="dc:title">t</span></body></html>',
    );
    expect(noBase[0]?.s).toBe(URI);
  });

  it('ignores a relative base when no document IRI exists', () => {
    const outcome = decode(
      '<html><head><base href="sub/"/></head><body><span property="dc:title">t</span></body></html>',
      'not-a-uri',
    );
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals[0]?.reason).toBe('empty');
  });

  it('honours xml:base in svg and xml hosts only inside the SVG namespace', () => {
    const svg = triples(
      '<svg xmlns="http://www.w3.org/2000/svg" xml:base="http://base.example/dir/"><desc><span property="dc:title">t</span><span xml:base="sub/" property="dc:desc" resource="child">d</span></desc></svg>',
      'http://example.org/pic.svg',
    );
    expect(svg.map((row) => row.s)).toContain('http://base.example/dir/');
    expect(svg.find((row) => row.p.endsWith('desc'))?.o).toBe('http://base.example/dir/sub/child');
    const nested = triples(
      '<root xmlns="http://www.w3.org/2000/svg" xml:base="http://base.example/"><a><b xml:base="x/"><span property="dc:title" resource="child">t</span></b></a></root>',
      'http://example.org/doc.xml',
    );
    expect(nested[0]?.o).toBe('http://base.example/x/child');
    const outside = triples(
      '<svg xml:base="http://base.example/"><desc property="dc:title">t</desc></svg>',
      'http://example.org/pic.svg',
    );
    expect(outside[0]?.s).toBe('http://example.org/pic.svg');
    const absoluteOnly = triples(
      '<svg xmlns="http://www.w3.org/2000/svg" xml:base="http://base.example/abs/"><desc property="dc:title">t</desc></svg>',
      'relative.svg',
    );
    expect(absoluteOnly[0]?.s).toBe('http://base.example/abs/');
    const relativeWithoutBase = decode(
      '<svg xmlns="http://www.w3.org/2000/svg" xml:base="sub/"><desc property="dc:title">t</desc></svg>',
      'relative.svg',
    );
    expect(relativeWithoutBase.chunks).toEqual([]);
    expect(relativeWithoutBase.refusals[0]?.reason).toBe('empty');
  });
});

describe('rdfa prefixes and vocabulary', () => {
  it('reads @prefix in both pair forms and ignores malformed, empty and underscore prefixes', () => {
    const rows = triples(
      '<div about="http://s/" prefix="ex: http://example.org/ns# compact:http://c/ _: http://ignored/ ' +
        '_x:http://ignored2/ 1bad:http://ignored3/ 1bad: http://ignored4/ bare lone:">' +
        '<span property="ex:p">a</span><span property="compact:p">b</span><span property="_:p">c</span>' +
        '<span property="lone:q">e</span></div>',
    );
    expect(rows.map((row) => row.p)).toEqual(['http://example.org/ns#p', 'http://c/p', 'lone:q']);
    expect(rows.map((row) => row.o)).toEqual(['a', 'b', 'e']);
  });

  it('lets @prefix override @xmlns declarations and folds prefix names to lower case', () => {
    const rows = triples(
      '<div about="http://s/" xmlns:ex="http://old/" xmlns:_="http://ignored/" prefix="EX: http://new/">' +
        '<span property="ex:p">v</span><span property="eX:q">w</span></div>',
    );
    expect(rows.map((row) => row.p)).toEqual(['http://new/p', 'http://new/q']);
  });

  it('resolves @vocab, emits rdfa:usesVocabulary and clears the vocabulary with an empty value', () => {
    const rows = triples(
      '<div vocab="http://vocab.example/" about="http://s/"><span property="name">n</span>' +
        '<span vocab="" property="name">m</span><span vocab="rel/" property="other">o</span></div>',
      URI,
    );
    expect(rows).toContainEqual({
      s: URI,
      p: 'http://www.w3.org/ns/rdfa#usesVocabulary',
      o: 'http://vocab.example/',
      labels: expect.any(Object) as Record<string, string>,
    });
    expect(rows.map((row) => `${row.p}|${row.o}`)).toContain('http://vocab.example/name|n');
    expect(rows.map((row) => row.p)).toContain('http://example.org/rel/other');
  });

  it('keeps a vocabulary when a relative alias cannot be resolved without a base', () => {
    const outcome = decode('<div><span vocab="rel/" property="name">n</span></div>', 'not-a-uri');
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals[0]?.reason).toBe('empty');
    const withoutBase = triples(
      '<div xmlns:ex="http://example.org/ns#" vocab="http://vocab.example/" about="http://s/"><span property="name">n</span></div>',
      'not-a-uri',
    );
    expect(withoutBase.map((row) => `${row.s}|${row.p}|${row.o}`)).toEqual([
      'http://s/|http://vocab.example/name|n',
    ]);
  });
});

describe('rdfa language and role', () => {
  it('prefers xml:lang over lang, clears on empty and inherits to descendants', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" xml:lang="fr" lang="de" about="http://s/">' +
        '<span property="ex:a">a</span><span lang="en" property="ex:b">b</span>' +
        '<span xml:lang="" property="ex:c">c</span><span lang="" property="ex:d">d</span></div>',
    );
    expect(rows.find((row) => row.p.endsWith('a'))?.labels['objectLanguage']).toBe('fr');
    expect(rows.find((row) => row.p.endsWith('b'))?.labels['objectLanguage']).toBe('en');
    expect(rows.find((row) => row.p.endsWith('c'))?.labels['objectLanguage']).toBeUndefined();
    expect(rows.find((row) => row.p.endsWith('d'))?.labels['objectLanguage']).toBeUndefined();
  });

  it('drops role triples when an id subject cannot be resolved without a base', () => {
    const outcome = decode('<div><span id="me" role="nav">x</span></div>', 'not-a-uri');
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals[0]?.reason).toBe('empty');
  });

  it('maps @role to xhv:role with an id subject, a fresh blank node, CURIEs, IRIs and terms', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#"><span id="me" role="ex:r http://example.org/r nav">x</span>' +
        '<span role="doc">y</span></div>',
    );
    const withId = rows.filter((row) => row.p === 'http://www.w3.org/1999/xhtml/vocab#role');
    expect(withId.map((row) => row.s)).toContain('http://example.org/doc.html#me');
    expect(withId.map((row) => row.o)).toEqual(
      expect.arrayContaining([
        'http://example.org/ns#r',
        'http://example.org/r',
        'http://www.w3.org/1999/xhtml/vocab#nav',
        'http://www.w3.org/1999/xhtml/vocab#doc',
      ]),
    );
    expect(withId.some((row) => row.s.startsWith('_:'))).toBe(true);
  });
});

describe('rdfa property values and relationships', () => {
  it('filters non-CURIE @rel and @rev tokens when @property is on the same element', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" xmlns:dc="http://purl.org/dc/terms/" about="http://s/">' +
        '<a property="ex:p" rel="alternate dc:title" rev="bookmark ex:r" href="http://o/">v</a></div>',
    );
    expect(rows.map((row) => row.p).sort()).toEqual(
      [
        'http://example.org/ns#p',
        'http://example.org/ns#r',
        'http://purl.org/dc/terms/title',
      ].sort(),
    );
    const onlyTerms = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/"><a property="ex:p" rel="alternate" rev="bookmark" href="http://o/">v</a></div>',
    );
    expect(onlyTerms.map((row) => row.p)).toEqual(['http://example.org/ns#p']);
  });

  it('covers @content, @resource, @href, @src and @typeof value precedence', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/">' +
        '<span property="ex:content" content="C">text</span>' +
        '<span property="ex:resource" resource="http://r/">t</span>' +
        '<a property="ex:href" href="http://h/">t</a>' +
        '<img property="ex:src" src="http://src/i.png"/>' +
        '<span property="ex:resfall" resource="[]" href="http://fallback/">t</span>' +
        '<div property="ex:typed" typeof="ex:T">typed</div>' +
        '</div>',
    );
    const byPredicate = new Map(rows.map((row) => [row.p.split('#').pop(), row]));
    expect(byPredicate.get('content')?.o).toBe('C');
    expect(byPredicate.get('resource')?.o).toBe('http://r/');
    expect(byPredicate.get('href')?.o).toBe('http://h/');
    expect(byPredicate.get('src')?.o).toBe('http://src/i.png');
    expect(byPredicate.get('resfall')?.o).toBe('http://fallback/');
    expect(byPredicate.get('typed')?.o.startsWith('_:')).toBe(true);
    expect(rows.some((row) => row.p === `${RDF}type` && row.o === 'http://example.org/ns#T')).toBe(
      true,
    );
    const rootContent = triples(
      '<div xmlns:ex="http://example.org/ns#" property="ex:root" content="c">t</div>',
    );
    expect(rootContent[0]?.s).toBe(URI);
    expect(rootContent[0]?.o).toBe('c');
    const rootTyped = triples(
      '<div xmlns:ex="http://example.org/ns#" property="ex:pt" typeof="ex:T">x</div>',
    );
    expect(
      rootTyped.some(
        (row) => row.s === URI && row.p === `${RDF}type` && row.o === 'http://example.org/ns#T',
      ),
    ).toBe(true);
    const typedResources = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/">' +
        '<span property="ex:rp" typeof="ex:TR" resource="http://r/">x</span>' +
        '<span property="ex:fp" typeof="ex:TF">y</span>' +
        '</div>',
    );
    expect(
      typedResources.some(
        (row) =>
          row.s === 'http://r/' && row.p === `${RDF}type` && row.o === 'http://example.org/ns#TR',
      ),
    ).toBe(true);
    expect(
      typedResources.some((row) => row.o === 'http://example.org/ns#TF' && row.s.startsWith('_:')),
    ).toBe(true);
    const nestedContent = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/">' +
        '<div rel="ex:o" resource="http://o/"><span property="ex:p" content="c">x</span></div>' +
        '</div>',
    );
    expect(
      nestedContent.some(
        (row) => row.s === 'http://o/' && row.p === 'http://example.org/ns#p' && row.o === 'c',
      ),
    ).toBe(true);
    const inheritedContent = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/"><span property="ex:p2" content="c2">x</span></div>',
    );
    expect(inheritedContent).toEqual([
      expect.objectContaining({ s: 'http://s/', p: 'http://example.org/ns#p2', o: 'c2' }),
    ]);
    const rootRel = triples(
      '<div xmlns:ex="http://example.org/ns#" rel="ex:rootrel" resource="http://o/">x</div>',
    );
    expect(rootRel).toEqual([
      expect.objectContaining({ s: URI, p: 'http://example.org/ns#rootrel', o: 'http://o/' }),
    ]);
    const orphanRel = triples(
      '<div><span xmlns:ex="http://example.org/ns#" rel="ex:orphan" resource="http://o/">x</span></div>',
    );
    expect(orphanRel).toEqual([
      expect.objectContaining({ s: URI, p: 'http://example.org/ns#orphan', o: 'http://o/' }),
    ]);
    const orphanRev = triples(
      '<div><span xmlns:ex="http://example.org/ns#" rev="ex:orphanrev" resource="http://o/">x</span></div>',
    );
    expect(orphanRev).toEqual([
      expect.objectContaining({ s: 'http://o/', p: 'http://example.org/ns#orphanrev', o: URI }),
    ]);
    const noBaseRel = decode(
      '<div xmlns:ex="http://example.org/ns#" rel="ex:r" resource="http://o/">x</div>',
      'not-a-uri',
    );
    expect(noBaseRel.chunks).toEqual([]);
    const noBaseRev = decode(
      '<div xmlns:ex="http://example.org/ns#" rev="ex:r" resource="http://o/">x</div>',
      'not-a-uri',
    );
    expect(noBaseRev.chunks).toEqual([]);
  });

  it('serialises XMLLiteral with namespace declarations and rdf:HTML without them', () => {
    const rows = triples(
      '<div xmlns="http://www.w3.org/1999/xhtml" xmlns:ex="http://example.org/ns#" xmlns:empty="" about="http://s/" prefix="dc: http://purl.org/dc/terms/">' +
        '<span property="ex:xml" datatype="rdf:XMLLiteral"><b z="1" a="2">x &amp; y</b><i>t</i></span>' +
        '<span property="ex:html" datatype="rdf:HTML"><b>a</b> <i>b</i></span>' +
        '</div>',
    );
    const xmlRow = rows.find((row) => row.p.endsWith('#xml'));
    expect(xmlRow?.labels['objectDatatype']).toBe(`${RDF}XMLLiteral`);
    expect(xmlRow?.o).toContain('a="2"');
    expect(xmlRow?.o).toContain('xmlns="http://www.w3.org/1999/xhtml"');
    expect(xmlRow?.o).toContain('xmlns:dc="http://purl.org/dc/terms/"');
    expect(xmlRow?.o).not.toContain('xmlns:empty');
    const htmlRow = rows.find((row) => row.p.endsWith('#html'));
    expect(htmlRow?.labels['objectDatatype']).toBe(`${RDF}HTML`);
    expect(htmlRow?.o).toBe('<b>a</b> <i>b</i>');
  });

  it('treats @datatype empty or unresolvable as a plain literal, and xsd:string as untyped', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" xmlns:xsd="http://www.w3.org/2001/XMLSchema#" about="http://s/">' +
        '<span property="ex:a" datatype="" content="A">ignored</span>' +
        '<span property="ex:b" datatype="nope:missing" content="B">ignored</span>' +
        '<span property="ex:g" datatype="!!" content="G">ignored</span>' +
        '<span property="ex:c" datatype="" datetime="2012">x</span>' +
        '<time property="ex:d" datatype="" datetime="2012">x</time>' +
        '<span property="ex:e" datatype="xsd:string" content="E">ignored</span>' +
        '<span property="ex:f" datatype="xsd:integer" content="7">ignored</span>' +
        '<span property="ex:z" datatype="">plain text</span>' +
        '<time property="ex:ts" datatype="xsd:string" datetime="2012-03-18">t</time>' +
        '</div>',
    );
    const byPredicate = new Map(rows.map((row) => [row.p.split('#').pop(), row.labels]));
    expect(byPredicate.get('a')?.['objectDatatype']).toBeUndefined();
    expect(byPredicate.get('a')?.['object']).toBe('A');
    expect(byPredicate.get('b')?.['objectDatatype']).toBe('nope:missing');
    expect(byPredicate.get('b')?.['object']).toBe('B');
    expect(byPredicate.get('g')?.['objectDatatype']).toBeUndefined();
    expect(byPredicate.get('g')?.['object']).toBe('G');
    expect(byPredicate.get('c')?.['object']).toBe('2012');
    expect(byPredicate.get('d')?.['object']).toBe('2012');
    expect(byPredicate.get('e')?.['objectDatatype']).toBeUndefined();
    expect(byPredicate.get('e')?.['object']).toBe('E');
    expect(byPredicate.get('f')?.['objectDatatype']).toBe(`${XSD}integer`);
    expect(byPredicate.get('z')?.['objectDatatype']).toBeUndefined();
    expect(byPredicate.get('z')?.['object']).toBe('plain text');
    expect(byPredicate.get('ts')?.['object']).toBe('2012-03-18');
    expect(byPredicate.get('ts')?.['objectDatatype']).toBeUndefined();
  });

  it('infers HTML datetime datatypes from time datetime attributes and time text', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/">' +
        '<time property="ex:a" datetime="2012-03-18">date</time>' +
        '<time property="ex:b" datetime="2012-03-18T00:00:00Z">dt</time>' +
        '<time property="ex:c" datetime="P1D">dur</time>' +
        '<time property="ex:d" datetime="D-Day" lang="en">plain</time>' +
        '<time property="ex:e">2012-03</time>' +
        '<data property="ex:f" value="v" content="c">t</data>' +
        '<meter property="ex:g" value="m">t</meter>' +
        '<data property="ex:h" content="c2">t</data>' +
        '</div>',
    );
    const byName = new Map(rows.map((row) => [row.p.split('#').pop(), row.labels]));
    expect(byName.get('a')?.['objectDatatype']).toBe(`${XSD}date`);
    expect(byName.get('b')?.['objectDatatype']).toBe(`${XSD}dateTime`);
    expect(byName.get('c')?.['objectDatatype']).toBe(`${XSD}duration`);
    expect(byName.get('d')?.['objectDatatype']).toBeUndefined();
    expect(byName.get('d')?.['objectLanguage']).toBe('en');
    expect(byName.get('e')?.['object']).toBe('2012-03');
    expect(byName.get('f')?.['object']).toBe('v');
    expect(byName.get('g')?.['object']).toBe('m');
    expect(byName.get('h')?.['object']).toBe('c2');
    const xhtml5 = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/"><data property="ex:v" value="x" content="y">t</data></div>',
      'http://example.org/doc.xhtml',
    );
    expect(xhtml5[0]?.o).toBe('x');
    const html4 = triples(
      '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN"><div xmlns:ex="http://example.org/ns#" about="http://s/">' +
        '<data property="ex:v" value="x" content="y">t</data></div>',
      'http://example.org/doc.html',
    );
    expect(html4[0]?.o).toBe('y');
  });

  it('emits types, forward, reverse and delayed incomplete triples', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/">' +
        '<a rel="ex:knows" href="http://o1/">o</a>' +
        '<a rel="ex:reverse" rev="ex:rev" href="http://o2/">o</a>' +
        '<span rel="ex:delayed"><b typeof="ex:Person"><i property="ex:name">n</i></b></span>' +
        '<span rev="ex:revdelayed"><i about="http://child/">c</i></span>' +
        '<span rel="ex:nochild"></span>' +
        '<span rel="ex:chain"><span rel="ex:chain2"><em about="http://deep/">d</em></span></span>' +
        '<span rel="ex:reltyped" typeof="ex:T4">w</span>' +
        '</div>',
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          s: 'http://s/',
          p: 'http://example.org/ns#knows',
          o: 'http://o1/',
        }),
        expect.objectContaining({
          s: 'http://s/',
          p: 'http://example.org/ns#reverse',
          o: 'http://o2/',
        }),
        expect.objectContaining({
          s: 'http://o2/',
          p: 'http://example.org/ns#rev',
          o: 'http://s/',
        }),
        expect.objectContaining({ p: `${RDF}type`, o: 'http://example.org/ns#Person' }),
        expect.objectContaining({ p: 'http://example.org/ns#revdelayed', o: 'http://s/' }),
        expect.objectContaining({ p: 'http://example.org/ns#name', o: 'n' }),
        expect.objectContaining({ p: `${RDF}type`, o: 'http://example.org/ns#T4' }),
      ]),
    );
    const relTyped = rows.find((row) => row.p === 'http://example.org/ns#reltyped');
    expect(relTyped?.labels['objectKind']).toBe('blank');
    expect(rows.some((row) => row.s === relTyped?.o && row.p === `${RDF}type`)).toBe(true);
  });

  it('handles typeof with about in rel/rev and no-rel branches, plus typeof-only nodes', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#">' +
        '<div about="http://s1/" rel="ex:p" typeof="ex:T1"><span property="ex:name">a</span></div>' +
        '<div about="http://s2/" property="ex:p"><span property="ex:name">b</span></div>' +
        '<div typeof="ex:T2"><span property="ex:name">c</span></div>' +
        '<div property="ex:q">q</div>' +
        '<div property="ex:t" typeof="ex:T3">w</div>' +
        '</div>',
    );
    expect(
      rows.some(
        (row) =>
          row.s === 'http://s1/' && row.p === `${RDF}type` && row.o === 'http://example.org/ns#T1',
      ),
    ).toBe(true);
    expect(
      rows.some(
        (row) => row.s === 'http://s2/' && row.p === 'http://example.org/ns#p' && row.o === 'b',
      ),
    ).toBe(true);
    expect(rows.some((row) => row.p === 'http://example.org/ns#name' && row.o === 'c')).toBe(true);
    const q = rows.find((row) => row.o === 'q');
    expect(q?.labels['objectKind']).toBe('literal');
    expect(q?.s).toBe(URI);
    const typedProperty = rows.find((row) => row.p === 'http://example.org/ns#t');
    expect(typedProperty?.labels['objectKind']).toBe('blank');
    expect(typedProperty?.o.startsWith('_:')).toBe(true);
    expect(
      rows.some(
        (row) =>
          row.s === typedProperty?.o &&
          row.p === `${RDF}type` &&
          row.o === 'http://example.org/ns#T3',
      ),
    ).toBe(true);
  });

  it('generates empty, merged and nested lists with the right subjects', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
        '<div about="http://a/"><p rel="rdf:value" inlist=""/></div>' +
        '<div about="http://b/"><p property="rdf:value" inlist="">Foo</p>' +
        '<strong><p property="rdf:value" inlist="">Bar</p></strong></div>' +
        '<div about="http://c/"><p property="rdf:value" inlist="">Foo</p>' +
        '<span rel="ex:inlist" resource="res"><p property="rdf:value" inlist="">Bar</p></span></div>' +
        '<div about="http://d/"><a rel="rdf:value" inlist="" href="foo">f</a><a rel="rdf:value" inlist="" href="bar">b</a></div>' +
        '</div>',
    );
    expect(
      rows.some((row) => row.s === 'http://a/' && row.p === `${RDF}value` && row.o === `${RDF}nil`),
    ).toBe(true);
    const valueOf = (subject: string): string | undefined =>
      rows.find((row) => row.s === subject && row.p === `${RDF}value`)?.o;
    const chain = (head: string | undefined): string[] => {
      const items: string[] = [];
      let node = head;
      while (node !== undefined && node !== `${RDF}nil`) {
        const first = rows.find((row) => row.s === node && row.p === `${RDF}first`);
        const rest = rows.find((row) => row.s === node && row.p === `${RDF}rest`);
        if (first === undefined) break;
        items.push(first.o);
        node = rest?.o;
      }
      return items;
    };
    expect(chain(valueOf('http://b/'))).toEqual(['Foo', 'Bar']);
    expect(chain(valueOf('http://c/'))).toEqual(['Foo']);
    expect(chain(valueOf('http://example.org/res'))).toEqual(['Bar']);
    expect(chain(valueOf('http://d/'))).toEqual([
      'http://example.org/foo',
      'http://example.org/bar',
    ]);
  });

  it('starts a fresh list when the element declares @about and emits empty lists on root changes', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
        '<p about="http://one/" property="rdf:value" inlist="">One</p>' +
        '<p about="http://two/" property="rdf:value" inlist="">Two</p>' +
        '</div>',
    );
    expect(rows.filter((row) => row.p === `${RDF}value`).map((row) => row.s)).toEqual([
      'http://one/',
      'http://two/',
    ]);
    expect(rows.filter((row) => row.p === `${RDF}value`).map((row) => row.o)).not.toEqual([
      rows.find((row) => row.s === 'http://one/' && row.p === `${RDF}value`)?.o,
      rows.find((row) => row.s === 'http://one/' && row.p === `${RDF}value`)?.o,
    ]);
  });

  it('propagates the skip flag and completes incomplete lists and chains', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" about="http://s/" rel="ex:list ex:list" inlist="">' +
        '<b about="http://child1/">c1</b>' +
        '<i><u><em about="http://child2/">c2</em></u></i>' +
        '</div>',
    );
    const listHead = rows.find((row) => row.p === 'http://example.org/ns#list');
    expect(listHead?.s).toBe('http://s/');
    const firstItems = rows.filter((row) => row.p === `${RDF}first`).map((row) => row.o);
    expect(firstItems).toContain('http://child1/');
    expect(firstItems).toContain('http://child2/');
  });

  it('copies rdfa:Pattern properties to the copy subject, preserves chains and removes patterns', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#" xmlns:rdfa="http://www.w3.org/ns/rdfa#" vocab="http://example.org/ns#" about="http://s/">' +
        '<span property="rdfa:copy" resource="[_:a]"/>' +
        '<span resource="[_:a]" typeof="rdfa:Pattern">' +
        '<span property="name">Amanda</span>' +
        '<span property="rdfa:copy" resource="[_:b]"/>' +
        '</span>' +
        '<span resource="[_:b]" typeof="rdfa:Pattern"><span property="nick">A</span></span>' +
        '<span property="rdfa:copy" resource="[_:untyped]"/>' +
        '</div>',
    );
    expect(
      rows.some(
        (row) =>
          row.s === 'http://s/' && row.p === 'http://example.org/ns#name' && row.o === 'Amanda',
      ),
    ).toBe(true);
    expect(
      rows.some(
        (row) => row.s === 'http://s/' && row.p === 'http://example.org/ns#nick' && row.o === 'A',
      ),
    ).toBe(true);
    expect(
      rows.some((row) => row.p === `${RDF}type` && row.o === 'http://www.w3.org/ns/rdfa#Pattern'),
    ).toBe(false);
    const copies = rows.filter((row) => row.p === 'http://www.w3.org/ns/rdfa#copy');
    expect(copies.map((row) => row.o)).toEqual(['_:untyped']);
    expect(rows.some((row) => row.s.includes('_:'))).toBe(false);
  });

  it('repairs HTML5 self-closing non-void tags but keeps html4 XML semantics', () => {
    const shared =
      '<html xmlns:ex="http://example.org/ns#"><head><title>t</title></head><body>' +
      '<span about="#b" property="ex:name" />' +
      '<div about="http://x/"><span property="ex:p">v</span></div>' +
      '</body></html>';
    const html5 = triples(`<!DOCTYPE html>${shared}`, 'http://example.org/doc.html');
    expect(html5).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          s: 'http://example.org/doc.html#b',
          p: 'http://example.org/ns#name',
        }),
      ]),
    );
    const html4 = triples(
      `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN">${shared}`,
      'http://example.org/doc.html',
    );
    expect(html4).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ s: 'http://x/', p: 'http://example.org/ns#p', o: 'v' }),
      ]),
    );
    const voidHtml5 = triples(
      '<!DOCTYPE html><html xmlns:ex="http://example.org/ns#"><body><img property="ex:p" src="i.png"/><span property="ex:q">v</span></body></html>',
    );
    expect(voidHtml5.map((row) => row.p)).toContain('http://example.org/ns#q');
  });

  it('uses the head/body parent-object rule and supports xml hosts without it', () => {
    const headRows = triples(
      '<html xmlns:ex="http://example.org/ns#" version="XHTML+RDFa 1.1"><head typeof="ex:T"><title property="ex:name">t</title></head><body property="ex:body">b</body></html>',
      'http://example.org/doc.xhtml',
    );
    expect(headRows.some((row) => row.p === `${RDF}type`)).toBe(true);
    expect(headRows.some((row) => row.p === 'http://example.org/ns#name')).toBe(true);
    const bodyRows = triples(
      '<html><body><span property="dc:title">b</span></body></html>',
      'http://example.org/doc.xml',
    );
    expect(bodyRows[0]?.s).toBe('http://example.org/doc.xml');
    const relBody = triples(
      '<html xmlns:ex="http://example.org/ns#" rel="ex:has" resource="http://doc/"><head><title>t</title></head>' +
        '<body rel="ex:body" resource="http://o/">x</body></html>',
    );
    expect(
      relBody.some(
        (row) =>
          row.s === 'http://doc/' &&
          row.p === 'http://example.org/ns#body' &&
          row.o === 'http://o/',
      ),
    ).toBe(true);
  });

  it('avoids blank-node label collisions with explicit blank nodes', () => {
    const rows = triples(
      '<div xmlns:ex="http://example.org/ns#"><div about="[_:rdfa1]"><span property="ex:p">a</span></div>' +
        '<div typeof="ex:T"><span property="ex:q">b</span></div></div>',
    );
    const blankSubjects = new Set(
      rows.map((row) => row.s).filter((value) => value.startsWith('_:')),
    );
    expect(blankSubjects.has('_:rdfa1')).toBe(true);
    expect(blankSubjects.size).toBeGreaterThan(1);
  });
});

describe('rdfa evaluation helpers', () => {
  it('evaluates a parsed tree directly with or without a document IRI', () => {
    const root = parseXml('<div xmlns:ex="http://example.org/ns#" property="ex:p">v</div>');
    const noUri = evaluateRdfa(root, 'html5', undefined);
    expect(noUri).toEqual([]);
    const withUri = evaluateRdfa(root, 'html5', 'http://example.org/direct');
    expect(withUri).toHaveLength(1);
    expect(withUri[0]?.subject.value).toBe('http://example.org/direct');
  });

  it('compares terms by kind and value and constructs typed or language literals', () => {
    expect(sameTerm(iriTerm('http://a/'), iriTerm('http://a/'))).toBe(true);
    expect(sameTerm(iriTerm('http://a/'), blankTerm('http://a/'))).toBe(false);
    expect(sameTerm(undefined, iriTerm('http://a/'))).toBe(false);
    expect(sameTerm(iriTerm('http://a/'), undefined)).toBe(false);
    expect(literalTerm('x')).toEqual({ kind: 'literal', value: 'x' });
    expect(literalTerm('x', `${XSD}string`)).toEqual({
      kind: 'literal',
      value: 'x',
      datatype: `${XSD}string`,
    });
    expect(literalTerm('x', undefined, 'en')).toEqual({
      kind: 'literal',
      value: 'x',
      language: 'en',
    });
  });
});
