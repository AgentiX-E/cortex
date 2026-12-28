/**
 * R2RML readings over the `r2rml` decoder, CSV table uploads and the table-to-graph lift: the
 * projected TriplesMaps, named label refusals, relative IRI resolution, literal escaping, skip
 * reasons and refused inputs.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { materializeR2rml, r2rmlOf, readR2rml, readR2rmlTables } from '../index.js';
import type { R2rmlLift, R2rmlReading } from '../index.js';

const HEAD =
  '@prefix rr: <http://www.w3.org/ns/r2rml#> .\n' +
  '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .\n' +
  '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .\n' +
  '@prefix ex: <http://example.org/> .\n';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

function chunkOf(labels?: Record<string, string>): NormalisedChunk {
  return {
    id: 'c',
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
  };
}

function mapLabels(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const fields: Record<string, string | undefined> = {
    r2rmlElement: 'triplesMap',
    triplesMapId: 'http://example.org/m',
    logicalTable: JSON.stringify({ kind: 'tableName', value: '"People"' }),
    subject: JSON.stringify({ kind: 'column', value: '"ID"' }),
    predicateObjectMaps: '[]',
    ...overrides,
  };
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

function liftOf(result: R2rmlLift): Extract<R2rmlLift, { ok: true }> {
  if (!result.ok) throw new Error(`expected a lift, got ${result.reason}`);
  return result;
}

function accepted(reading: R2rmlReading): Extract<R2rmlReading, { ok: true }> {
  if (!reading.ok) throw new Error('expected an accepted reading');
  return reading;
}

const PEOPLE_DOC =
  HEAD +
  `
<http://example.org/People>
  a rr:TriplesMap ;
  rr:logicalTable [ rr:tableName "\\"People\\"" ] ;
  rr:subjectMap [ rr:template "http://example.org/person/{\\"ID\\"}" ; rr:class ex:Person ] ;
  rr:predicateObjectMap [
    rr:predicate ex:name ;
    rr:objectMap [ rr:column "\\"Name\\"" ]
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:knows ;
    rr:objectMap [
      rr:parentTriplesMap <http://example.org/People> ;
      rr:joinCondition [ rr:child "\\"ID\\"" ; rr:parent "\\"Friend\\"" ]
    ]
  ]
.
`;

const LIFT_DOC =
  HEAD +
  `
<http://example.org/People>
  rr:logicalTable [ rr:tableName "\\"People\\"" ] ;
  rr:subjectMap [
    rr:template "http://example.org/person/{\\"ID\\"}" ;
    rr:class ex:Person, ex:Agent
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:name, ex:label ;
    rr:objectMap [ rr:column "\\"Name\\"" ] ;
    rr:objectMap [ rr:column "\\"City\\"" ; rr:language "en" ]
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:type ;
    rr:object ex:Human ;
    rr:object "fixed"@en ;
    rr:object "plain" ;
    rr:object "42"^^xsd:integer ;
    rr:objectMap [
      rr:template "http://example.org/code/{\\"ID\\"}-{\\"City\\"}" ;
      rr:termType rr:IRI
    ]
  ]
.
`;

describe('r2rmlOf', () => {
  it('projects every label field, base, other chunks and classes', () => {
    const projection = r2rmlOf([
      chunkOf({
        r2rmlElement: 'triplesMap',
        triplesMapId: 'http://example.org/m',
        r2rmlBase: 'http://example.org/base/',
        logicalTable: JSON.stringify({
          kind: 'sqlQuery',
          value: 'SELECT 1',
          sqlVersion: 'http://www.w3.org/ns/r2rml#SQL2008',
        }),
        subject: JSON.stringify({
          kind: 'template',
          value: 'p/{ID}',
          termType: 'IRI',
          language: 'en',
          datatype: 'http://example.org/dt',
          inverseExpression: '{ID}',
        }),
        subjectClass: 'http://example.org/A, http://example.org/B',
        subjectGraphs: JSON.stringify([{ kind: 'constant-iri', value: 'http://example.org/g' }]),
        predicateObjectMaps: JSON.stringify([
          {
            predicates: [{ kind: 'constant-iri', value: 'http://example.org/p' }],
            objects: [
              { kind: 'column', value: '"Name"' },
              { ref: 'http://example.org/other', joins: [{ child: '"A"', parent: '"B"' }] },
            ],
            graphs: [{ kind: 'template', value: 'g/{ID}' }],
          },
        ]),
      }),
      chunkOf(),
      chunkOf({ other: 'x' }),
    ]);
    expect(projection).toEqual({
      base: 'http://example.org/base/',
      otherChunks: 2,
      triplesMaps: [
        {
          id: 'http://example.org/m',
          logicalTable: {
            kind: 'sqlQuery',
            value: 'SELECT 1',
            sqlVersion: 'http://www.w3.org/ns/r2rml#SQL2008',
          },
          subject: {
            kind: 'template',
            value: 'p/{ID}',
            termType: 'IRI',
            language: 'en',
            datatype: 'http://example.org/dt',
            inverseExpression: '{ID}',
          },
          classes: ['http://example.org/A', 'http://example.org/B'],
          graphs: [{ kind: 'constant-iri', value: 'http://example.org/g' }],
          predicateObjectMaps: [
            {
              predicates: [{ kind: 'constant-iri', value: 'http://example.org/p' }],
              objects: [
                { kind: 'column', value: '"Name"' },
                { ref: 'http://example.org/other', joins: [{ child: '"A"', parent: '"B"' }] },
              ],
              graphs: [{ kind: 'template', value: 'g/{ID}' }],
            },
          ],
        },
      ],
    });
    const minimal = r2rmlOf([chunkOf(mapLabels())]);
    expect(minimal.base).toBeUndefined();
    expect(minimal.otherChunks).toBe(0);
    expect(minimal.triplesMaps[0]?.classes).toEqual([]);
    expect(minimal.triplesMaps[0]?.graphs).toEqual([]);
    const tableName = r2rmlOf([
      chunkOf(
        mapLabels({
          logicalTable: JSON.stringify({ kind: 'tableName', value: 'People' }),
        }),
      ),
    ]);
    expect(tableName.triplesMaps[0]?.logicalTable).toEqual({ kind: 'tableName', value: 'People' });
    const sqlNoVersion = r2rmlOf([
      chunkOf(
        mapLabels({
          logicalTable: JSON.stringify({ kind: 'sqlQuery', value: 'SELECT 2' }),
          subjectClass: '',
        }),
      ),
    ]);
    expect(sqlNoVersion.triplesMaps[0]?.logicalTable).toEqual({
      kind: 'sqlQuery',
      value: 'SELECT 2',
    });
    expect(sqlNoVersion.triplesMaps[0]?.classes).toEqual([]);
  });

  it('refuses unknown elements, missing ids, duplicates and conflicting bases by name', () => {
    expect(errorOf(() => r2rmlOf([chunkOf({ r2rmlElement: 'other' })]))).toBe(
      'r2rmlOf received an unknown r2rmlElement "other"',
    );
    expect(errorOf(() => r2rmlOf([chunkOf(mapLabels({ triplesMapId: undefined }))]))).toBe(
      'r2rmlOf needs every triples map to carry a triplesMapId',
    );
    expect(errorOf(() => r2rmlOf([chunkOf(mapLabels({ triplesMapId: '  ' }))]))).toBe(
      'r2rmlOf needs every triples map to carry a triplesMapId',
    );
    expect(errorOf(() => r2rmlOf([chunkOf(mapLabels()), chunkOf(mapLabels())]))).toBe(
      'r2rmlOf received a duplicate triples map "http://example.org/m"',
    );
    expect(
      errorOf(() =>
        r2rmlOf([
          chunkOf(mapLabels({ triplesMapId: 'a', r2rmlBase: 'http://example.org/b1' })),
          chunkOf(mapLabels({ triplesMapId: 'b', r2rmlBase: 'http://example.org/b2' })),
        ]),
      ),
    ).toBe('r2rmlOf received conflicting r2rmlBase labels');
  });

  it('refuses malformed logical tables, term maps, graph lists and predicate-object maps by name', () => {
    const cases: readonly [Record<string, string | undefined>, string][] = [
      [{ logicalTable: undefined }, 'r2rmlOf needs every triples map to carry a logicalTable'],
      [{ logicalTable: '{' }, 'r2rmlOf received a malformed logicalTable'],
      [{ logicalTable: '[]' }, 'r2rmlOf received a malformed logicalTable'],
      [{ logicalTable: '{"kind":1,"value":"T"}' }, 'r2rmlOf received a malformed logicalTable'],
      [
        { logicalTable: '{"kind":"tableName","value":1}' },
        'r2rmlOf received a malformed logicalTable',
      ],
      [
        { logicalTable: '{"kind":"view","value":"T"}' },
        'r2rmlOf received an unknown logical table kind "view"',
      ],
      [
        { logicalTable: '{"kind":"sqlQuery","value":"q","sqlVersion":1}' },
        'r2rmlOf received a malformed logicalTable',
      ],
      [{ subject: undefined }, 'r2rmlOf needs every triples map to carry a subject'],
      [{ subject: '[]' }, 'r2rmlOf received a malformed subject'],
      [
        { subject: '{"kind":"path","value":"x"}' },
        'r2rmlOf received an unknown term map kind "path"',
      ],
      [{ subject: '{"kind":"column","value":1}' }, 'r2rmlOf received a malformed subject'],
      [
        { subject: '{"kind":"column","value":"ID","termType":"URI"}' },
        'r2rmlOf received an unknown term type "URI"',
      ],
      [
        { subject: '{"kind":"column","value":"ID","termType":1}' },
        'r2rmlOf received a malformed subject',
      ],
      [
        { subject: '{"kind":"column","value":"ID","language":1}' },
        'r2rmlOf received a malformed subject',
      ],
      [
        { subject: '{"kind":"column","value":"ID","datatype":1}' },
        'r2rmlOf received a malformed subject',
      ],
      [
        { subject: '{"kind":"column","value":"ID","inverseExpression":1}' },
        'r2rmlOf received a malformed subject',
      ],
      [{ subjectGraphs: '{}' }, 'r2rmlOf received a malformed subjectGraphs'],
      [
        { subjectGraphs: '[{"kind":"bad","value":"x"}]' },
        'r2rmlOf received an unknown term map kind "bad"',
      ],
      [
        { predicateObjectMaps: undefined },
        'r2rmlOf needs every triples map to carry a predicateObjectMaps',
      ],
      [{ predicateObjectMaps: '[' }, 'r2rmlOf received a malformed predicateObjectMaps'],
      [{ predicateObjectMaps: '{}' }, 'r2rmlOf received a malformed predicateObjectMaps'],
      [{ predicateObjectMaps: '[1]' }, 'r2rmlOf received a malformed predicateObjectMaps'],
      [
        {
          predicateObjectMaps: '[{"predicates":{},"objects":[],"graphs":[]}]',
        },
        'r2rmlOf received a malformed predicateObjectMaps',
      ],
      [
        {
          predicateObjectMaps:
            '[{"predicates":[{"kind":"bad","value":"x"}],"objects":[],"graphs":[]}]',
        },
        'r2rmlOf received an unknown term map kind "bad"',
      ],
      [
        {
          predicateObjectMaps: '[{"predicates":[],"objects":{},"graphs":[]}]',
        },
        'r2rmlOf received a malformed predicateObjectMaps',
      ],
      [
        {
          predicateObjectMaps:
            '[{"predicates":[],"objects":[{"kind":"bad","value":"x"}],"graphs":[]}]',
        },
        'r2rmlOf received an unknown term map kind "bad"',
      ],
      [
        {
          predicateObjectMaps: '[{"predicates":[],"objects":[{"ref":1,"joins":[]}],"graphs":[]}]',
        },
        'r2rmlOf received a malformed predicateObjectMaps',
      ],
      [
        {
          predicateObjectMaps: '[{"predicates":[],"objects":[{"ref":"x","joins":{}}],"graphs":[]}]',
        },
        'r2rmlOf received a malformed predicateObjectMaps',
      ],
      [
        {
          predicateObjectMaps:
            '[{"predicates":[],"objects":[{"ref":"x","joins":[1]}],"graphs":[]}]',
        },
        'r2rmlOf received a malformed predicateObjectMaps',
      ],
      [
        {
          predicateObjectMaps:
            '[{"predicates":[],"objects":[{"ref":"x","joins":[{"child":1,"parent":"p"}]}],"graphs":[]}]',
        },
        'r2rmlOf received a malformed predicateObjectMaps',
      ],
      [
        {
          predicateObjectMaps: '[{"predicates":[],"objects":[],"graphs":{}}]',
        },
        'r2rmlOf received a malformed predicateObjectMaps',
      ],
      [
        {
          predicateObjectMaps:
            '[{"predicates":[],"objects":[],"graphs":[{"kind":"bad","value":"x"}]}]',
        },
        'r2rmlOf received an unknown term map kind "bad"',
      ],
    ];
    for (const [overrides, message] of cases) {
      expect(errorOf(() => r2rmlOf([chunkOf(mapLabels(overrides))]))).toBe(message);
    }
  });
});

describe('readR2rml', () => {
  it('decodes a mapping, carries the base IRI and projects its triple maps', async () => {
    const relative = accepted(await readR2rml('dir/people.r2rml.ttl', bytesOf(PEOPLE_DOC)));
    expect(relative.fileName).toBe('dir/people.r2rml.ttl');
    expect(relative.formatId).toBe('r2rml');
    expect(relative.base).toBeUndefined();
    expect(relative.refusals).toEqual([]);
    expect(relative.otherChunks).toBe(0);
    expect(relative.triplesMaps).toHaveLength(1);
    expect(relative.triplesMaps[0]?.classes).toEqual(['http://example.org/Person']);

    const absolute = accepted(
      await readR2rml('http://example.org/people.r2rml.ttl', bytesOf(PEOPLE_DOC)),
    );
    expect(absolute.base).toBe('http://example.org/people.r2rml.ttl');

    const declared = accepted(
      await readR2rml(
        'people.r2rml.ttl',
        bytesOf('@base <http://example.org/base/> .\n' + PEOPLE_DOC),
      ),
    );
    expect(declared.base).toBe('http://example.org/base/');

    const plain = accepted(await readR2rml('plain.ttl', bytesOf(HEAD + 'ex:a ex:b ex:c .\n')));
    expect(plain.triplesMaps).toEqual([]);
    expect(plain.otherChunks).toBeGreaterThan(0);
  });

  it('returns refusals when the decoder does not decode and throws on caller mistakes', async () => {
    const refused = await readR2rml('empty.r2rml.ttl', new Uint8Array());
    expect(refused.ok).toBe(false);
    expect(refused.fileName).toBe('empty.r2rml.ttl');
    expect(refused.refusals.length).toBeGreaterThan(0);
    await expect(readR2rml('  ', bytesOf(PEOPLE_DOC))).rejects.toThrow(
      'readR2rml needs a non-blank file name',
    );
    await expect(readR2rml('x.r2rml.ttl', 'not bytes' as unknown as Uint8Array)).rejects.toThrow(
      'readR2rml needs the file bytes as a Uint8Array',
    );
  });
});

describe('materializeR2rml', () => {
  it('lifts constants, columns, templates, classes and cartesian products into sorted N-Triples', async () => {
    const reading = accepted(await readR2rml('people.r2rml.ttl', bytesOf(LIFT_DOC)));
    const result = liftOf(
      materializeR2rml(reading, [
        {
          name: 'People',
          rows: [
            { ID: '1', Name: 'Alice Smith', City: 'Paris' },
            { ID: '2', Name: 'Bob', City: 'London' },
          ],
        },
      ]),
    );
    expect(result.skipped).toEqual([]);
    expect(result.triples).toHaveLength(22);
    expect(result.triples).toEqual([...result.triples].sort());
    expect(new Set(result.triples).size).toBe(22);
    const subject = '<http://example.org/person/1>';
    expect(result.triples).toContain(
      `${subject} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://example.org/Person> .`,
    );
    expect(result.triples).toContain(
      `${subject} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://example.org/Agent> .`,
    );
    expect(result.triples).toContain(`${subject} <http://example.org/name> "Alice Smith" .`);
    expect(result.triples).toContain(`${subject} <http://example.org/label> "Alice Smith" .`);
    expect(result.triples).toContain(`${subject} <http://example.org/name> "Paris"@en .`);
    expect(result.triples).toContain(`${subject} <http://example.org/label> "Paris"@en .`);
    expect(result.triples).toContain(
      `${subject} <http://example.org/type> <http://example.org/Human> .`,
    );
    expect(result.triples).toContain(`${subject} <http://example.org/type> "fixed"@en .`);
    expect(result.triples).toContain(`${subject} <http://example.org/type> "plain" .`);
    expect(result.triples).toContain(
      `${subject} <http://example.org/type> "42"^^<http://www.w3.org/2001/XMLSchema#integer> .`,
    );
    expect(result.triples).toContain(
      `${subject} <http://example.org/type> <http://example.org/code/1-Paris> .`,
    );
  });

  it('percent-encodes IRI values, resolves relative IRIs against the base and escapes literals', async () => {
    const doc =
      HEAD +
      `
@base <http://example.org/base/> .
<http://example.org/M>
  rr:logicalTable [ rr:tableName "T" ] ;
  rr:subjectMap [ rr:template "{\\"Name\\"}" ] ;
  rr:predicateObjectMap [
    rr:predicate ex:colIri ;
    rr:objectMap [ rr:column "\\"Abs\\"" ; rr:termType rr:IRI ] ;
    rr:objectMap [ rr:column "\\"Rel\\"" ; rr:termType rr:IRI ]
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:val ;
    rr:objectMap [ rr:column "\\"Text\\"" ]
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:typed ;
    rr:objectMap [ rr:constant "const" ; rr:datatype ex:dt ]
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:lit ;
    rr:objectMap [ rr:template "lit-{\\"Text\\"}" ; rr:termType rr:Literal ]
  ]
.
`;
    const reading = accepted(await readR2rml('relative.r2rml.ttl', bytesOf(doc)));
    expect(reading.base).toBe('http://example.org/base/');
    const result = liftOf(
      materializeR2rml(reading, [
        {
          name: '"T"',
          rows: [
            {
              Name: 'Emily Smith',
              Abs: 'http://example.org/abs',
              Rel: 'path/x',
              Text: 'a"b\\c\nd\te',
            },
          ],
        },
      ]),
    );
    expect(result.skipped).toEqual([]);
    const subject = '<http://example.org/base/Emily%20Smith>';
    expect(result.triples).toContain(
      `${subject} <http://example.org/colIri> <http://example.org/abs> .`,
    );
    expect(result.triples).toContain(
      `${subject} <http://example.org/colIri> <http://example.org/base/path/x> .`,
    );
    expect(result.triples).toContain(`${subject} <http://example.org/val> "a\\"b\\\\c\\nd\\te" .`);
    expect(result.triples).toContain(
      `${subject} <http://example.org/typed> "const"^^<http://example.org/dt> .`,
    );
    expect(result.triples).toContain(
      `${subject} <http://example.org/lit> "lit-a\\"b\\\\c\\nd\\te" .`,
    );
  });

  it('encodes reserved and non-ASCII bytes in template IRIs and skips rows with missing columns', async () => {
    const doc =
      HEAD +
      `
<http://example.org/M>
  rr:logicalTable [ rr:tableName "T" ] ;
  rr:subjectMap [ rr:template "http://example.org/item/{\\"Key\\"}" ; rr:class ex:Item ] ;
  rr:predicateObjectMap [
    rr:predicate ex:name ;
    rr:objectMap [ rr:column "\\"Name\\"" ]
  ] ;
  rr:predicateObjectMap [
    rr:predicateMap [ rr:column "\\"Kind\\"" ] ;
    rr:object "o"
  ]
.
`;
    const reading = accepted(await readR2rml('http://example.org/m.r2rml.ttl', bytesOf(doc)));
    const result = liftOf(
      materializeR2rml(reading, [
        {
          name: 'T',
          rows: [
            { Key: 'a-b_c.d~e/f g', Name: 'one' },
            { Key: 'é', Name: 'two' },
            { Key: 'missing-name' },
            { Name: 'no-key' },
          ],
        },
      ]),
    );
    expect(result.skipped).toEqual([]);
    expect(result.triples).toEqual([
      '<http://example.org/item/%C3%A9> <http://example.org/name> "two" .',
      '<http://example.org/item/%C3%A9> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://example.org/Item> .',
      '<http://example.org/item/a-b_c.d~e%2Ff%20g> <http://example.org/name> "one" .',
      '<http://example.org/item/a-b_c.d~e%2Ff%20g> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://example.org/Item> .',
      '<http://example.org/item/missing-name> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://example.org/Item> .',
    ]);
  });

  it('treats a relative term map without any base IRI as unsupported and a relative template with a base', async () => {
    const doc =
      HEAD +
      `
<http://example.org/M>
  rr:logicalTable [ rr:tableName "T" ] ;
  rr:subjectMap [ rr:template "{\\"Name\\"}" ] ;
  rr:predicateObjectMap [ rr:predicate ex:p ; rr:object "o" ]
.
`;
    const noBase = accepted(await readR2rml('relative.r2rml.ttl', bytesOf(doc)));
    expect(noBase.base).toBeUndefined();
    const skipped = liftOf(materializeR2rml(noBase, [{ name: 'T', rows: [{ Name: 'Alice' }] }]));
    expect(skipped.triples).toEqual([]);
    expect(skipped.skipped).toEqual([
      { triplesMap: 'http://example.org/M', reason: 'a relative IRI term map needs a base IRI' },
    ]);
    const withBase = accepted(await readR2rml('http://example.org/dir/', bytesOf(doc)));
    const lifted = liftOf(materializeR2rml(withBase, [{ name: 'T', rows: [{ Name: 'Alice' }] }]));
    expect(lifted.triples).toEqual(['<http://example.org/dir/Alice> <http://example.org/p> "o" .']);
  });

  it('skips sqlQuery, graph maps, referencing objects, blank nodes and missing tables with reasons', async () => {
    const doc =
      HEAD +
      `
<http://example.org/Sql>
  rr:logicalTable [ rr:sqlQuery "SELECT 1" ] ;
  rr:subjectMap [ rr:constant ex:S ] .
<http://example.org/Graph>
  rr:logicalTable [ rr:tableName "T" ] ;
  rr:subjectMap [ rr:constant ex:S ; rr:graph ex:g ] .
<http://example.org/PomGraph>
  rr:logicalTable [ rr:tableName "T" ] ;
  rr:subjectMap [ rr:constant ex:S ] ;
  rr:predicateObjectMap [ rr:predicate ex:p ; rr:object ex:o ; rr:graph ex:g ] .
<http://example.org/Ref>
  rr:logicalTable [ rr:tableName "T" ] ;
  rr:subjectMap [ rr:constant ex:S ] ;
  rr:predicateObjectMap [ rr:predicate ex:p ; rr:objectMap [ rr:parentTriplesMap ex:Other ] ] .
<http://example.org/Blank>
  rr:logicalTable [ rr:tableName "T" ] ;
  rr:subjectMap [ rr:constant ex:S ; rr:termType rr:BlankNode ] .
<http://example.org/Missing>
  rr:logicalTable [ rr:tableName "\\"Absent\\"" ] ;
  rr:subjectMap [ rr:constant ex:S ] .
`;
    const reading = accepted(await readR2rml('skips.r2rml.ttl', bytesOf(doc)));
    const result = liftOf(materializeR2rml(reading, [{ name: 'T', rows: [] }]));
    expect(result.triples).toEqual([]);
    expect(result.skipped).toEqual([
      { triplesMap: 'http://example.org/Sql', reason: 'sqlQuery is not lifted' },
      { triplesMap: 'http://example.org/Graph', reason: 'graph maps are not lifted' },
      { triplesMap: 'http://example.org/PomGraph', reason: 'graph maps are not lifted' },
      {
        triplesMap: 'http://example.org/Ref',
        reason: 'referencing object maps are not lifted',
      },
      { triplesMap: 'http://example.org/Blank', reason: 'blank-node term maps are not lifted' },
      {
        triplesMap: 'http://example.org/Missing',
        reason: 'no table named "Absent" was supplied',
      },
    ]);
    const refused: R2rmlReading = { ok: false, fileName: 'bad', refusals: [] };
    expect(materializeR2rml(refused, [])).toEqual({
      ok: false,
      reason: 'the reading did not decode',
    });
  });
});

describe('readR2rmlTables', () => {
  it('reads CSV tables from file names and content, including header-only tables', async () => {
    expect(await readR2rmlTables([])).toEqual({ ok: true, tables: [] });
    const csv = bytesOf('Name,City\nAlice,Paris\nBob,London\n');
    const content = await readR2rmlTables([
      { fileName: 'dir/Student.CSV', bytes: csv },
      { fileName: 'other/Plain', bytes: csv },
      { fileName: 'empty.csv', bytes: bytesOf('Name,City\n') },
    ]);
    expect(content).toEqual({
      ok: true,
      tables: [
        {
          name: 'Student',
          rows: [
            { Name: 'Alice', City: 'Paris' },
            { Name: 'Bob', City: 'London' },
          ],
        },
        {
          name: 'Plain',
          rows: [
            { Name: 'Alice', City: 'Paris' },
            { Name: 'Bob', City: 'London' },
          ],
        },
        { name: 'empty', rows: [] },
      ],
    });
  });

  it('returns refusals for undecodable or non-CSV uploads and throws on a blank file name', async () => {
    const empty = await readR2rmlTables([{ fileName: 'bad.csv', bytes: new Uint8Array() }]);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.refusals.length).toBeGreaterThan(0);
    const tsv = await readR2rmlTables([{ fileName: 't.tsv', bytes: bytesOf('A\tB\n1\t2\n') }]);
    expect(tsv).toEqual({
      ok: false,
      refusals: [{ reason: 'unsupported-format', detail: 'table "t.tsv" decoded as tsv, not csv' }],
    });
    await expect(
      readR2rmlTables([{ fileName: '  ', bytes: bytesOf('A,B\n1,2\n') }]),
    ).rejects.toThrow('readR2rmlTables needs a non-blank file name');
  });
});
