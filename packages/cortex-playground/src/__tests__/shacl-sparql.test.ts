/**
 * SHACL-SPARQL and SHACL-AF over the playground's Oxigraph `QueryPort`: pre-bound focus nodes
 * injected as marker triples, `$PATH` substitution, failure rows, `sh:Rule` inference under the
 * `sh:Rules` entailment regime, RDFS entailment, and the failures surfaced through `/api/validate`
 * and the HTML report.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { iri, literal, type Quad, type Term } from '@agentix-e/cortex-core/ontology';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import { injectBindings, sparqlQueryPort } from '../node/sparql-engine.js';
import type { CapabilityTile } from '../index.js';
import { readValidation, readValidationReport } from '../validation.js';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

const BOUNDARY = 'shacl-sparql-boundary';
const roots: string[] = [];
const servers: RunningPlayground[] = [];

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'write value gate',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

function rawForm(...parts: string[]): string {
  return parts.join('') + `--${BOUNDARY}--\r\n`;
}

function rawPart(name: string, content: string, fileName?: string): string {
  const disposition = `Content-Disposition: form-data; name="${name}"${
    fileName === undefined ? '' : `; filename="${fileName}"`
  }`;
  return `--${BOUNDARY}\r\n${disposition}\r\n\r\n${content}\r\n`;
}

describe('injectBindings', () => {
  it('returns the query and data untouched when no bindings are given', () => {
    const query = 'SELECT ?x WHERE { ?x ?p ?o }';
    expect(injectBindings(query, {}, [])).toEqual({ ok: true, query, quads: [] });
  });

  it('appends one marker quad per binding and joins it into the WHERE group', () => {
    const prepared = injectBindings(
      'SELECT ?this ?p WHERE { ?this ?p ?o }',
      { this: iri('http://example.org/alice'), label: literal('x') },
      [],
    );
    expect(prepared).toEqual({
      ok: true,
      query:
        'SELECT ?this ?p WHERE { ?__cortex_prebound <urn:cortex:prebound:label> ?label . ' +
        '?__cortex_prebound <urn:cortex:prebound:this> ?this .  ?this ?p ?o }',
      quads: [
        {
          s: iri('urn:cortex:prebound:token'),
          p: iri('urn:cortex:prebound:label'),
          o: literal('x'),
        },
        {
          s: iri('urn:cortex:prebound:token'),
          p: iri('urn:cortex:prebound:this'),
          o: iri('http://example.org/alice'),
        },
      ],
    });
  });

  it('refuses the reserved marker variable, an invalid variable name and a query with no group', () => {
    expect(
      injectBindings(
        'SELECT ?this WHERE { ?__cortex_prebound ?p ?o }',
        { this: iri('http://example.org/alice') },
        [],
      ),
    ).toEqual({
      ok: false,
      code: 'bindings',
      detail: 'the query uses the reserved variable name __cortex_prebound',
    });
    expect(
      injectBindings('SELECT ?x WHERE { ?x ?p ?o }', { 'bad-name': iri('http://x/') }, []),
    ).toEqual({
      ok: false,
      code: 'bindings',
      detail: 'binding name "bad-name" is not a SPARQL variable',
    });
    expect(injectBindings('SELECT *', { this: iri('http://x/') }, [])).toEqual({
      ok: false,
      code: 'bindings',
      detail: 'the query has no group pattern to carry pre-bindings',
    });
  });

  it('finds the brace after comments, quoted strings, long strings and IRIs, and falls back to the first group', () => {
    const expected = '?__cortex_prebound <urn:cortex:prebound:this> ?this .';
    for (const query of [
      'SELECT ?this WHERE { # } and { and "\'"\n ?this ?p ?o }',
      'SELECT ("{" AS ?a) ?this WHERE { ?this ?p ?o }',
      "SELECT ?this WHERE { ?this ?p ?o . BIND('{' AS ?b) BIND(\"\"\"{\"\"\" AS ?c) BIND('''{''' AS ?d) }",
      'SELECT ?this WHERE { ?this ?p ?o . FILTER (1 < 2 || !("x" = \'{\')) }',
      'SELECT ?this { ?this ?p ?o }',
      'SELECT ?this WHERE { ?this ?p ?o } # WHERE { unrelated }',
    ]) {
      const prepared = injectBindings(query, { this: iri('http://example.org/alice') }, []);
      if (!prepared.ok) throw new Error(prepared.detail);
      expect(prepared.query).toContain(expected);
      expect(prepared.query.indexOf(expected)).toBeGreaterThan(query.indexOf('{'));
      expect(prepared.quads).toHaveLength(1);
    }
  });

  it('carries blank node and literal bindings into the marker quad', () => {
    const blank: Term = { kind: 'blank', label: 'focus' };
    const data: Quad[] = [];
    const prepared = injectBindings(
      'SELECT ?this WHERE { ?this ?p ?o }',
      { this: blank, value: literal('42') },
      data,
    );
    if (!prepared.ok) throw new Error(prepared.detail);
    expect(prepared.quads).toEqual([
      {
        s: iri('urn:cortex:prebound:token'),
        p: iri('urn:cortex:prebound:this'),
        o: blank,
      },
      {
        s: iri('urn:cortex:prebound:token'),
        p: iri('urn:cortex:prebound:value'),
        o: literal('42'),
      },
    ]);
  });
});

describe('sparqlQueryPort bindings', () => {
  const data: Quad[] = [
    {
      s: iri('http://example.org/alice'),
      p: iri('http://example.org/name'),
      o: literal('Alice'),
    },
    {
      s: iri('http://example.org/bob'),
      p: iri('http://example.org/name'),
      o: literal('Bob'),
    },
    {
      s: { kind: 'blank', label: 'b1' },
      p: iri('http://example.org/name'),
      o: literal('Blank'),
    },
  ];

  it('restricts a SELECT to the pre-bound subject for IRI, blank node and literal bindings', () => {
    const byIri = sparqlQueryPort({
      query: 'SELECT ?this ?name WHERE { ?this <http://example.org/name> ?name }',
      data,
      bindings: { this: iri('http://example.org/alice') },
    });
    expect(byIri.ok).toBe(true);
    if (!byIri.ok || byIri.kind !== 'select') throw new Error('expected a select answer');
    expect(byIri.rows).toHaveLength(1);
    expect(byIri.rows[0]?.['this']).toEqual(iri('http://example.org/alice'));
    expect(byIri.rows[0]?.['name']).toEqual(literal('Alice'));

    const byBlank = sparqlQueryPort({
      query: 'SELECT ?this ?name WHERE { ?this <http://example.org/name> ?name }',
      data,
      bindings: { this: { kind: 'blank', label: 'b1' } },
    });
    expect(byBlank.ok).toBe(true);
    if (!byBlank.ok || byBlank.kind !== 'select') throw new Error('expected a select answer');
    expect(byBlank.rows).toHaveLength(1);
    expect(byBlank.rows[0]?.['name']).toEqual(literal('Blank'));

    const byLiteral = sparqlQueryPort({
      query: 'SELECT ?this WHERE { ?this <http://example.org/name> ?name }',
      data,
      bindings: { name: literal('Bob') },
    });
    expect(byLiteral.ok).toBe(true);
    if (!byLiteral.ok || byLiteral.kind !== 'select') throw new Error('expected a select answer');
    expect(byLiteral.rows).toHaveLength(1);
    expect(byLiteral.rows[0]?.['this']).toEqual(iri('http://example.org/bob'));
  });
});

describe('sparqlQueryPort base graph', () => {
  const subject = iri('http://example.org/a');
  const predicate = iri('http://example.org/p');
  const base: Quad[] = [{ s: subject, p: predicate, o: literal('asserted') }];
  const evaluation: Quad[] = [...base, { s: subject, p: predicate, o: literal('inferred') }];

  it('answers GRAPH <urn:graph:base> from the base graph and the default graph from the evaluation graph', () => {
    const fromBase = sparqlQueryPort({
      query: 'SELECT ?o WHERE { GRAPH <urn:graph:base> { ?s <http://example.org/p> ?o } }',
      data: evaluation,
      base,
    });
    expect(fromBase.ok).toBe(true);
    if (!fromBase.ok || fromBase.kind !== 'select') throw new Error('expected a select answer');
    expect(fromBase.rows.map((row) => row['o'])).toEqual([literal('asserted')]);

    const fromDefault = sparqlQueryPort({
      query: 'SELECT ?o WHERE { ?s <http://example.org/p> ?o }',
      data: evaluation,
      base,
    });
    expect(fromDefault.ok).toBe(true);
    if (!fromDefault.ok || fromDefault.kind !== 'select')
      throw new Error('expected a select answer');
    expect(fromDefault.rows).toHaveLength(2);
  });

  it('leaves urn:graph:base empty when no base graph is supplied', () => {
    const answer = sparqlQueryPort({
      query: 'SELECT ?o WHERE { GRAPH <urn:graph:base> { ?s <http://example.org/p> ?o } }',
      data: evaluation,
    });
    expect(answer.ok).toBe(true);
    if (!answer.ok || answer.kind !== 'select') throw new Error('expected a select answer');
    expect(answer.rows).toEqual([]);
  });
});

describe('SHACL-SPARQL over the playground query port', () => {
  it('maps a SPARQL constraint result onto focus, path, value, message and edge', async () => {
    const shapes = [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      'ex:PersonShape a sh:NodeShape ;',
      '  sh:targetClass ex:Person ;',
      '  sh:sparql [',
      '    sh:select """',
      '      SELECT ?this ?value ?path ?message WHERE {',
      '        ?this <http://example.org/age> ?value .',
      '        FILTER (?value < 18)',
      '        BIND (<http://example.org/age> AS ?path)',
      '        BIND ("too young" AS ?message)',
      '      }',
      '    """ ;',
      '  ] .',
      '',
    ].join('\n');
    const data = '@prefix ex: <http://example.org/> .\nex:alice a ex:Person ; ex:age 15 .\n';
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.conforms).toBe(false);
    expect(reading.failures).toBeUndefined();
    expect(reading.results).toEqual([
      {
        focus: 'http://example.org/alice',
        path: 'http://example.org/age',
        value: '"15"^^http://www.w3.org/2001/XMLSchema#integer',
        component: 'sh:SPARQLConstraintComponent',
        severity: 'Violation',
        sourceShape: 'I<http://example.org/PersonShape>',
        message: 'too young',
      },
    ]);
  });

  it('substitutes a property shape path for $PATH and fails cleanly without a query port', async () => {
    const shapes = [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      'ex:PersonShape a sh:NodeShape ;',
      '  sh:targetClass ex:Person ;',
      '  sh:property ex:OldShape .',
      'ex:OldShape a sh:PropertyShape ;',
      '  sh:path ex:age ;',
      '  sh:sparql [ sh:select "SELECT ?this ?value WHERE { $this $PATH ?value . FILTER (?value > 100) }" ] .',
      '',
    ].join('\n');
    const data = '@prefix ex: <http://example.org/> .\nex:alice a ex:Person ; ex:age 120 .\n';
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.conforms).toBe(false);
    expect(reading.results).toEqual([
      {
        focus: 'http://example.org/alice',
        path: 'http://example.org/age',
        value: '"120"^^http://www.w3.org/2001/XMLSchema#integer',
        component: 'sh:SPARQLConstraintComponent',
        severity: 'Violation',
        sourceShape: 'I<http://example.org/OldShape>',
      },
    ]);

    const withoutPort = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes) },
      { fileName: 'data.ttl', bytes: enc(data) },
    );
    expect(withoutPort.ok).toBe(true);
    if (!withoutPort.ok) return;
    expect(withoutPort.conforms).toBe(false);
    expect(withoutPort.failures).toEqual([
      'sh:sparql on I<http://example.org/OldShape> was not evaluated: no query port is bound',
    ]);
  });

  it('turns a row carrying ?failure true into a failure and reports a conforming query as no result', async () => {
    const shapes = [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      'ex:PersonShape a sh:NodeShape ;',
      '  sh:targetClass ex:Person ;',
      '  sh:sparql [ sh:select "SELECT ?this ?failure WHERE { ?this a <http://example.org/Person> . BIND (true AS ?failure) }" ] .',
      '',
    ].join('\n');
    const data = '@prefix ex: <http://example.org/> .\nex:alice a ex:Person .\n';
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.conforms).toBe(false);
    expect(reading.results).toEqual([]);
    expect(reading.failures).toEqual([
      'sh:sparql on I<http://example.org/PersonShape> reported a failure for I<http://example.org/alice>',
    ]);

    const quiet = [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      'ex:PersonShape a sh:NodeShape ;',
      '  sh:targetClass ex:Person ;',
      '  sh:sparql [ sh:select "SELECT ?this WHERE { ?this <http://example.org/never> ?o }" ] .',
      '',
    ].join('\n');
    const clean = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(quiet) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(clean.ok).toBe(true);
    if (!clean.ok) return;
    expect(clean.conforms).toBe(true);
    expect(clean.results).toEqual([]);
    expect(clean.failures).toBeUndefined();
  });
});

describe('SHACL-AF custom targets over the playground query port', () => {
  const data = [
    '@prefix ex: <http://example.org/> .',
    'ex:alice a ex:Person ; ex:age 15 ; ex:bornIn ex:Germany .',
    'ex:bob a ex:Person ; ex:age 30 ; ex:bornIn ex:Germany .',
    'ex:carol a ex:Person ; ex:age 12 ; ex:bornIn ex:France .',
    '',
  ].join('\n');

  it('selects focus nodes with a sh:SPARQLTarget over Oxigraph', async () => {
    const shapes = [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      'ex:UnderageShape a sh:NodeShape ;',
      '  sh:target [',
      '    a sh:SPARQLTarget ;',
      '    sh:select "SELECT ?this WHERE { ?this <http://example.org/age> ?age . FILTER (?age < 18) }" ;',
      '  ] ;',
      '  sh:class ex:Adult .',
      '',
    ].join('\n');
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.conforms).toBe(false);
    expect(reading.failures).toBeUndefined();
    expect(reading.results.map((result) => result.focus)).toEqual([
      'http://example.org/alice',
      'http://example.org/carol',
    ]);
  });

  it('pre-binds a sh:SPARQLTargetType parameter over Oxigraph', async () => {
    const shapes = [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      'ex:ByCountryTarget a sh:SPARQLTargetType ;',
      '  sh:parameter [ sh:path ex:country ] ;',
      '  sh:select "SELECT ?this WHERE { ?this <http://example.org/bornIn> $country }" .',
      'ex:GermanShape a sh:NodeShape ;',
      '  sh:target [ a ex:ByCountryTarget ; ex:country ex:Germany ] ;',
      '  sh:class ex:Citizen .',
      '',
    ].join('\n');
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.conforms).toBe(false);
    expect(reading.failures).toBeUndefined();
    expect(reading.results.map((result) => result.focus)).toEqual([
      'http://example.org/alice',
      'http://example.org/bob',
    ]);
  });
});

describe('SHACL-AF annotation properties over the playground query port', () => {
  const shapes = [
    '@prefix sh: <http://www.w3.org/ns/shacl#> .',
    '@prefix ex: <http://example.org/> .',
    'ex:PersonShape a sh:NodeShape ;',
    '  sh:targetClass ex:Person ;',
    '  sh:sparql [',
    '    sh:resultAnnotation [ sh:annotationProperty ex:age ; sh:annotationVarName "age" ] ;',
    '    sh:resultAnnotation [ sh:annotationProperty ex:source ; sh:annotationValue "unit test" ] ;',
    '    sh:select """',
    '      SELECT ?this ?age WHERE {',
    '        ?this <http://example.org/age> ?age .',
    '        FILTER (?age < 18)',
    '      }',
    '    """ ;',
    '  ] .',
    '',
  ].join('\n');
  const data = '@prefix ex: <http://example.org/> .\nex:alice a ex:Person ; ex:age 15 .\n';

  it('carries a bound variable and a default onto the result row', async () => {
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.conforms).toBe(false);
    expect(reading.failures).toBeUndefined();
    expect(reading.results).toEqual([
      {
        focus: 'http://example.org/alice',
        value: 'http://example.org/alice',
        component: 'sh:SPARQLConstraintComponent',
        severity: 'Violation',
        sourceShape: 'I<http://example.org/PersonShape>',
        annotations: [
          {
            property: 'http://example.org/age',
            value: '"15"^^http://www.w3.org/2001/XMLSchema#integer',
          },
          { property: 'http://example.org/source', value: '"unit test"' },
        ],
      },
    ]);
  });

  it('writes the annotation triples into the exported report graph', async () => {
    const exported = await readValidationReport(
      { fileName: 'shapes.ttl', bytes: enc(shapes) },
      { fileName: 'data.ttl', bytes: enc(data) },
      'turtle',
      undefined,
      sparqlQueryPort,
    );
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.text).toContain('http://example.org/age');
    expect(exported.text).toContain('unit test');
    expect(exported.text).toContain('sh:ValidationResult');
  });
});

describe('SHACL-AF rules and entailment over the playground query port', () => {
  const shapes = (entailment: string): string =>
    [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      `ex:Graph <http://www.w3.org/ns/shacl#entailment> ${entailment} .`,
      'ex:PersonShape a sh:NodeShape ;',
      '  sh:targetClass ex:Person ;',
      '  sh:rule [',
      '    a sh:SPARQLRule ;',
      '    sh:construct """',
      '      CONSTRUCT { ?this <http://example.org/name> "unknown" }',
      '      WHERE { FILTER NOT EXISTS { ?this <http://example.org/name> ?n } }',
      '    """ ;',
      '  ] ;',
      '  sh:property ex:NameShape .',
      'ex:NameShape a sh:PropertyShape ;',
      '  sh:path ex:name ;',
      '  sh:minCount 1 .',
      '',
    ].join('\n');
  const data = '@prefix ex: <http://example.org/> .\nex:bob a ex:Person .\n';

  it('infers triples with sh:rule only under sh:entailment sh:Rules', async () => {
    const withRules = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes('sh:Rules')) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(withRules.ok).toBe(true);
    if (!withRules.ok) return;
    expect(withRules.conforms).toBe(true);
    expect(withRules.results).toEqual([]);
    expect(withRules.failures).toBeUndefined();

    const withoutRules = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes('sh:Rules')) },
      { fileName: 'data.ttl', bytes: enc(data) },
    );
    expect(withoutRules.ok).toBe(true);
    if (!withoutRules.ok) return;
    expect(withoutRules.conforms).toBe(false);
    expect(withoutRules.failures).toEqual([
      'sh:rule on I<http://example.org/PersonShape> was not executed: no query port is bound',
    ]);

    const simple = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(shapes('<http://www.w3.org/ns/entailment/Simple>')) },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(simple.ok).toBe(true);
    if (!simple.ok) return;
    expect(simple.conforms).toBe(false);
    expect(simple.results).toHaveLength(1);
    expect(simple.failures).toBeUndefined();
  });

  it('reports an unsupported entailment regime as a failure', async () => {
    const reading = await readValidation(
      {
        fileName: 'shapes.ttl',
        bytes: enc(shapes('<http://www.w3.org/ns/entailment/OWL-Direct>')),
      },
      { fileName: 'data.ttl', bytes: enc(data) },
      undefined,
      sparqlQueryPort,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.conforms).toBe(false);
    expect(reading.failures).toEqual([
      'sh:entailment regime http://www.w3.org/ns/entailment/OWL-Direct is not supported',
    ]);
  });

  it('applies RDFS entailment through sh:entailment', async () => {
    const rdfsShapes = [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
      'ex:Graph <http://www.w3.org/ns/shacl#entailment> <http://www.w3.org/ns/entailment/RDFS> .',
      'ex:PersonShape a sh:NodeShape ;',
      '  sh:targetClass ex:Person ;',
      '  sh:property ex:NameShape .',
      'ex:NameShape a sh:PropertyShape ;',
      '  sh:path ex:name ;',
      '  sh:minCount 1 .',
      '',
    ].join('\n');
    const rdfsData =
      '@prefix ex: <http://example.org/> .\n' +
      '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n' +
      'ex:fullName rdfs:subPropertyOf ex:name .\n' +
      'ex:bob a ex:Person ; ex:fullName "Bob" .\n';
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: enc(rdfsShapes) },
      { fileName: 'data.ttl', bytes: enc(rdfsData) },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.conforms).toBe(true);
    expect(reading.results).toEqual([]);
    expect(reading.failures).toBeUndefined();
  });
});

describe('validation routes surface failed checks', () => {
  it('returns failures from /api/validate and prints them on the HTML report page', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cortex-shacl-sparql-'));
    roots.push(root);
    const server = await startPlaygroundServer({
      tiles: [tile()],
      approvalKey: 'shacl-sparql-key',
      store: openQueueFile(join(root, 'queue.json')),
    });
    servers.push(server);

    const shapes = [
      '@prefix sh: <http://www.w3.org/ns/shacl#> .',
      '@prefix ex: <http://example.org/> .',
      'ex:PersonShape a sh:NodeShape ;',
      '  sh:targetClass ex:Person ;',
      '  sh:sparql [ sh:select "SELECT ?this WHERE { FILTER (?this = 1) } MINUS { }" ] .',
      '',
    ].join('\n');
    const data = '@prefix ex: <http://example.org/> .\nex:alice a ex:Person .\n';
    const body = rawForm(
      rawPart('shapes', shapes, 'shapes.ttl'),
      rawPart('data', data, 'data.ttl'),
    );

    const json = await fetch(`${server.url}/api/validate`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
      body,
    });
    expect(json.status).toBe(200);
    const payload = (await json.json()) as {
      validation: { ok: boolean; conforms: boolean; failures?: string[]; results: unknown[] };
    };
    expect(payload.validation.ok).toBe(true);
    expect(payload.validation.conforms).toBe(false);
    expect(payload.validation.results).toEqual([]);
    expect(payload.validation.failures).toEqual([
      'sh:sparql on I<http://example.org/PersonShape>: the query contains a MINUS clause',
    ]);

    const html = await fetch(`${server.url}/validate`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
      body,
    });
    expect(html.status).toBe(200);
    const page = await html.text();
    expect(page).toContain(
      '<h2>Failed checks</h2><ul class="pg-failures">' +
        '<li class="pg-failure-row"><code>sh:sparql on I&lt;http://example.org/PersonShape&gt;: ' +
        'the query contains a MINUS clause</code></li></ul>',
    );
    expect(page).toContain('1 check(s) could not be executed.');
  });
});

describe('query form, refusal and pre-binding scanner edges', () => {
  it('refuses a query with no query form keyword', () => {
    expect(sparqlQueryPort({ query: 'just words', data: [] })).toEqual({
      ok: false,
      code: 'unsupported',
      detail: 'the query form must be SELECT, ASK or CONSTRUCT',
    });
  });

  it('refuses a pre-binding the port cannot inject', () => {
    expect(
      sparqlQueryPort({
        query: 'SELECT ?this WHERE { ?this ?p ?o }',
        data: [],
        bindings: { 'bad-name': iri('http://x/') },
      }),
    ).toEqual({
      ok: false,
      code: 'bindings',
      detail: 'binding name "bad-name" is not a SPARQL variable',
    });
  });

  it('projects a SELECT whose projection runs into the opening brace', () => {
    const answer = sparqlQueryPort({
      query: 'SELECT ?this{ ?this <http://example.org/name> ?o }',
      data: [
        { s: iri('http://example.org/alice'), p: iri('http://example.org/name'), o: literal('A') },
      ],
    });
    expect(answer.ok).toBe(true);
    if (!answer.ok || answer.kind !== 'select') return;
    expect(answer.variables).toEqual(['this']);
    expect(answer.rows).toHaveLength(1);
  });

  it('scans past an escaped quote, an unterminated long string and a second WHERE', () => {
    const thisTerm = iri('http://example.org/alice');
    const escaped = injectBindings(
      'SELECT ?this WHERE { ?this ?p "a\\b" }',
      { this: thisTerm },
      [],
    );
    expect(escaped.ok).toBe(true);
    if (escaped.ok) expect(escaped.query).toContain('<urn:cortex:prebound:this> ?this .');

    const longQuote = '"'.repeat(3);
    const open = injectBindings(
      'SELECT ?this WHERE { ?this ?p ' + longQuote + 'abc',
      { this: thisTerm },
      [],
    );
    expect(open.ok).toBe(true);

    const nested = injectBindings(
      'SELECT ?this WHERE { { SELECT ?this WHERE { ?this ?p ?o } } }',
      { this: thisTerm },
      [],
    );
    if (!nested.ok) throw new Error(nested.detail);
    const joins =
      nested.query.split('?__cortex_prebound <urn:cortex:prebound:this> ?this .').length - 1;
    // One join for the outer WHERE group and one for the subselect's WHERE group; the braces of
    // `{ SELECT ... }` itself cannot hold a triple pattern and are skipped.
    expect(joins).toBe(2);
  });
});
