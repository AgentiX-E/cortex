/**
 * The RuleML reader and adapter: canonical formula projection (Datalog, Hornlog with Expr,
 * negation, quantifiers, equality, equivalence, slots, rest variables), performative and act
 * blocks, code-point anchoring, schema-level refusals, document refusals and detection by hint or
 * content.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { looksLikeRuleml, readRuleml, RULEML_NS, type RulemlFormula } from '../rules/ruleml.js';
import { rulemlAdapter } from '../adapters/structured/ruleml.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'https://example.org/doc.ruleml'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});

function entry() {
  if (rulemlAdapter.detector === undefined || rulemlAdapter.decoder === undefined) {
    throw new Error('ruleml adapter fixture is incomplete');
  }
  return { detector: rulemlAdapter.detector, decoder: rulemlAdapter.decoder };
}

const { detector, decoder } = entry();
const ctx = { sourceHash: 'h', graph: 'g' };
const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

const doc = (body: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<RuleML xmlns="${RULEML_NS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xs="http://www.w3.org/2001/XMLSchema">\n${body}\n</RuleML>`;

describe('readRuleml: canonical formulas', () => {
  it('projects an implication with an And premise and an atom fact', () => {
    const text = doc(
      '<Assert mapClosure="universal">' +
        '<Implies>' +
        '<if><And><Atom><Rel>buy</Rel><Var>person</Var><Var>merchant</Var><Var>object</Var></Atom>' +
        '<Atom><Rel>keep</Rel><Var>person</Var><Var>object</Var></Atom></And></if>' +
        '<then><Atom><Rel>own</Rel><Var>person</Var><Var>object</Var></Atom></then>' +
        '</Implies>' +
        '<Atom><Rel>keep</Rel><Ind>Mary</Ind><Ind>XMLBible</Ind></Atom>' +
        '</Assert>',
    );
    const read = readRuleml(text);
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    expect(read.blocks).toHaveLength(1);
    expect(read.blocks[0]).toMatchObject({
      element: 'performative',
      performative: 'assert',
      mapClosure: 'universal',
    });
    expect(read.formulas).toHaveLength(2);
    const [rule, fact] = read.formulas;
    expect(rule?.variables).toEqual(['person', 'merchant', 'object']);
    expect(rule?.performative).toBe('assert');
    expect(rule?.mapClosure).toBe('universal');
    expect(rule?.formula).toEqual({
      k: 'implies',
      if: {
        k: 'and',
        a: [
          {
            k: 'atom',
            rel: 'buy',
            a: [
              { t: 'v', n: 'person' },
              { t: 'v', n: 'merchant' },
              { t: 'v', n: 'object' },
            ],
          },
          {
            k: 'atom',
            rel: 'keep',
            a: [
              { t: 'v', n: 'person' },
              { t: 'v', n: 'object' },
            ],
          },
        ],
      },
      then: {
        k: 'atom',
        rel: 'own',
        a: [
          { t: 'v', n: 'person' },
          { t: 'v', n: 'object' },
        ],
      },
    });
    expect(fact?.formula).toEqual({
      k: 'atom',
      rel: 'keep',
      a: [
        { t: 'i', v: 'Mary' },
        { t: 'i', v: 'XMLBible' },
      ],
    });
    expect(fact?.variables).toEqual([]);
  });

  it('parses prefixed and mixed-namespace documents', () => {
    const text =
      '<r:RuleML xmlns:r="http://ruleml.org/spec">' +
      '<r:Assert><r:Atom><r:Rel>p</r:Rel><r:Var>x</r:Var></r:Atom></r:Assert>' +
      '</r:RuleML>';
    const read = readRuleml(text);
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    expect(read.formulas[0]?.formula).toEqual({
      k: 'atom',
      rel: 'p',
      a: [{ t: 'v', n: 'x' }],
    });

    const mixed =
      `<RuleML xmlns="${RULEML_NS}" xmlns:m="${RULEML_NS}">` +
      '<Assert><m:Atom><m:Rel>q</m:Rel></m:Atom></Assert></RuleML>';
    const mixedRead = readRuleml(mixed);
    expect(mixedRead.status).toBe('document');
    if (mixedRead.status !== 'document') return;
    expect(mixedRead.formulas[0]?.formula).toEqual({ k: 'atom', rel: 'q', a: [] });
  });

  it('canonicalises positional and edge forms of implies, equivalent, equal and negation', () => {
    const text = doc(
      '<Assert>' +
        '<Implies><Atom><Rel>a</Rel></Atom><Atom><Rel>b</Rel></Atom></Implies>' +
        '<Equivalent><torso><Atom><Rel>p</Rel></Atom></torso>' +
        '<torso><Atom><Rel>q</Rel></Atom></torso></Equivalent>' +
        '<Equal><left><Ind>a</Ind></left><right><Expr><Fun>f</Fun></Expr></right></Equal>' +
        '<Equal><Ind>x</Ind><Var>y</Var></Equal>' +
        '<Neg><strong><Atom><Rel>n</Rel></Atom></strong></Neg>' +
        '<Naf><weak><Atom><Rel>w</Rel></Atom></weak></Naf>' +
        '<Neg><Atom><Rel>direct</Rel></Atom></Neg>' +
        '</Assert>',
    );
    const read = readRuleml(text);
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    const kinds = read.formulas.map((record) => record.formula.k);
    expect(kinds).toEqual(['implies', 'equivalent', 'equal', 'equal', 'neg', 'naf', 'neg']);
    expect(read.formulas[0]?.formula).toEqual({
      k: 'implies',
      if: { k: 'atom', rel: 'a', a: [] },
      then: { k: 'atom', rel: 'b', a: [] },
    });
    expect(read.formulas[1]?.formula).toEqual({
      k: 'equivalent',
      a: [
        { k: 'atom', rel: 'p', a: [] },
        { k: 'atom', rel: 'q', a: [] },
      ],
    });
    expect(read.formulas[2]?.formula).toEqual({
      k: 'equal',
      l: { t: 'i', v: 'a' },
      r: { t: 'e', f: 'f', a: [] },
    });
    expect(read.formulas[3]?.formula).toEqual({
      k: 'equal',
      l: { t: 'i', v: 'x' },
      r: { t: 'v', n: 'y' },
    });
    expect(read.formulas[4]?.formula).toEqual({
      k: 'neg',
      f: { k: 'atom', rel: 'n', a: [] },
    });
    expect(read.formulas[5]?.formula).toEqual({
      k: 'naf',
      f: { k: 'atom', rel: 'w', a: [] },
    });
  });

  it('projects quantifiers with declare, typed variables, empty connectives and nested formulas', () => {
    const text = doc(
      '<Assert>' +
        '<Forall><Var type="urn:Person">x</Var><declare><Var>y</Var></declare><Exists>' +
        '<Var>z</Var><And><Atom><Rel>p</Rel><Var>x</Var><Var>y</Var><Var>z</Var></Atom></And>' +
        '</Exists></Forall>' +
        '<And/><Or/>' +
        '</Assert>',
    );
    const read = readRuleml(text);
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    expect(read.formulas[0]?.formula).toEqual({
      k: 'forall',
      v: [{ n: 'x', ty: 'urn:Person' }, { n: 'y' }],
      f: {
        k: 'exists',
        v: [{ n: 'z' }],
        f: {
          k: 'and',
          a: [
            {
              k: 'atom',
              rel: 'p',
              a: [
                { t: 'v', n: 'x' },
                { t: 'v', n: 'y' },
                { t: 'v', n: 'z' },
              ],
            },
          ],
        },
      },
    });
    expect(read.formulas[0]?.variables).toEqual(['x', 'y', 'z']);
    expect(read.formulas[1]?.formula).toEqual({ k: 'and', a: [] });
    expect(read.formulas[2]?.formula).toEqual({ k: 'or', a: [] });
  });

  it('projects atoms with op, arg wrappers, slots, rest variables, Skolem, Data and Expr terms', () => {
    const text = doc(
      '<Assert>' +
        '<Atom><op><Rel iri="urn:r">fallback</Rel></op>' +
        '<arg><Var>x</Var></arg><slot><Ind>time</Ind><Data xsi:type="xs:dateTime">2020-01-01T00:00:00Z</Data></slot>' +
        '<Skolem>s1</Skolem><Ind iri="urn:i">named</Ind>' +
        '<repo><Var>r</Var></repo><resl><Var>t</Var></resl></Atom>' +
        '<Atom><Rel/><Expr><op><Fun>add</Fun></op><Ind>1</Ind><arg><Data>2</Data></arg>' +
        '<slot><Ind>unit</Ind><Ind>kg</Ind></slot></Expr></Atom>' +
        '</Assert>',
    );
    const read = readRuleml(text);
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    expect(read.formulas[0]?.formula).toEqual({
      k: 'atom',
      rel: 'fallback',
      iri: 'urn:r',
      a: [
        { t: 'v', n: 'x' },
        { t: 'k', v: 's1' },
        { t: 'i', v: 'named', iri: 'urn:i' },
        { t: 'r', k: 'repo', x: { t: 'v', n: 'r' } },
        { t: 'r', k: 'resl', x: { t: 'v', n: 't' } },
      ],
      s: [{ r: { t: 'i', v: 'time' }, v: { t: 'd', v: '2020-01-01T00:00:00Z', d: 'xs:dateTime' } }],
    });
    expect(read.formulas[1]?.formula).toEqual({
      k: 'atom',
      rel: '',
      a: [
        {
          t: 'e',
          f: 'add',
          a: [
            { t: 'i', v: '1' },
            { t: 'd', v: '2' },
          ],
          s: [{ r: { t: 'i', v: 'unit' }, v: { t: 'i', v: 'kg' } }],
        },
      ],
    });
    expect(read.formulas[0]?.variables).toEqual(['x', 'r', 't']);
  });

  it('reads DTD entity expansions inside attributes', () => {
    const text =
      '<?xml version="1.0"?>\n' +
      '<!DOCTYPE RuleML [<!ENTITY swrlb "http://www.w3.org/2003/11/swrlb">]>\n' +
      `<RuleML xmlns="${RULEML_NS}"><Query><Atom><Rel iri="&swrlb;#add"/>` +
      '<Data>3</Data><Data>1</Data><Data>2</Data></Atom></Query></RuleML>';
    const read = readRuleml(text);
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    expect(read.formulas[0]?.performative).toBe('query');
    expect(read.formulas[0]?.formula).toEqual({
      k: 'atom',
      rel: '',
      iri: 'http://www.w3.org/2003/11/swrlb#add',
      a: [
        { t: 'd', v: '3' },
        { t: 'd', v: '1' },
        { t: 'd', v: '2' },
      ],
    });
  });
});

describe('readRuleml: performatives, blocks and spans', () => {
  it('emits act and performative blocks with their attributes and labels every formula', () => {
    const text = doc(
      '<act index="1">' +
        '<Assert mapClosure="universal"><Implies><Atom><Rel>a</Rel></Atom>' +
        '<Atom><Rel>b</Rel></Atom></Implies></Assert>' +
        '<Retract><Atom><Rel>r</Rel></Atom></Retract>' +
        '<Query><Exists><Var>x</Var><Atom><Rel>q</Rel><Var>x</Var></Atom></Exists></Query>' +
        '</act>' +
        '<Rulebase><formula><Atom><Rel>rb</Rel></Atom></formula></Rulebase>',
    );
    const read = readRuleml(text);
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    expect(read.blocks.map((block) => block.element)).toEqual([
      'act',
      'performative',
      'performative',
      'performative',
      'performative',
    ]);
    expect(read.blocks[0]).toMatchObject({ element: 'act', index: '1' });
    expect(read.blocks[1]).toMatchObject({
      element: 'performative',
      performative: 'assert',
      mapClosure: 'universal',
      actIndex: '1',
    });
    expect(read.formulas.map((record) => record.performative)).toEqual([
      'assert',
      'retract',
      'query',
      'rulebase',
    ]);
    expect(
      read.formulas.every(
        (record) => record.actIndex === '1' || record.performative === 'rulebase',
      ),
    ).toBe(true);
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    const blockChunks = outcome.chunks.filter((chunk) => chunk.kind === 'block');
    expect(blockChunks).toHaveLength(5);
    expect(blockChunks[0]?.labels).toEqual({ rulemlElement: 'act', rulemlActIndex: '1' });
    expect(blockChunks[1]?.labels).toEqual({
      rulemlElement: 'performative',
      rulemlPerformative: 'assert',
      rulemlMapClosure: 'universal',
      rulemlActIndex: '1',
    });
    expect(blockChunks[0]?.text).toBe('<act index="1">');
    const formulaChunks = outcome.chunks.filter((chunk) => chunk.kind === 'symbol');
    expect(formulaChunks.map((chunk) => chunk.id)).toEqual([
      'formula-1',
      'formula-2',
      'formula-3',
      'formula-4',
    ]);
    expect(formulaChunks[0]?.labels).toMatchObject({
      rulemlElement: 'formula',
      rulemlIndex: '1',
      rulemlKind: 'implies',
      rulemlPerformative: 'assert',
      rulemlMapClosure: 'universal',
      rulemlActIndex: '1',
    });
    expect(JSON.parse(formulaChunks[0]?.labels?.['rulemlFormula'] ?? 'null')).toEqual({
      k: 'implies',
      if: { k: 'atom', rel: 'a', a: [] },
      then: { k: 'atom', rel: 'b', a: [] },
    });
    expect(formulaChunks[3]?.text).toBe('<formula><Atom><Rel>rb</Rel></Atom></formula>');
    expect(formulaChunks[3]?.labels?.['rulemlKind']).toBe('atom');
  });

  it('keeps a self-closing performative as a block chunk and reads direct root formulas', () => {
    const selfClosed = decode(
      doc('<Assert mapClosure="universal"/><Query><Atom><Rel>ask</Rel></Atom></Query>'),
    );
    expect(selfClosed.refusals).toEqual([]);
    expect(selfClosed.chunks.map((chunk) => [chunk.kind, chunk.text])).toEqual([
      ['block', '<Assert mapClosure="universal"/>'],
      ['block', '<Query>'],
      ['symbol', '<Atom><Rel>ask</Rel></Atom>'],
    ]);
    const direct = readRuleml(doc('<Atom><Rel>direct</Rel></Atom>'));
    expect(direct.status).toBe('document');
    if (direct.status !== 'document') return;
    expect(direct.formulas[0]?.performative).toBe('document');
  });

  it('anchors spans in code points when the document carries non-BMP characters', () => {
    const text = doc(
      '<!-- 😀 comment -->' +
        '<Assert><Atom><Rel>p</Rel><Ind>😀</Ind><Data>a &amp; b</Data></Atom></Assert>',
    );
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    const chars = Array.from(text);
    const formula = outcome.chunks.find((chunk) => chunk.kind === 'symbol');
    expect(formula).toBeDefined();
    if (formula === undefined) return;
    expect(formula.span.end - formula.span.start).toBe(Array.from(formula.text).length);
    expect(chars.slice(formula.span.start, formula.span.end).join('')).toBe(formula.text);
    expect(formula.text).toContain('<Ind>😀</Ind>');
    expect(JSON.parse(formula.labels?.['rulemlFormula'] ?? 'null')).toEqual({
      k: 'atom',
      rel: 'p',
      a: [
        { t: 'i', v: '😀' },
        { t: 'd', v: 'a & b' },
      ],
    });
    for (const chunk of outcome.chunks) {
      expect(chars.slice(chunk.span.start, chunk.span.end).join('')).toBe(chunk.text);
    }
  });
});

describe('readRuleml: refusals and schema-level checks', () => {
  const failuresOf = (body: string): string[] => {
    const read = readRuleml(doc(body));
    if (read.status !== 'document') throw new Error(`unexpected ${read.status}`);
    return [...read.failures];
  };

  it('refuses schema-violating formulas by name', () => {
    expect(
      failuresOf(
        '<Assert>' +
          '<Implies><if><Atom><Rel>a</Rel></Atom></if><Atom><Rel>kept</Rel></Atom></Implies>' +
          '<Atom><Var>x</Var></Atom>' +
          '<Forall><Atom><Rel>nobody</Rel></Atom></Forall>' +
          '<Forall><Var>x</Var></Forall>' +
          '<Equal><Ind>only</Ind></Equal>' +
          '<Atom><Rel>p</Rel><slot><Ind>role</Ind></slot></Atom>' +
          '<Atom><Rel>s</Rel><Expr><Ind>x</Ind></Expr></Atom>' +
          '<Reify><Atom><Rel>reified</Rel></Atom></Reify>' +
          '</Assert>',
      ),
    ).toEqual([
      '<Implies> needs both <if> and <then>',
      '<Atom> needs an <op> or <Rel>',
      '<Forall> needs at least one variable',
      '<Forall> needs a formula',
      '<Equal> needs two terms',
      '<slot> needs two terms',
      '<Expr> needs a <Fun>',
      'unsupported element <Reify>',
    ]);
    expect(
      failuresOf(
        '<Implies><if><Atom><Rel>a</Rel></Atom></if><then><Atom><Rel>b</Rel></Atom></then><Atom>x</Atom></Implies>' +
          '<Equivalent><torso><Atom><Rel>only</Rel></Atom></torso></Equivalent>' +
          '<And><Bogus/></And>',
      ),
    ).toEqual([
      '<Implies> mixes <if>/<then> with other children',
      '<Equivalent> needs at least two formulas',
      'unsupported element <Bogus>',
    ]);
    expect(failuresOf('<Foo/>')).toEqual(['unsupported top-level element <Foo>']);
    const sibling = decode(doc('<Assert><Bogus/><Atom><Rel>ok</Rel></Atom></Assert>'));
    expect(sibling.refusals).toEqual([
      { reason: 'decode-failed', detail: 'ruleml: unsupported element <Bogus>' },
    ]);
    expect(sibling.chunks.filter((chunk) => chunk.kind === 'symbol')).toHaveLength(1);
  });

  it('keeps the valid formulas of a partially refused document', () => {
    const text = doc(
      '<Assert><Implies><if><Atom><Rel>a</Rel></Atom></if></Implies>' +
        '<Atom><Rel>kept</Rel></Atom></Assert>',
    );
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'ruleml: <Implies> needs both <if> and <then>' },
    ]);
    expect(outcome.chunks.filter((chunk) => chunk.kind === 'symbol')).toHaveLength(1);
    expect(outcome.chunks.find((chunk) => chunk.kind === 'symbol')?.text).toBe(
      '<Atom><Rel>kept</Rel></Atom>',
    );
  });

  it('refuses foreign-namespace elements by name', () => {
    const text = doc('<Assert><foo:Rel xmlns:foo="urn:other">p</foo:Rel></Assert>');
    const read = readRuleml(text);
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    expect(read.failures).toEqual([
      'element <Rel> is in namespace "urn:other", not the RuleML namespace',
    ]);
  });

  it('refuses a document with malformed XML, a wrong root, a legacy namespace or no content', () => {
    const malformed = decode('<RuleML xmlns="http://ruleml.org/spec"><Assert>');
    expect(malformed.chunks).toEqual([]);
    expect(malformed.refusals[0]?.reason).toBe('decode-failed');
    expect(malformed.refusals[0]?.detail.startsWith('ruleml: xml: ')).toBe(true);

    const wrongRoot = decode('<NotRuleML xmlns="http://ruleml.org/spec"><Assert/></NotRuleML>');
    expect(wrongRoot.refusals).toEqual([
      { reason: 'decode-failed', detail: 'ruleml: root element is <NotRuleML>, not <RuleML>' },
    ]);

    const legacy = decode(
      '<RuleML xmlns="http://www.ruleml.org/0.91/xsd"><Assert><Atom><Rel>p</Rel></Atom></Assert></RuleML>',
    );
    expect(legacy.refusals[0]?.reason).toBe('decode-failed');
    expect(legacy.refusals[0]?.detail).toContain('not the RuleML namespace');

    expect(decode('   \n').refusals).toEqual([
      { reason: 'empty', detail: 'ruleml source has no content' },
    ]);
    expect(decode(`<RuleML xmlns="${RULEML_NS}"/>`)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'ruleml source declares no formulas' }],
    });
  });
});

describe('ruleml detection and registry', () => {
  const simple = `<RuleML xmlns="${RULEML_NS}"><Assert><Atom><Rel>p</Rel></Atom></Assert></RuleML>`;
  const prefixed =
    '<r:RuleML xmlns:r="http://ruleml.org/spec"><r:Assert><r:Atom><r:Rel>p</r:Rel></r:Atom></r:Assert></r:RuleML>';

  it('recognises RuleML by content and accepts a ruleml hint', () => {
    const probe = (text: string, hint: Record<string, string> = {}) =>
      detector.probe(bytesOf(text), hint);
    expect(probe(simple)).toMatchObject({ ok: true, formatId: 'ruleml', confidence: 0.96 });
    expect(probe(prefixed)).toMatchObject({ ok: true, formatId: 'ruleml', confidence: 0.96 });
    expect(probe('<doc/>', { fileName: 'x.ruleml' })).toMatchObject({
      ok: true,
      formatId: 'ruleml',
      confidence: 0.97,
    });
    expect(probe('<doc/>', { formatHint: 'ruleml' })).toMatchObject({ ok: true, confidence: 0.97 });
    expect(probe('')).toMatchObject({ ok: false });
  });

  it('does not claim SWRL XML, OWL/XML, RDF/XML, legacy RuleML, JSON or plain text', () => {
    const cases = [
      '<swrlx:Ontology xmlns:swrlx="http://www.w3.org/2003/11/swrlx" xmlns:ruleml="http://www.ruleml.org/0.91/xsd"><ruleml:imp/></swrlx:Ontology>',
      '<Ontology xmlns="http://www.w3.org/2002/07/owl#"><Class IRI="urn:C"/></Ontology>',
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="urn:x"/></rdf:RDF>',
      '<RuleML xmlns="http://www.ruleml.org/0.91/xsd"><Assert><Atom><Rel>p</Rel></Atom></Assert></RuleML>',
      '{"ruleml.org/spec": true}',
      'plain text mentioning ruleml.org/spec and RuleML',
    ];
    for (const text of cases) {
      expect(looksLikeRuleml(text), text).toBe(false);
      expect(detector.probe(bytesOf(text), {})).toMatchObject({
        ok: false,
        refusal: { reason: 'signature-mismatch' },
      });
    }
  });

  it('registers as the fortieth format and is selected by ingest', async () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('ruleml', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'ruleml')).toEqual({
      formatId: 'ruleml',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.capabilities()).toHaveLength(40);
    expect(registry.detectors().map((row) => row.id)).toContain('ruleml-detector');

    const named = await ingest(
      { uri: 'rules.ruleml', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(simple) },
    );
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(named.bundle.formatId).toBe('ruleml');
      expect(named.bundle.chunks.map((chunk) => chunk.id)).toEqual(['performative-1', 'formula-1']);
    }
    const sniffed = await ingest(
      { uri: 'upload.bin', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(prefixed) },
    );
    expect(sniffed.ok).toBe(true);
    if (sniffed.ok) expect(sniffed.bundle.formatId).toBe('ruleml');
  });

  it('exposes the canonical formula type for typed callers', () => {
    const formula: RulemlFormula = { k: 'atom', rel: '', a: [] };
    expect(JSON.stringify(formula)).toBe('{"k":"atom","rel":"","a":[]}');
  });
});

describe('ruleml edge cases: namespaces, terms, grammar refusals and labels', () => {
  const failuresOf = (body: string): string[] => {
    const read = readRuleml(doc(body));
    if (read.status !== 'document') throw new Error(`unexpected ${read.status}`);
    return [...read.failures];
  };

  it('refuses a root without the RuleML namespace and namespaced children without one', () => {
    const noNs = readRuleml('<RuleML><Assert/></RuleML>');
    expect(noNs).toEqual({
      status: 'failure',
      failure: 'root element is in no namespace, not the RuleML namespace',
    });
    const prefixed =
      '<r:RuleML xmlns:r="http://ruleml.org/spec"><Assert><Atom><Rel>p</Rel></Atom></Assert></r:RuleML>';
    const unprefixedChild = readRuleml(prefixed);
    expect(unprefixedChild.status).toBe('document');
    if (unprefixedChild.status === 'document') {
      expect(unprefixedChild.failures).toEqual(['element <Assert> is not in the RuleML namespace']);
    }
    expect(failuresOf('<foo:Atom xmlns:foo="urn:other"><foo:Rel>p</foo:Rel></foo:Atom>')).toEqual([
      'element <Atom> is not in the RuleML namespace',
    ]);
    expect(
      failuresOf(
        '<Assert><foo:Atom xmlns:foo="urn:other"><foo:Rel>p</foo:Rel></foo:Atom></Assert>',
      ),
    ).toEqual(['element <Atom> is in namespace "urn:other", not the RuleML namespace']);
    const undeclared = readRuleml(
      doc(
        '<Assert>' +
          '<Atom><Rel>a</Rel><x:Var>q</x:Var></Atom>' +
          '<Atom><Rel>b</Rel><foo:Ind xmlns:foo="urn:other">i</foo:Ind></Atom>' +
          '<Atom><Rel>c</Rel><Data foo:type="x">v</Data></Atom>' +
          '</Assert>',
      ),
    );
    expect(undeclared.status).toBe('document');
    if (undeclared.status !== 'document') return;
    expect(undeclared.failures).toEqual([
      'element <Var> is in no namespace, not the RuleML namespace',
      'element <Ind> is in namespace "urn:other", not the RuleML namespace',
    ]);
    expect(undeclared.formulas[0]?.formula).toEqual({
      k: 'atom',
      rel: 'c',
      a: [{ t: 'd', v: 'v' }],
    });
    expect(failuresOf('<Assert><Atom><Rel>p</Rel><Var xmlns="">x</Var></Atom></Assert>')).toEqual([
      'element <Var> is in no namespace, not the RuleML namespace',
    ]);
  });

  it('reads term edge cases: element-bearing Data, typed data, iri-only individuals and rest variables', () => {
    const read = readRuleml(
      doc(
        '<Assert><Atom><Rel>p</Rel>' +
          '<Ind note="hello">x</Ind>' +
          '<Ind iri="urn:ind"/>' +
          '<Var type="urn:T" other="v">v</Var>' +
          '<Data>12<xs:integer/></Data>' +
          '<Data type="xsd:int">7</Data>' +
          '<Data xmlns:foo="urn:foo" foo:type="ignored" xsi:type="xs:int">8</Data>' +
          '<Data xmlns:foo="urn:foo" foo:type="ignored">9</Data>' +
          '</Atom></Assert>',
      ),
    );
    expect(read.status).toBe('document');
    if (read.status !== 'document') return;
    expect(read.failures).toEqual([]);
    expect(read.formulas[0]?.formula).toEqual({
      k: 'atom',
      rel: 'p',
      a: [
        { t: 'i', v: 'x' },
        { t: 'i', v: 'urn:ind', iri: 'urn:ind' },
        { t: 'v', n: 'v', ty: 'urn:T' },
        { t: 'd', v: '12' },
        { t: 'd', v: '7', d: 'xsd:int' },
        { t: 'd', v: '8', d: 'xs:int' },
        { t: 'd', v: '9' },
      ],
    });
    const direct = readRuleml(
      doc('<Assert><Atom><Rel>p</Rel><repo><Var>r</Var></repo></Atom></Assert>'),
    );
    expect(direct.status).toBe('document');
  });

  it('refuses malformed terms and expressions by name', () => {
    expect(
      failuresOf(
        '<Assert>' +
          '<Atom><Rel>p</Rel><Var></Var></Atom>' +
          '<Atom><Rel>p</Rel><Ind/></Atom>' +
          '<Atom><Rel>p</Rel><Skolem></Skolem></Atom>' +
          '<Atom><Rel>p</Rel><repo><Ind>x</Ind></repo></Atom>' +
          '<Atom><Rel>p</Rel><Bogus/></Atom>' +
          '<Atom><Rel>p</Rel><Expr><Fun>f</Fun><Fun>g</Fun></Expr></Atom>' +
          '<Atom><Rel>p</Rel><Expr><op><Rel>f</Rel></op></Expr></Atom>' +
          '<Atom><Rel>p</Rel><Expr><Fun/></Expr></Atom>' +
          '<Atom><Rel>a</Rel><Rel>b</Rel></Atom>' +
          '<Atom><op><Fun>f</Fun></op></Atom>' +
          '</Assert>',
      ),
    ).toEqual([
      '<Var> needs a variable name',
      '<Ind> needs a name or an iri',
      '<Skolem> needs a name',
      '<repo> needs a <Var>',
      'unsupported term element <Bogus>',
      '<Expr> has more than one <Fun>',
      '<op> needs a <Fun>',
      '<Fun> needs a name',
      '<Atom> has more than one predicate',
      '<op> needs a <Rel>',
    ]);
  });

  it('refuses malformed edges, equivalences, declarations, quantifiers, negations and equations', () => {
    expect(
      failuresOf(
        '<Assert>' +
          '<Implies><if/><then><Atom><Rel>a</Rel></Atom></then></Implies>' +
          '<Implies><Atom><Rel>a</Rel></Atom></Implies>' +
          '<Equivalent></Equivalent>' +
          '<Forall><declare><Ind>x</Ind></declare><Atom><Rel>p</Rel></Atom></Forall>' +
          '<Forall><Var> </Var><Atom><Rel>p</Rel></Atom></Forall>' +
          '<Forall><Var>x</Var><Atom><Rel>p</Rel></Atom><Atom><Rel>q</Rel></Atom></Forall>' +
          '<Exists><Var>x</Var><Atom><Rel>p</Rel></Atom><Atom><Rel>q</Rel></Atom></Exists>' +
          '<Neg/>' +
          '<Naf/>' +
          '<Equal><left><Ind>a</Ind></left></Equal>' +
          '<Equal><left><Ind>a</Ind></left><right><Ind>b</Ind></right><Ind>c</Ind></Equal>' +
          '<formula/>' +
          '</Assert>',
      ),
    ).toEqual([
      '<if> needs one child element',
      '<Implies> needs two formulas',
      '<Equivalent> needs at least two formulas',
      '<declare> needs a <Var>',
      '<Var> needs a variable name',
      '<Forall> has more than one formula',
      '<Exists> has more than one formula',
      '<Neg> needs a formula',
      '<Naf> needs a formula',
      '<Equal> needs both <left> and <right>',
      '<Equal> mixes <left>/<right> with other children',
      '<formula> needs one child element',
    ]);
  });

  it('accepts direct Equivalent formulas, deduplicates quantifier variables and labels named formulas', () => {
    const direct = readRuleml(
      doc(
        '<Assert><Equivalent><Atom><Rel>a</Rel></Atom><Atom><Rel>b</Rel></Atom></Equivalent></Assert>',
      ),
    );
    expect(direct.status).toBe('document');
    if (direct.status !== 'document') return;
    expect(direct.formulas[0]?.formula).toEqual({
      k: 'equivalent',
      a: [
        { k: 'atom', rel: 'a', a: [] },
        { k: 'atom', rel: 'b', a: [] },
      ],
    });
    const repeated = readRuleml(
      doc(
        '<Assert><Forall><Var>x</Var><Exists><Var>x</Var>' +
          '<Atom><Rel>p</Rel><Var>x</Var></Atom></Exists></Forall></Assert>',
      ),
    );
    expect(repeated.status).toBe('document');
    if (repeated.status !== 'document') return;
    expect(repeated.formulas[0]?.variables).toEqual(['x']);

    const named = decode(doc('<Assert><Atom node="this:#r1"><Rel>named</Rel></Atom></Assert>'));
    expect(named.chunks.find((chunk) => chunk.kind === 'symbol')?.labels?.['rulemlName']).toBe(
      'this:#r1',
    );

    const bareAct = readRuleml(doc('<act><Assert><Atom><Rel>a</Rel></Atom></Assert></act>'));
    expect(bareAct.status).toBe('document');
    if (bareAct.status !== 'document') return;
    expect(bareAct.blocks[0]).toMatchObject({ element: 'act' });
    expect(bareAct.blocks[0]).not.toHaveProperty('index');
  });

  it('rejects malformed, non-RuleML and namespace-foreign candidates in content detection', () => {
    expect(looksLikeRuleml('<doc/>')).toBe(false);
    expect(looksLikeRuleml('<RuleML xmlns="http://ruleml.org/spec">')).toBe(false);
    expect(looksLikeRuleml('<NotRuleML xmlns="http://ruleml.org/spec"/>')).toBe(false);
    expect(looksLikeRuleml('plain text ruleml.org/spec')).toBe(false);
    const noNsDecoder = decode('<RuleML><Assert/></RuleML>');
    expect(noNsDecoder.refusals[0]?.detail).toBe(
      'ruleml: root element is in no namespace, not the RuleML namespace',
    );
  });
});
