/**
 * The RDF/XML adapter: probing, the XML tree reader, namespace and xml:base/xml:lang scoping,
 * node elements, every property element form, reification, rdf:li numbering, and every named
 * refusal.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { rdfxmlAdapter } from '../adapters/structured/rdfxml.js';

function entry() {
  if (rdfxmlAdapter.detector === undefined || rdfxmlAdapter.decoder === undefined) {
    throw new Error('rdfxml adapter fixture is incomplete');
  }
  return { detector: rdfxmlAdapter.detector, decoder: rdfxmlAdapter.decoder };
}

const { detector, decoder } = entry();
const utf8 = new TextEncoder();
const URI = 'http://example.org/base/doc.rdf';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const EX = 'http://example.org/ns#';

function blobOf(text: string, uri = URI): SourceBlob {
  return {
    ref: { uri, tenant: 'T', workspace: 'W' },
    bytes: utf8.encode(text),
  };
}

function decode(text: string, uri = URI): DecodeOutcome {
  return decoder.decode(blobOf(text, uri), { sourceHash: 'h', graph: 'g' });
}

function failureOf(text: string, uri = URI): string {
  const outcome = decode(text, uri);
  expect(outcome.chunks).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  return outcome.refusals[0]?.detail as string;
}

function sliceCp(text: string, start: number, end: number): string {
  return [...text].slice(start, end).join('');
}

function head(body: string): string {
  return `<?xml version="1.0"?>\n<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}">\n${body}\n</rdf:RDF>\n`;
}

describe('rdfxml probe', () => {
  it('accepts hints, extensions and RDF-looking XML, and refuses the rest', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(utf8.encode('x'), { formatHint: 'RDFXML' })).toMatchObject({
      ok: true,
      formatId: 'rdfxml',
      confidence: 0.95,
    });
    expect(detector.probe(utf8.encode('x'), { fileName: 'a.RDF' })).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode('x'), { uri: 'a.owl' })).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode('x'), { uri: 'a.rdfxml' })).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode(`<rdf:RDF xmlns:rdf="${RDF}"/>`), {})).toMatchObject({
      ok: true,
      formatId: 'rdfxml',
      confidence: 0.9,
    });
    expect(detector.probe(utf8.encode('<rdf:RDF>'), {})).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode('plain words'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(utf8.encode('<a/>'), {})).toMatchObject({ ok: false });
  });
});

describe('rdfxml decode', () => {
  it('decodes a node element with properties, xml:lang inheritance and relative references', () => {
    const doc = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}" xml:lang="en" xml:base="http://example.org/dir/">
  <rdf:Description rdf:about="thing">
    <ex:name>Alice &amp; Bob</ex:name>
    <ex:tag xml:lang="">no lang</ex:tag>
    <ex:knows rdf:resource="other"/>
    <ex:age rdf:datatype="http://www.w3.org/2001/XMLSchema#integer">30</ex:age>
    <ex:empty/>
  </rdf:Description>
</rdf:RDF>`;
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://example.org/dir/thing',
        predicate: `${EX}name`,
        object: 'Alice & Bob',
        objectKind: 'literal',
        objectLanguage: 'en',
      },
      {
        subject: 'http://example.org/dir/thing',
        predicate: `${EX}tag`,
        object: 'no lang',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/dir/thing',
        predicate: `${EX}knows`,
        object: 'http://example.org/dir/other',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/dir/thing',
        predicate: `${EX}age`,
        object: '30',
        objectKind: 'literal',
        objectDatatype: 'http://www.w3.org/2001/XMLSchema#integer',
      },
      {
        subject: 'http://example.org/dir/thing',
        predicate: `${EX}empty`,
        object: '',
        objectKind: 'literal',
        objectLanguage: 'en',
      },
    ]);
    expect(outcome.chunks[0]?.text).toBe('<ex:name>Alice &amp; Bob</ex:name>');
    for (const chunk of outcome.chunks) {
      expect(sliceCp(doc, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
  });

  it('emits rdf:type for typed nodes and triples for property attributes and rdf:li', () => {
    const doc = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}">
  <ex:Person rdf:about = "http://example.org/alice" ex:name="Alice" rdf:type="http://example.org/T" rdf:Bag="b" xml:space="preserve" xmlnewthing="ignored" >
    <ex:knows rdf:nodeID="bob"/>
  </ex:Person>
  <rdf:Bag rdf:nodeID="bob">
    <rdf:li>one</rdf:li>
    <rdf:li>two</rdf:li>
    <rdf:_3>three</rdf:_3>
  </rdf:Bag>
</rdf:RDF>`;
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://example.org/alice',
        predicate: `${RDF}type`,
        object: `${EX}Person`,
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/alice',
        predicate: `${RDF}type`,
        object: 'http://example.org/T',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/alice',
        predicate: `${RDF}Bag`,
        object: 'b',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/alice',
        predicate: `${EX}name`,
        object: 'Alice',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/alice',
        predicate: `${EX}knows`,
        object: '_:bob',
        objectKind: 'blank',
      },
      {
        subject: '_:bob',
        predicate: `${RDF}type`,
        object: `${RDF}Bag`,
        objectKind: 'iri',
      },
      {
        subject: '_:bob',
        predicate: `${RDF}_1`,
        object: 'one',
        objectKind: 'literal',
      },
      {
        subject: '_:bob',
        predicate: `${RDF}_2`,
        object: 'two',
        objectKind: 'literal',
      },
      {
        subject: '_:bob',
        predicate: `${RDF}_3`,
        object: 'three',
        objectKind: 'literal',
      },
    ]);
    expect(outcome.chunks[0]?.text).toBe(
      '<ex:Person rdf:about = "http://example.org/alice" ex:name="Alice" rdf:type="http://example.org/T" rdf:Bag="b" xml:space="preserve" xmlnewthing="ignored" >',
    );
    expect(outcome.chunks[3]?.text).toBe('ex:name="Alice"');
    for (const chunk of outcome.chunks) {
      expect(sliceCp(doc, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
  });

  it('accepts a bare node element root with a default namespace and prose around markup', () => {
    const doc = `
<!-- leading comment -->
<?pi data?>
<Thing xmlns="${EX}" xmlns:ex="${EX}" xmlns:rdf="${RDF}" rdf:about="#x"><ex:p>v</ex:p></Thing>
<!-- trailing comment -->
`;
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: `${URI}#x`,
        predicate: `${RDF}type`,
        object: `${EX}Thing`,
        objectKind: 'iri',
      },
      {
        subject: `${URI}#x`,
        predicate: `${EX}p`,
        object: 'v',
        objectKind: 'literal',
      },
    ]);
  });

  it('reads comments, declarations, CDATA, processing instructions and entity references', () => {
    const doc = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE rdf:RDF [ <!ENTITY x "y"> ]>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}">
  <!-- comment -->
  <rdf:Description rdf:about="http://example.org/s">
    <ex:p><![CDATA[a < b & c]]></ex:p>
    <ex:q>&#65;&#x42;&apos;&quot;&lt;&gt;&amp;</ex:q>
    <ex:r><?pi data?><rdf:Description rdf:about="http://example.org/z"><ex:s>after</ex:s></rdf:Description></ex:r>
  </rdf:Description>
</rdf:RDF>`;
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: `${EX}p`,
        object: 'a < b & c',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}q`,
        object: `AB'"<>&`,
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/z',
        predicate: `${EX}s`,
        object: 'after',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}r`,
        object: 'http://example.org/z',
        objectKind: 'iri',
      },
    ]);
  });

  it('reads nested node elements, relative xml:base scoping and rdf:ID reification', () => {
    const doc = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}" xml:base="http://example.org/root/" xml:lang="EN">
  <rdf:Description rdf:about="doc">
    <ex:p xml:base="sub/"><rdf:Description rdf:about="x"><ex:q>v</ex:q></rdf:Description></ex:p>
    <ex:tag rdf:ID="st1">w</ex:tag>
  </rdf:Description>
</rdf:RDF>`;
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://example.org/root/sub/x',
        predicate: `${EX}q`,
        object: 'v',
        objectKind: 'literal',
        objectLanguage: 'EN',
      },
      {
        subject: 'http://example.org/root/doc',
        predicate: `${EX}p`,
        object: 'http://example.org/root/sub/x',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/root/doc',
        predicate: `${EX}tag`,
        object: 'w',
        objectKind: 'literal',
        objectLanguage: 'EN',
      },
      {
        subject: 'http://example.org/root/#st1',
        predicate: `${RDF}type`,
        object: `${RDF}Statement`,
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/root/#st1',
        predicate: `${RDF}subject`,
        object: 'http://example.org/root/doc',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/root/#st1',
        predicate: `${RDF}predicate`,
        object: `${EX}tag`,
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/root/#st1',
        predicate: `${RDF}object`,
        object: 'w',
        objectKind: 'literal',
        objectLanguage: 'EN',
      },
    ]);
  });

  it('scopes rdf:ID uniqueness by resolved IRI so different bases may reuse an id', () => {
    const doc = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}">
  <rdf:Description rdf:ID="dup" xml:base="http://a.example/"><ex:p>1</ex:p></rdf:Description>
  <rdf:Description rdf:ID="dup" xml:base="http://b.example/"><ex:p>2</ex:p></rdf:Description>
</rdf:RDF>`;
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels?.subject)).toEqual([
      'http://a.example/#dup',
      'http://b.example/#dup',
    ]);
  });

  it('handles empty property elements with and without attributes', () => {
    const doc = head(`
  <rdf:Description rdf:about="http://example.org/s">
    <ex:a/>
    <ex:b></ex:b>
    <ex:c rdf:resource="http://example.org/o"/>
    <ex:d rdf:nodeID="n1"/>
    <ex:e ex:label="L" xml:lang="fr"/>
    <ex:f rdf:resource="http://example.org/o2" ex:weight="2"/>
  </rdf:Description>`);
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: `${EX}a`,
        object: '',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}b`,
        object: '',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}c`,
        object: 'http://example.org/o',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}d`,
        object: '_:n1',
        objectKind: 'blank',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}e`,
        object: '_:genid1',
        objectKind: 'blank',
      },
      {
        subject: '_:genid1',
        predicate: `${EX}label`,
        object: 'L',
        objectKind: 'literal',
        objectLanguage: 'fr',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}f`,
        object: 'http://example.org/o2',
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/o2',
        predicate: `${EX}weight`,
        object: '2',
        objectKind: 'literal',
      },
    ]);
  });

  it('expands parseType Resource, Collection and Literal', () => {
    const doc = head(`
  <rdf:Description rdf:about="http://example.org/s">
    <ex:res rdf:parseType="Resource">
      <ex:label>r</ex:label>
      <ex:child rdf:parseType="Resource"/>
    </ex:res>
    <ex:list rdf:parseType="Collection">
      <rdf:Description rdf:about="http://example.org/a"/>
      <rdf:Description rdf:about="http://example.org/b"/>
    </ex:list>
    <ex:emptyList rdf:parseType="Collection"/>
    <ex:xml rdf:parseType="Literal"><b xmlns="http://x/">&amp;</b></ex:xml>
  </rdf:Description>`);
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: `${EX}res`,
        object: '_:genid1',
        objectKind: 'blank',
      },
      {
        subject: '_:genid1',
        predicate: `${EX}label`,
        object: 'r',
        objectKind: 'literal',
      },
      {
        subject: '_:genid1',
        predicate: `${EX}child`,
        object: '_:genid2',
        objectKind: 'blank',
      },
      {
        subject: '_:genid3',
        predicate: `${RDF}first`,
        object: 'http://example.org/a',
        objectKind: 'iri',
      },
      {
        subject: '_:genid3',
        predicate: `${RDF}rest`,
        object: '_:genid4',
        objectKind: 'blank',
      },
      {
        subject: '_:genid4',
        predicate: `${RDF}first`,
        object: 'http://example.org/b',
        objectKind: 'iri',
      },
      {
        subject: '_:genid4',
        predicate: `${RDF}rest`,
        object: `${RDF}nil`,
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}list`,
        object: '_:genid3',
        objectKind: 'blank',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}emptyList`,
        object: `${RDF}nil`,
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}xml`,
        object: '<b xmlns="http://x/">&amp;</b>',
        objectKind: 'literal',
        objectDatatype: `${RDF}XMLLiteral`,
      },
    ]);
  });

  it('reads a nested node element as the object of a property element', () => {
    const doc = head(`
  <rdf:Description rdf:about="http://example.org/s">
    <ex:friend>
      <ex:Person rdf:about="http://example.org/f" ex:name="F"/>
    </ex:friend>
  </rdf:Description>`);
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        subject: 'http://example.org/f',
        predicate: `${RDF}type`,
        object: `${EX}Person`,
        objectKind: 'iri',
      },
      {
        subject: 'http://example.org/f',
        predicate: `${EX}name`,
        object: 'F',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}friend`,
        object: 'http://example.org/f',
        objectKind: 'iri',
      },
    ]);
    expect(outcome.chunks[2]?.text).toBe(
      '<ex:friend>\n      <ex:Person rdf:about="http://example.org/f" ex:name="F"/>\n    </ex:friend>',
    );
  });

  it('skips generated blank labels that an rdf:nodeID already took', () => {
    const doc = head(`
  <rdf:Description rdf:nodeID="genid1"><ex:p>1</ex:p></rdf:Description>
  <rdf:Description><ex:q>2</ex:q></rdf:Description>`);
    const outcome = decode(doc);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels?.subject)).toEqual(['_:genid1', '_:genid2']);
  });

  it('reports empty sources and empty graphs', () => {
    expect(decode('   \n ').refusals).toEqual([
      { reason: 'empty', detail: 'rdfxml source has no content' },
    ]);
    expect(decode(`<rdf:RDF xmlns:rdf="${RDF}"/>`).refusals).toEqual([
      { reason: 'empty', detail: 'rdfxml source has no triples' },
    ]);
  });

  it('refuses malformed XML with named details', () => {
    const cases: [string, string][] = [
      ['<!-- no root -->', 'no root element'],
      ['<!-- x --><a xmlns="x"/><b xmlns="x"/>', 'more than one root element'],
      ['text<a xmlns="x"/>', 'text outside the root element'],
      ['<a xmlns="x"/>tail', 'text outside the root element'],
      ['<a xmlns="x">', 'unclosed <a>'],
      ['<a xmlns="x"></b>', 'closing </b> does not match'],
      ['<!-- unterminated', 'unterminated comment'],
      ['<![CDATA[x]]>', 'CDATA section outside the root element'],
      ['<a xmlns="x"><![CDATA[x', 'unterminated CDATA section'],
      ['<?pi', 'unterminated processing instruction'],
      ['<!DOCTYPE x', 'unterminated declaration'],
      ['<a xmlns="x"', 'unterminated tag'],
      ['<1 xmlns="x"/>', 'expected an element name'],
      ['<a xmlns="x" 1="v"/>', 'expected an attribute name'],
      ['<a xmlns="x" foo/>', 'expected "=" after attribute foo'],
      ['<a xmlns="x" foo=bar/>', 'expected a quoted value for attribute foo'],
      ['<a xmlns="x" foo="<"/>', '"<" is not allowed in attribute foo'],
      ['<a xmlns="x">&bogus;</a>', 'unknown entity "&bogus;"'],
      ['<a xmlns="x">&amp</a>', 'unterminated entity reference'],
      ['<a xmlns="x">&#12z;</a>', 'invalid character reference "&#12z;"'],
      ['<a xmlns="x">&#xD800;</a>', 'invalid character reference "&#xD800;"'],
    ];
    for (const [source, message] of cases) {
      expect(failureOf(source)).toContain(message);
    }
  });

  it('refuses RDF/XML grammar faults with named details', () => {
    const cases: [string, string][] = [
      ['<ex:s/>', 'unbound prefix "ex" on element'],
      ['<Thing/>', 'has no default namespace'],
      [head('<rdf:RDF/>'), 'rdf:RDF is not allowed as a node element'],
      [
        head('<rdf:Description rdf:about="http://a" rdf:ID="b"/>'),
        'carries more than one of rdf:about, rdf:ID and rdf:nodeID',
      ],
      [head('<rdf:Description rdf:ID="1bad"/>'), 'is not an NCName'],
      [head('<rdf:Description rdf:ID=""/>'), 'is not an NCName'],
      [
        head(
          '<rdf:Description rdf:ID="same"><ex:p>1</ex:p></rdf:Description>\n<rdf:Description rdf:ID="same"><ex:p>2</ex:p></rdf:Description>',
        ),
        'duplicate rdf:ID "same"',
      ],
      [
        head('<ex:Thing rdf:parseType="Resource"/>'),
        'rdf:parseType is not allowed as an attribute on a node element',
      ],
      [head('<rdf:Description foo="1"/>'), 'unqualified attribute "foo"'],
      [head('<rdf:Description xx:foo="1"/>'), 'unbound prefix "xx" on attribute'],
      [
        head('<rdf:Description rdf:about="http://a">text</rdf:Description>'),
        'unexpected text inside <rdf:Description>',
      ],
      [
        head('<rdf:Description rdf:about="http://a"><rdf:Description/></rdf:Description>'),
        'rdf:Description is not allowed as a property element',
      ],
      [
        head('<rdf:Description rdf:about="http://a"><ex:p rdf:about="b"/></rdf:Description>'),
        'rdf:about is not allowed on a property element',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:resource="b" rdf:nodeID="c"/></rdf:Description>',
        ),
        'carries both rdf:resource and rdf:nodeID',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:parseType="Resource" rdf:resource="b"/></rdf:Description>',
        ),
        'rdf:parseType cannot be combined',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:parseType="Resource" ex:x="1"/></rdf:Description>',
        ),
        'property attributes are not allowed on a parseType property element',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:parseType="Resource">text</ex:p></rdf:Description>',
        ),
        'a parseType="Resource" property element cannot hold text',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:parseType="Collection">text</ex:p></rdf:Description>',
        ),
        'a parseType="Collection" property element cannot hold text',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:parseType="Bogus"/></rdf:Description>',
        ),
        'unsupported rdf:parseType "Bogus"',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p><rdf:Description/><rdf:Description/></ex:p></rdf:Description>',
        ),
        'a property element with nested node elements cannot carry other content',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p ex:x="1"><rdf:Description/></ex:p></rdf:Description>',
        ),
        'a property element with nested node elements cannot carry other content',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p>text<rdf:Description/></ex:p></rdf:Description>',
        ),
        'a property element with nested node elements cannot carry other content',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:datatype="http://d/" rdf:resource="http://r"/></rdf:Description>',
        ),
        'rdf:datatype cannot be combined',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:datatype="http://d/" ex:x="1"/></rdf:Description>',
        ),
        'rdf:datatype cannot be combined',
      ],
      [
        head(
          '<rdf:Description rdf:about="http://a"><ex:p rdf:resource="http://r">text</ex:p></rdf:Description>',
        ),
        'a property element with attributes cannot carry text',
      ],
      [
        head('<rdf:Description rdf:about="http://a"><ex:p ex:x="1">text</ex:p></rdf:Description>'),
        'a property element with attributes cannot carry text',
      ],
      [head('stray text'), 'unexpected text inside <rdf:RDF>'],
    ];
    for (const [source, message] of cases) {
      expect(failureOf(source)).toContain(message);
    }
  });

  it('refuses relative references when the source uri and xml:base give no absolute base', () => {
    expect(
      failureOf(
        `<?xml version="1.0"?><rdf:RDF xmlns:rdf="${RDF}" xml:base="sub/"><rdf:Description rdf:about="a"/></rdf:RDF>`,
        'relative/doc.rdf',
      ),
    ).toContain('xml:base "sub/" has no base IRI');
    expect(
      failureOf(
        `<?xml version="1.0"?><rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}"><rdf:Description rdf:about="rel"><ex:p>v</ex:p></rdf:Description></rdf:RDF>`,
        'relative/doc.rdf',
      ),
    ).toContain('rdf:about "rel" has no base IRI');
    const absolute = decode(
      `<?xml version="1.0"?><rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}"><rdf:Description rdf:about="http://absolute.example/s"><ex:p>v</ex:p></rdf:Description></rdf:RDF>`,
      'relative/doc.rdf',
    );
    expect(absolute.refusals).toEqual([]);
    expect(absolute.chunks[0]?.labels?.subject).toBe('http://absolute.example/s');
  });
});

describe('rdfxml RDF 1.2 surface', () => {
  const ITS = 'http://www.w3.org/2005/11/its';
  const RDF_REIFIES = `${RDF}reifies`;
  const XMLLiteral = `${RDF}XMLLiteral`;

  function labelsOfDoc(text: string): Record<string, string>[] {
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    return outcome.chunks.map((chunk) => chunk.labels as Record<string, string>);
  }

  function doc(body: string, rootAttrs = ''): string {
    return `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}" xmlns:its="${ITS}"${rootAttrs}>
${body}
</rdf:RDF>`;
  }

  it('inherits versions, ITS direction and language, and consumes ITS attributes', () => {
    const labels = labelsOfDoc(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s">
    <ex:name>bar</ex:name>
    <ex:rtl its:dir="rtl">مرحبا</ex:rtl>
    <ex:reset its:dir="">z</ex:reset>
    <ex:untagged xml:lang="">x</ex:untagged>
  </rdf:Description>`,
        ' rdf:version="1.2" its:version="2.0" xml:lang="en" its:dir="ltr"',
      ),
    );
    expect(labels).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: `${EX}name`,
        object: 'bar',
        objectKind: 'literal',
        objectLanguage: 'en',
        objectDirection: 'ltr',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}rtl`,
        object: 'مرحبا',
        objectKind: 'literal',
        objectLanguage: 'en',
        objectDirection: 'rtl',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}reset`,
        object: 'z',
        objectKind: 'literal',
        objectLanguage: 'en',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}untagged`,
        object: 'x',
        objectKind: 'literal',
      },
    ]);
  });

  it('accepts 1.2-basic and 1.1, and reads other ITS attributes as properties', () => {
    const basic = labelsOfDoc(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s">
    <ex:p xml:lang="ar">مرحبا</ex:p>
  </rdf:Description>`,
        ' rdf:version="1.2-basic" its:dir="rtl"',
      ),
    );
    expect(basic[0]).toMatchObject({ objectDirection: 'rtl', objectLanguage: 'ar' });

    const v11 = labelsOfDoc(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s" its:dir="rtl">
    <ex:p xml:lang="en">v</ex:p>
  </rdf:Description>`,
        ' rdf:version="1.1"',
      ),
    );
    expect(v11).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: `${ITS}dir`,
        object: 'rtl',
        objectKind: 'literal',
      },
      {
        subject: 'http://example.org/s',
        predicate: `${EX}p`,
        object: 'v',
        objectKind: 'literal',
        objectLanguage: 'en',
      },
    ]);

    const otherIts = labelsOfDoc(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s" its:note="n">
    <ex:p>v</ex:p>
  </rdf:Description>`,
        ' rdf:version="1.2"',
      ),
    );
    expect(otherIts[0]?.predicate).toBe(`${ITS}note`);
    expect(otherIts[1]?.predicate).toBe(`${EX}p`);
  });

  it('reads a version announced on a property element and skips the version attribute', () => {
    const labels = labelsOfDoc(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s">
    <ex:p rdf:version="1.2" xml:lang="en" its:dir="ltr">v</ex:p>
  </rdf:Description>`,
      ),
    );
    expect(labels).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: `${EX}p`,
        object: 'v',
        objectKind: 'literal',
        objectLanguage: 'en',
        objectDirection: 'ltr',
      },
    ]);
  });

  it('refuses an unknown version or an invalid ITS direction', () => {
    expect(
      failureOf(`<?xml version="1.0"?><rdf:RDF xmlns:rdf="${RDF}" rdf:version="2.0"/>`),
    ).toContain('unknown rdf:version "2.0"');
    expect(
      failureOf(
        doc(
          '<rdf:Description rdf:about="http://example.org/s"/>',
          ' rdf:version="1.2" its:dir="auto"',
        ),
      ),
    ).toContain('its:dir "auto" must be "ltr", "rtl" or empty');
  });

  it('attaches rdf:annotation and rdf:annotationNodeID reifiers', () => {
    const labels = labelsOfDoc(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s">
    <ex:p rdf:annotation="http://example.org/r">v</ex:p>
    <ex:q rdf:annotationNodeID="node1" rdf:resource="http://example.org/o"/>
  </rdf:Description>`,
        ' rdf:version="1.2"',
      ),
    );
    expect(labels.map((entry) => entry.predicate)).toEqual([
      `${EX}p`,
      RDF_REIFIES,
      `${EX}q`,
      RDF_REIFIES,
    ]);
    expect(labels[1]).toMatchObject({
      subject: 'http://example.org/r',
      objectKind: 'triple',
      object: `<<( <http://example.org/s> <${EX}p> "v" )>>`,
    });
    expect(JSON.parse(labels[1]?.objectTriple as string)).toMatchObject({
      subject: { kind: 'iri', text: 'http://example.org/s' },
      predicate: { kind: 'iri', text: `${EX}p` },
      object: { kind: 'literal', text: 'v' },
    });
    expect(labels[3]).toMatchObject({
      subject: '_:node1',
      objectKind: 'triple',
      object: `<<( <http://example.org/s> <${EX}q> <http://example.org/o> )>>`,
    });
  });

  it('keeps rdf:ID reification and rdf:annotation side by side, and refuses both annotations', () => {
    const labels = labelsOfDoc(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s">
    <ex:p rdf:ID="reif" rdf:annotation="http://example.org/r">v</ex:p>
  </rdf:Description>`,
        ' rdf:version="1.2"',
      ),
    );
    expect(labels).toHaveLength(6);
    const reifies = labels.find((entry) => entry.predicate === RDF_REIFIES);
    expect(reifies?.subject).toBe('http://example.org/r');
    expect(labels.filter((entry) => entry.subject === `${URI}#reif`)).toHaveLength(4);
    expect(
      failureOf(
        doc(
          '  <rdf:Description rdf:about="http://example.org/s"><ex:p rdf:annotation="http://example.org/r" rdf:annotationNodeID="n">v</ex:p></rdf:Description>',
          ' rdf:version="1.2"',
        ),
      ),
    ).toContain('a property element carries both rdf:annotation and rdf:annotationNodeID');
  });

  it('reads parseType="Triple" as a triple-term object under a 1.2 announcement', () => {
    const labels = labelsOfDoc(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s">
    <ex:claim rdf:parseType="Triple">
      <rdf:Description rdf:about="http://example.org/a">
        <ex:p rdf:resource="http://example.org/b"/>
      </rdf:Description>
    </ex:claim>
  </rdf:Description>`,
        ' rdf:version="1.2"',
      ),
    );
    expect(labels).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: `${EX}claim`,
        object: `<<( <http://example.org/a> <${EX}p> <http://example.org/b> )>>`,
        objectKind: 'triple',
        objectTriple: labels[0]?.objectTriple as string,
      },
    ]);
    expect(JSON.parse(labels[0]?.objectTriple as string)).toMatchObject({
      subject: { kind: 'iri', text: 'http://example.org/a' },
      predicate: { kind: 'iri', text: `${EX}p` },
      object: { kind: 'iri', text: 'http://example.org/b' },
    });
  });

  it('ignores parseType="Triple" without a version announcement', () => {
    const outcome = decode(
      doc(
        `  <rdf:Description rdf:about="http://example.org/s">
    <ex:claim rdf:parseType="Triple">
      <rdf:Description rdf:about="http://example.org/a"><ex:p>v</ex:p></rdf:Description>
    </ex:claim>
  </rdf:Description>`,
      ),
    );
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals[0]).toMatchObject({ reason: 'empty' });
  });

  it('refuses malformed parseType="Triple" property elements', () => {
    const cases: [string, string][] = [
      [
        '<ex:claim rdf:parseType="Triple" rdf:ID="x"><rdf:Description rdf:about="http://a"><ex:p>v</ex:p></rdf:Description></ex:claim>',
        'cannot be combined with rdf:ID, rdf:annotation or rdf:annotationNodeID',
      ],
      [
        '<ex:claim rdf:parseType="Triple" rdf:annotation="http://r/"><rdf:Description rdf:about="http://a"><ex:p>v</ex:p></rdf:Description></ex:claim>',
        'cannot be combined with rdf:ID, rdf:annotation or rdf:annotationNodeID',
      ],
      ['<ex:claim rdf:parseType="Triple">text</ex:claim>', 'cannot hold text'],
      ['<ex:claim rdf:parseType="Triple"/>', 'must hold one node element'],
      [
        '<ex:claim rdf:parseType="Triple"><rdf:Description/><rdf:Description/></ex:claim>',
        'must hold one node element',
      ],
      [
        '<ex:claim rdf:parseType="Triple"><ex:T rdf:about="http://a"><ex:p>v</ex:p></ex:T></ex:claim>',
        'must describe exactly one triple',
      ],
      [
        '<ex:claim rdf:parseType="Triple"><rdf:Description rdf:about="http://a"/></ex:claim>',
        'must describe exactly one triple',
      ],
    ];
    for (const [body, message] of cases) {
      expect(
        failureOf(
          doc(
            `  <rdf:Description rdf:about="http://example.org/s">${body}</rdf:Description>`,
            ' rdf:version="1.2"',
          ),
        ),
      ).toContain(message);
    }
  });

  it('canonicalizes XML literals with expanded empty elements and exclusive namespaces', () => {
    const simple = labelsOfDoc(
      head(
        '<rdf:Description rdf:about="http://example.org/s"><ex:x rdf:parseType="Literal"><br /></ex:x></rdf:Description>',
      ),
    );
    expect(simple[0]).toMatchObject({ object: '<br></br>', objectDatatype: XMLLiteral });

    const namespaced = decode(
      `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}" xmlns="http://d/" xmlns:h="http://h/">
  <rdf:Description rdf:about="http://example.org/s">
    <ex:x rdf:parseType="Literal"><h:a><b>t</b><h:a/></h:a></ex:x>
    <ex:y rdf:parseType="Literal"><a><b xmlns=""/></a></ex:y>
    <ex:z rdf:parseType="Literal"><c xmlns:q="http://q/"><q:d/></c></ex:z>
    <ex:reserved rdf:parseType="Literal"><xml:x/></ex:reserved>
  </rdf:Description>
</rdf:RDF>`,
    );
    expect(namespaced.refusals).toEqual([]);
    expect(namespaced.chunks[0]?.labels?.object).toBe(
      '<h:a xmlns:h="http://h/"><b xmlns="http://d/">t</b><h:a></h:a></h:a>',
    );
    expect(namespaced.chunks[1]?.labels?.object).toBe('<a xmlns="http://d/"><b xmlns=""></b></a>');
    expect(namespaced.chunks[2]?.labels?.object).toBe(
      '<c xmlns="http://d/"><q:d xmlns:q="http://q/"></q:d></c>',
    );
    expect(namespaced.chunks[3]?.labels?.object).toBe('<xml:x></xml:x>');
  });

  it('sorts literal attributes by namespace then local name and escapes values', () => {
    const outcome = decode(
      `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}" xmlns="http://d/" xmlns:zz="http://z/" xmlns:aa="http://a/">
  <rdf:Description rdf:about="http://example.org/s">
    <ex:x rdf:parseType="Literal"><e zz:b="1" aa:c="2" zz:a="3" zz:ab="4" plain="a&amp;b&lt;c&quot;d&#9;e&#10;f&#13;g" xml:lang="en"/></ex:x>
  </rdf:Description>
</rdf:RDF>`,
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels?.object).toBe(
      '<e xmlns="http://d/" xmlns:aa="http://a/" xmlns:zz="http://z/" plain="a&amp;b&lt;c&quot;d&#x9;e&#xA;f&#xD;g" aa:c="2" xml:lang="en" zz:a="3" zz:ab="4" zz:b="1"></e>',
    );
  });

  it('escapes literal text and normalizes line endings', () => {
    const outcome = decode(
      `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}">
  <rdf:Description rdf:about="http://example.org/s">
    <ex:x rdf:parseType="Literal">a &amp; b &lt;c&gt;\r\nd</ex:x>
  </rdf:Description>
</rdf:RDF>`,
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels?.object).toBe('a &amp; b &lt;c&gt;\nd');
  });

  it('refuses unbound prefixes inside an XML literal', () => {
    expect(
      failureOf(
        head(
          '<rdf:Description rdf:about="http://example.org/s"><ex:x rdf:parseType="Literal"><z:b/></ex:x></rdf:Description>',
        ),
      ),
    ).toContain('unbound prefix "z" inside an XML literal');
    expect(
      failureOf(
        head(
          '<rdf:Description rdf:about="http://example.org/s"><ex:x rdf:parseType="Literal"><b z:a="1"/></ex:x></rdf:Description>',
        ),
      ),
    ).toContain('unbound prefix "z" inside an XML literal');
  });
});
