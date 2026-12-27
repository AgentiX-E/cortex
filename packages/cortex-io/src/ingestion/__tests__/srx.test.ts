/**
 * The SPARQL Results XML (`srx`) adapter: probing, the shared result-table chunk shape, RDF 1.2
 * triple terms, and every named `srx:` refusal.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { srxAdapter } from '../adapters/structured/srx.js';

const NS = 'http://www.w3.org/2005/sparql-results#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.srx', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (srxAdapter.detector === undefined || srxAdapter.decoder === undefined) {
    throw new Error('srx adapter fixture is incomplete');
  }
  return { detector: srxAdapter.detector, decoder: srxAdapter.decoder };
}

const doc = (body: string): string => `<sparql xmlns="${NS}">${body}</sparql>`;

function decode(text: string): DecodeOutcome {
  return entry().decoder.decode(blobOf(text), ctx);
}

function failureOf(text: string): string {
  const outcome = decode(text);
  expect(outcome.chunks, text).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  return outcome.refusals[0]?.detail as string;
}

describe('srx probe', () => {
  it('accepts hints, extensions and the results namespace, and refuses the rest', () => {
    const { detector } = entry();
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'SRX' })).toMatchObject({
      ok: true,
      formatId: 'srx',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'avg.SRX' })).toMatchObject({
      ok: true,
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { uri: 'results.srx' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf(doc('<head/><boolean>true</boolean>')), {})).toMatchObject({
      ok: true,
      formatId: 'srx',
      confidence: 0.9,
    });
    expect(
      detector.probe(
        bytesOf(`  <?xml version="1.0"?>\n<!-- export -->\n<sparql xmlns="${NS}"><head/></sparql>`),
        {},
      ),
    ).toMatchObject({ ok: true, confidence: 0.9 });
    expect(detector.probe(bytesOf('<sparql><head/></sparql>'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch', detail: 'content does not match srx' },
    });
    expect(detector.probe(bytesOf(`<rdf:RDF xmlns:rdf="${NS}"></rdf:RDF>`), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({ ok: false });
  });

  it('walks the prolog linearly and refuses unclosed or misaligned prologs', () => {
    const { detector } = entry();
    const refused = [
      `<?xml version="1.0" http://www.w3.org/2005/sparql-results#`,
      `<!-- http://www.w3.org/2005/sparql-results#`,
      `<!-- http://www.w3.org/2005/sparql-results# -->   `,
      `<sparqlx xmlns="${NS}"><head/></sparqlx>`,
    ];
    for (const text of refused) {
      expect(detector.probe(bytesOf(text), {}), text).toMatchObject({ ok: false });
    }
    for (const text of [
      `<!-- one --> <!-- two -->\n<sparql xmlns="${NS}"><head/></sparql>`,
      `<!-- http://www.w3.org/2005/sparql-results# --><sparql`,
    ]) {
      expect(detector.probe(bytesOf(text), {}), text).toMatchObject({ ok: true, confidence: 0.9 });
    }
  });
});

describe('srx decode', () => {
  const { decoder } = entry();

  it('emits a head block and one row per solution with typed cells and labels', () => {
    const text = [
      '<?xml version="1.0" encoding="utf-8"?>',
      `<sparql xmlns="${NS}">`,
      '  <head>',
      '    <variable name="s"/>',
      '    <variable name="v"/>',
      '    <variable name="n"/>',
      '    <variable name="t"/>',
      '    <variable name="missing"/>',
      '    <link href="http://example.org/meta"/>',
      '  </head>',
      '  <results>',
      '    <result>',
      '      <binding name="s"><uri> http://example.org/s1 </uri></binding>',
      '      <binding name="v"><literal>hi 😀</literal></binding>',
      '      <binding name="n"><bnode> b1 </bnode></binding>',
      '      <binding name="t"><triple>',
      '        <subject><uri>http://example.org/s</uri></subject>',
      '        <predicate><uri>http://example.org/p</uri></predicate>',
      '        <object><literal xml:lang="en" its:dir="rtl">o</literal></object>',
      '      </triple></binding>',
      '    </result>',
      '    <result>',
      '      <binding name="v"><literal xml:lang="fr">bonjour</literal></binding>',
      `      <binding name="x"><literal datatype="${XSD}integer">7</literal></binding>`,
      '    </result>',
      '  </results>',
      '</sparql>',
    ].join('\n');
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    const triple = '<<( <http://example.org/s> <http://example.org/p> "o"@en--rtl )>>';
    expect(outcome.chunks.map((chunk) => [chunk.id, chunk.kind])).toEqual([
      ['head', 'block'],
      ['row-1', 'row'],
      ['row-2', 'row'],
    ]);
    expect(outcome.chunks[0]?.labels).toEqual({
      role: 'header',
      variables: '["s","v","n","t","missing"]',
    });
    expect(outcome.chunks[1]?.cells).toEqual({
      s: 'http://example.org/s1',
      v: 'hi 😀',
      n: '_:b1',
      t: triple,
      missing: '',
    });
    expect(outcome.chunks[1]?.labels).toEqual({
      's.kind': 'uri',
      'v.kind': 'literal',
      'n.kind': 'bnode',
      't.kind': 'triple',
    });
    expect(outcome.chunks[2]?.cells).toEqual({
      s: '',
      v: 'bonjour',
      n: '',
      t: '',
      missing: '',
      x: '7',
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      'v.kind': 'literal',
      'v.language': 'fr',
      'x.kind': 'literal',
      'x.datatype': `${XSD}integer`,
    });
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
    }
    expect(outcome.chunks[0]?.text.startsWith('<head>')).toBe(true);
    expect(outcome.chunks[0]?.text.endsWith('</head>')).toBe(true);
    expect(outcome.chunks[1]?.text.startsWith('<result>')).toBe(true);
    expect(outcome.chunks[1]?.text.endsWith('</result>')).toBe(true);
  });

  it('reads nested triple terms and a prefixed document', () => {
    const text =
      `<q:sparql xmlns:q="${NS}"><q:head><q:variable name="t"/></q:head><q:results><q:result>` +
      '<q:binding name="t"><q:triple>' +
      '<q:subject><q:uri>http://example.org/s</q:uri></q:subject>' +
      '<q:predicate><q:uri>http://example.org/p</q:uri></q:predicate>' +
      '<q:object><q:triple>' +
      '<q:subject><q:bnode>b1</q:bnode></q:subject>' +
      '<q:predicate><q:uri>http://example.org/q</q:uri></q:predicate>' +
      '<q:object><q:literal>inner</q:literal></q:object>' +
      '</q:triple></q:object>' +
      '</q:triple></q:binding></q:result></q:results></q:sparql>';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[1]?.cells?.['t']).toBe(
      '<<( <http://example.org/s> <http://example.org/p> <<( _:b1 <http://example.org/q> "inner" )>> )>>',
    );
    expect(outcome.chunks[1]?.labels?.['t.kind']).toBe('triple');
  });

  it('reads the text children of a term and ignores nested child elements', () => {
    const text = doc(
      '<head><variable name="v"/></head><results><result>' +
        '<binding name="v"><literal>a<span/>b</literal></binding>' +
        '</result></results>',
    );
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[1]?.cells).toEqual({ v: 'ab' });
  });

  it('projects an ASK result to one boolean row', () => {
    const yes = doc('<head><variable name="x"/></head><boolean> true </boolean>');
    const yesOutcome = decoder.decode(blobOf(yes), ctx);
    expect(yesOutcome.refusals).toEqual([]);
    expect(yesOutcome.chunks[0]?.labels).toEqual({ role: 'header', variables: '["x"]' });
    expect(yesOutcome.chunks[1]).toMatchObject({
      id: 'row-1',
      kind: 'row',
      cells: { boolean: 'true' },
      labels: { 'boolean.kind': 'boolean' },
      text: '<boolean> true </boolean>',
    });
    const noOutcome = decoder.decode(blobOf(doc('<head/><boolean>false</boolean>')), ctx);
    expect(noOutcome.chunks[1]?.cells).toEqual({ boolean: 'false' });
  });

  it('reports declared capabilities and version', () => {
    expect(decoder.formatId).toBe('srx');
    expect(decoder.version).toBe('1');
    expect(decoder.capabilities).toEqual(['span-addressable', 'stable-row-id']);
  });

  it('refuses an empty source with an empty reason', () => {
    for (const text of ['', '  \n\t']) {
      const outcome = decoder.decode(blobOf(text), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([{ reason: 'empty', detail: 'srx source has no content' }]);
    }
  });

  it('refuses malformed XML and every structural violation by name', () => {
    const result = (inner: string): string =>
      doc(`<head/><results><result>${inner}</result></results>`);
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ['not sparql', `<results xmlns="${NS}"/>`, 'root element is <results>, expected <sparql>'],
      ['no head', doc('<boolean>true</boolean>'), 'missing <head>'],
      ['duplicate head', doc('<head/><head/><boolean>true</boolean>'), 'duplicate <head>'],
      ['duplicate results', doc('<head/><results/><results/>'), 'duplicate <results>'],
      [
        'duplicate boolean',
        doc('<head/><boolean>true</boolean><boolean>false</boolean>'),
        'duplicate <boolean>',
      ],
      ['unknown top element', doc('<head/><graph/>'), 'unexpected <graph> in <sparql>'],
      [
        'both results and boolean',
        doc('<head/><results/><boolean>true</boolean>'),
        'result carries both <results> and <boolean>',
      ],
      [
        'neither results nor boolean',
        doc('<head/>'),
        'result carries neither <results> nor <boolean>',
      ],
      [
        'bad boolean word',
        doc('<head/><boolean>yes</boolean>'),
        'boolean value "yes" is not true or false',
      ],
      [
        'variable without a name',
        doc('<head><variable/></head><boolean>true</boolean>'),
        'variable element needs a name',
      ],
      [
        'variable with an empty name',
        doc('<head><variable name=""/></head><boolean>true</boolean>'),
        'variable element needs a name',
      ],
      [
        'unknown head child',
        doc('<head><slot/></head><boolean>true</boolean>'),
        'unexpected <slot> in <head>',
      ],
      [
        'unknown results child',
        doc('<head/><results><row/></results>'),
        'unexpected <row> in <results>',
      ],
      [
        'unknown result child',
        doc('<head/><results><result><cell/></result></results>'),
        'unexpected <cell> in <result>',
      ],
      [
        'binding without a name',
        result('<binding><uri>x</uri></binding>'),
        'binding element needs a name',
      ],
      [
        'binding with an empty name',
        result('<binding name=""><uri>x</uri></binding>'),
        'binding element needs a name',
      ],
      [
        'duplicate binding',
        result('<binding name="s"><uri>a</uri></binding><binding name="s"><uri>b</uri></binding>'),
        'duplicate binding for "s"',
      ],
      [
        'binding without a term',
        result('<binding name="s"/>'),
        'binding for "s" must carry exactly one term element',
      ],
      [
        'binding with two terms',
        result('<binding name="s"><uri>a</uri><uri>b</uri></binding>'),
        'binding for "s" must carry exactly one term element',
      ],
      [
        'unknown term element',
        result('<binding name="s"><quad>x</quad></binding>'),
        'unexpected <quad> where a term element is expected',
      ],
      [
        'unexpected triple part',
        result(
          '<binding name="s"><triple><subject><uri>s</uri></subject><predicate><uri>p</uri></predicate>' +
            '<object><uri>o</uri></object><graph><uri>g</uri></graph></triple></binding>',
        ),
        'unexpected <graph> inside <triple>',
      ],
      [
        'duplicate triple part',
        result(
          '<binding name="s"><triple><subject><uri>s</uri></subject><subject><uri>t</uri></subject>' +
            '<predicate><uri>p</uri></predicate><object><uri>o</uri></object></triple></binding>',
        ),
        'duplicate <subject> inside <triple>',
      ],
      [
        'incomplete triple',
        result('<binding name="s"><triple><subject><uri>s</uri></subject></triple></binding>'),
        'triple term needs <subject>, <predicate> and <object>',
      ],
      [
        'empty wrapper',
        result(
          '<binding name="s"><triple><subject></subject><predicate><uri>p</uri></predicate>' +
            '<object><uri>o</uri></object></triple></binding>',
        ),
        '<subject> inside <triple> must carry exactly one term element',
      ],
      [
        'crowded wrapper',
        result(
          '<binding name="s"><triple><subject><uri>a</uri><uri>b</uri></subject>' +
            '<predicate><uri>p</uri></predicate><object><uri>o</uri></object></triple></binding>',
        ),
        '<subject> inside <triple> must carry exactly one term element',
      ],
    ];
    for (const [name, text, detail] of cases) {
      expect(failureOf(text), name).toBe(`srx: ${detail}`);
    }
    const malformed = decode(doc('<head/><boolean>true</boolean>'));
    expect(malformed.refusals).toEqual([]);
    const broken = decode(`<sparql xmlns="${NS}"><head>`);
    expect(broken.chunks).toEqual([]);
    expect(broken.refusals[0]?.reason).toBe('decode-failed');
    expect(broken.refusals[0]?.detail).toBe('srx: unclosed <head>');
  });
});
