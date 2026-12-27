/**
 * The OWL 2 adapters: detection confidence on shared `.owl` files, anchored triple chunks whose
 * spans slice the source text, refusals and end-to-end format selection in `ingest`.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, IngestionPorts, SourceBlob } from '../spi/contracts.js';
import { owlFunctionalAdapter, owlXmlAdapter } from '../adapters/structured/owl.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const utf8 = new TextEncoder();
const OWL = 'http://www.w3.org/2002/07/owl#';

function entryOf(adapter: typeof owlFunctionalAdapter) {
  if (adapter.detector === undefined || adapter.decoder === undefined) {
    throw new Error('owl adapter fixture is incomplete');
  }
  return { detector: adapter.detector, decoder: adapter.decoder };
}

const functional = entryOf(owlFunctionalAdapter);
const owlxml = entryOf(owlXmlAdapter);

function blobOf(text: string, uri = 'http://ex/doc.ofn'): SourceBlob {
  return { ref: { uri, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) };
}

function decode(
  entry: ReturnType<typeof entryOf>,
  text: string,
  uri = 'http://ex/doc.ofn',
): DecodeOutcome {
  return entry.decoder.decode(blobOf(text, uri), { sourceHash: 'h', graph: 'g' });
}

const FUNCTIONAL_DOC =
  'Prefix(:=<http://ex/>)Ontology(<http://ex/o> Declaration(Class(:A)) SubClassOf(:A ObjectIntersectionOf(:B :C)))';
const XML_DOC = `<?xml version="1.0"?><Ontology xmlns="${OWL}"><Declaration><Class IRI="http://ex/A"/></Declaration></Ontology>`;

describe('owl probes', () => {
  it('accepts format hints and extensions with 0.95 confidence', () => {
    const bytes = utf8.encode('x');
    expect(functional.detector.probe(bytes, { formatHint: 'OWL-FUNCTIONAL' })).toMatchObject({
      ok: true,
      formatId: 'owl-functional',
      confidence: 0.95,
    });
    expect(functional.detector.probe(bytes, { fileName: 'a.OFN' })).toMatchObject({ ok: true });
    expect(owlxml.detector.probe(bytes, { formatHint: 'owl-xml' })).toMatchObject({
      ok: true,
      formatId: 'owl-xml',
      confidence: 0.95,
    });
    expect(owlxml.detector.probe(bytes, { fileName: 'a.owlxml' })).toMatchObject({ ok: true });
    expect(owlxml.detector.probe(bytes, { uri: 'dir/a.OWX' })).toMatchObject({ ok: true });
  });

  it('refuses empty bytes, unrelated hints and unrelated content', () => {
    for (const entry of [functional, owlxml]) {
      expect(entry.detector.probe(new Uint8Array(), {})).toMatchObject({
        ok: false,
        refusal: { reason: 'empty' },
      });
      expect(
        entry.detector.probe(utf8.encode('hello world'), { fileName: 'notes.txt' }),
      ).toMatchObject({ ok: false, refusal: { reason: 'signature-mismatch' } });
      expect(entry.detector.probe(utf8.encode('   \n  '), {})).toMatchObject({ ok: false });
    }
  });

  it('recognises Functional-Style content at 0.97, with leading comments and whitespace', () => {
    const shape = (text: string) => functional.detector.probe(utf8.encode(text), {});
    expect(shape('Ontology()')).toMatchObject({ ok: true, confidence: 0.97 });
    expect(shape('  \n# a comment\nPrefix(:=<http://ex/>)Ontology()')).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(shape('Prefix (:=<http://ex/>)Ontology()')).toMatchObject({ ok: true });
    expect(shape('Ontology\t()')).toMatchObject({ ok: true });
    expect(shape('# no newline at all')).toMatchObject({ ok: false });
    expect(shape('OntologyX()')).toMatchObject({ ok: false });
    expect(shape('hello')).toMatchObject({ ok: false });
  });

  it('recognises OWL/XML content at 0.97 after a prolog, comments and a doctype', () => {
    const shape = (text: string) => owlxml.detector.probe(utf8.encode(text), {});
    expect(
      shape(
        `<?xml version="1.0"?><!-- note --><!DOCTYPE Ontology><owl:Ontology xmlns:owl="${OWL}"/>`,
      ),
    ).toMatchObject({ ok: true, confidence: 0.97 });
    expect(shape(`<Ontology xmlns="${OWL}" ontologyIRI="http://ex/o"/>`)).toMatchObject({
      ok: true,
    });
    expect(shape('<Ontology>')).toMatchObject({ ok: false });
    expect(shape(`<Other xmlns="${OWL}"/>`)).toMatchObject({ ok: false });
    expect(shape('no markup here')).toMatchObject({ ok: false });
    expect(shape('<?xml version="1.0"')).toMatchObject({ ok: false });
    expect(shape('<!-- unterminated comment')).toMatchObject({ ok: false });
    expect(shape('<!DOCTYPE html')).toMatchObject({ ok: false });
    expect(shape('<Ontology xmlns="http://example.org/"/>')).toMatchObject({ ok: false });
  });
});

describe('owl decoders', () => {
  it('decodes Functional-Style documents into one symbol chunk per mapped triple', () => {
    const outcome = decode(functional, FUNCTIONAL_DOC);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.length).toBeGreaterThan(2);
    const texts = outcome.chunks.map((chunk) => chunk.text);
    expect(texts).toContain('Declaration(Class(:A))');
    const first = outcome.chunks[0]!;
    expect(first).toMatchObject({
      id: 'triple-1',
      kind: 'symbol',
      labels: {
        subject: 'http://ex/o',
        predicate: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
        object: `${OWL}Ontology`,
        objectKind: 'iri',
      },
    });
  });

  it('keeps spans as code-point ranges after an astral character in a comment', () => {
    const text = `# 😀\nPrefix(:=<http://ex/>)Ontology(Declaration(Class(:A)))`;
    const outcome = decode(functional, text, 'http://ex/doc.ofn');
    expect(outcome.refusals).toEqual([]);
    const declaration = outcome.chunks.find((chunk) => chunk.text === 'Declaration(Class(:A))');
    expect(declaration).toBeDefined();
    expect(Array.from(text).slice(declaration!.span.start, declaration!.span.end).join('')).toBe(
      declaration!.text,
    );
  });

  it('labels datatyped, language-tagged and blank-node objects', () => {
    const outcome = decode(
      functional,
      'Prefix(:=<http://ex/>)Ontology(DataPropertyAssertion(:dp :a "v"@en) DataPropertyAssertion(:dp :a "1"^^xsd:integer) SubClassOf(:A ObjectIntersectionOf(:B :C)))',
    );
    const labels = outcome.chunks.map((chunk) => chunk.labels ?? {});
    expect(labels).toContainEqual(
      expect.objectContaining({ object: 'v', objectKind: 'literal', objectLanguage: 'en' }),
    );
    expect(labels).toContainEqual(
      expect.objectContaining({
        object: '1',
        objectKind: 'literal',
        objectDatatype: 'http://www.w3.org/2001/XMLSchema#integer',
      }),
    );
    expect(
      labels.some((one) => one.objectKind === 'blank' && String(one.object).startsWith('_:')),
    ).toBe(true);
  });

  it('refuses empty sources and syntax errors with a format-prefixed detail', () => {
    expect(decode(functional, '   ')).toMatchObject({
      chunks: [],
      refusals: [{ reason: 'empty' }],
    });
    const broken = decode(functional, 'Ontology( EquivalentClasses(:A) )');
    expect(broken.chunks).toEqual([]);
    expect(broken.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(broken.refusals[0]!.detail).toMatch(/^owl-functional: .*undeclared prefix/);
  });

  it('resolves relative IRIs only when the source URI is absolute', () => {
    const text = 'Ontology(Declaration(Class(<A>)))';
    const resolved = decode(functional, text, 'http://ex/dir/doc.ofn');
    expect(resolved.refusals).toEqual([]);
    expect(resolved.chunks[1]!.labels).toMatchObject({ subject: 'http://ex/dir/A' });
    const refused = decode(functional, text, 'relative/doc.ofn');
    expect(refused.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(refused.refusals[0]!.detail).toMatch(/^owl-functional: relative IRI/);
  });

  it('decodes OWL/XML documents and refuses malformed XML or non-OWL roots', () => {
    const outcome = decode(owlxml, XML_DOC, 'http://ex/doc.owx');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.some((chunk) => chunk.text.includes('<Class IRI="http://ex/A"/>'))).toBe(
      true,
    );
    const broken = decode(
      owlxml,
      `<Ontology xmlns="${OWL}"><Declaration></Ontology>`,
      'http://ex/x.owx',
    );
    expect(broken.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(broken.refusals[0]!.detail).toMatch(/^owl-xml: /);
    const wrongRoot = decode(owlxml, '<Other xmlns="http://ex/"/>');
    expect(wrongRoot.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(wrongRoot.refusals[0]!.detail).toMatch(/^owl-xml: .*root element must be <Ontology>/);
    expect(decode(owlxml, '', 'http://ex/doc.owx')).toMatchObject({
      chunks: [],
      refusals: [{ reason: 'empty' }],
    });
    const relative = decode(
      owlxml,
      `<Ontology xmlns="${OWL}"><Declaration><Class IRI="A"/></Declaration></Ontology>`,
      'relative/doc.owx',
    );
    expect(relative.refusals[0]!.detail).toMatch(/^owl-xml: relative IRI/);
  });

  it('declares the shared capabilities', () => {
    expect(functional.decoder.capabilities).toEqual(['span-addressable', 'streaming']);
    expect(owlxml.decoder.capabilities).toEqual(['span-addressable', 'streaming']);
  });
});

describe('owl registry and ingest', () => {
  it('registers both formats in the built-in registry', () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('owl-functional', '1')).toMatchObject({ ok: true });
    expect(registry.resolve('owl-xml', '1')).toMatchObject({ ok: true });
    const ids = registry.detectors().map((detector) => detector.id);
    expect(ids).toContain('owl-functional-detector');
    expect(ids).toContain('owl-xml-detector');
    expect(registry.capabilities().find((one) => one.formatId === 'owl-functional')).toMatchObject({
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
    });
  });

  it('picks each OWL syntax over RDF/XML on .owl files by content confidence', async () => {
    const portsOf = (text: string): IngestionPorts => ({
      readSource: async () => utf8.encode(text),
    });
    const functionalOutcome = await ingest(
      { uri: 'http://ex/model.owl', tenant: 'T', workspace: 'W' },
      portsOf(FUNCTIONAL_DOC),
    );
    expect(functionalOutcome.ok).toBe(true);
    if (functionalOutcome.ok) expect(functionalOutcome.bundle.formatId).toBe('owl-functional');
    const xmlOutcome = await ingest(
      { uri: 'http://ex/model.owl', tenant: 'T', workspace: 'W' },
      portsOf(XML_DOC),
    );
    expect(xmlOutcome.ok).toBe(true);
    if (xmlOutcome.ok) expect(xmlOutcome.bundle.formatId).toBe('owl-xml');
  });
});
