/**
 * The upload-to-export transfer: chunk-to-input mapping for tables and graphs, the named-graph
 * split, every not-representable branch and the `convertUpload` outcomes over real decoders.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { convertUpload, toExportInput } from '../transfer.js';

const utf8 = new TextEncoder();

function chunk(overrides: Partial<NormalisedChunk>): NormalisedChunk {
  return {
    id: 'c1',
    kind: 'row',
    span: { start: 0, end: 1 },
    text: 'x',
    ...overrides,
  };
}

function symbol(labels: Record<string, string>): NormalisedChunk {
  return chunk({ kind: 'symbol', labels });
}

describe('toExportInput', () => {
  it('maps row chunks with cells to a table in first-seen column order', () => {
    const input = toExportInput([
      chunk({ id: 'header', kind: 'block', labels: { role: 'header' } }),
      chunk({ id: 'r1', cells: { name: 'Alice', age: '30' } }),
      chunk({ id: 'r2', cells: { name: 'Bob', city: 'Paris' } }),
    ]);
    expect(input).toEqual({
      kind: 'table',
      columns: ['name', 'age', 'city'],
      rows: [
        ['Alice', '30', ''],
        ['Bob', '', 'Paris'],
      ],
    });
  });

  it('refuses empty chunks, row chunks without cells, mixed kinds and non-header blocks', () => {
    expect(toExportInput([])).toBeUndefined();
    expect(toExportInput([chunk({ kind: 'row' })])).toBeUndefined();
    expect(
      toExportInput([
        chunk({ cells: { a: '1' } }),
        symbol({ subject: 's', predicate: 'p', object: 'o', objectKind: 'iri' }),
      ]),
    ).toBeUndefined();
    expect(toExportInput([chunk({ kind: 'block', labels: { role: 'body' } })])).toBeUndefined();
    expect(toExportInput([chunk({ kind: 'block' })])).toBeUndefined();
    expect(toExportInput([chunk({ kind: 'turn' })])).toBeUndefined();
  });

  it('maps symbol chunks to a graph with blank nodes, typed and tagged literals and named graphs', () => {
    const input = toExportInput([
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/p',
        object: 'http://x/o',
        objectKind: 'iri',
      }),
      symbol({
        subject: '_:b0',
        predicate: 'http://x/p',
        object: 'plain',
        objectKind: 'literal',
      }),
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/name',
        object: 'bonjour',
        objectKind: 'literal',
        objectLanguage: 'fr',
      }),
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/age',
        object: '30',
        objectKind: 'literal',
        objectDatatype: 'http://www.w3.org/2001/XMLSchema#integer',
      }),
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/p',
        object: '_:b1',
        objectKind: 'blank',
        graph: 'http://x/g',
      }),
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/q',
        object: 'in g',
        objectKind: 'literal',
        graph: 'http://x/g',
      }),
      symbol({
        subject: 'http://x/t',
        predicate: 'http://x/q',
        object: 'x',
        objectKind: 'literal',
        graph: 'http://x/g2',
      }),
    ]);
    expect(input).toEqual({
      kind: 'graph',
      quads: [
        {
          s: { kind: 'iri', value: 'http://x/s' },
          p: { kind: 'iri', value: 'http://x/p' },
          o: { kind: 'iri', value: 'http://x/o' },
        },
        {
          s: { kind: 'blank', label: 'b0' },
          p: { kind: 'iri', value: 'http://x/p' },
          o: {
            kind: 'literal',
            value: 'plain',
            datatype: 'http://www.w3.org/2001/XMLSchema#string',
          },
        },
        {
          s: { kind: 'iri', value: 'http://x/s' },
          p: { kind: 'iri', value: 'http://x/name' },
          o: {
            kind: 'literal',
            value: 'bonjour',
            datatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString',
            language: 'fr',
          },
        },
        {
          s: { kind: 'iri', value: 'http://x/s' },
          p: { kind: 'iri', value: 'http://x/age' },
          o: {
            kind: 'literal',
            value: '30',
            datatype: 'http://www.w3.org/2001/XMLSchema#integer',
          },
        },
      ],
      graphs: [
        {
          name: 'http://x/g',
          quads: [
            {
              s: { kind: 'iri', value: 'http://x/s' },
              p: { kind: 'iri', value: 'http://x/p' },
              o: { kind: 'blank', label: 'b1' },
            },
            {
              s: { kind: 'iri', value: 'http://x/s' },
              p: { kind: 'iri', value: 'http://x/q' },
              o: {
                kind: 'literal',
                value: 'in g',
                datatype: 'http://www.w3.org/2001/XMLSchema#string',
              },
            },
          ],
        },
        {
          name: 'http://x/g2',
          quads: [
            {
              s: { kind: 'iri', value: 'http://x/t' },
              p: { kind: 'iri', value: 'http://x/q' },
              o: {
                kind: 'literal',
                value: 'x',
                datatype: 'http://www.w3.org/2001/XMLSchema#string',
              },
            },
          ],
        },
      ],
    });
  });

  it('maps RDF 1.2 directional literals and triple terms from chunk labels', () => {
    const tripleLabel = JSON.stringify({
      subject: { kind: 'iri', text: 'http://x/a' },
      predicate: { kind: 'iri', text: 'http://x/b' },
      object: { kind: 'literal', text: 'o', language: 'en', direction: 'ltr' },
    });
    const nestedLabel = JSON.stringify({
      subject: {
        kind: 'triple',
        text: '',
        triple: {
          subject: { kind: 'blank', text: '_:in' },
          predicate: { kind: 'iri', text: 'http://x/mid' },
          object: { kind: 'literal', text: 'v' },
        },
      },
      predicate: { kind: 'iri', text: 'http://x/p' },
      object: { kind: 'iri', text: 'http://x/o' },
    });
    const input = toExportInput([
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/claims',
        object: '<<( <http://x/a> <http://x/b> "o"@en--ltr )>>',
        objectKind: 'triple',
        objectTriple: tripleLabel,
      }),
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/name',
        object: 'bonjour',
        objectKind: 'literal',
        objectLanguage: 'fr',
        objectDirection: 'rtl',
      }),
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/nested',
        object: '',
        objectKind: 'triple',
        objectTriple: nestedLabel,
      }),
      symbol({
        subject: 'http://x/s',
        predicate: 'http://x/typed',
        object: 'plain',
        objectKind: 'literal',
        objectDatatype: 'http://x/custom',
        objectLanguage: 'en',
      }),
    ]);
    expect(input).toEqual({
      kind: 'graph',
      quads: [
        {
          s: { kind: 'iri', value: 'http://x/s' },
          p: { kind: 'iri', value: 'http://x/claims' },
          o: {
            kind: 'triple',
            subject: { kind: 'iri', value: 'http://x/a' },
            predicate: { kind: 'iri', value: 'http://x/b' },
            object: {
              kind: 'literal',
              value: 'o',
              datatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString',
              language: 'en',
              direction: 'ltr',
            },
          },
        },
        {
          s: { kind: 'iri', value: 'http://x/s' },
          p: { kind: 'iri', value: 'http://x/name' },
          o: {
            kind: 'literal',
            value: 'bonjour',
            datatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString',
            language: 'fr',
            direction: 'rtl',
          },
        },
        {
          s: { kind: 'iri', value: 'http://x/s' },
          p: { kind: 'iri', value: 'http://x/nested' },
          o: {
            kind: 'triple',
            subject: {
              kind: 'triple',
              subject: { kind: 'blank', label: 'in' },
              predicate: { kind: 'iri', value: 'http://x/mid' },
              object: {
                kind: 'literal',
                value: 'v',
                datatype: 'http://www.w3.org/2001/XMLSchema#string',
              },
            },
            predicate: { kind: 'iri', value: 'http://x/p' },
            object: { kind: 'iri', value: 'http://x/o' },
          },
        },
        {
          s: { kind: 'iri', value: 'http://x/s' },
          p: { kind: 'iri', value: 'http://x/typed' },
          o: {
            kind: 'literal',
            value: 'plain',
            datatype: 'http://x/custom',
            language: 'en',
          },
        },
      ],
    });
  });

  it('refuses malformed RDF 1.2 labels rather than guessing a term', () => {
    const base = { subject: 'http://x/s', predicate: 'http://x/p', object: '' };
    const refused = (extra: Record<string, string>) =>
      toExportInput([symbol({ ...base, ...extra })]);

    expect(refused({ objectKind: 'triple' })).toBeUndefined();
    expect(refused({ objectKind: 'triple', objectTriple: '{' })).toBeUndefined();
    expect(refused({ objectKind: 'triple', objectTriple: '5' })).toBeUndefined();
    expect(
      refused({
        objectKind: 'triple',
        objectTriple: JSON.stringify({
          subject: { kind: 'iri', text: 'http://x/a' },
          predicate: { kind: 'literal', text: 'p' },
          object: { kind: 'iri', text: 'http://x/o' },
        }),
      }),
    ).toBeUndefined();
    expect(
      refused({
        objectKind: 'triple',
        objectTriple: JSON.stringify({
          subject: { kind: 'iri', text: 'http://x/a' },
          predicate: { kind: 'iri', text: 'http://x/b' },
          object: { kind: 'blank', text: 'nope' },
        }),
      }),
    ).toBeUndefined();
    expect(
      refused({
        objectKind: 'triple',
        objectTriple: JSON.stringify({
          subject: { kind: 'triple', text: '', triple: 'x' },
          predicate: { kind: 'iri', text: 'http://x/b' },
          object: { kind: 'iri', text: 'http://x/o' },
        }),
      }),
    ).toBeUndefined();
    expect(refused({ objectKind: 'literal', object: 'x', objectDirection: 'up' })).toBeUndefined();
    expect(refused({ objectKind: 'literal', object: 'x', objectDirection: 'ltr' })).toBeUndefined();
  });

  it('refuses symbol chunks whose labels are missing or malformed', () => {
    expect(toExportInput([chunk({ kind: 'symbol' })])).toBeUndefined();
    expect(
      toExportInput([symbol({ predicate: 'p', object: 'o', objectKind: 'iri' })]),
    ).toBeUndefined();
    expect(
      toExportInput([symbol({ subject: 's', object: 'o', objectKind: 'iri' })]),
    ).toBeUndefined();
    expect(toExportInput([symbol({ subject: 's', predicate: 'p' })])).toBeUndefined();
    expect(
      toExportInput([symbol({ subject: 's', predicate: 'p', object: 'o', objectKind: 'other' })]),
    ).toBeUndefined();
    expect(
      toExportInput([symbol({ subject: 's', predicate: 'p', object: 'o', objectKind: 'blank' })]),
    ).toBeUndefined();
    expect(
      toExportInput([symbol({ subject: 's', predicate: 'p', object: '_:', objectKind: 'blank' })]),
    ).toBeUndefined();
  });
});

describe('convertUpload', () => {
  it('throws for a blank name or a non-Uint8Array body', async () => {
    await expect(convertUpload('  ', new Uint8Array())).rejects.toThrow(
      'convertUpload needs a non-blank file name',
    );
    await expect(convertUpload('a.csv', 'x' as never)).rejects.toThrow(
      'convertUpload needs the file bytes as a Uint8Array',
    );
  });

  it('converts a CSV upload into a table input', async () => {
    const reading = await convertUpload('people.csv', utf8.encode('name,age\nAlice,30\nBob,25\n'));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('csv');
    expect(reading.kind).toBe('table');
    expect(reading.sourceHash.length).toBeGreaterThan(0);
    expect(reading.input).toEqual({
      kind: 'table',
      columns: ['name', 'age'],
      rows: [
        ['Alice', '30'],
        ['Bob', '25'],
      ],
    });
  });

  it('converts Turtle and TriG uploads into graph inputs and keeps named graphs', async () => {
    const ttl = await convertUpload(
      'data.ttl',
      utf8.encode('@prefix ex: <http://x/> .\nex:s ex:p "o" .\n'),
    );
    expect(ttl.ok).toBe(true);
    if (ttl.ok) {
      expect(ttl.formatId).toBe('turtle');
      expect(ttl.kind).toBe('graph');
      expect(ttl.input).toEqual({
        kind: 'graph',
        quads: [
          {
            s: { kind: 'iri', value: 'http://x/s' },
            p: { kind: 'iri', value: 'http://x/p' },
            o: {
              kind: 'literal',
              value: 'o',
              datatype: 'http://www.w3.org/2001/XMLSchema#string',
            },
          },
        ],
      });
    }
    const trig = await convertUpload(
      'data.trig',
      utf8.encode('<http://x/g> { <http://x/s> <http://x/p> "o" }\n'),
    );
    expect(trig.ok).toBe(true);
    if (trig.ok) {
      expect(trig.formatId).toBe('trig');
      expect(trig.input).toEqual({
        kind: 'graph',
        quads: [],
        graphs: [
          {
            name: 'http://x/g',
            quads: [
              {
                s: { kind: 'iri', value: 'http://x/s' },
                p: { kind: 'iri', value: 'http://x/p' },
                o: {
                  kind: 'literal',
                  value: 'o',
                  datatype: 'http://www.w3.org/2001/XMLSchema#string',
                },
              },
            ],
          },
        ],
      });
    }
  });

  it('converts an RDF 1.2 Turtle upload with a triple term and a direction tag', async () => {
    const ttl = await convertUpload(
      'rdf12.ttl',
      utf8.encode(
        '@prefix ex: <http://x/> .\nex:s ex:claims <<( ex:a ex:b "o"@en--ltr )>> ;\n  ex:note "hi"@ar--rtl .\n',
      ),
    );
    expect(ttl.ok).toBe(true);
    if (ttl.ok) {
      expect(ttl.formatId).toBe('turtle');
      expect(ttl.input).toEqual({
        kind: 'graph',
        quads: [
          {
            s: { kind: 'iri', value: 'http://x/s' },
            p: { kind: 'iri', value: 'http://x/claims' },
            o: {
              kind: 'triple',
              subject: { kind: 'iri', value: 'http://x/a' },
              predicate: { kind: 'iri', value: 'http://x/b' },
              object: {
                kind: 'literal',
                value: 'o',
                datatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString',
                language: 'en',
                direction: 'ltr',
              },
            },
          },
          {
            s: { kind: 'iri', value: 'http://x/s' },
            p: { kind: 'iri', value: 'http://x/note' },
            o: {
              kind: 'literal',
              value: 'hi',
              datatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString',
              language: 'ar',
              direction: 'rtl',
            },
          },
        ],
      });
    }
  });

  it('reports ingestion refusals and not-representable chunks', async () => {
    const empty = await convertUpload('empty.csv', new Uint8Array());
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.refusals[0]?.reason).toBe('empty');

    const markdown = await convertUpload('notes.md', utf8.encode('# Title\n\nSome prose.\n'));
    expect(markdown.ok).toBe(false);
    if (!markdown.ok) {
      expect(markdown.refusals).toHaveLength(1);
      expect(markdown.refusals[0]?.reason).toBe('not-representable');
      expect(markdown.refusals[0]?.detail).toContain('neither a table nor a graph');
    }
  });
});
