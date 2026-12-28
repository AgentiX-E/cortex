/**
 * The SHACL adapter and reader: probing, shape chunks with code-point spans, kinds and parameters,
 * list value expansion, refusals and format selection in `ingest`.
 */
import { describe, expect, it } from 'vitest';
import type { ParsedTriple, Term } from '../rdf/turtle.js';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { shaclAdapter } from '../adapters/structured/shacl.js';
import { readShacl } from '../rdf/shacl.js';
import { readTurtle } from '../rdf/turtle.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const SH = 'http://www.w3.org/ns/shacl#';
const EX = 'http://example.org/';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'http://example.org/shapes.ttl'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (shaclAdapter.detector === undefined || shaclAdapter.decoder === undefined) {
    throw new Error('shacl adapter fixture is incomplete');
  }
  return { detector: shaclAdapter.detector, decoder: shaclAdapter.decoder };
}

const { detector, decoder } = entry();

const PREFIXES =
  '@prefix ex: <http://example.org/> .\n' +
  '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
  '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .\n';

const decodeShacl = (text: string, uri = 'http://example.org/shapes.ttl') =>
  decoder.decode(blobOf(text, uri), ctx);

const shapesOf = (text: string) => readShacl(readTurtle(text, undefined).triples);

describe('shacl probe', () => {
  it('recognises hints, extensions and content, and refuses empty or unrelated text', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'SHACL' })).toMatchObject({
      ok: true,
      formatId: 'shacl',
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'shapes.SHACL.TTL' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('x'), { uri: 'lake/shapes.shacl' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf(PREFIXES + 'ex:S a sh:NodeShape .'), {})).toMatchObject({
      ok: true,
      formatId: 'shacl',
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });

  it('needs the namespace bound with a term used in syntax, not in comments or literals', () => {
    const binding = '@prefix sh: <http://www.w3.org/ns/shacl#> .\n';
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b ex:c .'), {})).toMatchObject({ ok: false });
    expect(
      detector.probe(bytesOf(binding + '# sh:NodeShape in a comment\nex:a ex:b ex:c .'), {}),
    ).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b "sh:NodeShape" .'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b ex:property .'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b sh:propertyShape .'), {})).toMatchObject({
      ok: false,
    });
    expect(
      detector.probe(
        bytesOf(
          '<http://example.org/s> <http://www.w3.org/ns/shacl#path> <http://example.org/p> .',
        ),
        {},
      ),
    ).toMatchObject({ ok: true });
    expect(
      detector.probe(bytesOf('PREFIX sh: <http://www.w3.org/ns/shacl#>\nex:a sh:path ex:p .'), {}),
    ).toMatchObject({ ok: true });
    expect(
      detector.probe(bytesOf('@prefix : <http://www.w3.org/ns/shacl#> .\n:a :path ex:p .'), {}),
    ).toMatchObject({ ok: true });
  });

  it('declines TriG graph blocks and text the Turtle tokenizer cannot read', () => {
    const binding = '@prefix sh: <http://www.w3.org/ns/shacl#> .\n';
    expect(detector.probe(bytesOf(binding + 'ex:g { ex:S a sh:NodeShape . }'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf(binding + 'ex:S sh:path "unterminated .'), {})).toMatchObject({
      ok: false,
    });
  });
});

const SHAPES_DOC =
  PREFIXES +
  'ex:Node\n' +
  '  a sh:NodeShape ;\n' +
  '  sh:targetNode ex:a, ex:b ;\n' +
  '  sh:targetNode ex:a ;\n' +
  '  sh:name "Node"@en ;\n' +
  '  sh:description "Desc" ;\n' +
  '  sh:message "msg"@en ;\n' +
  '  sh:deactivated true ;\n' +
  '  sh:order 1 ;\n' +
  '  sh:nodeKind ( sh:BlankNode sh:IRI ) ;\n' +
  '  sh:in ( ex:a ex:b ) ;\n' +
  '  sh:and ( ( ex:a ex:b ) ) ;\n' +
  '  sh:property [ sh:path ex:p ; sh:minCount 1 ] ;\n' +
  '  sh:severity sh:Warning .\n' +
  '\n' +
  'ex:Prop\n' +
  '  a sh:PropertyShape ;\n' +
  '  sh:path ex:q ;\n' +
  '  sh:datatype xsd:string ;\n' +
  '  sh:pattern "^a" ;\n' +
  '  sh:languageIn ( "en" "fi" ) ;\n' +
  '  sh:qualifiedValueShape ex:Node ;\n' +
  '  sh:maxCount 2 ;\n' +
  '  sh:minCount 1 .\n' +
  '\n' +
  'ex:Untyped sh:path ex:r ; sh:class ex:C .\n' +
  '\n' +
  'ex:Both a sh:NodeShape ; sh:path ex:s .\n' +
  '\n' +
  'ex:Report a sh:ValidationReport ; sh:conforms false ; sh:result ex:res .\n' +
  'ex:res a sh:ValidationResult ; sh:focusNode ex:a ; sh:value ex:b .\n' +
  '\n' +
  'ex:Data a ex:Thing ; sh:shape ex:Node .\n';

describe('shacl decode', () => {
  it('emits one symbol chunk per shape with sorted parameters, list values and spans', () => {
    const outcome = decodeShacl(SHAPES_DOC);
    expect(outcome.refusals).toEqual([]);
    const chunks = outcome.chunks;
    expect(chunks.map((chunk) => chunk.kind)).toEqual(chunks.map(() => 'symbol'));
    expect(new Set(chunks.map((chunk) => chunk.id)).size).toBe(chunks.length);
    for (const chunk of chunks) {
      expect(sliceCodePoints(SHAPES_DOC, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
    const byId = new Map(chunks.map((chunk) => [chunk.labels?.['shapeId'] ?? '', chunk]));
    expect(chunks[0]?.labels?.['shapeId']).toBe(`${EX}Node`);
    expect(byId.has(`${EX}Report`)).toBe(false);
    expect(byId.has(`${EX}res`)).toBe(false);
    expect(byId.has(`${EX}Data`)).toBe(false);
    expect([...byId.keys()].sort()).toEqual(
      [
        `${EX}Node`,
        `${EX}Prop`,
        `${EX}Untyped`,
        `${EX}Both`,
        [...byId.keys()].find((key) => key.startsWith('_:')),
      ].sort(),
    );

    const node = byId.get(`${EX}Node`);
    expect(node?.labels).toEqual({
      shaclElement: 'shape',
      shapeId: `${EX}Node`,
      shapeKind: 'node',
      targetNode: `${EX}a, ${EX}b`,
      name: 'Node@en',
      description: 'Desc',
      message: 'msg@en',
      deactivated: 'true',
      order: '1',
      nodeKind: `( ${SH}BlankNode ${SH}IRI )`,
      in: `( ${EX}a ${EX}b )`,
      and: `( ( ${EX}a ${EX}b ) )`,
      property: expect.stringMatching(/^_:anon\d+$/),
      severity: `${SH}Warning`,
    });

    const prop = byId.get(`${EX}Prop`);
    expect(prop?.labels).toEqual({
      shaclElement: 'shape',
      shapeId: `${EX}Prop`,
      shapeKind: 'property',
      path: `${EX}q`,
      datatype: 'http://www.w3.org/2001/XMLSchema#string',
      pattern: '^a',
      languageIn: '( en fi )',
      qualifiedValueShape: `${EX}Node`,
      maxCount: '2',
      minCount: '1',
    });

    const untyped = byId.get(`${EX}Untyped`);
    expect(untyped?.labels).toEqual({
      shaclElement: 'shape',
      shapeId: `${EX}Untyped`,
      shapeKind: 'property',
      path: `${EX}r`,
      class: `${EX}C`,
    });
    expect(byId.get(`${EX}Both`)?.labels).toEqual({
      shaclElement: 'shape',
      shapeId: `${EX}Both`,
      shapeKind: 'both',
      path: `${EX}s`,
    });

    const blank = [...chunks].find((chunk) => chunk.labels?.['shapeId']?.startsWith('_:'));
    expect(blank?.labels).toEqual({
      shaclElement: 'shape',
      shapeId: expect.stringMatching(/^_:anon\d+$/),
      shapeKind: 'property',
      path: `${EX}p`,
      minCount: '1',
    });
    expect(blank?.labels?.['shapeId']).toBe(node?.labels?.['property']);
  });

  it('resolves relative IRIs against an absolute source URI and keeps relative sources baseless', () => {
    const text = PREFIXES + '<#Shape> a sh:NodeShape ; sh:path <p> .\n';
    const absolute = decodeShacl(text, 'http://example.org/dir/shapes.ttl');
    expect(absolute.chunks[0]?.labels?.['shapeId']).toBe('http://example.org/dir/shapes.ttl#Shape');
    expect(absolute.chunks[0]?.labels?.['path']).toBe('http://example.org/dir/p');
    const relative = decodeShacl(text, 'in/shapes.ttl');
    expect(relative.chunks).toEqual([]);
    expect(relative.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(relative.refusals[0]?.detail).toMatch(/relative IRI/);
  });

  it('refuses empty sources, comment-only sources, token failures and statement failures', () => {
    expect(decodeShacl('  \n').refusals[0]).toMatchObject({
      reason: 'empty',
      detail: 'shacl source has no content',
    });
    expect(decodeShacl('# comment only\n').refusals[0]).toMatchObject({
      reason: 'empty',
      detail: 'shacl source has no triples',
    });
    const noShapes = decodeShacl(PREFIXES + 'ex:a ex:b ex:c .\n');
    expect(noShapes.chunks).toEqual([]);
    expect(noShapes.refusals[0]).toMatchObject({
      reason: 'empty',
      detail: 'shacl source declares no shapes',
    });
    const dataOnly = decodeShacl(PREFIXES + 'ex:Data a ex:Thing ; sh:shape ex:Node .\n');
    expect(dataOnly.chunks).toEqual([]);
    expect(dataOnly.refusals[0]).toMatchObject({ reason: 'empty' });

    const tokenFailure = decodeShacl(
      '@prefix sh: <http://www.w3.org/ns/shacl#> .\nex:S sh:path "unterminated .\n',
    );
    expect(tokenFailure.chunks).toEqual([]);
    expect(tokenFailure.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(tokenFailure.refusals[0]?.detail).toMatch(/^shacl: /);

    const partial = decodeShacl(
      PREFIXES + 'ex:broken sh:path .\nex:S a sh:NodeShape ; sh:path ex:p .\n',
    );
    expect(partial.chunks.map((chunk) => chunk.labels?.['shapeId'])).toEqual([`${EX}S`]);
    expect(partial.refusals).toHaveLength(1);
    expect(partial.refusals[0]?.detail).toMatch(/^shacl: /);

    const onlyFailure = decodeShacl(PREFIXES + 'ex:broken sh:path .\n');
    expect(onlyFailure.chunks).toEqual([]);
    expect(onlyFailure.refusals).toHaveLength(1);
  });

  it('declares the shared capabilities', () => {
    expect(decoder.capabilities).toEqual(['span-addressable', 'streaming']);
  });
});

describe('shacl reader', () => {
  it('returns no shapes for an empty triple list', () => {
    expect(readShacl([])).toEqual([]);
  });

  it('classifies shape kinds and keeps parameter values deduplicated and sorted', () => {
    const text =
      PREFIXES +
      'ex:UntypedNode sh:targetClass ex:C .\n' +
      'ex:UntypedPath sh:path ex:p .\n' +
      'ex:TypedProp a sh:PropertyShape .\n' +
      'ex:TypedPropPath a sh:PropertyShape ; sh:path ex:q .\n' +
      'ex:TypedNodePath a sh:NodeShape ; sh:path ex:r .\n' +
      'ex:ReportOnly sh:conforms false ; sh:result ex:x .\n' +
      'ex:Data sh:shape ex:UntypedNode .\n' +
      'ex:Other a ex:Whatever .\n';
    const shapes = shapesOf(text);
    const byId = new Map(shapes.map((shape) => [shape.id, shape]));
    expect([...byId.keys()].sort()).toEqual(
      [
        `${EX}UntypedNode`,
        `${EX}UntypedPath`,
        `${EX}TypedProp`,
        `${EX}TypedPropPath`,
        `${EX}TypedNodePath`,
      ].sort(),
    );
    expect(byId.get(`${EX}UntypedNode`)?.kind).toBe('node');
    expect(byId.get(`${EX}UntypedNode`)?.params).toEqual([
      { name: 'targetClass', values: [`${EX}C`] },
    ]);
    expect(byId.get(`${EX}UntypedPath`)?.kind).toBe('property');
    expect(byId.get(`${EX}TypedProp`)?.kind).toBe('property');
    expect(byId.get(`${EX}TypedPropPath`)?.kind).toBe('property');
    expect(byId.get(`${EX}TypedNodePath`)?.kind).toBe('both');
    expect(byId.get(`${EX}TypedNodePath`)?.params).toEqual([{ name: 'path', values: [`${EX}r`] }]);

    const values = shapesOf(
      PREFIXES +
        'ex:S sh:targetNode ex:b, ex:a ; sh:targetNode ex:b ; sh:minCount 01, 02 ;\n' +
        '  sh:name "b", "a" ; sh:path ex:p ; sh:description "d" .\n',
    )[0]!;
    expect(values.params.map((param) => param.name)).toEqual([
      'description',
      'minCount',
      'name',
      'path',
      'targetNode',
    ]);
    expect(values.params[1]?.values).toEqual(['01', '02']);
    expect(values.params[2]?.values).toEqual(['a', 'b']);
    expect(values.params[4]?.values).toEqual([`${EX}a`, `${EX}b`]);
  });

  it('formats literals, blank nodes, lists and cycles, and covers the whole span', () => {
    const text =
      PREFIXES +
      'ex:S sh:path ex:p ;\n' +
      '  sh:languageIn "en" ;\n' +
      '  sh:in _:list ;\n' +
      '  sh:and _:cycle ;\n' +
      '  sh:node _:plain ;\n' +
      '  sh:datatype "5"^^xsd:integer ;\n' +
      '  sh:description "desc"@en .\n' +
      '_:list <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> ex:a ;\n' +
      '  <http://www.w3.org/1999/02/22-rdf-syntax-ns#rest> ex:tail .\n' +
      '_:cycle <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> ex:a ;\n' +
      '  <http://www.w3.org/1999/02/22-rdf-syntax-ns#rest> _:cycle .\n' +
      '_:plain ex:other ex:o .\n';
    const read = readTurtle(text, undefined);
    const shapes = readShacl(read.triples);
    expect(shapes).toHaveLength(1);
    const labels = new Map(shapes[0]!.params.map((param) => [param.name, param.values]));
    expect(labels.get('languageIn')).toEqual(['en']);
    expect(labels.get('in')).toEqual([`( ${EX}a )`]);
    expect(labels.get('and')).toEqual([`( ${EX}a )`]);
    expect(labels.get('node')).toEqual(['_:plain']);
    expect(labels.get('datatype')).toEqual(['5']);
    expect(labels.get('description')).toEqual(['desc@en']);
    for (const triple of read.triples.filter((one) => one.subject.text === `${EX}S`)) {
      expect(shapes[0]!.start).toBeLessThanOrEqual(triple.spanStart);
      expect(shapes[0]!.end).toBeGreaterThanOrEqual(triple.spanEnd);
    }
    const reversed = readShacl([...read.triples].reverse());
    expect(reversed[0]?.start).toBe(shapes[0]?.start);
    expect(reversed[0]?.end).toBe(shapes[0]?.end);
    expect(reversed[0]?.params).toEqual(shapes[0]?.params);
  });

  it('orders shapes by their first SHACL statement and ignores non-shape subjects', () => {
    const text =
      PREFIXES +
      'ex:Second sh:name "second" .\n' +
      'ex:First sh:name "first" .\n' +
      'ex:Second sh:description "second desc" .\n' +
      'ex:NotAShape a ex:Thing .\n';
    const shapes = shapesOf(text);
    expect(shapes.map((shape) => shape.id)).toEqual([`${EX}Second`, `${EX}First`]);
    expect(shapes[0]?.end).toBeGreaterThan(shapes[1]?.start ?? 0);

    const labelled = shapesOf(
      PREFIXES + 'ex:L a sh:NodeShape ; sh:name ex:notALiteral ; sh:description "x"@en .\n',
    );
    expect(labelled[0]?.params).toEqual([
      { name: 'description', values: ['x@en'] },
      { name: 'name', values: [`${EX}notALiteral`] },
    ]);
  });

  it('handles a single synthetic triple whose object is a typed literal without language', () => {
    const subject: Term = { kind: 'iri', text: `${EX}S` };
    const predicate: Term = { kind: 'iri', text: `${SH}description` };
    const object: Term = {
      kind: 'literal',
      text: '42',
      datatype: 'http://www.w3.org/2001/XMLSchema#integer',
    };
    const triple: ParsedTriple = {
      spanStart: 3,
      spanEnd: 9,
      subject,
      predicate,
      object,
    };
    const shapes = readShacl([triple]);
    expect(shapes).toEqual([
      {
        id: `${EX}S`,
        kind: 'node',
        params: [{ name: 'description', values: ['42'] }],
        start: 3,
        end: 9,
      },
    ]);
  });
});

describe('shacl registry and ingest', () => {
  it('registers the format, its capabilities and its detector', () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('shacl', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'shacl')).toEqual({
      formatId: 'shacl',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.detectors().map((entry) => entry.id)).toContain('shacl-detector');
  });

  it('selects shacl over turtle by content confidence and keeps turtle comments as turtle', async () => {
    const outcome = await ingest(
      { uri: 'http://example.org/shapes.ttl', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(PREFIXES + 'ex:S a sh:NodeShape ; sh:path ex:p .') },
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.bundle.formatId).toBe('shacl');
      expect(outcome.bundle.chunks).toHaveLength(1);
    }

    const comment = await ingest(
      { uri: 'http://example.org/notes.ttl', tenant: 'T', workspace: 'W' },
      {
        readSource: async () =>
          bytesOf(
            '@prefix ex: <http://example.org/> .\n' +
              '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
              '# mentions sh:NodeShape in a comment\nex:a ex:b ex:c .\n',
          ),
      },
    );
    expect(comment.ok).toBe(true);
    if (comment.ok) expect(comment.bundle.formatId).toBe('turtle');
  });
});
