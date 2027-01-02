/**
 * SHACL validation readings: term display text, graph refusal by name, the kernel report projected
 * with its focus census, unread shape predicates, and the two-upload reader over real RDF syntaxes.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import type { Term } from '@agentix-e/cortex-core/ontology';

import {
  mergedValidationReportOf,
  readValidation,
  readValidationBatch,
  readValidationReport,
  termText,
  validationBatchOf,
  validationOf,
  validationReportOf,
} from '../index.js';
import type { BatchValidationReading, ValidationInput } from '../index.js';
import { MAX_BATCH_FILES } from '../index.js';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const XSD_INTEGER = 'http://www.w3.org/2001/XMLSchema#integer';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function errorOf(call: () => unknown): string | Promise<string> {
  try {
    const outcome = call();
    if (outcome instanceof Promise) {
      return outcome.then(
        () => {
          throw new Error('the call was expected to throw');
        },
        (error: Error) => error.message,
      );
    }
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('termText', () => {
  it('prints an IRI verbatim and a blank node as a labelled blank', () => {
    expect(termText({ kind: 'iri', value: 'http://example.org/a' })).toBe('http://example.org/a');
    expect(termText({ kind: 'blank', label: 'b0' })).toBe('_:b0');
  });

  it('quotes a literal with its language tag or datatype and omits the plain string suffix', () => {
    expect(termText({ kind: 'literal', value: 'plain', datatype: XSD_STRING })).toBe('"plain"');
    expect(
      termText({ kind: 'literal', value: 'hello', datatype: RDF_LANG_STRING, language: 'en' }),
    ).toBe('"hello"@en');
    expect(termText({ kind: 'literal', value: '1', datatype: XSD_INTEGER })).toBe(
      `"1"^^${XSD_INTEGER}`,
    );
  });

  it('prints a triple term recursively in angle brackets', () => {
    const term: Term = {
      kind: 'triple',
      subject: { kind: 'iri', value: 'http://example.org/s' },
      predicate: { kind: 'iri', value: 'http://example.org/p' },
      object: { kind: 'literal', value: 'o', datatype: XSD_STRING },
    };
    expect(termText(term)).toBe('<< http://example.org/s http://example.org/p "o" >>');
  });
});

function rowChunk(): NormalisedChunk {
  return { id: 'r', kind: 'row', span: { start: 0, end: 1 }, text: '1', cells: { a: '1' } };
}

function emptyInput(fileName: string): ValidationInput {
  return { fileName, formatId: 'turtle', chunks: [] };
}

const SHAPE_GRAPH: ValidationInput = {
  fileName: 'shapes.ttl',
  formatId: 'turtle',
  chunks: [
    {
      id: 's',
      kind: 'symbol',
      span: { start: 0, end: 1 },
      text: 'x',
      labels: {
        subject: 'http://example.org/PersonShape',
        predicate: RDF_TYPE,
        objectKind: 'iri',
        object: 'http://www.w3.org/ns/shacl#NodeShape',
      },
    },
  ],
};

describe('validationOf', () => {
  it('refuses shapes and data inputs that fold to nothing or to a table, naming the file', () => {
    expect(validationOf(emptyInput('s.ttl'), emptyInput('d.ttl'))).toEqual({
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
      validationOf(
        { fileName: 's.csv', formatId: 'csv', chunks: [rowChunk()] },
        emptyInput('d.ttl'),
      ),
    ).toEqual({
      ok: false,
      shapesFileName: 's.csv',
      dataFileName: 'd.ttl',
      refusals: [
        {
          reason: 'shapes-not-a-graph',
          detail: 'shapes (s.csv) decoded as csv chunks that are not RDF triples',
        },
      ],
    });
    expect(validationOf(SHAPE_GRAPH, emptyInput('d.ttl'))).toEqual({
      ok: false,
      shapesFileName: 'shapes.ttl',
      dataFileName: 'd.ttl',
      refusals: [
        {
          reason: 'data-not-a-graph',
          detail: 'data (d.ttl) decoded as turtle chunks that are not RDF triples',
        },
      ],
    });
    expect(
      validationOf(SHAPE_GRAPH, { fileName: 'd.csv', formatId: 'csv', chunks: [rowChunk()] }),
    ).toEqual({
      ok: false,
      shapesFileName: 'shapes.ttl',
      dataFileName: 'd.csv',
      refusals: [
        {
          reason: 'data-not-a-graph',
          detail: 'data (d.csv) decoded as csv chunks that are not RDF triples',
        },
      ],
    });
  });

  it('validates two folded graphs and reports the kernel verdict', () => {
    expect(validationOf(SHAPE_GRAPH, SHAPE_GRAPH)).toEqual({
      ok: true,
      tenant: 'portal',
      shapesFileName: 'shapes.ttl',
      dataFileName: 'shapes.ttl',
      shapesFormat: 'turtle',
      dataFormat: 'turtle',
      shapeCount: 1,
      ignored: [],
      conforms: true,
      results: [],
      focusCensus: [],
    });
  });
});

const SHAPES_BASE = [
  '@prefix sh: <http://www.w3.org/ns/shacl#> .',
  '@prefix ex: <http://example.org/> .',
  '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
  'ex:PersonShape a sh:NodeShape ;',
  '  sh:targetClass ex:Person ;',
  '  sh:property ex:NameShape ;',
  '  sh:property ex:AgeShape .',
  'ex:NameShape a sh:PropertyShape ;',
  '  sh:path ex:name ;',
  '  sh:minCount 1 ;',
  '  sh:message "a person needs a name" .',
  'ex:AgeShape a sh:PropertyShape ;',
  '  sh:path ex:age ;',
  '  sh:datatype xsd:integer ;',
  '  sh:severity sh:Warning .',
  '',
].join('\n');

const SHAPES_TTL = SHAPES_BASE.replace(
  '  sh:property ex:AgeShape .',
  '  sh:property ex:AgeShape ;\n  sh:futureComponent [ ] .',
);

const DATA_TTL = [
  '@prefix ex: <http://example.org/> .',
  'ex:alice a ex:Person ; ex:age "abc" .',
  '',
].join('\n');

describe('readValidation', () => {
  it('reports every result, the focus census and the unread shape predicates', async () => {
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
    );
    expect(reading).toEqual({
      ok: true,
      tenant: 'portal',
      shapesFileName: 'shapes.ttl',
      dataFileName: 'data.ttl',
      shapesFormat: 'turtle',
      dataFormat: 'turtle',
      shapeCount: 3,
      ignored: ['sh:futureComponent (not interpreted) on I<http://example.org/PersonShape>'],
      conforms: false,
      results: [
        {
          focus: 'http://example.org/alice',
          path: 'http://example.org/age',
          value: '"abc"',
          component: 'sh:DatatypeConstraintComponent',
          severity: 'Warning',
          sourceShape: 'I<http://example.org/AgeShape>',
        },
        {
          focus: 'http://example.org/alice',
          path: 'http://example.org/name',
          component: 'sh:MinCountConstraintComponent',
          severity: 'Violation',
          sourceShape: 'I<http://example.org/NameShape>',
          message: 'a person needs a name',
        },
      ],
      focusCensus: [{ shape: 'I<http://example.org/PersonShape>', focus: 1 }],
    });
  });

  it('reports a malformed sh:js constraint as a named failure rather than an unread predicate', async () => {
    const reading = await readValidation(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
            '@prefix ex: <http://example.org/> .\n' +
            'ex:S a sh:NodeShape ; sh:targetNode ex:alice ; sh:js [ a sh:JSConstraint ] .\n',
        ),
      },
      {
        fileName: 'data.ttl',
        bytes: encode('@prefix ex: <http://example.org/> .\nex:alice a ex:Person .\n'),
      },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toEqual([]);
    expect(reading.failures).toEqual([
      'sh:js on I<http://example.org/S>: the JavaScript constraint has no sh:jsFunctionName',
    ]);
    expect(reading.conforms).toBe(false);
    expect(reading.results).toEqual([]);
  });

  it('reports a JavaScript constraint as failing when no JavaScript port is bound', async () => {
    const reading = await readValidation(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
            '@prefix ex: <http://example.org/> .\n' +
            'ex:S a sh:NodeShape ; sh:targetNode ex:alice ;\n' +
            '  sh:js [ sh:jsFunctionName "validate" ; sh:jsLibrary [ sh:jsLibraryURL "https://example.org/v.js"^^<http://www.w3.org/2001/XMLSchema#anyURI> ] ] .\n',
        ),
      },
      {
        fileName: 'data.ttl',
        bytes: encode('@prefix ex: <http://example.org/> .\nex:alice a ex:Person .\n'),
      },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toEqual([]);
    expect(reading.failures).toEqual([
      'sh:js on I<http://example.org/S> was not evaluated: no JavaScript port is bound',
    ]);
    expect(reading.conforms).toBe(false);
  });

  it('reports a JavaScript custom target as failing when no JavaScript port is bound', async () => {
    const reading = await readValidation(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
            '@prefix ex: <http://example.org/> .\n' +
            'ex:S a sh:NodeShape ;\n' +
            '  sh:target [ a sh:JSTarget ; sh:jsFunctionName "target" ; sh:jsLibrary [ sh:jsLibraryURL "https://example.org/t.js"^^<http://www.w3.org/2001/XMLSchema#anyURI> ] ] .\n',
        ),
      },
      {
        fileName: 'data.ttl',
        bytes: encode('@prefix ex: <http://example.org/> .\nex:alice a ex:Person .\n'),
      },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toEqual([]);
    expect(reading.failures).toEqual([
      'sh:target on I<http://example.org/S> was not evaluated: no JavaScript port is bound',
    ]);
    expect(reading.conforms).toBe(false);
  });

  it('reports a conforming data graph, a second syntax and a sorted focus census', async () => {
    const good = await readValidation(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_BASE) },
      {
        fileName: 'data.ttl',
        bytes: encode(
          '@prefix ex: <http://example.org/> .\n' +
            'ex:alice a ex:Person ; ex:name "Alice" ; ex:age 30 .\n',
        ),
      },
    );
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.conforms).toBe(true);
      expect(good.results).toEqual([]);
      expect(good.ignored).toEqual([]);
      expect(good.focusCensus).toEqual([{ shape: 'I<http://example.org/PersonShape>', focus: 1 }]);
    }

    const nested = await readValidation(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_BASE) },
      {
        fileName: 'data.nt',
        bytes: encode(
          '<http://example.org/alice> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> ' +
            '<http://example.org/Person> .\n' +
            '<http://example.org/alice> <http://example.org/name> "Alice" .\n' +
            '<http://example.org/alice> <http://example.org/age> 30 .\n',
        ),
      },
    );
    expect(nested.ok).toBe(true);
    if (nested.ok) {
      expect(nested.dataFormat).toBe('ntriples');
      expect(nested.conforms).toBe(true);
    }

    const twoShapes = await readValidation(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
            '@prefix ex: <http://example.org/> .\n' +
            'ex:ZShape a sh:NodeShape ; sh:targetClass ex:Z .\n' +
            'ex:AShape a sh:NodeShape ; sh:targetClass ex:A .\n',
        ),
      },
      {
        fileName: 'data.ttl',
        bytes: encode('@prefix ex: <http://example.org/> .\nex:z a ex:Z .\nex:a a ex:A .\n'),
      },
    );
    expect(twoShapes.ok).toBe(true);
    if (twoShapes.ok) {
      expect(twoShapes.focusCensus).toEqual([
        { shape: 'I<http://example.org/AShape>', focus: 1 },
        { shape: 'I<http://example.org/ZShape>', focus: 1 },
      ]);
    }
  });

  it('keeps a node-shape result that carries no result path', async () => {
    const reading = await readValidation(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
            '@prefix ex: <http://example.org/> .\n' +
            'ex:HumanShape a sh:NodeShape ; sh:targetClass ex:Person ; sh:class ex:Human .\n',
        ),
      },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.results).toHaveLength(1);
    expect(reading.results[0]?.path).toBeUndefined();
    expect(reading.results[0]?.value).toBe('http://example.org/alice');
    expect(reading.results[0]?.component).toBe('sh:ClassConstraintComponent');
    expect(reading.results[0]?.sourceShape).toBe('I<http://example.org/HumanShape>');
  });

  it('names the upload and prefixes the ingest reason when a file cannot be decoded', async () => {
    const shapesRefused = await readValidation(
      { fileName: 'empty.ttl', bytes: encode('') },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
    );
    expect(shapesRefused).toEqual({
      ok: false,
      shapesFileName: 'empty.ttl',
      dataFileName: 'data.ttl',
      refusals: [{ reason: 'shapes: empty', detail: 'empty.ttl: empty.ttl has no bytes' }],
    });

    const dataRefused = await readValidation(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      { fileName: 'bad.csv', bytes: encode('a,b\n1,2\n') },
    );
    expect(dataRefused).toEqual({
      ok: false,
      shapesFileName: 'shapes.ttl',
      dataFileName: 'bad.csv',
      refusals: [
        {
          reason: 'data: no-detector',
          detail: 'bad.csv: bad.csv was not recognised by any of 7 detectors',
        },
      ],
    });
  });

  it('throws on a blank name or non-byte body for either upload', async () => {
    const ok = { fileName: 'a.ttl', bytes: encode('') };
    expect(await errorOf(() => readValidation({ fileName: ' ', bytes: encode('') }, ok))).toBe(
      'readValidation needs a non-blank file name',
    );
    expect(await errorOf(() => readValidation(ok, { fileName: '', bytes: encode('') }))).toBe(
      'readValidation needs a non-blank file name',
    );
    expect(
      await errorOf(() =>
        readValidation({ fileName: 'a.ttl', bytes: 'text' as unknown as Uint8Array }, ok),
      ),
    ).toBe('readValidation needs the file bytes as a Uint8Array');
    expect(
      await errorOf(() =>
        readValidation(ok, { fileName: 'b.ttl', bytes: null as unknown as Uint8Array }),
      ),
    ).toBe('readValidation needs the file bytes as a Uint8Array');
  });
});

describe('readValidationReport', () => {
  it('downloads the report graph as Turtle under the resolved tenant', async () => {
    const report = await readValidationReport(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_BASE) },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
      'turtle',
      ' acme ',
    );
    expect(report).toMatchObject({
      ok: true,
      tenant: 'acme',
      format: 'turtle',
      fileName: 'validation-report.ttl',
      mediaType: 'text/turtle',
    });
    if (!report.ok) return;
    expect(report.text).toContain('sh:ValidationReport');
    expect(report.text).toContain('sh:conforms false');
    expect(report.text).toContain('sh:MinCountConstraintComponent');
    expect(report.text).toContain('<http://example.org/NameShape>');
  });

  it('downloads the report graph as expanded JSON-LD', async () => {
    const report = await readValidationReport(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_BASE) },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
      'jsonld',
    );
    expect(report).toMatchObject({
      ok: true,
      tenant: 'portal',
      format: 'jsonld',
      fileName: 'validation-report.jsonld',
      mediaType: 'application/ld+json',
    });
    if (!report.ok) return;
    const parsed = JSON.parse(report.text) as unknown[];
    expect(Array.isArray(parsed)).toBe(true);
    expect(report.text).toContain('http://www.w3.org/ns/shacl#conforms');
  });

  it('returns the refusals when an upload cannot be decoded or does not fold to a graph', async () => {
    const undecodable = await readValidationReport(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_BASE) },
      { fileName: 'bad.csv', bytes: encode('a,b\n1,2\n') },
      'turtle',
    );
    expect(undecodable).toEqual({
      ok: false,
      shapesFileName: 'shapes.ttl',
      dataFileName: 'bad.csv',
      refusals: [
        {
          reason: 'data: no-detector',
          detail: 'bad.csv: bad.csv was not recognised by any of 7 detectors',
        },
      ],
    });

    const notAGraph = await readValidationReport(
      { fileName: 'shapes.ttl', bytes: encode('# only a comment\n') },
      { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
      'turtle',
    );
    expect(notAGraph).toMatchObject({
      ok: false,
      refusals: [{ reason: 'shapes: empty' }],
    });

    const nonGraph = validationReportOf(emptyInput('s.ttl'), emptyInput('d.ttl'), 'turtle', 'acme');
    expect(nonGraph).toEqual({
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
  });

  it('throws on an unknown report format or a bad upload shape', async () => {
    const file = { fileName: 'a.ttl', bytes: encode('') };
    expect(
      await errorOf(() =>
        readValidationReport(
          file,
          file,
          'rdfxml' as unknown as Parameters<typeof readValidationReport>[2],
        ),
      ),
    ).toBe('readValidationReport needs format turtle or jsonld');
    expect(
      await errorOf(() =>
        readValidationReport({ fileName: ' ', bytes: encode('') }, file, 'turtle'),
      ),
    ).toBe('readValidation needs a non-blank file name');
  });
});

describe('validationBatchOf', () => {
  it('validates decoded inputs and refuses a data input that does not fold to a graph', () => {
    const reading = validationBatchOf(SHAPE_GRAPH, [SHAPE_GRAPH, emptyInput('d.ttl')], 'acme');
    expect(reading).toEqual({
      ok: true,
      tenant: 'acme',
      shapesFileName: 'shapes.ttl',
      shapesFormat: 'turtle',
      shapeCount: 1,
      ignored: [],
      files: [
        {
          ok: true,
          dataFileName: 'shapes.ttl',
          dataFormat: 'turtle',
          conforms: true,
          results: [],
          focusCensus: [],
          report: { conforms: true, results: [], focusCensus: {} },
        },
        {
          ok: false,
          dataFileName: 'd.ttl',
          refusals: [
            {
              reason: 'data-not-a-graph',
              detail: 'data (d.ttl) decoded as turtle chunks that are not RDF triples',
            },
          ],
        },
      ],
      conformed: 1,
      refused: 1,
      results: 0,
    });
  });

  it('refuses a shapes input that does not fold to a graph', () => {
    expect(validationBatchOf(emptyInput('s.ttl'), [SHAPE_GRAPH])).toEqual({
      ok: false,
      shapesFileName: 's.ttl',
      refusals: [
        {
          reason: 'shapes-not-a-graph',
          detail: 'shapes (s.ttl) decoded as turtle chunks that are not RDF triples',
        },
      ],
    });
  });
});

describe('readValidationBatch', () => {
  const GOOD =
    '@prefix ex: <http://example.org/> .\nex:alice a ex:Person ; ex:name "Alice" ; ex:age 30 .\n';

  it('validates many data uploads against one shapes upload and keeps per-file refusals', async () => {
    const reading = await readValidationBatch(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      [
        { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
        { fileName: 'good.ttl', bytes: encode(GOOD) },
        { fileName: 'bad.csv', bytes: encode('a,b\n1,2\n') },
        { fileName: 'notes.ttl', bytes: encode('# only a comment\n') },
      ],
      ' acme ',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tenant).toBe('acme');
    expect(reading.shapesFileName).toBe('shapes.ttl');
    expect(reading.shapesFormat).toBe('turtle');
    expect(reading.shapeCount).toBe(3);
    expect(reading.ignored).toHaveLength(1);
    expect(reading.conformed).toBe(1);
    expect(reading.refused).toBe(2);
    expect(reading.results).toBe(2);
    expect(reading.files).toHaveLength(4);

    const violating = reading.files[0];
    if (violating === undefined || !violating.ok) throw new Error('fixture refused');
    expect(violating).toMatchObject({
      dataFileName: 'data.ttl',
      dataFormat: 'turtle',
      conforms: false,
    });
    expect(violating.results).toHaveLength(2);
    expect(violating.focusCensus).toEqual([
      { shape: 'I<http://example.org/PersonShape>', focus: 1 },
    ]);

    const good = reading.files[1];
    if (good === undefined || !good.ok) throw new Error('fixture refused');
    expect(good).toMatchObject({ dataFileName: 'good.ttl', conforms: true, results: [] });

    const undecoded = reading.files[2];
    if (undecoded === undefined || undecoded.ok) throw new Error('fixture accepted');
    expect(undecoded.refusals[0]).toMatchObject({
      reason: 'no-detector',
      detail: 'bad.csv: bad.csv was not recognised by any of 7 detectors',
    });

    const empty = reading.files[3];
    if (empty === undefined || empty.ok) throw new Error('fixture accepted');
    expect(empty.refusals[0]?.reason).toBe('empty');
  });

  it('fails the whole batch when the shapes upload cannot be decoded', async () => {
    const reading = await readValidationBatch(
      { fileName: 'bad.csv', bytes: encode('a,b\n1,2\n') },
      [{ fileName: 'data.ttl', bytes: encode(DATA_TTL) }],
    );
    expect(reading).toEqual({
      ok: false,
      shapesFileName: 'bad.csv',
      refusals: [
        {
          reason: 'shapes: no-detector',
          detail: 'bad.csv: bad.csv was not recognised by any of 7 detectors',
        },
      ],
    });
  });

  it('sorts the focus census per file by shape id', async () => {
    const reading = await readValidationBatch(
      {
        fileName: 'shapes.ttl',
        bytes: encode(
          '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
            '@prefix ex: <http://example.org/> .\n' +
            'ex:ZShape a sh:NodeShape ; sh:targetClass ex:Z .\n' +
            'ex:AShape a sh:NodeShape ; sh:targetClass ex:A .\n',
        ),
      },
      [
        {
          fileName: 'data.ttl',
          bytes: encode('@prefix ex: <http://example.org/> .\nex:z a ex:Z .\nex:a a ex:A .\n'),
        },
      ],
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    const file = reading.files[0];
    if (file === undefined || !file.ok) throw new Error('fixture refused');
    expect(file.focusCensus).toEqual([
      { shape: 'I<http://example.org/AShape>', focus: 1 },
      { shape: 'I<http://example.org/ZShape>', focus: 1 },
    ]);
  });

  it('throws on a blank name, a bad body, an empty data list and more data than the cap', async () => {
    const file = { fileName: 's.ttl', bytes: encode(SHAPES_BASE) };
    const data = { fileName: 'd.ttl', bytes: encode(DATA_TTL) };
    expect(
      await errorOf(() => readValidationBatch({ fileName: ' ', bytes: encode('') }, [data])),
    ).toBe('readValidation needs a non-blank file name');
    expect(
      await errorOf(() =>
        readValidationBatch(file, [{ fileName: 'd.ttl', bytes: 'x' as unknown as Uint8Array }]),
      ),
    ).toBe('readValidation needs the file bytes as a Uint8Array');
    expect(await errorOf(() => readValidationBatch(file, []))).toBe(
      'readValidationBatch needs at least one data file',
    );
    const many = Array.from({ length: MAX_BATCH_FILES + 1 }, () => data);
    expect(await errorOf(() => readValidationBatch(file, many))).toBe(
      `readValidationBatch accepts at most ${String(MAX_BATCH_FILES)} data files`,
    );
  });
});

describe('mergedValidationReportOf', () => {
  const GOOD =
    '@prefix ex: <http://example.org/> .\nex:alice a ex:Person ; ex:name "Alice" ; ex:age 30 .\n';

  it('merges each validated file onto one report and names the file on every result', async () => {
    const reading = await readValidationBatch(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      [
        { fileName: 'data.ttl', bytes: encode(DATA_TTL) },
        { fileName: 'good.ttl', bytes: encode(GOOD) },
        { fileName: 'bad.csv', bytes: encode('a,b\n1,2\n') },
      ],
      ' acme ',
    );
    const report = mergedValidationReportOf(reading, 'turtle');
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.tenant).toBe('acme');
    expect(report.format).toBe('turtle');
    expect(report.fileName).toBe('batch-validation-report.ttl');
    expect(report.mediaType).toBe('text/turtle');
    expect(report.conforms).toBe(false);
    expect(report.files).toBe(2);
    expect(report.results).toBe(2);
    expect(report.text).toContain('sh:ValidationReport');
    expect(report.text).toContain('sh:conforms false');
    expect(report.text).toContain('cortex:dataFile "data.ttl"');
    expect(report.text).not.toContain('good.ttl');
  });

  it('answers conforms true and no results when every validated file conformed', async () => {
    const reading = await readValidationBatch(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      [{ fileName: 'good.ttl', bytes: encode(GOOD) }],
    );
    const report = mergedValidationReportOf(reading, 'jsonld');
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.conforms).toBe(true);
    expect(report.results).toBe(0);
    expect(report.files).toBe(1);
    expect(report.fileName).toBe('batch-validation-report.jsonld');
    expect(report.mediaType).toBe('application/ld+json');
    const parsed = JSON.parse(report.text) as unknown[];
    expect(Array.isArray(parsed)).toBe(true);
    expect(report.text).toContain('http://www.w3.org/ns/shacl#ValidationReport');
  });

  it('keeps two identical violations of two files as two distinct result nodes', async () => {
    const reading = await readValidationBatch(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      [
        { fileName: 'first.ttl', bytes: encode(DATA_TTL) },
        { fileName: 'second.ttl', bytes: encode(DATA_TTL) },
      ],
    );
    const report = mergedValidationReportOf(reading, 'turtle');
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.results).toBe(4);
    expect(report.text).toContain('cortex:dataFile "first.ttl"');
    expect(report.text).toContain('cortex:dataFile "second.ttl"');
    expect(report.text).toContain('f0-');
    expect(report.text).toContain('f1-');
  });

  it('refuses a shapes-level refusal and a batch with no validated file, and names a bad format', async () => {
    const shapesRefused = mergedValidationReportOf(
      {
        ok: false,
        shapesFileName: 'shapes.ttl',
        refusals: [{ reason: 'shapes: empty', detail: 'shapes.ttl has no triples' }],
      },
      'turtle',
    );
    expect(shapesRefused).toEqual({
      ok: false,
      reason: 'shapes-refused',
      refusals: [{ reason: 'shapes: empty', detail: 'shapes.ttl has no triples' }],
    });

    const reading = await readValidationBatch(
      { fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) },
      [{ fileName: 'bad.csv', bytes: encode('a,b\n1,2\n') }],
    );
    expect(mergedValidationReportOf(reading, 'turtle')).toEqual({
      ok: false,
      reason: 'no-validated-file',
      refusals: [],
    });

    const good = await readValidationBatch({ fileName: 'shapes.ttl', bytes: encode(SHAPES_TTL) }, [
      { fileName: 'good.ttl', bytes: encode(GOOD) },
    ]);
    expect(() => mergedValidationReportOf(good, 'ntriples' as never)).toThrow(
      'mergedValidationReportOf needs format turtle or jsonld',
    );
  });

  it('relabels a blank node inside a triple-term value and writes it as RDF 1.2 Turtle', () => {
    const value = {
      kind: 'triple' as const,
      subject: { kind: 'iri' as const, value: 'http://example.org/s' },
      predicate: { kind: 'iri' as const, value: 'http://example.org/p' },
      object: { kind: 'blank' as const, label: 'inner' },
    };
    const reading: BatchValidationReading = {
      ok: true,
      tenant: 'portal',
      shapesFileName: 'shapes.ttl',
      shapesFormat: 'turtle',
      shapeCount: 1,
      ignored: [],
      files: [
        {
          ok: true,
          dataFileName: 'data.ttl',
          dataFormat: 'turtle',
          conforms: false,
          results: [],
          focusCensus: [],
          report: {
            conforms: false,
            results: [
              {
                focusNode: { kind: 'iri', value: 'http://example.org/a' },
                sourceConstraintComponent: 'sh:NodeConstraintComponent',
                sourceShape: 'I<http://example.org/S>',
                severity: 'Violation',
                value,
              },
            ],
            focusCensus: {},
          },
        },
      ],
      conformed: 0,
      refused: 0,
      results: 1,
    };
    // The relabel runs before the export; the Turtle writer announces RDF 1.2 for the triple term
    // and carries the per-file blank-node prefix inside it.
    const merged = mergedValidationReportOf(reading, 'turtle');
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(merged.text).toContain('@version "1.2" .');
      expect(merged.text).toContain(
        '<<( <http://example.org/s> <http://example.org/p> _:f0-inner )>>',
      );
    }
  });
});
