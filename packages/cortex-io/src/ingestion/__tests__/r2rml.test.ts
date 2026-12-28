/**
 * The R2RML reader and adapter: TriplesMap projection (logical tables, TermMaps, classes, graph
 * maps, predicate-object maps, referencing objects and joins), named refusals for malformed
 * mapping grammar, detection by content or `.r2rml.ttl` hint, and registry selection.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { r2rmlAdapter } from '../adapters/structured/r2rml.js';
import { readR2rml } from '../rdf/r2rml.js';
import { readTurtle } from '../rdf/turtle.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const R2RML_NS = 'http://www.w3.org/ns/r2rml#';
const EX = 'http://example.org/';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'http://example.org/mapping.r2rml.ttl'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (r2rmlAdapter.detector === undefined || r2rmlAdapter.decoder === undefined) {
    throw new Error('r2rml adapter fixture is incomplete');
  }
  return { detector: r2rmlAdapter.detector, decoder: r2rmlAdapter.decoder };
}

const { detector, decoder } = entry();

const PREFIXES =
  '@prefix rr: <http://www.w3.org/ns/r2rml#> .\n' +
  '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .\n' +
  '@prefix ex: <http://example.org/> .\n' +
  '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .\n';

function mappingOf(body: string, base?: string) {
  const text = PREFIXES + body;
  const read = readTurtle(text, base);
  return readR2rml(read.triples, base);
}

function failuresOf(body: string): readonly string[] {
  return mappingOf(body).failures;
}

const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

const FULL =
  PREFIXES +
  `
<http://example.org/MapA>
  a rr:TriplesMap ;
  rr:logicalTable [ rr:tableName "\\"Person\\"" ] ;
  rr:subjectMap [
    rr:template "person/{ID}" ;
    rr:class ex:Zed, ex:Alpha, ex:Zed ;
    rr:graph ex:g1 ;
    rr:graphMap [ rr:constant ex:g2 ] ;
    rr:termType rr:IRI
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:name ;
    rr:predicateMap [ rr:column "\\"Col\\"" ] ;
    rr:objectMap [ rr:column "\\"Name\\"" ; rr:language "en" ; rr:inverseExpression "{ID}" ] ;
    rr:graph ex:pg1 ;
    rr:graphMap [ rr:template "graph/{ID}" ]
  ] ;
  rr:predicateObjectMap [
    rr:predicateMap [ rr:constant rdf:type ] ;
    rr:object ex:Thing ;
    rr:object "bare" ;
    rr:object "plain"@fr ;
    rr:object "typed"^^xsd:integer ;
    rr:objectMap [ rr:constant "const" ] ;
    rr:objectMap [ rr:template "t/{ID}" ; rr:termType rr:Literal ; rr:datatype xsd:string ] ;
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:link ;
    rr:objectMap [
      rr:parentTriplesMap <http://example.org/MapB> ;
      rr:joinCondition [ rr:child "\\"ID\\"" ; rr:parent "\\"OTHER\\"" ] ;
      rr:joinCondition [ rr:child "\\"ID\\"" ; rr:parent "\\"OTHER\\"" ] ;
      rr:joinCondition [ rr:child "\\"A\\"" ; rr:parent "\\"B\\"" ]
    ]
  ]
.

<http://example.org/MapB>
  rr:logicalTable [ rr:sqlQuery "SELECT * FROM t" ; rr:sqlVersion rr:SQL2008 ] ;
  rr:subjectMap [ rr:column "\\"ID\\"" ; rr:termType rr:BlankNode ] ;
  rr:predicateObjectMap [
    rr:predicate ex:note ;
    rr:objectMap [ rr:template "n/{ID}" ]
  ]
.
`;

describe('r2rml reader', () => {
  it('projects logical tables, subjects, classes, graphs, POMs and referencing objects', () => {
    const mapping = mappingOf(FULL.slice(PREFIXES.length), 'http://example.org/doc.ttl');
    expect(mapping.failures).toEqual([]);
    expect(mapping.base).toBe('http://example.org/doc.ttl');
    expect(mapping.triplesMaps).toHaveLength(2);
    const [mapA, mapB] = mapping.triplesMaps;
    expect(mapA?.id).toBe('http://example.org/MapA');
    expect(mapA?.logicalTable).toEqual({ kind: 'tableName', value: '"Person"' });
    expect(mapA?.subject).toEqual({
      kind: 'template',
      value: 'person/{ID}',
      termType: 'IRI',
    });
    expect(mapA?.classes).toEqual(['http://example.org/Alpha', 'http://example.org/Zed']);
    expect(mapA?.graphs).toEqual([
      { kind: 'constant-iri', value: 'http://example.org/g1' },
      { kind: 'constant-iri', value: 'http://example.org/g2' },
    ]);
    expect(mapA?.start).toBeLessThan(mapA?.end as number);
    expect(mapA?.predicateObjectMaps).toHaveLength(3);

    const pomWith = (predicateValue: string) =>
      mapA?.predicateObjectMaps.find((pom) =>
        pom.predicates.some((predicate) => predicate.value === predicateValue),
      );
    const namePom = pomWith('http://example.org/name');
    expect(namePom?.predicates).toContainEqual({
      kind: 'column',
      value: '"Col"',
    });
    expect(namePom?.objects).toContainEqual({
      kind: 'column',
      value: '"Name"',
      language: 'en',
      inverseExpression: '{ID}',
    });
    expect(namePom?.graphs).toContainEqual({
      kind: 'template',
      value: 'graph/{ID}',
    });
    expect(namePom?.graphs).toContainEqual({
      kind: 'constant-iri',
      value: 'http://example.org/pg1',
    });

    const typePom = pomWith('http://www.w3.org/1999/02/22-rdf-syntax-ns#type');
    expect(typePom?.objects).toHaveLength(6);
    expect(typePom?.objects).toContainEqual({ kind: 'constant-literal', value: 'bare' });
    expect(typePom?.objects).toContainEqual({
      kind: 'constant-literal',
      value: 'plain',
      language: 'fr',
    });
    expect(typePom?.objects).toContainEqual({
      kind: 'constant-literal',
      value: 'typed',
      datatype: 'http://www.w3.org/2001/XMLSchema#integer',
    });
    expect(typePom?.objects).toContainEqual({
      kind: 'template',
      value: 't/{ID}',
      termType: 'Literal',
      datatype: 'http://www.w3.org/2001/XMLSchema#string',
    });

    const linkPom = pomWith('http://example.org/link');
    expect(linkPom?.objects).toEqual([
      {
        ref: 'http://example.org/MapB',
        joins: [
          { child: '"A"', parent: '"B"' },
          { child: '"ID"', parent: '"OTHER"' },
        ],
      },
    ]);

    expect(mapB?.id).toBe('http://example.org/MapB');
    expect(mapB?.logicalTable).toEqual({
      kind: 'sqlQuery',
      value: 'SELECT * FROM t',
      sqlVersion: `${R2RML_NS}SQL2008`,
    });
    expect(mapB?.subject).toEqual({ kind: 'column', value: '"ID"', termType: 'BlankNode' });
    expect(mapB?.classes).toEqual([]);
    expect(mapB?.graphs).toEqual([]);
  });

  it('keeps a SQL version outside the R2RML namespace and ignores non-map subjects', () => {
    const mapping = mappingOf(`
<http://example.org/m>
  rr:logicalTable [ rr:sqlQuery "SELECT 1" ; rr:sqlVersion ex:custom ] ;
  rr:subjectMap [ rr:constant ex:subject ] .
<http://example.org/m2>
  rr:logicalTable [ rr:sqlQuery "SELECT 2" ] ;
  rr:subjectMap [ rr:constant ex:subject ] .
<http://example.org/other> a ex:Other ; ex:p ex:o .
`);
    expect(mapping.failures).toEqual([]);
    expect(mapping.base).toBeUndefined();
    expect(mapping.triplesMaps).toHaveLength(2);
    const byId = new Map(mapping.triplesMaps.map((map) => [map.id, map]));
    expect(byId.get('http://example.org/m')?.logicalTable).toEqual({
      kind: 'sqlQuery',
      value: 'SELECT 1',
      sqlVersion: 'http://example.org/custom',
    });
    expect(byId.get('http://example.org/m2')?.logicalTable).toEqual({
      kind: 'sqlQuery',
      value: 'SELECT 2',
    });
  });

  it('refuses a TriplesMap whose logical table, subject map or terms break the grammar', () => {
    expect(
      failuresOf('<http://example.org/m> a rr:TriplesMap ; rr:subjectMap [ rr:column "c" ] .'),
    ).toEqual(['triples map http://example.org/m has no logical table']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:logicalTable [ rr:tableName "u" ] ; rr:subjectMap [ rr:column "c" ] .',
      ),
    ).toEqual(['triples map http://example.org/m states more than one logical table']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:sqlVersion rr:SQL2008 ] ; ' +
          'rr:subjectMap [ rr:column "c" ] .',
      ),
    ).toEqual(['triples map http://example.org/m has no table name or SQL query']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable <http://example.org/none> ; ' +
          'rr:subjectMap [ rr:column "c" ] .',
      ),
    ).toEqual(['triples map http://example.org/m has no table name or SQL query']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:sqlQuery "SELECT 1" ; rr:sqlVersion "1.0" ] ; ' +
          'rr:subjectMap [ rr:column "c" ] .',
      ),
    ).toEqual(['triples map http://example.org/m states a non-IRI SQL version']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:sqlQuery "SELECT 1" ; rr:sqlVersion rr:SQL1979 ] ; ' +
          'rr:subjectMap [ rr:column "c" ] .',
      ),
    ).toEqual([
      `triples map http://example.org/m states an unknown SQL version "${R2RML_NS}SQL1979"`,
    ]);
    expect(failuresOf('<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] .')).toEqual([
      'triples map http://example.org/m has no subject map',
    ]);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap [ rr:column "a" ] ; rr:subjectMap [ rr:column "b" ] .',
      ),
    ).toEqual(['triples map http://example.org/m states more than one subject map']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap [ rr:column "c" ; rr:termType rr:Literal ] .',
      ),
    ).toEqual(['subject map of http://example.org/m cannot be a literal']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap [ rr:constant "literal" ] .',
      ),
    ).toEqual(['subject map of http://example.org/m cannot be a literal']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap [ rr:column "c" ; rr:class "Person" ] .',
      ),
    ).toEqual(['class of http://example.org/m must be an IRI, found "Person"']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap <http://example.org/tm> .\n' +
          '<http://example.org/tm> rr:class ex:Person .',
      ),
    ).toEqual(['term map http://example.org/tm states no constant, column or template']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap <http://example.org/tm> .\n' +
          '<http://example.org/tm> rr:column "a" ; rr:template "b" .',
      ),
    ).toEqual([
      'term map http://example.org/tm states more than one of constant, column and template',
    ]);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap <http://example.org/tm> .\n' +
          '<http://example.org/tm> rr:template "x/{id}" ; rr:termType rr:Foo .',
      ),
    ).toEqual([`term map http://example.org/tm states an unknown term type "${R2RML_NS}Foo"`]);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap <http://example.org/tm> .\n' +
          '<http://example.org/tm> rr:template "x/{id}" ; rr:termType ex:Foo .',
      ),
    ).toEqual([
      'term map http://example.org/tm states an unknown term type "http://example.org/Foo"',
    ]);
  });

  it('refuses malformed predicate-object maps, graph maps, objects and joins by name', () => {
    const mapHead =
      '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
      'rr:subjectMap [ rr:column "id" ] ; rr:predicateObjectMap <http://example.org/pom> .\n';
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap <http://example.org/sm> .\n' +
          '<http://example.org/sm> rr:column "id" ; rr:language "english" .',
      ),
    ).toEqual(['term map http://example.org/sm states an invalid language tag "english"']);
    expect(
      failuresOf(mapHead + '<http://example.org/pom> rr:predicate ex:p ; rr:object [ ex:x "y" ] .'),
    ).toEqual(['object of http://example.org/pom cannot be a blank node']);
    expect(
      failuresOf(mapHead + '<http://example.org/pom> rr:predicate "p" ; rr:object ex:o .'),
    ).toEqual(['predicate of http://example.org/pom must be an IRI, found "p"']);
    expect(
      failuresOf(
        mapHead + '<http://example.org/pom> rr:predicate ex:p ; rr:object ex:o ; rr:graph "g" .',
      ),
    ).toEqual(['graph of http://example.org/pom must be an IRI, found "g"']);
    expect(
      failuresOf(
        mapHead +
          '<http://example.org/pom> rr:predicateMap <http://example.org/pm> ; rr:object ex:o .\n' +
          '<http://example.org/pm> rr:constant "p" .',
      ),
    ).toEqual([
      'predicate map http://example.org/pm states Literal, but a predicate must be an IRI',
    ]);
    expect(
      failuresOf(
        mapHead +
          '<http://example.org/pom> rr:predicateMap <http://example.org/pm> ; rr:object ex:o .\n' +
          '<http://example.org/pm> rr:column "p" ; rr:termType rr:BlankNode .',
      ),
    ).toEqual([
      'predicate map http://example.org/pm states BlankNode, but a predicate must be an IRI',
    ]);
    expect(
      failuresOf(
        mapHead +
          '<http://example.org/pom> rr:predicate ex:p ; rr:object ex:o ; ' +
          'rr:graphMap <http://example.org/gm> .\n' +
          '<http://example.org/gm> rr:constant "g" .',
      ),
    ).toEqual(['graph map http://example.org/gm states Literal, but a graph name must be an IRI']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap <http://example.org/sm> .\n' +
          '<http://example.org/sm> rr:column "id" ; rr:graph "g" .',
      ),
    ).toEqual(['graph of http://example.org/sm must be an IRI, found "g"']);
    expect(
      failuresOf(
        '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
          'rr:subjectMap <http://example.org/sm> .\n' +
          '<http://example.org/sm> rr:column "id" ; rr:graphMap <http://example.org/gm> .\n' +
          '<http://example.org/gm> rr:constant ex:g ; rr:termType rr:Literal .',
      ),
    ).toEqual(['graph map http://example.org/gm states Literal, but a graph name must be an IRI']);
    expect(failuresOf(mapHead + '<http://example.org/pom> rr:object ex:o .')).toEqual([
      'predicate-object map http://example.org/pom states no predicate',
    ]);
    expect(failuresOf(mapHead + '<http://example.org/pom> rr:predicate ex:p .')).toEqual([
      'predicate-object map http://example.org/pom states no object',
    ]);
    expect(
      failuresOf(
        mapHead +
          '<http://example.org/pom> rr:predicate ex:p ; rr:objectMap [ rr:parentTriplesMap ex:m ; ' +
          'rr:joinCondition <http://example.org/j> ] .\n' +
          '<http://example.org/j> rr:child "c" .',
      ),
    ).toEqual(['join condition http://example.org/j needs child and parent columns']);
    expect(
      failuresOf(
        mapHead +
          '<http://example.org/pom> rr:predicate ex:p ; rr:objectMap [ rr:parentTriplesMap ex:m ; ' +
          'rr:joinCondition <http://example.org/j> ] .\n' +
          '<http://example.org/j> rr:parent "p" .',
      ),
    ).toEqual(['join condition http://example.org/j needs child and parent columns']);
  });
});

describe('r2rml detector', () => {
  it('recognises hints, extensions and content, and refuses empty or unrelated text', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'R2RML' })).toMatchObject({
      ok: true,
      formatId: 'r2rml',
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'mapping.R2RML.TTL' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('x'), { uri: 'dir/mapping.r2rml' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf(FULL), {})).toMatchObject({
      ok: true,
      formatId: 'r2rml',
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });

  it('needs the namespace bound and a mapping term used in syntax, not in comments, literals or blocks', () => {
    const binding = `@prefix rr: <${R2RML_NS}> .\n@prefix ex: <${EX}> .\n`;
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b ex:c .'), {})).toMatchObject({ ok: false });
    expect(
      detector.probe(
        bytesOf(
          binding +
            '# rr:TriplesMap rr:logicalTable rr:subjectMap rr:predicateObjectMap\n' +
            'ex:a ex:b ex:c .\n',
        ),
        {},
      ),
    ).toMatchObject({ ok: false });
    expect(
      detector.probe(bytesOf(binding + 'ex:a ex:b "rr:TriplesMap rr:logicalTable" .\n'), {}),
    ).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf(binding + 'ex:a rr:Oracle ex:b .\n'), {})).toMatchObject({
      ok: false,
    });
    expect(
      detector.probe(bytesOf(binding + 'GRAPH ex:g { ex:a a rr:TriplesMap . }\n'), {}),
    ).toMatchObject({ ok: false });
  });
});

describe('r2rml decoder', () => {
  it('writes one symbol chunk per triples map with anchored text and labelled structures', () => {
    const outcome = decode(FULL);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['triplesMap-1', 'triplesMap-2']);
    const chunk = outcome.chunks[0];
    expect(chunk?.kind).toBe('symbol');
    expect(chunk?.text).toBe(
      sliceCodePoints(FULL, chunk?.span.start as number, chunk?.span.end as number),
    );
    expect(chunk?.labels?.['r2rmlElement']).toBe('triplesMap');
    expect(chunk?.labels?.['triplesMapId']).toBe('http://example.org/MapA');
    expect(chunk?.labels?.['r2rmlBase']).toBe('http://example.org/mapping.r2rml.ttl');
    expect(chunk?.labels?.['subjectClass']).toBe(
      'http://example.org/Alpha, http://example.org/Zed',
    );
    expect(JSON.parse(chunk?.labels?.['logicalTable'] as string)).toEqual({
      kind: 'tableName',
      value: '"Person"',
    });
    expect(JSON.parse(chunk?.labels?.['subject'] as string)).toEqual({
      kind: 'template',
      value: 'person/{ID}',
      termType: 'IRI',
    });
    expect(JSON.parse(chunk?.labels?.['subjectGraphs'] as string)).toEqual([
      { kind: 'constant-iri', value: 'http://example.org/g1' },
      { kind: 'constant-iri', value: 'http://example.org/g2' },
    ]);
    expect(JSON.parse(chunk?.labels?.['predicateObjectMaps'] as string)).toHaveLength(3);
    const second = outcome.chunks[1];
    expect(second?.labels?.['triplesMapId']).toBe('http://example.org/MapB');
    expect(second?.labels?.['subjectClass']).toBeUndefined();
    expect(second?.labels?.['subjectGraphs']).toBeUndefined();
  });

  it('omits the base label when the source has no absolute URI and keeps classes without graphs', () => {
    const doc =
      PREFIXES +
      '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] ; ' +
      'rr:subjectMap [ rr:column "id" ; rr:class ex:Person ] .';
    const outcome = decode(doc, 'relative.ttl');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]?.labels?.['r2rmlBase']).toBeUndefined();
    expect(outcome.chunks[0]?.labels?.['subjectClass']).toBe('http://example.org/Person');
    expect(outcome.chunks[0]?.labels?.['subjectGraphs']).toBeUndefined();
  });

  it('refuses empty input, comment-only input, token failures, statement failures and non-mapper Turtle', () => {
    expect(decode('   \n')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'r2rml source has no content' }],
    });
    expect(decode('# only a comment\n')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'r2rml source has no triples' }],
    });
    const tokenFailure = decode('@prefix rr: <http://www.w3.org/ns/r2rml#> .\n<broken');
    expect(tokenFailure.chunks).toEqual([]);
    expect(tokenFailure.refusals).toHaveLength(1);
    expect(tokenFailure.refusals[0]?.reason).toBe('decode-failed');
    expect(tokenFailure.refusals[0]?.detail.startsWith('r2rml: ')).toBe(true);
    const statementFailure = decode(PREFIXES + 'ex:a ex:b\n');
    expect(statementFailure.chunks).toEqual([]);
    expect(statementFailure.refusals).toHaveLength(1);
    expect(statementFailure.refusals[0]?.reason).toBe('decode-failed');
    const mappingFailure = decode(
      PREFIXES + '<http://example.org/m> rr:logicalTable [ rr:tableName "t" ] .\n',
    );
    expect(mappingFailure.chunks).toEqual([]);
    expect(mappingFailure.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'r2rml: triples map http://example.org/m has no subject map',
      },
    ]);
    expect(decode(PREFIXES + 'ex:a ex:b ex:c .\n')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'r2rml source declares no triple maps' }],
    });
  });
});

describe('r2rml registry', () => {
  it('registers the thirty-fourth format and is selected for .r2rml.ttl and mapping content', async () => {
    const registry = createBuiltinRegistry();
    const row = registry.capabilities().find((entry) => entry.formatId === 'r2rml');
    expect(row).toEqual({
      formatId: 'r2rml',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    const named = await ingest(
      { uri: 'mapping.r2rml.ttl', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(FULL) },
    );
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(named.bundle.formatId).toBe('r2rml');
      expect(named.bundle.chunks).toHaveLength(2);
    }
    const plain = await ingest(
      { uri: 'plain.ttl', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(PREFIXES + 'ex:a ex:b ex:c .\n') },
    );
    expect(plain.ok).toBe(true);
    if (plain.ok) expect(plain.bundle.formatId).toBe('turtle');
  });
});
