/**
 * The BioPAX reader and adapter: entity projection (classes, properties, mapping of Level 2 terms
 * to Level 3 names), RDF/XML and Turtle decoding, code-point anchoring, named refusals and
 * detection by hint or content.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { BIOPAX_LEVEL2_NS, BIOPAX_LEVEL3_NS, biopaxLevelOf, readBiopax } from '../rdf/biopax.js';
import type { ParsedTriple, Term } from '../rdf/turtle.js';
import {
  biopaxAdapter,
  looksLikeBiopaxTurtle,
  looksLikeBiopaxXml,
} from '../adapters/structured/biopax.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'https://example.org/doc.owl'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});

function entry() {
  if (biopaxAdapter.detector === undefined || biopaxAdapter.decoder === undefined) {
    throw new Error('biopax adapter fixture is incomplete');
  }
  return { detector: biopaxAdapter.detector, decoder: biopaxAdapter.decoder };
}

const { detector, decoder } = entry();
const ctx = { sourceHash: 'h', graph: 'g' };
const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

const iri = (text: string): Term => ({ kind: 'iri', text });
const lit = (text: string, language?: string): Term => ({
  kind: 'literal',
  text,
  ...(language === undefined ? {} : { language }),
});

function triple(
  subject: string,
  predicate: string,
  object: Term,
  spanStart: number,
  spanEnd: number,
): ParsedTriple {
  return { spanStart, spanEnd, subject: iri(subject), predicate: iri(predicate), object };
}

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';

const L3_PROTEIN = `${BIOPAX_LEVEL3_NS}Protein`;
const L3_ENTITY_REFERENCE = `${BIOPAX_LEVEL3_NS}EntityReference`;
const L3_DISPLAY_NAME = `${BIOPAX_LEVEL3_NS}displayName`;
const L3_XREF = `${BIOPAX_LEVEL3_NS}xref`;
const L3_NAME = `${BIOPAX_LEVEL3_NS}name`;
const L2_NS = BIOPAX_LEVEL2_NS;

describe('biopaxLevelOf', () => {
  it('names only the Level 2 and Level 3 namespaces', () => {
    expect(biopaxLevelOf(`${BIOPAX_LEVEL3_NS}Protein`)).toBe(3);
    expect(biopaxLevelOf(`${BIOPAX_LEVEL2_NS}protein`)).toBe(2);
    expect(biopaxLevelOf('http://www.biopax.org/release/biopax-level1.owl#protein')).toBe(
      undefined,
    );
    expect(biopaxLevelOf(RDF_TYPE)).toBe(undefined);
  });
});

describe('readBiopax: entity projection', () => {
  it('projects typed entities with sorted classes, properties and values', () => {
    const triples: ParsedTriple[] = [
      triple('urn:p', L3_XREF, iri('urn:x2'), 40, 55),
      triple('urn:p', RDF_TYPE, iri(L3_ENTITY_REFERENCE), 0, 10),
      triple('urn:p', RDF_TYPE, iri('http://www.w3.org/2002/07/owl#Class'), 10, 12),
      triple('urn:p', L3_NAME, lit('B', 'en'), 20, 25),
      triple('urn:p', L3_NAME, lit('A', 'en'), 25, 30),
      triple('urn:p', L3_NAME, lit('A', 'en'), 30, 35),
      triple('urn:p', L3_DISPLAY_NAME, lit('protein'), 20, 30),
      triple('urn:p', L3_XREF, iri('urn:x1'), 35, 40),
      triple('urn:p', RDFS_LABEL, lit('ignored'), 5, 6),
      triple('urn:q', RDF_TYPE, iri(L3_PROTEIN), 50, 60),
      triple('urn:photo', RDF_TYPE, lit(L3_PROTEIN), 50, 60),
      triple('urn:empty', RDF_TYPE, iri(BIOPAX_LEVEL3_NS), 60, 70),
      triple('urn:unt', L3_DISPLAY_NAME, lit('no class'), 70, 80),
      triple('urn:other', RDF_TYPE, iri(`${BIOPAX_LEVEL2_NS}`), 80, 90),
      triple('urn:q', L3_NAME, lit('Q'), 60, 70),
      triple('urn:q', `${BIOPAX_LEVEL3_NS}`, lit('empty predicate'), 70, 80),
    ];
    const model = readBiopax(triples);
    expect(model.entities).toHaveLength(2);
    const [second, first] = model.entities;
    expect(first).toEqual({
      subject: 'urn:q',
      level: 3,
      classes: ['Protein'],
      properties: [{ term: 'name', values: ['Q'] }],
      start: 50,
      end: 80,
    });
    expect(second).toEqual({
      subject: 'urn:p',
      level: 3,
      classes: ['EntityReference'],
      properties: [
        { term: 'displayName', values: ['protein'] },
        { term: 'name', values: ['A@en', 'B@en'] },
        { term: 'xref', values: ['urn:x1', 'urn:x2'] },
      ],
      start: 0,
      end: 55,
    });
  });

  it('upgrades Level 2 classes and properties and the direction literal', () => {
    const triples: ParsedTriple[] = [
      triple('urn:l2', RDF_TYPE, iri(`${L2_NS}protein`), 0, 10),
      triple('urn:l2', RDF_TYPE, iri(`${L2_NS}unknownClass`), 0, 10),
      triple('urn:l2', `${L2_NS}NAME`, lit('GAPDH'), 10, 20),
      triple('urn:l2', `${L2_NS}SHORT-NAME`, lit('GAPDH short'), 20, 30),
      triple('urn:l2', `${L2_NS}CUSTOM-FIELD`, lit('kept'), 30, 40),
      triple('urn:l2', `${L2_NS}DIRECTION`, lit('PHYSIOL-LEFT-TO-RIGHT'), 40, 50),
      triple('urn:l2', `${L2_NS}DIRECTION`, lit('R-L'), 50, 55),
      triple('urn:l2', `${L2_NS}DIRECTION`, lit('UNKNOWN'), 55, 60),
      triple('urn:l2', `${L2_NS}DIRECTION`, iri('urn:direction'), 60, 70),
      triple('urn:l2', RDF_TYPE, iri(L3_PROTEIN), 70, 80),
    ];
    const [entity] = readBiopax(triples).entities;
    expect(entity?.level).toBe(3);
    expect(entity?.classes).toEqual(['Protein', 'ProteinReference', 'unknownClass']);
    expect(entity?.properties).toEqual([
      { term: 'CUSTOM-FIELD', values: ['kept'] },
      {
        term: 'catalysisDirection',
        values: ['LEFT-TO-RIGHT', 'RIGHT-TO-LEFT', 'UNKNOWN', 'urn:direction'],
      },
      { term: 'displayName', values: ['GAPDH short'] },
      { term: 'standardName', values: ['GAPDH'] },
    ]);
  });

  it('orders entities by start, then end, then subject', () => {
    const triples: ParsedTriple[] = [
      triple('urn:b', RDF_TYPE, iri(L3_PROTEIN), 0, 10),
      triple('urn:a', RDF_TYPE, iri(L3_PROTEIN), 0, 10),
      triple('urn:c', RDF_TYPE, iri(L3_PROTEIN), 0, 20),
      triple('urn:z', RDF_TYPE, iri(L3_PROTEIN), 30, 40),
    ];
    expect(readBiopax(triples).entities.map((entity) => entity.subject)).toEqual([
      'urn:a',
      'urn:b',
      'urn:c',
      'urn:z',
    ]);
  });

  it('drops triples and subjects that carry no BioPAX entity', () => {
    expect(
      readBiopax([
        triple('urn:u', RDF_TYPE, iri('https://example.org/Other'), 0, 10),
        triple('urn:u', RDF_TYPE, lit('literal type'), 0, 10),
      ]).entities,
    ).toEqual([]);
  });
});

describe('biopax decoder: RDF/XML', () => {
  const xml = (body: string, extra = ''): string =>
    '<?xml version="1.0"?>\n' +
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"\n' +
    ' xmlns:bp="http://www.biopax.org/release/biopax-level3.owl#">\n' +
    `${extra}${body}\n</rdf:RDF>`;

  it('projects entities, anchors spans in code points and resolves relative IRIs', () => {
    const body =
      '<!-- 😀 -->\n' +
      '<bp:Protein rdf:about="http://example.org/P1">\n' +
      '  <bp:displayName>Example protein</bp:displayName>\n' +
      '  <bp:entityReference rdf:resource="http://example.org/R1"/>\n' +
      '</bp:Protein>\n' +
      '<bp:ProteinReference rdf:about="http://example.org/R1">\n' +
      '  <bp:name xml:lang="en">R1</bp:name>\n' +
      '</bp:ProteinReference>';
    const outcome = decode(xml(body), 'upload.owl');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(2);
    const [protein, reference] = outcome.chunks;
    expect(protein?.id).toBe('entity-1');
    expect(protein?.kind).toBe('symbol');
    expect(protein?.text.startsWith('<bp:Protein')).toBe(true);
    expect(protein?.labels).toEqual({
      biopaxElement: 'entity',
      biopaxClass: 'Protein',
      biopaxIri: 'http://example.org/P1',
      biopaxLevel: '3',
      displayName: 'Example protein',
      entityReference: 'http://example.org/R1',
    });
    expect(reference?.labels).toEqual({
      biopaxElement: 'entity',
      biopaxClass: 'ProteinReference',
      biopaxIri: 'http://example.org/R1',
      biopaxLevel: '3',
      name: 'R1@en',
    });
  });

  it('uses the absolute source URI as base and upgrades Level 2 XML', () => {
    const text =
      '<?xml version="1.0"?>\n' +
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"\n' +
      ' xmlns:bp="http://www.biopax.org/release/biopax-level2.owl#">\n' +
      '<bp:pathway rdf:ID="p1">\n' +
      '  <bp:NAME>Pathway one</bp:NAME>\n' +
      '  <bp:PATHWAY-COMPONENTS rdf:resource="#r1"/>\n' +
      '</bp:pathway>\n' +
      '<bp:biochemicalReaction rdf:ID="r1">\n' +
      '  <bp:DIRECTION>PHYSIOL-RIGHT-TO-LEFT</bp:DIRECTION>\n' +
      '</bp:biochemicalReaction>\n' +
      '</rdf:RDF>';
    const outcome = decode(text, 'https://example.org/model.owl');
    expect(outcome.refusals).toEqual([]);
    const [pathway, reaction] = outcome.chunks.map((chunk) => chunk.labels ?? {});
    expect(pathway?.['biopaxIri']).toBe('https://example.org/model.owl#p1');
    expect(pathway?.['biopaxClass']).toBe('Pathway');
    expect(pathway?.['biopaxLevel']).toBe('2');
    expect(pathway?.['standardName']).toBe('Pathway one');
    expect(pathway?.['pathwayComponent']).toBe('https://example.org/model.owl#r1');
    expect(reaction?.['biopaxClass']).toBe('BiochemicalReaction');
    expect(reaction?.['catalysisDirection']).toBe('RIGHT-TO-LEFT');
  });

  it('uses the synthetic base for a relative source and reports malformed XML', () => {
    const text =
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" ' +
      'xmlns:bp="http://www.biopax.org/release/biopax-level3.owl#">' +
      '<bp:Protein rdf:about="#p"><bp:displayName>P</bp:displayName></bp:Protein></rdf:RDF>';
    const outcome = decode(text, 'relative.owl');
    expect(outcome.chunks[0]?.labels?.['biopaxIri']).toBe(
      'https://cortex-e.invalid/biopax/document#p',
    );
    const malformed = decode('<rdf:RDF><broken>');
    expect(malformed.chunks).toEqual([]);
    expect(malformed.refusals[0]?.reason).toBe('decode-failed');
    expect(malformed.refusals[0]?.detail.startsWith('biopax: ')).toBe(true);
  });

  it('refuses empty input and XML graphs with no triples or no entities', () => {
    expect(decode('   \n').refusals).toEqual([
      { reason: 'empty', detail: 'biopax source has no content' },
    ]);
    expect(decode('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/>')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'biopax source has no triples' }],
    });
    const noEntities =
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" ' +
      'xmlns:ex="https://example.org/#"><rdf:Description rdf:about="urn:x">' +
      '<ex:p>v</ex:p></rdf:Description></rdf:RDF>';
    expect(decode(noEntities)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'biopax source has no BioPAX entities' }],
    });
  });
});

describe('biopax decoder: Turtle', () => {
  const turtle =
    '@prefix bp: <http://www.biopax.org/release/biopax-level3.owl#> .\n' +
    '@prefix ex: <https://example.org/> .\n' +
    'ex:p a bp:Protein ;\n' +
    '  bp:displayName "P"@en ;\n' +
    '  bp:xref ex:x .\n';

  it('projects Turtle entities and keeps language tags', () => {
    const outcome = decode(turtle, 'model.ttl');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]?.labels).toEqual({
      biopaxElement: 'entity',
      biopaxClass: 'Protein',
      biopaxIri: 'https://example.org/p',
      biopaxLevel: '3',
      displayName: 'P@en',
      xref: 'https://example.org/x',
    });
    expect(outcome.chunks[0]?.text).toContain('a bp:Protein');
  });

  it('reports a statement failure next to the entities that decoded', () => {
    const broken = turtle + 'ex:bad "lit" <urn:o> .\n';
    const outcome = decode(broken, 'model.ttl');
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.refusals).toHaveLength(1);
    expect(outcome.refusals[0]?.reason).toBe('decode-failed');
    expect(outcome.refusals[0]?.detail.startsWith('biopax: ')).toBe(true);
  });

  it('refuses Turtle with no tokens, no triples and no entities', () => {
    expect(decode('  # only a comment\n').refusals).toEqual([
      { reason: 'empty', detail: 'biopax source has no triples' },
    ]);
    const tokenFailure = decode('@prefix bp: <' + BIOPAX_LEVEL3_NS + '> .\n<"unterminated');
    expect(tokenFailure.chunks).toEqual([]);
    expect(tokenFailure.refusals[0]?.detail.startsWith('biopax: ')).toBe(true);
    const noEntities = decode(
      '@prefix ex: <https://example.org/> .\nex:a ex:b ex:c .\n',
      'model.ttl',
    );
    expect(noEntities).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'biopax source has no BioPAX entities' }],
    });
  });
});

describe('biopax detection and registry', () => {
  it('recognises XML and Turtle content and accepts hints', () => {
    const xml =
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" ' +
      'xmlns:bp="http://www.biopax.org/release/biopax-level3.owl#">' +
      '<bp:Protein rdf:about="urn:p"/></rdf:RDF>';
    const turtle =
      '@prefix bp: <http://www.biopax.org/release/biopax-level3.owl#> .\n' +
      '<urn:p> a bp:Protein .\n';
    const probe = (text: string, hint: Record<string, string> = {}) =>
      detector.probe(bytesOf(text), hint);

    expect(probe(xml)).toMatchObject({ ok: true, formatId: 'biopax', confidence: 0.96 });
    expect(probe(turtle)).toMatchObject({ ok: true, formatId: 'biopax', confidence: 0.96 });
    expect(probe('not biopax', { fileName: 'x.biopax.owl' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(probe('not biopax', { formatHint: 'biopax' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
  });

  it('declines non-BioPAX XML, Turtle, TriG and embedded text', () => {
    const probe = (text: string) => detector.probe(bytesOf(text), {});
    expect(
      probe('{"xmlns:bp":"http://www.biopax.org/release/biopax-level3.owl#"}\n<bp:Protein>'),
    ).toMatchObject({ ok: false, refusal: { reason: 'signature-mismatch' } });
    expect(
      probe(
        '<rdf:RDF xmlns:bp="http://www.biopax.org/release/biopax-level3.owl#"><rdf:Description/></rdf:RDF>',
      ).ok,
    ).toBe(false);
    expect(
      probe(
        '<rdf:RDF xmlns:bp="http://www.biopax.org/release/biopax-level1.owl#"><bp:protein/></rdf:RDF>',
      ).ok,
    ).toBe(false);
    expect(probe('@prefix bp: <http://www.biopax.org/release/biopax-level3.owl#> .\n').ok).toBe(
      false,
    );
    expect(
      probe(
        '@prefix bp: <http://www.biopax.org/release/biopax-level3.owl#> .\n' +
          '<urn:g> { <urn:p> a bp:Protein . }',
      ).ok,
    ).toBe(false);
    expect(
      probe(
        '@prefix bp: <http://www.biopax.org/release/biopax-level3.owl#> .\n' +
          '<urn:p> a bp:Other .',
      ).ok,
    ).toBe(false);
  });

  it('exposes both content predicates for direct checks', () => {
    expect(looksLikeBiopaxXml('plain text')).toBe(false);
    expect(
      looksLikeBiopaxXml(
        "<rdf:RDF xmlns:bp='http://www.biopax.org/release/biopax-level2.owl#'><bp:pathway/></rdf:RDF>",
      ),
    ).toBe(true);
    expect(
      looksLikeBiopaxXml(
        '<rdf:RDF xmlns:bp="http://www.biopax.org/release/biopax-level3.owl#"><bp:Other/></rdf:RDF>',
      ),
    ).toBe(false);
    expect(looksLikeBiopaxTurtle('plain text')).toBe(false);
    expect(
      looksLikeBiopaxTurtle(
        '@prefix bp: <http://www.biopax.org/release/biopax-level2.owl#> .\n<urn:p> a bp:pathway .',
      ),
    ).toBe(true);
    expect(
      looksLikeBiopaxTurtle(
        '@prefix bp: <http://www.biopax.org/release/biopax-level3.owl#> .\n<urn:p> a bp:Other .',
      ),
    ).toBe(false);
  });

  it('registers biopax and wins selection over the RDF readers on a BioPAX .owl file', async () => {
    const registry = createBuiltinRegistry();
    expect(registry.capabilities().some((row) => row.formatId === 'biopax')).toBe(true);
    expect(registry.resolve('biopax', '1').ok).toBe(true);
    const text =
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" ' +
      'xmlns:bp="http://www.biopax.org/release/biopax-level3.owl#">' +
      '<bp:Protein rdf:about="https://example.org/p"><bp:displayName>P</bp:displayName></bp:Protein></rdf:RDF>';
    const outcome = await ingest(
      { uri: 'sample.owl', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(text) },
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.bundle.formatId).toBe('biopax');
      expect(outcome.bundle.chunks).toHaveLength(1);
    }
  });
});
