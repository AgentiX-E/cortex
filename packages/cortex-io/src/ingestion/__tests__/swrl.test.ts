/**
 * The SWRL reader and adapter: the three concrete syntaxes (XML, RDF and the human-readable
 * form) projected onto one canonical atom tree, safeness and malformed input refusals, rule names
 * and spans, detection by hint or content, and registry selection.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { swrlAdapter } from '../adapters/structured/swrl.js';
import {
  looksLikeSwrlRdf,
  readSwrl,
  startsSwrlPresentation,
  startsSwrlXml,
  type SwrlAtom,
  type SwrlInd,
  type SwrlLit,
  type SwrlRead,
  type SwrlRule,
  type SwrlVar,
} from '../rules/swrl.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const SWRL = 'http://www.w3.org/2003/11/swrl#';
const SWRLB = 'http://www.w3.org/2003/11/swrlb#';
const SWRLX = 'http://www.w3.org/2003/11/swrlx';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'http://example.org/rules.swrl'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});

function entry() {
  if (swrlAdapter.detector === undefined || swrlAdapter.decoder === undefined) {
    throw new Error('swrl adapter fixture is incomplete');
  }
  return { detector: swrlAdapter.detector, decoder: swrlAdapter.decoder };
}

const { detector, decoder } = entry();
const ctx = { sourceHash: 'h', graph: 'g' };
const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

const V = (n: string): SwrlVar => ({ t: 'v', n });
const I = (v: string): SwrlInd => ({ t: 'i', v });
const D = (v: string, d: string, l?: string): SwrlLit =>
  l === undefined ? { t: 'd', v, d } : { t: 'd', v, d, l };

function firstRule(read: SwrlRead): SwrlRule {
  const rule = read.rules[0];
  if (rule === undefined) throw new Error('expected at least one rule');
  return rule;
}

/* ------------------------------------------------------------------ XML fixtures */

const NS =
  `xmlns:swrlx="${SWRLX}" xmlns:ruleml="http://www.ruleml.org/0.91/xsd" ` +
  `xmlns:owlx="http://www.w3.org/2003/05/owl-xml"`;

function ontology(inner: string): string {
  return `<swrlx:Ontology ${NS}>${inner}</swrlx:Ontology>`;
}

function imp(body: string, head: string): string {
  return `<ruleml:imp><ruleml:_body>${body}</ruleml:_body><ruleml:_head>${head}</ruleml:_head></ruleml:imp>`;
}

const MINI_BODY =
  '<swrlx:classAtom><owlx:Class owlx:name="urn:C"/><ruleml:var>x</ruleml:var></swrlx:classAtom>';
const MINI_HEAD =
  '<swrlx:classAtom><owlx:Class owlx:name="urn:D"/><ruleml:var>x</ruleml:var></swrlx:classAtom>';

const XML_FULL_BODY = [
  '<swrlx:classAtom><owlx:Class owlx:name="urn:Person"/><ruleml:var>x</ruleml:var></swrlx:classAtom>',
  '<swrlx:datarangeAtom><owlx:Datatype owlx:name="urn:Number"/><ruleml:var>n</ruleml:var></swrlx:datarangeAtom>',
  '<swrlx:individualPropertyAtom swrlx:property="urn:parentOf"><ruleml:var>x</ruleml:var><owlx:Individual owlx:name="urn:bob"/></swrlx:individualPropertyAtom>',
  '<swrlx:datavaluedPropertyAtom swrlx:property="urn:age"><ruleml:var>x</ruleml:var><owlx:DataValue owlx:datatype="urn:int">42</owlx:DataValue></swrlx:datavaluedPropertyAtom>',
  '<swrlx:datavaluedPropertyAtom swrlx:property="urn:label"><ruleml:var>x</ruleml:var><owlx:DataValue owlx:lang="en">Ann</owlx:DataValue></swrlx:datavaluedPropertyAtom>',
  '<swrlx:datavaluedPropertyAtom swrlx:property="urn:note"><ruleml:var>x</ruleml:var><owlx:DataValue>plain</owlx:DataValue></swrlx:datavaluedPropertyAtom>',
  '<swrlx:datavaluedPropertyAtom swrlx:property="urn:label2"><ruleml:var>x</ruleml:var><owlx:DataValue lang="fr">Bonjour</owlx:DataValue></swrlx:datavaluedPropertyAtom>',
  '<swrlx:sameIndividualAtom><ruleml:var>x</ruleml:var><owlx:Individual owlx:name="urn:bob"/></swrlx:sameIndividualAtom>',
  '<swrlx:differentIndividualsAtom><ruleml:var>x</ruleml:var><owlx:Individual owlx:name="urn:carol"/></swrlx:differentIndividualsAtom>',
  '<swrlx:builtinAtom swrlx:builtin="urn:gt"><ruleml:var>n</ruleml:var><owlx:DataValue owlx:datatype="urn:int">0</owlx:DataValue></swrlx:builtinAtom>',
  '<swrlx:classAtom><owlx:Class foo="bar" xml:space="preserve" owlx:name="urn:Tag"/><var>y</var></swrlx:classAtom>',
].join('');

function expectXmlRuleFailure(body: string, message: string): void {
  const read = readSwrl(ontology(imp(body, MINI_HEAD)));
  expect(read.syntax).toBe('xml');
  expect(read.rules).toEqual([]);
  expect(read.failures).toEqual([message]);
  expect(read.failure).toBeUndefined();
}

describe('swrl read entry', () => {
  it('treats empty and blank text as empty reads without a syntax', () => {
    expect(readSwrl('')).toEqual({ syntax: undefined, rules: [], failures: [], empty: true });
    expect(readSwrl(' \n\t ')).toEqual({
      syntax: undefined,
      rules: [],
      failures: [],
      empty: true,
    });
  });

  it('refuses a non-empty document that matches no SWRL syntax', () => {
    expect(readSwrl('hello world')).toEqual({
      syntax: undefined,
      rules: [],
      failures: [],
      failure: 'unrecognized SWRL syntax',
      empty: false,
    });
  });
});

/* ------------------------------------------------------------------ XML Concrete Syntax */

describe('swrl xml syntax', () => {
  it('projects every XML atom kind onto the canonical atom tree', () => {
    const read = readSwrl(ontology(imp(XML_FULL_BODY, MINI_HEAD)));
    expect(read.syntax).toBe('xml');
    expect(read.failures).toEqual([]);
    const rule = firstRule(read);
    expect(rule.ordinal).toBe(1);
    expect(rule.variables).toEqual(['x', 'n', 'y']);
    expect(rule.head).toEqual([{ a: 'class', c: 'urn:D', x: V('x') }]);
    expect(rule.body).toEqual([
      { a: 'class', c: 'urn:Person', x: V('x') },
      { a: 'range', c: 'urn:Number', x: V('n') },
      { a: 'object', p: 'urn:parentOf', x: V('x'), y: I('urn:bob') },
      { a: 'data', p: 'urn:age', x: V('x'), y: D('42', 'urn:int') },
      { a: 'data', p: 'urn:label', x: V('x'), y: D('Ann', `${RDF}langString`, 'en') },
      { a: 'data', p: 'urn:note', x: V('x'), y: D('plain', `${XSD}string`) },
      { a: 'data', p: 'urn:label2', x: V('x'), y: D('Bonjour', `${RDF}langString`, 'fr') },
      { a: 'same', args: [V('x'), I('urn:bob')] },
      { a: 'different', args: [V('x'), I('urn:carol')] },
      { a: 'builtin', b: 'urn:gt', args: [V('n'), D('0', 'urn:int')] },
      { a: 'class', c: 'urn:Tag', x: V('y') },
    ] satisfies SwrlAtom[]);
    expect('name' in rule).toBe(false);
  });

  it('reads a var whose text is split around a child element', () => {
    const body =
      '<swrlx:classAtom><owlx:Class owlx:name="urn:C"/><ruleml:var>a<x/>b</ruleml:var></swrlx:classAtom>';
    const head =
      '<swrlx:classAtom><owlx:Class owlx:name="urn:D"/><ruleml:var>ab</ruleml:var></swrlx:classAtom>';
    const read = readSwrl(ontology(imp(body, head)));
    expect(read.failures).toEqual([]);
    expect(firstRule(read).variables).toEqual(['ab']);
  });

  it('resolves rule names against the base IRI and keeps absolute names', () => {
    const labelled = (attrs: string): string =>
      `<ruleml:imp><ruleml:_rlab ${attrs}/><ruleml:_body>${MINI_BODY}</ruleml:_body><ruleml:_head>${MINI_HEAD}</ruleml:_head></ruleml:imp>`;
    const doc = ontology(
      [
        labelled('ruleml:href="http://other.example/r#abs"'),
        labelled('ruleml:href="#local"'),
        labelled('ruleml:href="relative"'),
        '<ruleml:imp><ruleml:_rlab/><ruleml:_body>' +
          MINI_BODY +
          '</ruleml:_body><ruleml:_head>' +
          MINI_HEAD +
          '</ruleml:_head></ruleml:imp>',
      ].join(''),
    );
    const withBase = readSwrl(doc, 'http://example.org/base.swrl');
    expect(withBase.rules.map((rule) => rule.name)).toEqual([
      'http://other.example/r#abs',
      'http://example.org/base.swrl#local',
      'http://example.org/base.swrl#relative',
      undefined,
    ]);
    const withoutBase = readSwrl(doc);
    expect(withoutBase.rules.map((rule) => rule.name)).toEqual([
      'http://other.example/r#abs',
      '#local',
      'relative',
      undefined,
    ]);
  });

  it('reads DTD entity declarations for the namespace URI and maps spans over code points', () => {
    const dtdDoc =
      `<!DOCTYPE swrlx:Ontology [<!ENTITY swrlx "${SWRLX}">]>` +
      `<swrlx:Ontology xmlns:swrlx="&swrlx;" xmlns:ruleml="urn:ruleml" xmlns:owlx="urn:owlx">` +
      `${imp(MINI_BODY, MINI_HEAD)}</swrlx:Ontology>`;
    const read = readSwrl(dtdDoc);
    expect(read.syntax).toBe('xml');
    expect(read.failures).toEqual([]);
    expect(read.rules).toHaveLength(1);

    const commentDoc = `<swrlx:Ontology ${NS}><!-- 😀 -->${imp(XML_FULL_BODY, MINI_HEAD)}</swrlx:Ontology>`;
    const commentRead = readSwrl(commentDoc);
    const rule = firstRule(commentRead);
    expect(sliceCodePoints(commentDoc, rule.span.start, rule.span.end)).toBe(
      imp(XML_FULL_BODY, MINI_HEAD),
    );
  });

  it('skips non-imp children and reports an empty ontology as an empty read', () => {
    const annotated = readSwrl(ontology(`<owlx:Annotation/>${imp(MINI_BODY, MINI_HEAD)}`));
    expect(annotated.rules).toHaveLength(1);
    expect(annotated.failures).toEqual([]);

    expect(readSwrl(`<swrlx:Ontology ${NS}/>`)).toEqual({
      syntax: 'xml',
      rules: [],
      failures: [],
      empty: true,
    });
  });

  it('reports a non-Ontology root and malformed XML as document failures', () => {
    const wrongRoot = readSwrl(`<foo xmlns:swrlx="${SWRLX}">Ontology</foo>`);
    expect(wrongRoot).toEqual({
      syntax: 'xml',
      rules: [],
      failures: [],
      failure: 'root element is <foo>, not <Ontology>',
      empty: false,
    });
    const unclosed = readSwrl(`<swrlx:Ontology ${NS}><ruleml:imp>`);
    expect(unclosed.syntax).toBe('xml');
    expect(unclosed.rules).toEqual([]);
    expect(unclosed.failures).toEqual([]);
    expect(unclosed.empty).toBe(false);
    expect(unclosed.failure?.startsWith('xml: ')).toBe(true);
  });

  it('refuses a malformed rule by name and still decodes the remaining rules', () => {
    const read = readSwrl(
      ontology(imp('<swrlx:weirdAtom/>', MINI_HEAD) + imp(MINI_BODY, MINI_HEAD)),
    );
    expect(read.rules).toHaveLength(1);
    expect(firstRule(read).ordinal).toBe(1);
    expect(read.failures).toEqual(['unsupported SWRL atom <weirdAtom>']);
  });

  it('requires a body, a head and valid atom arguments', () => {
    expect(
      readSwrl(ontology(`<ruleml:imp><ruleml:_head>${MINI_HEAD}</ruleml:_head></ruleml:imp>`))
        .failures,
    ).toEqual(['<imp> needs a <_body> child']);
    expect(
      readSwrl(ontology(`<ruleml:imp><ruleml:_body>${MINI_BODY}</ruleml:_body></ruleml:imp>`))
        .failures,
    ).toEqual(['<imp> needs a <_head> child']);

    expectXmlRuleFailure(
      '<swrlx:classAtom><owlx:ObjectRestriction/><ruleml:var>x</ruleml:var></swrlx:classAtom>',
      'unsupported class description <ObjectRestriction>',
    );
    expectXmlRuleFailure(
      '<swrlx:classAtom><owlx:Class owlx:name="urn:C"/></swrlx:classAtom>',
      '<classAtom> needs two arguments',
    );
    expectXmlRuleFailure(
      '<swrlx:classAtom><owlx:Class/><ruleml:var>x</ruleml:var></swrlx:classAtom>',
      '<Class> needs a name attribute',
    );
    expectXmlRuleFailure(
      '<swrlx:classAtom><owlx:Class owlx:name="urn:C"/><foo/></swrlx:classAtom>',
      'unsupported SWRL i-object <foo>',
    );
    expectXmlRuleFailure(
      '<swrlx:classAtom><owlx:Class owlx:name="urn:C"/><owlx:Individual/></swrlx:classAtom>',
      '<Individual> needs a name attribute',
    );
    expectXmlRuleFailure(
      '<swrlx:classAtom><owlx:Class owlx:name="urn:C"/><ruleml:var> </ruleml:var></swrlx:classAtom>',
      '<var> needs a variable name',
    );
    expectXmlRuleFailure(
      '<swrlx:datarangeAtom><owlx:Class owlx:name="urn:C"/><ruleml:var>x</ruleml:var></swrlx:datarangeAtom>',
      'unsupported data range <Class>',
    );
    expectXmlRuleFailure(
      '<swrlx:datarangeAtom><owlx:Datatype/><ruleml:var>x</ruleml:var></swrlx:datarangeAtom>',
      '<Datatype> needs a name attribute',
    );
    expectXmlRuleFailure(
      '<swrlx:datarangeAtom><owlx:Datatype owlx:name="urn:D"/><foo/></swrlx:datarangeAtom>',
      'unsupported SWRL data object <foo>',
    );
    expectXmlRuleFailure(
      '<swrlx:individualPropertyAtom><ruleml:var>x</ruleml:var><ruleml:var>x</ruleml:var></swrlx:individualPropertyAtom>',
      '<individualPropertyAtom> needs a property attribute',
    );
    expectXmlRuleFailure(
      '<swrlx:datavaluedPropertyAtom><ruleml:var>x</ruleml:var><ruleml:var>x</ruleml:var></swrlx:datavaluedPropertyAtom>',
      '<datavaluedPropertyAtom> needs a property attribute',
    );
    expectXmlRuleFailure(
      '<swrlx:individualPropertyAtom swrlx:property="urn:p"><ruleml:var>x</ruleml:var></swrlx:individualPropertyAtom>',
      '<individualPropertyAtom> needs two arguments',
    );
    expectXmlRuleFailure(
      '<swrlx:datavaluedPropertyAtom swrlx:property="urn:p"><ruleml:var>x</ruleml:var><owlx:DataValue owlx:datatype="urn:d" owlx:lang="en">a</owlx:DataValue></swrlx:datavaluedPropertyAtom>',
      '<DataValue> cannot carry both a datatype and a language',
    );
    expectXmlRuleFailure(
      '<swrlx:sameIndividualAtom><ruleml:var>x</ruleml:var></swrlx:sameIndividualAtom>',
      '<sameIndividualAtom> needs at least two arguments',
    );
    expectXmlRuleFailure(
      '<swrlx:differentIndividualsAtom><ruleml:var>x</ruleml:var></swrlx:differentIndividualsAtom>',
      '<differentIndividualsAtom> needs at least two arguments',
    );
    expectXmlRuleFailure(
      '<swrlx:builtinAtom><ruleml:var>x</ruleml:var></swrlx:builtinAtom>',
      '<builtinAtom> needs a builtin attribute',
    );
    expectXmlRuleFailure(
      '<swrlx:builtinAtom swrlx:builtin="urn:b"/>',
      '<builtinAtom> needs at least one argument',
    );
    expectXmlRuleFailure('<swrlx:weirdAtom/>', 'unsupported SWRL atom <weirdAtom>');
  });

  it('enforces the safeness condition and refuses an empty head', () => {
    const unsafeHead =
      '<swrlx:classAtom><owlx:Class owlx:name="urn:E"/><ruleml:var>y</ruleml:var></swrlx:classAtom>';
    const unsafe = readSwrl(ontology(imp(MINI_BODY, unsafeHead)));
    expect(unsafe.rules).toEqual([]);
    expect(unsafe.failures).toEqual(['unsafe variable ?y']);

    const noHead = readSwrl(ontology(imp(MINI_BODY, '')));
    expect(noHead.rules).toEqual([]);
    expect(noHead.failures).toEqual(['unsafe rule: no head atom']);
  });
});

/* ------------------------------------------------------------------ RDF Concrete Syntax */

const TTL_PREFIX = `@prefix swrl: <${SWRL}> .\n@prefix ex: <http://example.org/ont#> .\n`;
const TTL_HEAD_X = '[ a swrl:ClassAtom ; swrl:classPredicate ex:Adult ; swrl:argument1 ex:x ]';

function swrlTurtle(body: string, head = TTL_HEAD_X): string {
  return (
    `${TTL_PREFIX}ex:x a swrl:Variable .\nex:r a swrl:Imp ;\n` +
    `  swrl:body ( ${body} ) ;\n  swrl:head ( ${head} ) .\n`
  );
}

function turtleFailures(body: string, head = TTL_HEAD_X): readonly string[] {
  return readSwrl(swrlTurtle(body, head)).failures;
}

const TTL_FULL = `${TTL_PREFIX}ex:x a swrl:Variable .
ex:n a swrl:Variable .
ex:r a swrl:Imp ;
  swrl:body (
    [ a swrl:ClassAtom ; swrl:classPredicate ex:Person ; swrl:argument1 ex:x ]
    [ a swrl:IndividualPropertyAtom ; swrl:propertyPredicate ex:parentOf ; swrl:argument1 ex:x ; swrl:argument2 ex:bob ]
    [ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate ex:age ; swrl:argument1 ex:x ; swrl:argument2 "42"^^<http://www.w3.org/2001/XMLSchema#integer> ]
    [ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate ex:label ; swrl:argument1 ex:x ; swrl:argument2 "Ann"@en ]
    [ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate ex:note ; swrl:argument1 ex:x ; swrl:argument2 "plain" ]
    [ a swrl:SameIndividualAtom ; swrl:argument1 ex:x ; swrl:argument2 ex:bob ]
    [ a swrl:DifferentIndividualsAtom ; swrl:argument1 ex:x ; swrl:argument2 ex:carol ]
    [ a swrl:BuiltinAtom ; swrl:builtin <http://www.w3.org/2003/11/swrlb#greaterThan> ; swrl:arguments ( ex:n "0"^^<http://www.w3.org/2001/XMLSchema#integer> "hi"@en "x" ) ]
  ) ;
  swrl:head (
    [ a swrl:ClassAtom ; swrl:classPredicate ex:Adult ; swrl:argument1 ex:x ]
  ) .
`;

describe('swrl rdf syntax', () => {
  it('projects a Turtle SWRL graph onto the canonical atom tree', () => {
    const read = readSwrl(TTL_FULL);
    expect(read.syntax).toBe('rdf');
    expect(read.failures).toEqual([]);
    const rule = firstRule(read);
    expect(rule.name).toBe('http://example.org/ont#r');
    expect(rule.variables).toEqual(['x', 'n']);
    expect(rule.head).toEqual([{ a: 'class', c: 'http://example.org/ont#Adult', x: V('x') }]);
    expect(rule.body).toEqual([
      { a: 'class', c: 'http://example.org/ont#Person', x: V('x') },
      {
        a: 'object',
        p: 'http://example.org/ont#parentOf',
        x: V('x'),
        y: I('http://example.org/ont#bob'),
      },
      { a: 'data', p: 'http://example.org/ont#age', x: V('x'), y: D('42', `${XSD}integer`) },
      {
        a: 'data',
        p: 'http://example.org/ont#label',
        x: V('x'),
        y: D('Ann', `${RDF}langString`, 'en'),
      },
      { a: 'data', p: 'http://example.org/ont#note', x: V('x'), y: D('plain', `${XSD}string`) },
      { a: 'same', args: [V('x'), I('http://example.org/ont#bob')] },
      { a: 'different', args: [V('x'), I('http://example.org/ont#carol')] },
      {
        a: 'builtin',
        b: `${SWRLB}greaterThan`,
        args: [
          V('n'),
          D('0', `${XSD}integer`),
          D('hi', `${RDF}langString`, 'en'),
          D('x', `${XSD}string`),
        ],
      },
    ] satisfies SwrlAtom[]);
  });

  it('accepts a blank rule node with an empty body and a ground head', () => {
    const text =
      `${TTL_PREFIX}[] a swrl:Imp ;\n` +
      '  swrl:body () ;\n' +
      '  swrl:head ( [ a swrl:ClassAtom ; swrl:classPredicate ex:Thing ; swrl:argument1 ex:a ] ) .\n';
    const read = readSwrl(text);
    expect(read.failures).toEqual([]);
    const rule = firstRule(read);
    expect(rule).toEqual({
      ordinal: 1,
      head: [{ a: 'class', c: 'http://example.org/ont#Thing', x: I('http://example.org/ont#a') }],
      body: [],
      variables: [],
      span: rule.span,
    });
    expect('name' in rule).toBe(false);
    const slice = sliceCodePoints(text, rule.span.start, rule.span.end);
    expect(slice).toContain('swrl:Imp');
  });

  it('refuses an empty head through safeness', () => {
    const read = readSwrl(
      swrlTurtle('[ a swrl:ClassAtom ; swrl:classPredicate ex:C ; swrl:argument1 ex:x ]', ''),
    );
    expect(read.rules).toEqual([]);
    expect(read.failures).toEqual(['unsafe rule: no head atom']);
  });

  it('refuses an unsafe head variable', () => {
    const text =
      `${TTL_PREFIX}ex:x a swrl:Variable .\nex:y a swrl:Variable .\n` +
      'ex:r a swrl:Imp ;\n' +
      '  swrl:body ( [ a swrl:ClassAtom ; swrl:classPredicate ex:C ; swrl:argument1 ex:x ] ) ;\n' +
      '  swrl:head ( [ a swrl:ClassAtom ; swrl:classPredicate ex:D ; swrl:argument1 ex:y ] ) .\n';
    const read = readSwrl(text);
    expect(read.rules).toEqual([]);
    expect(read.failures).toEqual(['unsafe variable ?y']);
  });

  it('refuses malformed rule and atom nodes by name', () => {
    expect(readSwrl(`${TTL_PREFIX}ex:r a swrl:Imp ; swrl:head ( ) .`).failures).toEqual([
      'swrl:Imp needs a body property',
    ]);
    expect(
      readSwrl(`${TTL_PREFIX}ex:r a swrl:Imp ; swrl:body 1 ; swrl:head ( ) .`).failures,
    ).toEqual(['swrl:Imp swrl:body is not an rdf:List']);
    expect(readSwrl(`${TTL_PREFIX}ex:r a swrl:Imp ; swrl:body ( ) .`).failures).toEqual([
      'swrl:Imp needs a head property',
    ]);
    expect(
      readSwrl(`${TTL_PREFIX}ex:r a swrl:Imp ; swrl:body ( ) ; swrl:head 1 .`).failures,
    ).toEqual(['swrl:Imp swrl:head is not an rdf:List']);

    expect(turtleFailures('[ a swrl:ClassAtom ; swrl:argument1 ex:x ]')).toEqual([
      'swrl:ClassAtom needs a classPredicate property',
    ]);
    expect(
      turtleFailures('[ a swrl:ClassAtom ; swrl:classPredicate "urn:C" ; swrl:argument1 ex:x ]'),
    ).toEqual(['unsupported class description in a swrl:ClassAtom']);
    expect(turtleFailures('[ a swrl:ClassAtom ; swrl:classPredicate ex:C ]')).toEqual([
      'swrl:ClassAtom needs a argument1 property',
    ]);
    expect(
      turtleFailures('[ a swrl:ClassAtom ; swrl:classPredicate ex:C ; swrl:argument1 "a" ]')[0],
    ).toContain('is not a swrl:Variable or an individual');

    expect(
      turtleFailures(
        '[ a swrl:IndividualPropertyAtom ; swrl:argument1 ex:x ; swrl:argument2 ex:x ]',
      ),
    ).toEqual(['swrl:IndividualPropertyAtom needs a propertyPredicate property']);
    expect(
      turtleFailures(
        '[ a swrl:IndividualPropertyAtom ; swrl:propertyPredicate "p" ; swrl:argument1 ex:x ; swrl:argument2 ex:x ]',
      ),
    ).toEqual(['swrl:IndividualPropertyAtom needs an IRI property predicate']);
    expect(
      turtleFailures(
        '[ a swrl:IndividualPropertyAtom ; swrl:propertyPredicate ex:p ; swrl:argument2 ex:x ]',
      ),
    ).toEqual(['swrl:IndividualPropertyAtom needs a argument1 property']);
    expect(
      turtleFailures(
        '[ a swrl:IndividualPropertyAtom ; swrl:propertyPredicate ex:p ; swrl:argument1 ex:x ]',
      ),
    ).toEqual(['swrl:IndividualPropertyAtom needs a argument2 property']);
    expect(
      turtleFailures(
        '[ a swrl:IndividualPropertyAtom ; swrl:propertyPredicate ex:p ; swrl:argument1 ex:x ; swrl:argument2 "o" ]',
      )[0],
    ).toContain('is not a swrl:Variable or an individual');

    expect(
      turtleFailures(
        '[ a swrl:DatavaluedPropertyAtom ; swrl:argument1 ex:x ; swrl:argument2 "1" ]',
      ),
    ).toEqual(['swrl:DatavaluedPropertyAtom needs a propertyPredicate property']);
    expect(
      turtleFailures(
        '[ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate "p" ; swrl:argument1 ex:x ; swrl:argument2 "1" ]',
      ),
    ).toEqual(['swrl:DatavaluedPropertyAtom needs an IRI property predicate']);
    expect(
      turtleFailures(
        '[ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate ex:p ; swrl:argument2 "1" ]',
      ),
    ).toEqual(['swrl:DatavaluedPropertyAtom needs a argument1 property']);
    expect(
      turtleFailures(
        '[ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate ex:p ; swrl:argument1 ex:x ]',
      ),
    ).toEqual(['swrl:DatavaluedPropertyAtom needs a argument2 property']);
    expect(
      turtleFailures(
        '[ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate ex:p ; swrl:argument1 ex:x ; swrl:argument2 ex:o ]',
      )[0],
    ).toContain('is not a swrl:Variable or a literal');

    expect(turtleFailures('[ a swrl:SameIndividualAtom ; swrl:argument1 ex:x ]')).toEqual([
      'swrl:SameIndividualAtom needs at least two arguments',
    ]);
    expect(turtleFailures('[ a swrl:DifferentIndividualsAtom ; swrl:argument1 ex:x ]')).toEqual([
      'swrl:DifferentIndividualsAtom needs at least two arguments',
    ]);

    expect(turtleFailures('[ a swrl:BuiltinAtom ; swrl:arguments ( "1" ) ]')).toEqual([
      'swrl:BuiltinAtom needs a builtin property',
    ]);
    expect(
      turtleFailures('[ a swrl:BuiltinAtom ; swrl:builtin "b" ; swrl:arguments ( "1" ) ]'),
    ).toEqual(['swrl:BuiltinAtom needs an IRI builtin']);
    expect(turtleFailures('[ a swrl:BuiltinAtom ; swrl:builtin ex:b ]')).toEqual([
      'swrl:BuiltinAtom needs a arguments property',
    ]);
    expect(
      turtleFailures('[ a swrl:BuiltinAtom ; swrl:builtin ex:b ; swrl:arguments ( ) ]'),
    ).toEqual(['swrl:BuiltinAtom needs at least one argument']);
    expect(turtleFailures('[ a swrl:BuiltinAtom ; swrl:builtin ex:b ; swrl:arguments 1 ]')).toEqual(
      ['swrl:BuiltinAtom swrl:arguments is not an rdf:List'],
    );

    expect(turtleFailures('ex:Unknown')).toEqual([
      'SWRL atom http://example.org/ont#Unknown carries no supported swrl:Atom type',
    ]);
  });

  it('reports Turtle token, parser and RDF/XML failures as document failures', () => {
    const token = readSwrl(`@prefix swrl: <${SWRL}> .\n# swrl:Imp\n"unterminated`);
    expect(token.syntax).toBe('rdf');
    expect(token.failure?.startsWith('rdf: ')).toBe(true);

    const parse = readSwrl(`@prefix swrl: <${SWRL}> .\nex:r a swrl:Imp .`);
    expect(parse.syntax).toBe('rdf');
    expect(parse.failure?.startsWith('rdf: ')).toBe(true);

    const xml = readSwrl(`<rdf:RDF xmlns:rdf="${RDF}" xmlns:swrl="${SWRL}"><swrl:Imp></rdf:RDF>`);
    expect(xml.syntax).toBe('rdf');
    expect(xml.failure?.startsWith('rdf: ')).toBe(true);
  });

  it('reads RDF/XML SWRL examples through the DTD entities and the base IRI', () => {
    const text = `<?xml version="1.0"?>
<!DOCTYPE rdf:RDF [
  <!ENTITY rdf "${RDF.slice(0, -1)}">
  <!ENTITY swrl "${SWRL.slice(0, -1)}">
]>
<rdf:RDF xmlns:rdf="&rdf;#" xmlns:swrl="&swrl;#" xmlns:ruleml="&swrl;#">
  <!-- 😀 -->
  <swrl:Variable rdf:ID="x"/>
  <ruleml:Imp rdf:about="urn:rule-a">
    <ruleml:body rdf:parseType="Collection">
      <swrl:ClassAtom>
        <swrl:classPredicate rdf:resource="#Person"/>
        <swrl:argument1 rdf:resource="#x"/>
      </swrl:ClassAtom>
      <swrl:DatavaluedPropertyAtom>
        <swrl:propertyPredicate rdf:resource="#age"/>
        <swrl:argument1 rdf:resource="#x"/>
        <swrl:argument2 rdf:datatype="http://www.w3.org/2001/XMLSchema#integer">42</swrl:argument2>
      </swrl:DatavaluedPropertyAtom>
    </ruleml:body>
    <ruleml:head rdf:parseType="Collection">
      <swrl:ClassAtom>
        <swrl:classPredicate rdf:resource="#Adult"/>
        <swrl:argument1 rdf:resource="#x"/>
      </swrl:ClassAtom>
    </ruleml:head>
  </ruleml:Imp>
</rdf:RDF>`;
    const read = readSwrl(text, 'http://example.org/base.owl');
    expect(read.syntax).toBe('rdf');
    expect(read.failures).toEqual([]);
    const rule = firstRule(read);
    expect(rule.name).toBe('urn:rule-a');
    expect(rule.variables).toEqual(['x']);
    expect(rule.head).toEqual([{ a: 'class', c: 'http://example.org/base.owl#Adult', x: V('x') }]);
    expect(rule.body).toEqual([
      { a: 'class', c: 'http://example.org/base.owl#Person', x: V('x') },
      {
        a: 'data',
        p: 'http://example.org/base.owl#age',
        x: V('x'),
        y: D('42', `${XSD}integer`),
      },
    ]);
    expect(sliceCodePoints(text, rule.span.start, rule.span.end)).toContain('ruleml:Imp');
  });
});

/* ------------------------------------------------------------------ human-readable syntax */

describe('swrl presentation syntax', () => {
  it('reads class, data, object, equality and built-in atoms', () => {
    const text = '<urn:Person>(?x) ^ <urn:age>(?x, 42) ^ sameAs(?x, <urn:bob>) -> <urn:Adult>(?x)';
    const read = readSwrl(text);
    expect(read.syntax).toBe('presentation');
    expect(read.failures).toEqual([]);
    const rule = firstRule(read);
    expect(rule.variables).toEqual(['x']);
    expect(rule.head).toEqual([{ a: 'class', c: 'urn:Adult', x: V('x') }]);
    expect(rule.body).toEqual([
      { a: 'class', c: 'urn:Person', x: V('x') },
      { a: 'data', p: 'urn:age', x: V('x'), y: D('42', `${XSD}integer`) },
      { a: 'same', args: [V('x'), I('urn:bob')] },
    ] satisfies SwrlAtom[]);
    expect(sliceCodePoints(text, rule.span.start, rule.span.end)).toBe(text);
  });

  it('reads typed literals, escapes, signed and decimal numbers and booleans', () => {
    const text =
      '<urn:has>(?x, "plain") ^ <urn:has>(?x, "bonjour"@fr) ^ ' +
      '<urn:has>(?x, "1"^^<http://www.w3.org/2001/XMLSchema#int>) ^ ' +
      '<urn:has>(?x, "say \\"hi\\"") ^ ' +
      '<urn:neg>(?x, -3) ^ <urn:dec>(?x, 2.5) ^ <urn:double>(?x, 1e3) ^ ' +
      '<urn:plus>(?x, 1E+2) ^ <urn:minus>(?x, 1e-2) ^ ' +
      '<urn:yes>(?x, true) ^ <urn:no>(?x, false) ^ ' +
      'swrlb:add(?n, 1) -> <urn:ok>(?x)';
    const read = readSwrl(text);
    expect(read.failures).toEqual([]);
    const body = firstRule(read).body;
    expect(body).toHaveLength(12);
    expect(body[0]).toEqual({
      a: 'data',
      p: 'urn:has',
      x: V('x'),
      y: D('plain', `${XSD}string`),
    });
    expect(body[1]).toEqual({
      a: 'data',
      p: 'urn:has',
      x: V('x'),
      y: D('bonjour', `${RDF}langString`, 'fr'),
    });
    expect(body[2]).toEqual({
      a: 'data',
      p: 'urn:has',
      x: V('x'),
      y: D('1', 'http://www.w3.org/2001/XMLSchema#int'),
    });
    expect(body[3]).toEqual({
      a: 'data',
      p: 'urn:has',
      x: V('x'),
      y: D('say "hi"', `${XSD}string`),
    });
    expect(body.slice(4, 9)).toEqual([
      { a: 'data', p: 'urn:neg', x: V('x'), y: D('-3', `${XSD}integer`) },
      { a: 'data', p: 'urn:dec', x: V('x'), y: D('2.5', `${XSD}decimal`) },
      { a: 'data', p: 'urn:double', x: V('x'), y: D('1e3', `${XSD}double`) },
      { a: 'data', p: 'urn:plus', x: V('x'), y: D('1E+2', `${XSD}double`) },
      { a: 'data', p: 'urn:minus', x: V('x'), y: D('1e-2', `${XSD}double`) },
    ]);
    expect(body[9]).toEqual({
      a: 'data',
      p: 'urn:yes',
      x: V('x'),
      y: D('true', `${XSD}boolean`),
    });
    expect(body[10]).toEqual({
      a: 'data',
      p: 'urn:no',
      x: V('x'),
      y: D('false', `${XSD}boolean`),
    });
    expect(body[11]).toEqual({
      a: 'builtin',
      b: `${SWRLB}add`,
      args: [V('n'), D('1', `${XSD}integer`)],
    });
  });

  it('reads unicode arrows and conjunctions, whitespace and consecutive rules', () => {
    const text =
      '\uFEFF<urn:A>(?x) ∧ <urn:B>(?x) & <urn:C>(?x)\r\n→ <urn:D>(?x)\t' +
      '<urn:E>(?y) ⇒ <urn:has>(?y, 1)';
    const read = readSwrl(text);
    expect(read.failures).toEqual([]);
    expect(read.rules).toHaveLength(2);
    const [first, second] = read.rules;
    expect(first?.ordinal).toBe(1);
    expect(first?.body).toHaveLength(3);
    expect(first?.head).toEqual([{ a: 'class', c: 'urn:D', x: V('x') }]);
    expect(second?.ordinal).toBe(2);
    expect(second?.variables).toEqual(['y']);
    expect(second?.head).toEqual([
      { a: 'data', p: 'urn:has', x: V('y'), y: D('1', `${XSD}integer`) },
    ]);
    if (first !== undefined) {
      expect(sliceCodePoints(text, first.span.start, first.span.end)).toBe(
        '<urn:A>(?x) ∧ <urn:B>(?x) & <urn:C>(?x)\r\n→ <urn:D>(?x)',
      );
    }
  });

  it('reads object property atoms with variable and individual arguments', () => {
    const text =
      'sameAs(?x, ?y) ^ <urn:rel>(?x, ?y) ^ <urn:rel>(?y, <urn:bob>) ^ ' +
      'swrlb:equal(?x, "a") -> differentFrom(?x, ?y)';
    const read = readSwrl(text);
    expect(read.failures).toEqual([]);
    const rule = firstRule(read);
    expect(rule.variables).toEqual(['x', 'y']);
    expect(rule.body).toEqual([
      { a: 'same', args: [V('x'), V('y')] },
      { a: 'object', p: 'urn:rel', x: V('x'), y: V('y') },
      { a: 'object', p: 'urn:rel', x: V('y'), y: I('urn:bob') },
      {
        a: 'builtin',
        b: `${SWRLB}equal`,
        args: [V('x'), D('a', `${XSD}string`)],
      },
    ]);
    expect(rule.head).toEqual([{ a: 'different', args: [V('x'), V('y')] }]);
  });

  it('keeps valid rules and reports unsafe rules', () => {
    const read = readSwrl(
      '<urn:Person>(?x) -> <urn:Adult>(?y) <urn:Person>(?z) -> <urn:Adult>(?z)',
    );
    expect(read.failures).toEqual(['unsafe variable ?y']);
    expect(read.rules).toHaveLength(1);
    expect(firstRule(read).variables).toEqual(['z']);
  });

  it('refuses malformed tokens', () => {
    const fails = (text: string): string => {
      const read = readSwrl(text);
      expect(read.syntax).toBe('presentation');
      expect(read.rules).toEqual([]);
      expect(read.failures).toEqual([]);
      expect(read.empty).toBe(false);
      if (read.failure === undefined) throw new Error(`expected a failure for ${text}`);
      return read.failure;
    };
    expect(fails('<urn:P>(?x) - 1 -> <urn:Q>(?x)')).toContain('unexpected character "-" at');
    expect(fails('<urn:P>(?x) -> <urn:Q')).toContain('unterminated IRI at');
    expect(fails('<urn:P>(?x) -> <>(?y)')).toContain('empty IRI at');
    expect(fails('<urn:P>(?) -> <urn:Q>(?x)')).toContain('expected a variable name after "?" at');
    expect(fails('<urn:P>(?x) -> <urn:Q>(?x, "abc)')).toContain('unterminated string literal at');
    expect(fails('<urn:P>(?x) -> <urn:Q>(?x, "abc\\')).toContain('unterminated string literal at');
    expect(fails('<urn:P>(?x) -> <urn:Q>(?x, "hi"@)')).toContain('expected a language tag at');
    expect(fails('<urn:P>(?x) -> <urn:Q>(?x, "1"^^xsd)')).toContain(
      'a datatype must be written as ^^<IRI> at',
    );
    expect(fails('<urn:P>(?x) -> <urn:Q>(?x, "1"^^<urn:d)')).toContain(
      'unterminated datatype IRI at',
    );
    expect(fails('<urn:P>(?x) -> <urn:Q>(?x, "1"^^<>)')).toContain('empty datatype IRI at');
    expect(fails('swrlb:(?x) -> <urn:Q>(?x)')).toContain('expected a local name after "swrlb:" at');
    expect(fails('ex:p(?x) -> <urn:Q>(?x)')).toContain(
      'presentation syntax names an atom as <IRI> or a swrlb: built-in, not "ex:"',
    );
    expect(fails('<urn:P>(?x) -> <urn:Q>(?x) =')).toContain('unexpected character "=" at');
    expect(fails('<urn:P>(?x) -> -')).toContain('unexpected character "-" at');
    expect(fails('<urn:P>(?x) -> 1.')).toContain('unexpected character "." at');
    expect(fails('<urn:P>(?x) -> 1e')).toContain('expected an atom at');
  });

  it('refuses malformed rules and arguments with positioned messages', () => {
    const fails = (text: string): string => {
      const read = readSwrl(text);
      expect(read.syntax).toBe('presentation');
      expect(read.rules).toEqual([]);
      expect(read.failures).toEqual([]);
      expect(read.empty).toBe(false);
      if (read.failure === undefined) throw new Error(`expected a failure for ${text}`);
      return read.failure;
    };
    expect(fails('<urn:P>(?x) -> ')).toBe('expected an atom, found the end of the document');
    expect(fails('<urn:P>(?x) -> ?y')).toContain('expected an atom at');
    expect(fails('<urn:P>(?x) -> Adult')).toContain('expected an atom at');
    expect(fails('<urn:P>(?x) <urn:Q>(?x) -> <urn:R>(?x)')).toContain(
      'expected "->" after the antecedent at',
    );
    expect(fails('<urn:P>(?x) ^ -> <urn:Q>(?x)')).toContain('expected an atom at');
    expect(fails('<urn:P>(?x) -> sameAs')).toBe(
      'expected "(" after the atom name at the end of the document',
    );
    expect(fails('<urn:P>(?x) -> sameAs ?x')).toContain('expected "(" after the atom name at');
    expect(fails('sameAs(?x) -> <urn:Q>(?x)')).toBe('sameAs needs at least two arguments');
    expect(fails('differentFrom(?x) -> <urn:Q>(?x)')).toBe(
      'differentFrom needs at least two arguments',
    );
    expect(fails('<urn:P>(?x) -> <urn:Q>')).toContain('expected "(" after the atom name at');
    expect(fails('<urn:P>(?x) -> <urn:Q> ?x')).toContain('expected "(" after the atom name at');
    expect(fails('swrlb:add ?x -> <urn:P>(?x)')).toContain('expected "(" after the atom name at');
    expect(fails('<urn:P>(?x) -> swrlb:add()')).toContain('needs at least one argument');
    expect(fails('<urn:P>() -> <urn:Q>(?x)')).toContain(
      'atom urn:P takes one or two arguments, found 0',
    );
    expect(fails('<urn:P>(?x, ?y, ?z) -> <urn:Q>(?x)')).toContain(
      'atom urn:P takes one or two arguments, found 3',
    );
    expect(fails('<urn:P>(?x ?y) -> <urn:Q>(?x)')).toContain(
      'expected "," or ")" in the arguments of urn:P at',
    );
    expect(fails('<urn:P>(?x) -> <urn:Q>(')).toBe('expected a term, found the end of the document');
    expect(fails('<urn:P>(?x) -> <urn:Q>(,)')).toContain(
      'expected a variable, an IRI or a literal at',
    );
    expect(fails('<urn:P>(1) -> <urn:Q>(?x)')).toContain(
      'an individual or a variable is expected, not the literal "1"',
    );
    expect(fails('<urn:P>(1, 2) -> <urn:Q>(?x)')).toContain(
      'an individual or a variable is expected, not the literal "1"',
    );
    expect(fails('sameAs(?x, 1) -> <urn:P>(?x)')).toContain(
      'an individual or a variable is expected, not the literal "1"',
    );
    expect(fails('<urn:P>(?x) ^ swrlb:add(<urn:Q>, 1) -> <urn:Q>(?x)')).toBe(
      'a data variable or a literal is expected, not the IRI <urn:Q>',
    );
  });
});

/* ------------------------------------------------------------------ syntax probes */

describe('swrl syntax probes', () => {
  it('probes the XML syntax by namespace URI and Ontology name', () => {
    expect(startsSwrlXml(`<swrlx:Ontology xmlns:swrlx="${SWRLX}"/>`)).toBe(true);
    expect(startsSwrlXml(`<x xmlns="${SWRLX}"/>`)).toBe(false);
    expect(startsSwrlXml('<Ontology/>')).toBe(false);
  });

  it('probes the RDF syntax by namespace and a whole Imp word', () => {
    expect(looksLikeSwrlRdf(`@prefix swrl: <${SWRL}> .\n:r a swrl:Imp .`)).toBe(true);
    expect(looksLikeSwrlRdf(`<${SWRL.slice(0, -1)} Imp>`)).toBe(true);
    expect(looksLikeSwrlRdf(`@prefix swrl: <${SWRL}> .\n# Import Imported Important`)).toBe(false);
    expect(looksLikeSwrlRdf('@prefix ex: <http://example.org/ont#> . :r a ex:Imp .')).toBe(false);
  });

  it('probes the human-readable syntax and excludes XML and RIF presentation documents', () => {
    expect(startsSwrlPresentation('<urn:A>(?x) -> <urn:B>(?x)')).toBe(true);
    expect(startsSwrlPresentation('<urn:A>(?x) → <urn:B>(?x)')).toBe(true);
    expect(startsSwrlPresentation('<urn:A>(?x) ⇒ <urn:B>(?x)')).toBe(true);
    expect(startsSwrlPresentation('<urn:A>(?x) <urn:B>(?x)')).toBe(false);
    expect(startsSwrlPresentation('a -> b')).toBe(false);
    for (const marker of [
      '<?xml',
      '<!DOCTYPE',
      '<![CDATA[',
      'xmlns',
      'Document(',
      'Prefix(',
      'Forall ?',
      'Exists ?',
      ':-',
    ]) {
      expect(startsSwrlPresentation(`${marker} <urn:A>(?x) -> <urn:B>(?x)`)).toBe(false);
    }
  });
});

/* ------------------------------------------------------------------ detector, decoder, registry */

describe('swrl detector and decoder', () => {
  it('detects by hint or content and leaves other documents alone', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'SWRL' })).toMatchObject({
      ok: true,
      formatId: 'swrl',
      confidence: 0.97,
    });
    for (const fileName of ['rules.SWRL', 'rules.swrlx']) {
      expect(detector.probe(bytesOf('x'), { fileName })).toMatchObject({
        ok: true,
        formatId: 'swrl',
        confidence: 0.97,
      });
    }
    expect(detector.probe(bytesOf(ontology(imp(MINI_BODY, MINI_HEAD))), {})).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf(swrlTurtle(MINI_BODY, MINI_HEAD)), {})).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('<urn:P>(?x) -> <urn:Q>(?x)'), {})).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });

  it('decodes each accepted rule into a span-addressable chunk with atom labels', () => {
    const xml = ontology(imp('<swrlx:weirdAtom/>', MINI_HEAD) + imp(MINI_BODY, MINI_HEAD));
    const outcome = decode(xml);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'swrl: unsupported SWRL atom <weirdAtom>' },
    ]);
    expect(outcome.chunks).toHaveLength(1);
    const chunk = outcome.chunks[0];
    if (chunk === undefined) throw new Error('expected a chunk');
    expect(chunk.id).toBe('rule-1');
    expect(chunk.kind).toBe('symbol');
    expect(chunk.text).toBe(imp(MINI_BODY, MINI_HEAD));
    expect(chunk.labels).toEqual({
      swrlElement: 'rule',
      swrlIndex: '1',
      swrlSyntax: 'xml',
      swrlHead: JSON.stringify([{ a: 'class', c: 'urn:D', x: V('x') }]),
      swrlBody: JSON.stringify([{ a: 'class', c: 'urn:C', x: V('x') }]),
      swrlVariables: 'x',
    });
  });

  it('reports rule names resolved against the blob base and keeps relative blobs bare', () => {
    const doc = ontology(
      '<ruleml:imp><ruleml:_rlab ruleml:href="#one"/>' +
        `<ruleml:_body>${MINI_BODY}</ruleml:_body><ruleml:_head>${MINI_HEAD}</ruleml:_head></ruleml:imp>`,
    );
    const withBase = decode(doc, 'https://example.org/rules.swrl');
    expect(withBase.chunks[0]?.labels?.['swrlName']).toBe('https://example.org/rules.swrl#one');
    const noBase = decode(doc, 'rules.swrl');
    expect(noBase.chunks[0]?.labels?.['swrlName']).toBe('#one');
  });

  it('decodes ground rules without variable or name labels', () => {
    const outcome = decode('<urn:C>(<urn:a>) -> <urn:D>(<urn:a>)');
    expect(outcome.refusals).toEqual([]);
    const chunk = outcome.chunks[0];
    if (chunk === undefined) throw new Error('expected a chunk');
    expect(chunk.labels).toEqual({
      swrlElement: 'rule',
      swrlIndex: '1',
      swrlSyntax: 'presentation',
      swrlHead: JSON.stringify([{ a: 'class', c: 'urn:D', x: I('urn:a') }]),
      swrlBody: JSON.stringify([{ a: 'class', c: 'urn:C', x: I('urn:a') }]),
    });
    const labels = chunk.labels ?? {};
    expect('swrlVariables' in labels).toBe(false);
    expect('swrlName' in labels).toBe(false);
  });

  it('reports empty sources, empty rule sets and document failures', () => {
    expect(decode('').refusals).toEqual([
      { reason: 'empty', detail: 'swrl source has no content' },
    ]);
    expect(decode(' \n')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'swrl source has no content' }],
    });
    expect(decode(`<swrlx:Ontology ${NS}/>`)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'swrl source declares no rules' }],
    });
    expect(decode('hello world')).toEqual({
      chunks: [],
      refusals: [{ reason: 'decode-failed', detail: 'swrl: unrecognized SWRL syntax' }],
    });
    const broken = decode(`<swrlx:Ontology ${NS}><ruleml:imp>`);
    expect(broken.chunks).toEqual([]);
    expect(broken.refusals[0]?.reason).toBe('decode-failed');
    expect(broken.refusals[0]?.detail.startsWith('swrl: xml: ')).toBe(true);
  });
});

describe('swrl registry', () => {
  it('registers the thirty-sixth format and selects it by hint or content', async () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('swrl', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'swrl')).toEqual({
      formatId: 'swrl',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.capabilities()).toHaveLength(40);
    expect(registry.detectors().map((row) => row.id)).toContain('swrl-detector');

    const xml = ontology(imp(MINI_BODY, MINI_HEAD));
    const named = await ingest(
      { uri: 'rules.swrlx', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(xml) },
    );
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(named.bundle.formatId).toBe('swrl');
      expect(named.bundle.chunks).toHaveLength(1);
    }

    const turtle = swrlTurtle(
      '[ a swrl:ClassAtom ; swrl:classPredicate ex:C ; swrl:argument1 ex:x ]',
    );
    for (const text of [xml, turtle, '<urn:P>(?x) -> <urn:Q>(?x)']) {
      const sniffed = await ingest(
        { uri: 'upload.bin', tenant: 'T', workspace: 'W' },
        { readSource: async () => bytesOf(text) },
      );
      expect(sniffed.ok).toBe(true);
      if (sniffed.ok) expect(sniffed.bundle.formatId).toBe('swrl');
    }

    const plain = await ingest(
      { uri: 'notes.md', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('# Notes\n\nplain words about a topic.') },
    );
    expect(plain.ok).toBe(true);
    if (plain.ok) expect(plain.bundle.formatId).toBe('markdown');
  });
});
