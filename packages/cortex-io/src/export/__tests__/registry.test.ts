import { describe, expect, it } from 'vitest';
import { iri, literal } from '@agentix-e/cortex-core/ontology';
import {
  EXPORT_CATALOG,
  EXPORT_FORMATS,
  ExportError,
  exportKnowledge,
  exportMetadata,
  negotiate,
  parseAccept,
  type ExportFormat,
  type ExportInput,
  type InputKind,
} from '../index.js';

const EX = 'http://example.org/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

const graph: ExportInput = {
  kind: 'graph',
  quads: [
    { s: iri(`${EX}a`), p: iri(`${RDF}type`), o: iri(`${EX}T`) },
    { s: iri(`${EX}a`), p: iri(`${EX}name`), o: literal('Alice') },
  ],
};

const sampleForKind: Record<InputKind, ExportInput> = {
  graph,
  table: { kind: 'table', columns: ['a'], rows: [['1']] },
  select: { kind: 'select', variables: [], rows: [] },
  ask: { kind: 'ask', boolean: true },
  skos: { kind: 'skos', scheme: { iri: `${EX}s` }, concepts: [] },
  shacl: { kind: 'shacl', shapes: [] },
  okf: { kind: 'okf', bundle: { concepts: [] } },
  obo: { kind: 'obo', document: { ontology: 'go', terms: [] } },
};

describe('export metadata', () => {
  it('lists every format in catalog order with a default variant and extension', () => {
    const rows = exportMetadata();
    expect(rows).toHaveLength(21);
    expect(rows.map((row) => row.format)).toEqual([...EXPORT_FORMATS]);
    expect(Object.keys(EXPORT_CATALOG)).toEqual([...EXPORT_FORMATS]);
    for (const row of rows) {
      expect(row.variants.length).toBeGreaterThan(0);
      expect(row.extension.length).toBeGreaterThan(0);
      expect(row.mediaType).toContain('/');
      expect(row.inputKinds.length).toBeGreaterThan(0);
      expect(rows.filter((other) => other.format === row.format)).toHaveLength(1);
    }
  });

  it('returns the catalog rows as metadata', () => {
    expect(exportMetadata()[0]).toBe(EXPORT_CATALOG['turtle']);
  });
});

describe('exportKnowledge', () => {
  it('exports every format from a matching input and reports the catalog metadata', () => {
    for (const row of exportMetadata()) {
      const input = sampleForKind[row.inputKinds[0] as InputKind];
      const artifact = exportKnowledge(input, row.format);
      expect(artifact.format).toBe(row.format);
      expect(artifact.mediaType).toBe(row.mediaType);
      expect(artifact.extension).toBe(row.extension);
      expect(artifact.variant).toBe(row.variants[0]);
      expect(artifact.files[artifact.entry]).toBe(artifact.text);
      expect(Object.keys(artifact.files)).toContain(artifact.entry);
    }
  });

  it('accepts the non-default Turtle and TriG variant', () => {
    for (const format of ['turtle', 'trig'] as const) {
      const artifact = exportKnowledge(graph, format, { variant: 'full' });
      expect(artifact.variant).toBe('full');
      expect(artifact.text).not.toContain('@prefix');
    }
  });

  it('refuses an unknown format, an unknown variant and every input-kind mismatch by name', () => {
    try {
      exportKnowledge(graph, 'nope' as ExportFormat);
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(ExportError);
      expect((error as ExportError).code).toBe('unsupported-format');
      expect((error as Error).message).toBe('format "nope" is not exported by cortex-io');
    }
    try {
      exportKnowledge(graph, 'ntriples', { variant: 'full' });
      throw new Error('expected a refusal');
    } catch (error) {
      expect((error as ExportError).code).toBe('unknown-variant');
      expect((error as Error).message).toBe(
        'format "ntriples" has no variant "full" (known: standard, canonical)',
      );
    }
    const kinds: InputKind[] = ['graph', 'table', 'select', 'ask', 'skos', 'shacl', 'okf', 'obo'];
    for (const row of exportMetadata()) {
      const wrong = kinds.find((kind) => !row.inputKinds.includes(kind));
      expect(wrong).toBeDefined();
      expect(() => exportKnowledge(sampleForKind[wrong as InputKind], row.format)).toThrow(
        ExportError,
      );
      try {
        exportKnowledge(sampleForKind[wrong as InputKind], row.format);
      } catch (error) {
        expect((error as ExportError).code).toBe('input-mismatch');
      }
    }
  });

  it('forwards prefix overrides through the options', () => {
    const artifact = exportKnowledge(graph, 'turtle', { prefixes: { custom: EX } });
    expect(artifact.text).toContain('custom:a');
  });
});

describe('parseAccept', () => {
  it('returns no ranges for a missing or empty header', () => {
    expect(parseAccept(undefined)).toEqual([]);
    expect(parseAccept('')).toEqual([]);
    expect(negotiate('')).toBeUndefined();
  });

  it('parses media ranges, parameters, quotes and q values', () => {
    expect(
      parseAccept('Text/Turtle ; q=0.8 , application/ld+json;profile="http://x/p";q=1'),
    ).toEqual([
      { type: 'text', subtype: 'turtle', q: 0.8 },
      { type: 'application', subtype: 'ld+json', q: 1, profile: 'http://x/p' },
    ]);
  });

  it('drops malformed ranges and treats invalid q values as zero, clamping the rest', () => {
    expect(
      parseAccept(
        'text, /plain, text/, a/b/c, image/png;bare, image/gif;q=abc, image/webp;q=7, image/avif;q=-1',
      ),
    ).toEqual([
      { type: 'image', subtype: 'png', q: 1 },
      { type: 'image', subtype: 'gif', q: 0 },
      { type: 'image', subtype: 'webp', q: 1 },
      { type: 'image', subtype: 'avif', q: 0 },
    ]);
  });

  it('strips only matching double quotes and keeps a single-character quoted value', () => {
    expect(parseAccept('a/b;profile="x"')).toEqual([
      { type: 'a', subtype: 'b', q: 1, profile: 'x' },
    ]);
    expect(parseAccept('a/b;profile=q')).toEqual([{ type: 'a', subtype: 'b', q: 1, profile: 'q' }]);
    expect(parseAccept('a/b;profile="')).toEqual([{ type: 'a', subtype: 'b', q: 1, profile: '"' }]);
    expect(parseAccept('text/turtle;charset=utf-8')).toEqual([
      { type: 'text', subtype: 'turtle', q: 1 },
    ]);
  });
});

describe('negotiate', () => {
  it('chooses by media type, q value and specificity', () => {
    expect(negotiate('text/turtle')).toEqual({
      format: 'turtle',
      mediaType: 'text/turtle',
      variant: 'compact',
      q: 1,
    });
    expect(negotiate('application/json;q=0.1, text/csv;q=0.9', { kind: 'table' })?.format).toBe(
      'csv',
    );
    expect(negotiate('*/*;q=0.8, text/turtle;q=0.8')?.format).toBe('turtle');
    expect(negotiate('text/*', { kind: 'graph' })?.format).toBe('turtle');
    expect(negotiate('*/*', { kind: 'graph' })?.format).toBe('turtle');
    expect(negotiate('*/*', { kind: 'table' })?.format).toBe('csv');
    expect(negotiate('*/*', { kind: 'select' })?.format).toBe('sparql-json');
  });

  it('returns the caller variant when one is named', () => {
    expect(negotiate('text/turtle', { variant: 'full' })).toEqual({
      format: 'turtle',
      mediaType: 'text/turtle',
      variant: 'full',
      q: 1,
    });
  });

  it('separates CSV by input kind and SKOS/SHACL by profile', () => {
    expect(negotiate('text/csv')?.format).toBe('sparql-csv');
    expect(negotiate('text/csv', { kind: 'select' })?.format).toBe('sparql-csv');
    expect(negotiate('text/csv', { kind: 'table' })?.format).toBe('csv');
    const skosProfile = 'http://www.w3.org/2004/02/skos/core#';
    expect(negotiate(`text/turtle;profile="${skosProfile}"`, { kind: 'skos' })?.format).toBe(
      'skos',
    );
    expect(negotiate('text/turtle', { kind: 'skos' })).toBeUndefined();
    expect(negotiate(`text/turtle;profile="${skosProfile}"`, { kind: 'graph' })).toBeUndefined();
    expect(negotiate('*/*', { kind: 'skos' })?.format).toBe('skos');
    expect(
      negotiate('text/turtle;profile="http://www.w3.org/ns/shacl#"', { kind: 'shacl' })?.format,
    ).toBe('shacl');
  });

  it('excludes q=0 ranges and returns undefined when nothing matches', () => {
    expect(negotiate('text/turtle;q=0, */*;q=0.5', { kind: 'graph' })?.format).toBe('turtle');
    expect(negotiate('image/png')).toBeUndefined();
    expect(negotiate(undefined)).toBeUndefined();
  });

  it('prefers the more specific range among equal q values and keeps catalog order for exact ties', () => {
    expect(negotiate('text/*;q=0.5, text/csv;q=0.5', { kind: 'table' })?.format).toBe('csv');
    const first = negotiate('*/*', { kind: 'obo' })?.format;
    expect(first).toBe('obo');
    const tie = negotiate('text/turtle, text/turtle;q=0.5');
    expect(tie?.format).toBe('turtle');
    expect(tie?.q).toBe(1);
  });
});
