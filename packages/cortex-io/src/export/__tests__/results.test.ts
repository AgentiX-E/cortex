import { describe, expect, it } from 'vitest';
import { iri, literal, type Term } from '@agentix-e/cortex-core/ontology';
import {
  exportKnowledge,
  ExportError,
  type AskInput,
  type SelectInput,
  type TableInput,
} from '../index.js';

const EX = 'http://example.org/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_LANG = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';

const lang = (value: string, language: string): Term => ({
  kind: 'literal',
  value,
  datatype: RDF_LANG,
  language,
});
const blank = (label: string): Term => ({ kind: 'blank', label });

const select: SelectInput = {
  kind: 'select',
  variables: ['who', 'age', 'tag'],
  rows: [
    { who: iri(`${EX}alice`), age: literal('30', `${XSD}integer`), tag: lang('hi', 'en') },
    { who: blank('b0'), age: literal('1,5'), tag: literal('a "quote", ok') },
    { who: iri(`${EX}bob`) },
    {},
  ],
};

const ask: AskInput = { kind: 'ask', boolean: false };

describe('SPARQL JSON results', () => {
  it('writes the head and bindings with term kinds preserved', () => {
    const artifact = exportKnowledge(select, 'sparql-json');
    expect(artifact.mediaType).toBe('application/sparql-results+json');
    expect(JSON.parse(artifact.text)).toEqual({
      head: { vars: ['who', 'age', 'tag'] },
      results: {
        bindings: [
          {
            who: { type: 'uri', value: `${EX}alice` },
            age: { type: 'literal', value: '30', datatype: `${XSD}integer` },
            tag: { type: 'literal', value: 'hi', 'xml:lang': 'en' },
          },
          {
            who: { type: 'bnode', value: 'b0' },
            age: { type: 'literal', value: '1,5' },
            tag: { type: 'literal', value: 'a "quote", ok' },
          },
          { who: { type: 'uri', value: `${EX}bob` } },
          {},
        ],
      },
    });
  });

  it('refuses an input that is neither select nor ask', () => {
    const table = { kind: 'table', columns: [], rows: [] } as const;
    expect(() => exportKnowledge(table, 'sparql-json')).toThrow(
      'the sparql-json exporter reads a select or ask input, got "table"',
    );
    expect(() => exportKnowledge(table, 'sparql-xml')).toThrow(
      'the sparql-xml exporter reads a select or ask input, got "table"',
    );
  });

  it('writes boolean results for ASK', () => {
    expect(JSON.parse(exportKnowledge(ask, 'sparql-json').text)).toEqual({
      head: {},
      boolean: false,
    });
    expect(JSON.parse(exportKnowledge({ kind: 'ask', boolean: true }, 'sparql-json').text)).toEqual(
      {
        head: {},
        boolean: true,
      },
    );
  });
});

describe('SPARQL XML results', () => {
  it('writes head variables, bindings and each term form', () => {
    const artifact = exportKnowledge(select, 'sparql-xml');
    expect(artifact.mediaType).toBe('application/sparql-results+xml');
    expect(artifact.extension).toBe('srx');
    const text = artifact.text;
    expect(
      text.startsWith(
        '<?xml version="1.0" encoding="utf-8"?>\n<sparql xmlns="http://www.w3.org/2005/sparql-results#">\n',
      ),
    ).toBe(true);
    expect(text).toContain('    <variable name="who"/>');
    expect(text).toContain(`        <uri>${EX}alice</uri>`);
    expect(text).toContain(`        <literal datatype="${XSD}integer">30</literal>`);
    expect(text).toContain('        <literal xml:lang="en">hi</literal>');
    expect(text).toContain('        <bnode>b0</bnode>');
    expect(text).toContain('        <literal>a &quot;quote&quot;, ok</literal>');
    expect(text).toContain(
      '      <binding name="who">\n        <uri>http://example.org/bob</uri>\n      </binding>',
    );
    expect(text).toContain('    <result>\n    </result>');
    expect(text.endsWith('  </results>\n</sparql>\n')).toBe(true);
  });

  it('escapes XML text and attributes', () => {
    const tricky: SelectInput = {
      kind: 'select',
      variables: ['a<b&c'],
      rows: [{ 'a<b&c': literal('x < y & "z"') }],
    };
    const text = exportKnowledge(tricky, 'sparql-xml').text;
    expect(text).toContain('<variable name="a&lt;b&amp;c"/>');
    expect(text).toContain('<binding name="a&lt;b&amp;c">');
    expect(text).toContain('<literal>x &lt; y &amp; &quot;z&quot;</literal>');
  });

  it('writes ASK booleans and an empty head', () => {
    expect(exportKnowledge(ask, 'sparql-xml').text).toContain(
      '  <head/>\n  <boolean>false</boolean>\n',
    );
    expect(exportKnowledge({ kind: 'ask', boolean: true }, 'sparql-xml').text).toContain(
      '  <boolean>true</boolean>\n',
    );
  });
});

describe('SPARQL CSV results', () => {
  it('writes a header without question marks, CRLF rows, quoted fields and empty cells for unbound variables', () => {
    const artifact = exportKnowledge(select, 'sparql-csv');
    expect(artifact.mediaType).toBe('text/csv');
    expect(artifact.text).toBe(
      [
        'who,age,tag',
        'http://example.org/alice,30,hi',
        '_:b0,"1,5","a ""quote"", ok"',
        'http://example.org/bob,,',
        ',,',
      ].join('\r\n') + '\r\n',
    );
  });

  it('quotes a header field that contains a comma', () => {
    const unusual: SelectInput = {
      kind: 'select',
      variables: ['a,b'],
      rows: [{ 'a,b': literal('x') }],
    };
    expect(exportKnowledge(unusual, 'sparql-csv').text).toBe('"a,b"\r\nx\r\n');
  });
});

describe('SPARQL TSV results', () => {
  it('writes a header with question marks, Turtle terms, shorthand numbers and escaped literals', () => {
    const artifact = exportKnowledge(select, 'sparql-tsv');
    expect(artifact.mediaType).toBe('text/tab-separated-values');
    expect(artifact.text).toBe(
      [
        '?who\t?age\t?tag',
        `<${EX}alice>\t30\t"hi"@en`,
        `_:b0\t"1,5"\t"a \\"quote\\", ok"`,
        `<${EX}bob>\t\t`,
        '\t\t',
      ].join('\n') + '\n',
    );
  });

  it('writes an escaped tab and newline inside a literal', () => {
    const tricky: SelectInput = {
      kind: 'select',
      variables: ['v'],
      rows: [{ v: literal('a\tb\nc') }],
    };
    expect(exportKnowledge(tricky, 'sparql-tsv').text).toBe('?v\n"a\\tb\\nc"\n');
  });
});

describe('SPARQL exporter refusals', () => {
  it('refuses ASK for CSV and TSV and refuses tables for JSON and XML', () => {
    for (const format of ['sparql-csv', 'sparql-tsv'] as const) {
      expect(() => exportKnowledge(ask, format)).toThrow(
        `the ${format} exporter reads a select input, got "ask"`,
      );
      try {
        exportKnowledge(ask, format);
      } catch (error) {
        expect((error as ExportError).code).toBe('input-mismatch');
      }
    }
    for (const format of ['sparql-json', 'sparql-xml'] as const) {
      expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, format)).toThrow(
        ExportError,
      );
    }
  });

  it('refuses a literal subject or a triple term in a binding', () => {
    const literalSubject: SelectInput = {
      kind: 'select',
      variables: ['v'],
      rows: [
        {
          v: { kind: 'triple', subject: iri(EX), predicate: iri(EX + 'p'), object: iri(EX + 'o') },
        },
      ],
    };
    expect(() => exportKnowledge(literalSubject, 'sparql-json')).toThrow(
      'triple terms are not written by the sparql-json exporter',
    );
    expect(() => exportKnowledge(literalSubject, 'sparql-xml')).toThrow(
      'triple terms are not written by the sparql-xml exporter',
    );
    expect(() => exportKnowledge(literalSubject, 'sparql-csv')).toThrow(
      'triple terms are not written by the sparql-csv exporter',
    );
    expect(() => exportKnowledge(literalSubject, 'sparql-tsv')).toThrow(
      'triple terms are not written by the sparql-tsv exporter',
    );
  });
});

describe('CSV and TSV tables', () => {
  const table: TableInput = {
    kind: 'table',
    columns: ['a', 'b'],
    rows: [
      ['1', 'x,y'],
      ['say "hi"', 'multi\nline'],
    ],
  };

  it('writes RFC 4180 CSV with CRLF records', () => {
    const artifact = exportKnowledge(table, 'csv');
    expect(artifact.mediaType).toBe('text/csv');
    expect(artifact.text).toBe('a,b\r\n1,"x,y"\r\n"say ""hi""","multi\nline"\r\n');
  });

  it('writes escaped TSV with LF records', () => {
    const artifact = exportKnowledge(
      {
        kind: 'table',
        columns: ['a', 'b'],
        rows: [
          ['1', 'x\ty'],
          ['back\\slash', 'line\nbreak\r\nend'],
        ],
      },
      'tsv',
    );
    expect(artifact.text).toBe('a\tb\n1\tx\\ty\nback\\\\slash\tline\\nbreak\\r\\nend\n');
  });

  it('writes a header only for an empty table', () => {
    expect(exportKnowledge({ kind: 'table', columns: ['a', 'b'], rows: [] }, 'csv').text).toBe(
      'a,b\r\n',
    );
    expect(exportKnowledge({ kind: 'table', columns: ['a', 'b'], rows: [] }, 'tsv').text).toBe(
      'a\tb\n',
    );
  });

  it('refuses a row whose length disagrees with the columns, naming the row', () => {
    const bad: TableInput = {
      kind: 'table',
      columns: ['a', 'b'],
      rows: [['1', '2'], ['only one']],
    };
    try {
      exportKnowledge(bad, 'csv');
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(ExportError);
      expect((error as ExportError).code).toBe('invalid-input');
      expect((error as Error).message).toBe(
        'the csv exporter cannot write row 2: 1 cells for 2 columns',
      );
    }
    expect(() => exportKnowledge(bad, 'tsv')).toThrow(
      'the tsv exporter cannot write row 2: 1 cells for 2 columns',
    );
  });

  it('refuses a non-table input', () => {
    expect(() => exportKnowledge(select, 'csv')).toThrow(
      'the csv exporter reads a table input, got "select"',
    );
    expect(() => exportKnowledge(select, 'tsv')).toThrow(
      'the tsv exporter reads a table input, got "select"',
    );
  });
});
