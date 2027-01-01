/**
 * SHACL 1.2 inference readings: the rules a shapes graph declares, the derivation trace of the
 * execution, the named refusals of both uploads, and the two-upload reader over real RDF syntaxes.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { iri } from '@agentix-e/cortex-core/ontology';
import type { QueryPort } from '@agentix-e/cortex-core/ontology';

import { inferenceOf, keyText, readInference } from '../index.js';
import type { ValidationInput } from '../index.js';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const SHAPES_TTL = [
  '@prefix sh: <http://www.w3.org/ns/shacl#> .',
  '@prefix ex: <http://example.org/> .',
  '@prefix shnex: <http://www.w3.org/ns/shacl-node-expr#> .',
  'ex:Shape a sh:NodeShape ;',
  '  sh:targetNode ex:alice ;',
  '  sh:rule ex:r .',
  'ex:r a sh:TripleRule ;',
  '  sh:predicate ex:derived ;',
  '  sh:object [ shnex:pathValues ex:source ] .',
  '',
].join('\n');

const DATA_TTL = '@prefix ex: <http://example.org/> .\nex:alice ex:source ex:x .\n';

function emptyInput(fileName: string): ValidationInput {
  return { fileName, formatId: 'turtle', chunks: [] };
}

function rowChunk(): NormalisedChunk {
  return { id: 'r', kind: 'row', span: { start: 0, end: 1 }, text: '1', cells: { a: '1' } };
}

describe('keyText', () => {
  it('unwraps an IRI key, labels a blank node and leaves literal and triple keys verbatim', () => {
    expect(keyText('I<http://example.org/r>')).toBe('http://example.org/r');
    expect(keyText('B_:b0')).toBe('_:b0');
    expect(keyText('L"a"^^<http://www.w3.org/2001/XMLSchema#string>')).toBe(
      'L"a"^^<http://www.w3.org/2001/XMLSchema#string>',
    );
    expect(keyText('T(<<I<a> I<b> I<c>>>)')).toBe('T(<<I<a> I<b> I<c>>>)');
  });
});

describe('inferenceOf', () => {
  it('refuses shapes and data inputs that fold to nothing or to a table, naming the file', () => {
    expect(inferenceOf(emptyInput('s.ttl'), emptyInput('d.ttl'))).toEqual({
      ok: false,
      shapesFileName: 's.ttl',
      dataFileName: 'd.ttl',
      refusals: [
        {
          reason: 'shapes-not-a-graph',
          detail: 'shapes (s.ttl) decoded as turtle chunks that are not RDF triples',
        },
      ],
    });
    expect(
      inferenceOf(
        {
          fileName: 's.ttl',
          formatId: 'turtle',
          chunks: [
            {
              id: 's',
              kind: 'symbol',
              span: { start: 0, end: 1 },
              text: 'x',
              labels: {
                subject: 'http://example.org/Shape',
                predicate: RDF_TYPE,
                objectKind: 'iri',
                object: 'http://www.w3.org/ns/shacl#NodeShape',
              },
            },
          ],
        },
        { fileName: 'd.ttl', formatId: 'csv', chunks: [rowChunk()] },
      ),
    ).toEqual({
      ok: false,
      shapesFileName: 's.ttl',
      dataFileName: 'd.ttl',
      refusals: [
        {
          reason: 'data-not-a-graph',
          detail: 'data (d.ttl) decoded as csv chunks that are not RDF triples',
        },
      ],
    });
  });

  it('reports a shapes graph with no rule as an accepted empty derivation', () => {
    const reading = inferenceOf(
      {
        fileName: 's.ttl',
        formatId: 'turtle',
        chunks: [
          {
            id: 's',
            kind: 'symbol',
            span: { start: 0, end: 1 },
            text: 'x',
            labels: {
              subject: 'http://example.org/Shape',
              predicate: RDF_TYPE,
              objectKind: 'iri',
              object: 'http://www.w3.org/ns/shacl#NodeShape',
            },
          },
        ],
      },
      {
        fileName: 'd.ttl',
        formatId: 'turtle',
        chunks: [
          {
            id: 't',
            kind: 'symbol',
            span: { start: 0, end: 1 },
            text: 'x',
            labels: {
              subject: 'http://example.org/alice',
              predicate: 'http://example.org/source',
              objectKind: 'iri',
              object: 'http://example.org/x',
            },
          },
        ],
      },
    );
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.ruleCount).toBe(0);
      expect(reading.rules).toEqual([]);
      expect(reading.applications).toEqual([]);
      expect(reading.layers).toEqual([]);
      expect(reading.inferred).toEqual([]);
      expect(reading.failures).toEqual([]);
    }
  });
});

describe('readInference', () => {
  it('projects the rules and the per-application trace of a TripleRule derivation', async () => {
    const reading = await readInference(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
    );
    const triple = 'http://example.org/alice http://example.org/derived http://example.org/x .';
    expect(reading).toEqual({
      ok: true,
      tenant: 'portal',
      shapesFileName: 'shapes.ttl',
      dataFileName: 'data.ttl',
      shapesFormat: 'turtle',
      dataFormat: 'turtle',
      ruleCount: 1,
      ruleSetCount: 0,
      rules: [
        {
          id: 'http://example.org/r',
          kind: 'triple',
          layer: 0,
          order: 0,
          once: false,
          conditions: [],
          expectedPredicates: [],
        },
      ],
      ignored: [],
      layers: [0],
      inferred: [triple],
      derived: [],
      temporary: [],
      applications: [
        {
          rule: 'http://example.org/r',
          layer: 0,
          order: 0,
          pass: 0,
          once: false,
          focus: 'http://example.org/alice',
          added: [triple],
        },
        {
          rule: 'http://example.org/r',
          layer: 0,
          order: 0,
          pass: 1,
          once: false,
          focus: 'http://example.org/alice',
          added: [],
        },
      ],
      failures: [],
    });
  });

  it('lists a run-once rule with its derived triples and reports the missing query port', async () => {
    const reading = await readInference(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          [
            '@prefix sh: <http://www.w3.org/ns/shacl#> .',
            '@prefix ex: <http://example.org/> .',
            'ex:Shape a sh:NodeShape ;',
            '  sh:targetNode ex:alice ;',
            '  sh:property ex:PS ;',
            '  sh:rule ex:r .',
            'ex:PS a sh:PropertyShape ;',
            '  sh:path ex:area ;',
            '  sh:values 10 .',
            'ex:r a sh:SPARQLRule ;',
            '  sh:runOnce true ;',
            '  sh:expectedPredicate ex:area ;',
            '  sh:construct "CONSTRUCT { } WHERE { }" .',
            '',
          ].join('\n'),
        ),
      },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.rules).toEqual([
      {
        id: 'http://example.org/r',
        kind: 'sparql',
        layer: 0,
        order: 0,
        once: true,
        conditions: [],
        expectedPredicates: ['http://example.org/area'],
      },
    ]);
    expect(reading.derived).toEqual([
      'http://example.org/alice http://example.org/area "10"^^http://www.w3.org/2001/XMLSchema#integer .',
    ]);
    expect(reading.inferred).toEqual([]);
    expect(reading.applications).toEqual([
      {
        rule: 'http://example.org/r',
        layer: 0,
        order: 0,
        pass: null,
        once: true,
        focus: 'http://example.org/alice',
        added: [],
      },
    ]);
    expect(reading.failures.join('\n')).toContain('no query port is bound');
  });

  it('reads a sh:JSRule with kind js and reports the missing JavaScript port', async () => {
    const reading = await readInference(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          [
            '@prefix sh: <http://www.w3.org/ns/shacl#> .',
            '@prefix ex: <http://example.org/> .',
            '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
            'ex:Shape a sh:NodeShape ;',
            '  sh:targetNode ex:alice ;',
            '  sh:rule ex:r .',
            'ex:r a sh:JSRule ;',
            '  sh:jsFunctionName "computeArea" ;',
            '  sh:jsLibrary [ sh:jsLibraryURL "https://example.org/rule.js"^^xsd:anyURI ] .',
            '',
          ].join('\n'),
        ),
      },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.rules).toEqual([
      {
        id: 'http://example.org/r',
        kind: 'js',
        layer: 0,
        order: 0,
        once: false,
        conditions: [],
        expectedPredicates: [],
      },
    ]);
    expect(reading.inferred).toEqual([]);
    expect(reading.failures).toEqual([
      'sh:rule on I<http://example.org/Shape> was not executed: no JavaScript port is bound',
    ]);
  });

  it('lists a rule the engine cannot run with its problem and applies nothing', async () => {
    const reading = await readInference(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          [
            '@prefix sh: <http://www.w3.org/ns/shacl#> .',
            '@prefix ex: <http://example.org/> .',
            'ex:Shape a sh:NodeShape ;',
            '  sh:targetNode ex:alice ;',
            '  sh:rule ex:r .',
            'ex:r a sh:SPARQLRule ;',
            '  sh:ruleProcessor ex:p ;',
            '  sh:construct "CONSTRUCT { } WHERE { }" .',
            '',
          ].join('\n'),
        ),
      },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.rules[0]?.problem).toContain('sh:ruleProcessor');
    expect(reading.failures.join('\n')).toContain('sh:ruleProcessor');
    expect(reading.applications).toEqual([]);
  });

  it('lists every rule once, sorted by layer, then order, then id', async () => {
    const reading = await readInference(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          [
            '@prefix sh: <http://www.w3.org/ns/shacl#> .',
            '@prefix ex: <http://example.org/> .',
            'ex:S1 a sh:NodeShape ; sh:targetNode ex:alice ; sh:rule ex:r1 ; sh:rule ex:r2 .',
            'ex:S2 a sh:NodeShape ; sh:targetNode ex:bob ; sh:rule ex:r1 .',
            'ex:r1 a sh:TripleRule ; sh:layer 1 ; sh:order 2 ;',
            '  sh:predicate ex:p ; sh:object ex:o .',
            'ex:r2 a sh:TripleRule ; sh:layer 0 ; sh:order 1 ;',
            '  sh:predicate ex:p ; sh:object ex:o .',
            'ex:r3 a sh:TripleRule ; sh:layer 0 ; sh:order 1 ;',
            '  sh:predicate ex:p ; sh:object ex:o .',
            '',
          ].join('\n'),
        ),
      },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.rules.map((rule) => rule.id)).toEqual([
      'http://example.org/r2',
      'http://example.org/r3',
      'http://example.org/r1',
    ]);
    expect(reading.ruleCount).toBe(3);
    expect(reading.layers).toEqual([0, 1]);
    const r1 = reading.applications.filter(
      (entry) => entry.rule === 'http://example.org/r1' && entry.pass === 0,
    );
    expect(r1.map((entry) => entry.focus)).toEqual([
      'http://example.org/alice',
      'http://example.org/bob',
    ]);
  });

  it('runs a SPARQL rule through the query port and reports a global rule with no focus', async () => {
    const port: QueryPort = (request) => {
      const subject = request.bindings?.['this'];
      return {
        ok: true,
        kind: 'construct',
        quads:
          subject === undefined
            ? [
                {
                  s: iri('http://example.org/g'),
                  p: iri('http://example.org/flag'),
                  o: iri('http://example.org/yes'),
                },
              ]
            : [
                {
                  s: iri('http://example.org/alice'),
                  p: iri('http://example.org/derived'),
                  o: iri('http://example.org/one'),
                },
              ],
      };
    };
    const reading = await readInference(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          [
            '@prefix sh: <http://www.w3.org/ns/shacl#> .',
            '@prefix ex: <http://example.org/> .',
            'ex:Shape a sh:NodeShape ; sh:targetNode ex:alice ; sh:rule ex:r .',
            'ex:r a sh:SPARQLRule ; sh:construct "CONSTRUCT { } WHERE { }" .',
            'ex:g a sh:SPARQLRule ; sh:construct "CONSTRUCT { } WHERE { }" .',
            '',
          ].join('\n'),
        ),
      },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
      undefined,
      port,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.failures).toEqual([]);
    expect(reading.applications).toEqual([
      {
        rule: 'http://example.org/r',
        layer: 0,
        order: 0,
        pass: 0,
        once: false,
        focus: 'http://example.org/alice',
        added: ['http://example.org/alice http://example.org/derived http://example.org/one .'],
      },
      {
        rule: 'http://example.org/g',
        layer: 0,
        order: 0,
        pass: 0,
        once: false,
        added: ['http://example.org/g http://example.org/flag http://example.org/yes .'],
      },
      {
        rule: 'http://example.org/r',
        layer: 0,
        order: 0,
        pass: 1,
        once: false,
        focus: 'http://example.org/alice',
        added: [],
      },
      {
        rule: 'http://example.org/g',
        layer: 0,
        order: 0,
        pass: 1,
        once: false,
        added: [],
      },
    ]);
  });

  it('throws on a blank file name and on a body that is not a Uint8Array', async () => {
    await expect(
      readInference(
        { fileName: ' ', bytes: encode(SHAPES_TTL) },
        { fileName: 'd.ttl', bytes: encode(DATA_TTL) },
      ),
    ).rejects.toThrow('readInference needs a non-blank file name');
    await expect(
      readInference(
        { fileName: 's.ttl', bytes: encode(SHAPES_TTL) },
        { fileName: 'd.ttl', bytes: 'not bytes' as unknown as Uint8Array },
      ),
    ).rejects.toThrow('readInference needs the file bytes as a Uint8Array');
  });

  it('returns the refusals of an upload the RDF syntax table refuses', async () => {
    const reading = await readInference(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      { fileName: 'bad.ttl', bytes: encode('@prefix ex: <http://example.org/> .\nex:a ex:b') },
    );
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.shapesFileName).toBe('shapes.ttl');
      expect(reading.dataFileName).toBe('bad.ttl');
      expect(reading.refusals[0]?.reason).toMatch(/^data: /);
    }
  });
});
