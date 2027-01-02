/**
 * The Node `JsPort` of the playground: the SHACL-JS API over a `node:vm` sandbox, exercised with
 * real JavaScript the sandbox runs (no stubbed evaluator), plus the portal readings that thread the
 * port through `validateShapes` and `executeRules`.
 *
 * Every refusal code the `JsPort` contract carries is reached here by a call the sandbox actually
 * makes: an unregistered library, a name that is not an identifier or names no function, a thrown
 * error, a closed iterator, a timed-out script, an unavailable `SHACL.nodeConformsToShape` and a
 * triple-term binding. The portal half proves the opt-in wiring: the same uploads report the named
 * `no JavaScript port is bound` failure without the option and the real constraint result with it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { RDF, blankFrom, iri, literal, tripleTerm } from '@agentix-e/cortex-core/ontology';
import type { JsRequest, Quad, Term } from '@agentix-e/cortex-core/ontology';

import { DEFAULT_JS_TIMEOUT_MS, createNodeJsPort } from '../node/js-port.js';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';
import { readValidation, readValidationBatch } from '../validation.js';
import { readInference } from '../inference.js';

const EX = 'https://example.test/';
const LIB = `${EX}shacl-js.js`;
const OTHER_LIB = `${EX}other.js`;

const ex = (name: string): Term => iri(`${EX}${name}`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });

/** One script that defines every probe the tests call, run by the sandbox as written. */
const PROBE_LIBRARY = `
function probe($value, $this) {
  return JSON.stringify({
    uri: $this.uri,
    kind: $value.isURI() ? 'iri' : ($value.isBlankNode() ? 'blank' : ($value.isLiteral() ? 'literal' : 'other')),
    isURI: $value.isURI(),
    isBlank: $value.isBlankNode(),
    isLiteral: $value.isLiteral(),
    lex: $value.lex,
    language: $value.language,
    datatype: $value.datatype ? $value.datatype.uri : null,
    datatypeIsUri: $value.datatype ? $value.datatype.isURI() : null,
    shapes: typeof $shapes === 'undefined' ? 'undefined' : 'defined',
    frozen: Object.isFrozen($value),
  });
}
function factory() {
  var a = TermFactory.namedNode('https://example.test/a');
  var b = TermFactory.namedNode('https://example.test/a');
  var c = TermFactory.namedNode('https://example.test/b');
  var plain = TermFactory.literal('hello');
  var langue = TermFactory.literal('hello', 'EN');
  var typed = TermFactory.literal('42', TermFactory.namedNode('http://www.w3.org/2001/XMLSchema#integer'));
  var blankA = TermFactory.blankNode();
  var blankB = TermFactory.blankNode();
  var blankC = TermFactory.blankNode('keep');
  return JSON.stringify({
    sameNamed: a.equals(b),
    diffNamed: a.equals(c),
    namedVsLiteral: a.equals(plain),
    namedVsString: a.equals('https://example.test/a'),
    plain: [plain.lex, plain.language, plain.datatype.uri],
    langue: [langue.lex, langue.language, langue.datatype.uri],
    typed: [typed.lex, typed.language, typed.datatype.uri],
    blanks: [blankA.id, blankB.id, blankC.id],
    blankIsBlank: blankA.isBlankNode(),
    blankEquals: blankA.equals(TermFactory.blankNode(blankA.id)),
  });
}
function badNamed() { return TermFactory.namedNode(7); }
function badBlankEmpty() { return TermFactory.blankNode(''); }
function badBlankType() { return TermFactory.blankNode(9); }
function badLiteralLex() { return TermFactory.literal(5); }
function badLiteralLang() { return TermFactory.literal('x', '   '); }
function badLiteralType() { return TermFactory.literal('x', TermFactory.blankNode('b')); }
function badLiteralNull() { return TermFactory.literal('x', null); }
function findCounts() {
  function count(it) { var c = 0; while (it.next() !== null) c += 1; return c; }
  var n = TermFactory.namedNode;
  var it = $data.find(null, null, null);
  var first = it.next();
  var tripleEquals = first.equals($data.find(null, null, null).next());
  var tripleDiffers = first.equals(TermFactory.namedNode('https://example.test/a'));
  return JSON.stringify([
    count($data.find(null, null, null)),
    count($data.find(n('https://example.test/s'), null, null)),
    count($data.find(null, n('https://example.test/p'), null)),
    count($data.find(null, null, TermFactory.literal('v'))),
    tripleEquals,
    tripleDiffers,
    [first.subject.uri, first.predicate.uri, first.object.lex],
  ]);
}
function exhausted() {
  var it = $data.find(null, null, null);
  while (it.next() !== null) {}
  return JSON.stringify([it.next(), it.next()]);
}
function closedNext() {
  var it = $data.find(null, null, null);
  it.close();
  return it.next();
}
function badFind() { return $data.find('https://example.test/s', null, null); }
function noArgs() { return 'ok'; }
var arrow = $x => $x;
function throwString() { throw 'plain text'; }
function allTriples() {
  var it = $data.find(null, null, null);
  return it.next();
}
function targetPersons() {
  var out = [];
  var it = $data.find(null, TermFactory.namedNode('https://example.test/type'), null);
  var t;
  while ((t = it.next()) !== null) { out.push(t.object); }
  return out;
}
function targetMixed() { return [TermFactory.namedNode('https://example.test/a'), 'not a term']; }
function targetNotArray() { return true; }
function ruleArrays() {
  var n = TermFactory.namedNode;
  return [[n('https://example.test/s'), n('https://example.test/p'), TermFactory.literal('v')]];
}
function ruleRecords() {
  var n = TermFactory.namedNode;
  return [{ subject: n('https://example.test/s'), predicate: n('https://example.test/p'), object: n('https://example.test/o') }];
}
function ruleShort() { var n = TermFactory.namedNode('https://example.test/x'); return [[n, n]]; }
function ruleScalar() { return [42]; }
function ruleBadRecord() { return [{ subject: 1, predicate: 2, object: 3 }]; }
function ruleNotArray() { return 'nope'; }
function cTrue() { return true; }
function cFalse() { return false; }
function cText() { return 'too small'; }
function cObject() {
  var n = TermFactory.namedNode;
  return { message: 'bad', value: n('https://example.test/v'), path: n('https://example.test/p') };
}
function cObjectEmpty() { return {}; }
function cArray() { return [false, 'second']; }
function cNumber() { return 7; }
function cTerm() { return TermFactory.namedNode('https://example.test/n'); }
function cTriple() { return $data.find(null, null, null).next(); }
function cUndefined() {}
function cNull() { return null; }
function fNumber() { return 42; }
function fTerm() { return TermFactory.namedNode('https://example.test/t'); }
function fBool() { return false; }
function fArray() { return [1]; }
function params($a, $b = null, $unbound) {
  return JSON.stringify([
    $a === undefined ? 'none' : $a.uri,
    $b === null ? 'default' : 'given',
    $unbound === undefined ? 'unbound' : 'set',
  ]);
}
function spin() { while (true) {} }
function noProcess() { return typeof process; }
function noRequire() { return typeof require; }
function noConsole() { return typeof console; }
function bump() { counter = (typeof counter === 'undefined' ? 0 : counter) + 1; return counter; }
function conformsCall() {
  return SHACL.nodeConformsToShape(TermFactory.namedNode('https://example.test/a'), TermFactory.namedNode('https://example.test/S'));
}
var notAFunction = 1;
`;

function port(libraries: Readonly<Record<string, string>> = {}, timeoutMs?: number) {
  return createNodeJsPort(timeoutMs === undefined ? { libraries } : { libraries, timeoutMs });
}

function request(overrides: Partial<JsRequest> & Pick<JsRequest, 'purpose'>): JsRequest {
  return {
    functionName: 'probe',
    libraries: [LIB],
    bindings: {},
    data: [],
    ...overrides,
  };
}

const library = { [LIB]: PROBE_LIBRARY };

function call(
  target: ReturnType<typeof port>,
  functionName: string,
  options: { purpose?: JsRequest['purpose']; bindings?: JsRequest['bindings']; data?: Quad[] } = {},
) {
  return target(
    request({
      purpose: options.purpose ?? 'function',
      functionName,
      ...(options.bindings === undefined ? {} : { bindings: options.bindings }),
      ...(options.data === undefined ? {} : { data: options.data }),
    }),
  );
}

describe('the SHACL-JS API over the sandbox (§3)', () => {
  it('maps the three term kinds with their fields and predicates', () => {
    const target = port(library);
    const iriOutcome = call(target, 'probe', {
      bindings: { value: ex('alice'), this: ex('focus') },
    });
    expect(iriOutcome.ok).toBe(true);
    const iriProbe = JSON.parse(
      ((iriOutcome as { value: { kind: string; value: string } }).value as { value: string }).value,
    ) as Record<string, unknown>;
    expect(iriProbe).toEqual({
      uri: `${EX}focus`,
      kind: 'iri',
      isURI: true,
      isBlank: false,
      isLiteral: false,
      datatype: null,
      datatypeIsUri: null,
      shapes: 'undefined',
      frozen: true,
    });

    const blankOutcome = call(target, 'probe', {
      bindings: { value: blankFrom('b1'), this: ex('focus') },
    });
    expect(blankOutcome.ok).toBe(true);
    expect(JSON.parse((blankOutcome as { value: { value: string } }).value.value)).toMatchObject({
      kind: 'blank',
      isBlank: true,
      isURI: false,
      isLiteral: false,
    });

    const langLiteral: Term = {
      kind: 'literal',
      value: 'hi',
      datatype: `${RDF}langString`,
      language: 'en',
    };
    const langOutcome = call(target, 'probe', {
      bindings: { value: langLiteral, this: ex('focus') },
    });
    expect(langOutcome.ok).toBe(true);
    expect(JSON.parse((langOutcome as { value: { value: string } }).value.value)).toMatchObject({
      kind: 'literal',
      isLiteral: true,
      lex: 'hi',
      language: 'en',
      datatype: `${RDF}langString`,
      datatypeIsUri: true,
    });

    const directional: Term = {
      kind: 'literal',
      value: 'مرحبا',
      datatype: `${RDF}dirLangString`,
      language: 'ar',
      direction: 'rtl',
    };
    const dirOutcome = call(target, 'probe', {
      bindings: { value: directional, this: ex('focus') },
    });
    expect(dirOutcome.ok).toBe(true);
    expect(JSON.parse((dirOutcome as { value: { value: string } }).value.value)).toMatchObject({
      language: 'ar--rtl',
      datatype: `${RDF}dirLangString`,
    });
  });

  it('builds terms through TermFactory with §3.3 defaults and equality across objects', () => {
    const outcome = call(port(library), 'factory');
    expect(outcome.ok).toBe(true);
    const parsed = JSON.parse((outcome as { value: { value: string } }).value.value) as Record<
      string,
      unknown
    >;
    expect(parsed).toEqual({
      sameNamed: true,
      diffNamed: false,
      namedVsLiteral: false,
      namedVsString: false,
      plain: ['hello', '', 'http://www.w3.org/2001/XMLSchema#string'],
      langue: ['hello', 'en', `${RDF}langString`],
      typed: ['42', '', 'http://www.w3.org/2001/XMLSchema#integer'],
      blanks: ['jsc1', 'jsc2', 'keep'],
      blankIsBlank: true,
      blankEquals: true,
    });
  });

  it('refuses a malformed TermFactory call as an exception naming the call', () => {
    const target = port(library);
    const cases: [string, string][] = [
      ['badNamed', 'TermFactory.namedNode needs an IRI string'],
      ['badBlankEmpty', 'TermFactory.blankNode needs a non-empty identifier string or nothing'],
      ['badBlankType', 'TermFactory.blankNode needs a non-empty identifier string or nothing'],
      ['badLiteralLex', 'TermFactory.literal needs a lexical form string'],
      ['badLiteralLang', 'TermFactory.literal needs a language tag or a datatype NamedNode'],
      ['badLiteralType', 'TermFactory.literal needs a language tag or a datatype NamedNode'],
      ['badLiteralNull', 'TermFactory.literal needs a language tag or a datatype NamedNode'],
    ];
    for (const [name, message] of cases) {
      const outcome = call(target, name);
      expect(outcome).toMatchObject({ ok: false, code: 'exception' });
      expect((outcome as { detail: string }).detail).toContain(message);
    }
  });

  it('filters $data with Graph.find and walks the iterator to exhaustion', () => {
    const data: Quad[] = [
      q(ex('s'), ex('p'), literal('v')),
      q(ex('s'), ex('q'), literal('w')),
      q(ex('t'), ex('p'), literal('v')),
    ];
    const outcome = call(port(library), 'findCounts', { data });
    expect(outcome.ok).toBe(true);
    expect(JSON.parse((outcome as { value: { value: string } }).value.value)).toEqual([
      3,
      2,
      2,
      2,
      true,
      false,
      [`${EX}s`, `${EX}p`, 'v'],
    ]);
    const exhausted = call(port(library), 'exhausted', { data });
    expect(exhausted).toMatchObject({ ok: true, value: { kind: 'string', value: '[null,null]' } });
  });

  it('refuses a closed iterator, a non-term find argument and a triple term inside $data', () => {
    const data: Quad[] = [q(ex('s'), ex('p'), literal('v'))];
    const closed = call(port(library), 'closedNext', { data });
    expect(closed).toMatchObject({ ok: false, code: 'exception' });
    expect((closed as { detail: string }).detail).toContain('the iterator is closed');
    const badFind = call(port(library), 'badFind', { data });
    expect(badFind).toMatchObject({ ok: false, code: 'exception' });
    expect((badFind as { detail: string }).detail).toContain(
      'Graph.find needs a term object or null as subject',
    );
    const starData: Quad[] = [
      q(ex('s'), ex('p'), tripleTerm(ex('a'), ex('q') as never, literal('b'))),
    ];
    const star = call(port(library), 'allTriples', { data: starData });
    expect(star).toMatchObject({ ok: false, code: 'exception' });
    expect((star as { detail: string }).detail).toContain(
      'a triple term has no SHACL-JS term object',
    );
  });
});

describe('the five purposes and their result trees', () => {
  it('reports constraint results as boolean, string, object, array and other', () => {
    const target = port(library);
    expect(call(target, 'cTrue', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'boolean', value: true },
    });
    expect(call(target, 'cFalse', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'boolean', value: false },
    });
    expect(call(target, 'cText', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'string', value: 'too small' },
    });
    expect(call(target, 'cObject', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'object', message: 'bad', value: ex('v'), path: ex('p') },
    });
    expect(call(target, 'cObjectEmpty', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'object' },
    });
    expect(call(target, 'cArray', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: {
        kind: 'array',
        items: [
          { kind: 'boolean', value: false },
          { kind: 'string', value: 'second' },
        ],
      },
    });
    expect(call(target, 'cNumber', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'number', value: 7 },
    });
    expect(call(target, 'cTerm', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'term', term: ex('n') },
    });
    const data: Quad[] = [q(ex('s'), ex('p'), literal('v'))];
    expect(call(target, 'cTriple', { purpose: 'constraint', data })).toEqual({
      ok: true,
      value: { kind: 'other' },
    });
    expect(call(target, 'cUndefined', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'other' },
    });
    expect(call(target, 'cNull', { purpose: 'constraint' })).toEqual({
      ok: true,
      value: { kind: 'other' },
    });
  });

  it('maps a target node list, and answers other for a mixed or non-array value', () => {
    const data: Quad[] = [
      q(ex('alice'), ex('type'), ex('Person')),
      q(ex('bob'), ex('type'), ex('Person')),
    ];
    const target = port(library);
    expect(call(target, 'targetPersons', { purpose: 'target', data })).toEqual({
      ok: true,
      value: { kind: 'nodes', nodes: [ex('Person'), ex('Person')] },
    });
    expect(call(target, 'targetMixed', { purpose: 'target' })).toEqual({
      ok: true,
      value: { kind: 'other' },
    });
    expect(call(target, 'targetNotArray', { purpose: 'target' })).toEqual({
      ok: true,
      value: { kind: 'boolean', value: true },
    });
  });

  it('maps rule triple arrays and records, and answers other for malformed members', () => {
    const target = port(library);
    expect(call(target, 'ruleArrays', { purpose: 'rule' })).toEqual({
      ok: true,
      value: { kind: 'triples', triples: [[ex('s'), ex('p'), literal('v')]] },
    });
    expect(call(target, 'ruleRecords', { purpose: 'rule' })).toEqual({
      ok: true,
      value: { kind: 'triples', triples: [[ex('s'), ex('p'), ex('o')]] },
    });
    for (const name of ['ruleShort', 'ruleScalar', 'ruleBadRecord']) {
      expect(call(target, name, { purpose: 'rule' })).toEqual({
        ok: true,
        value: { kind: 'other' },
      });
    }
    expect(call(target, 'ruleNotArray', { purpose: 'rule' })).toEqual({
      ok: true,
      value: { kind: 'string', value: 'nope' },
    });
  });

  it('maps function results: number, term, boolean and an array as an array result', () => {
    const target = port(library);
    expect(call(target, 'fNumber', { purpose: 'function' })).toEqual({
      ok: true,
      value: { kind: 'number', value: 42 },
    });
    expect(call(target, 'fTerm', { purpose: 'function' })).toEqual({
      ok: true,
      value: { kind: 'term', term: ex('t') },
    });
    expect(call(target, 'fBool', { purpose: 'function' })).toEqual({
      ok: true,
      value: { kind: 'boolean', value: false },
    });
    expect(call(target, 'fArray', { purpose: 'function' })).toEqual({
      ok: true,
      value: { kind: 'array', items: [{ kind: 'number', value: 1 }] },
    });
  });

  it('binds parameters by $name, fills a default and passes undefined for an unbound name', () => {
    const outcome = call(port(library), 'params', { bindings: { a: ex('a') } });
    expect(outcome).toEqual({
      ok: true,
      value: { kind: 'string', value: `["${EX}a","default","unbound"]` },
    });
  });
});

describe('refusals and the sandbox boundary', () => {
  it('refuses an unregistered library URL, including one that names a prototype member', () => {
    const target = port(library);
    expect(target(request({ purpose: 'function', libraries: [OTHER_LIB] }))).toEqual({
      ok: false,
      code: 'library',
      detail: `no script is registered for ${OTHER_LIB}`,
    });
    expect(target(request({ purpose: 'function', libraries: ['toString'] }))).toEqual({
      ok: false,
      code: 'library',
      detail: 'no script is registered for toString',
    });
  });

  it('refuses a name that is not an identifier and a name that holds no function', () => {
    const target = port(library);
    expect(call(target, 'bad-name')).toEqual({
      ok: false,
      code: 'function',
      detail: 'bad-name is not a JavaScript identifier',
    });
    expect(call(target, 'missingFunction')).toEqual({
      ok: false,
      code: 'function',
      detail: 'no function missingFunction was defined',
    });
    expect(call(target, 'notAFunction')).toEqual({
      ok: false,
      code: 'function',
      detail: 'no function notAFunction was defined',
    });
  });

  it('refuses a triple-term binding as unsupported', () => {
    const outcome = port(library)(
      request({
        purpose: 'function',
        functionName: 'probe',
        bindings: { value: tripleTerm(ex('a'), ex('p') as never, literal('b')) },
      }),
    );
    expect(outcome).toEqual({
      ok: false,
      code: 'unsupported',
      detail: 'a triple term has no SHACL-JS term object',
    });
  });

  it('turns a throwing library, a timeout and the unavailable nodeConformsToShape into exceptions', () => {
    const throwing = port({ [LIB]: 'throw new Error("bad library");' });
    const failed = throwing(request({ purpose: 'function' }));
    expect(failed).toMatchObject({ ok: false, code: 'exception' });
    expect((failed as { detail: string }).detail).toContain('bad library');

    const fast = port(library, 25);
    const timedOut = call(fast, 'spin');
    expect(timedOut).toEqual({
      ok: false,
      code: 'exception',
      detail: 'the script timed out after 25 ms',
    });

    const conforms = call(port(library), 'conformsCall');
    expect(conforms).toMatchObject({ ok: false, code: 'exception' });
    expect((conforms as { detail: string }).detail).toContain(
      'SHACL.nodeConformsToShape is not available through this port',
    );
  });

  it('exposes no Node global and keeps no state between calls', () => {
    const target = port(library);
    for (const name of ['noProcess', 'noRequire', 'noConsole']) {
      expect(call(target, name)).toEqual({
        ok: true,
        value: { kind: 'string', value: 'undefined' },
      });
    }
    expect(call(target, 'bump')).toEqual({ ok: true, value: { kind: 'number', value: 1 } });
    expect(call(target, 'bump')).toEqual({ ok: true, value: { kind: 'number', value: 1 } });
  });

  it('defaults the timeout and exposes it as a named constant', () => {
    expect(DEFAULT_JS_TIMEOUT_MS).toBe(1000);
  });

  it('calls a parameterless function and an arrow with no parsed parameter list', () => {
    const target = port(library);
    expect(call(target, 'noArgs')).toEqual({ ok: true, value: { kind: 'string', value: 'ok' } });
    expect(call(target, 'arrow', { bindings: { x: ex('x') } })).toEqual({
      ok: true,
      value: { kind: 'other' },
    });
  });

  it('reports a thrown non-object value with its string form', () => {
    expect(call(port(library), 'throwString')).toEqual({
      ok: false,
      code: 'exception',
      detail: 'plain text',
    });
  });
});

/** Encode a string upload body. */
function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

const JS_LIBRARY = `${EX}validate.js`;

const AGE_SHAPES = `@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.test/> .
ex:PersonShape a sh:NodeShape ;
  sh:targetClass ex:Person ;
  sh:property ex:AgeShape .
ex:AgeShape a sh:PropertyShape ;
  sh:path ex:age ;
  sh:js [
    sh:jsFunctionName "checkAge" ;
    sh:jsLibrary [ sh:jsLibraryURL "${JS_LIBRARY}" ] ;
  ] ;
  sh:message "age must be at least 18" .
`;

const AGE_DATA = `@prefix ex: <https://example.test/> .
ex:alice a ex:Person ;
  ex:age 15 .
`;

const AGE_LIBRARY = {
  [JS_LIBRARY]: 'function checkAge($value) { return Number($value.lex) >= 18; }',
};

describe('the portal readings over an injected JsPort', () => {
  it('reports the named no-port failure without the option and the real result with it', async () => {
    const shapes = { fileName: 'shapes.ttl', bytes: bytes(AGE_SHAPES) };
    const data = { fileName: 'data.ttl', bytes: bytes(AGE_DATA) };
    const unbound = await readValidation(shapes, data, 'acme');
    expect(unbound.ok).toBe(true);
    if (!unbound.ok) throw new Error('expected a reading');
    expect(unbound.conforms).toBe(false);
    expect(unbound.failures).toEqual([
      'sh:js on I<https://example.test/AgeShape> was not evaluated: no JavaScript port is bound',
    ]);
    expect(unbound.results).toEqual([]);

    const bound = await readValidation(shapes, data, 'acme', undefined, port(AGE_LIBRARY));
    expect(bound.ok).toBe(true);
    if (!bound.ok) throw new Error('expected a reading');
    expect(bound.conforms).toBe(false);
    expect(bound.failures).toBeUndefined();
    expect(bound.results).toEqual([
      {
        focus: `${EX}alice`,
        path: `${EX}age`,
        value: '"15"^^http://www.w3.org/2001/XMLSchema#integer',
        component: 'sh:JSConstraintComponent',
        severity: 'Violation',
        sourceShape: 'I<https://example.test/AgeShape>',
        message: 'age must be at least 18',
      },
    ]);

    const conforming = await readValidation(
      shapes,
      { fileName: 'data.ttl', bytes: bytes(AGE_DATA.replace('15', '21')) },
      'acme',
      undefined,
      port(AGE_LIBRARY),
    );
    expect(conforming.ok && conforming.conforms).toBe(true);
  });

  it('threads the port through batch validation, reports and inference', async () => {
    const shapes = { fileName: 'shapes.ttl', bytes: bytes(AGE_SHAPES) };
    const data = { fileName: 'data.ttl', bytes: bytes(AGE_DATA) };
    const jsPort = port(AGE_LIBRARY);
    const batch = await readValidationBatch(shapes, [data], 'acme', undefined, jsPort);
    expect(batch.ok).toBe(true);
    if (!batch.ok) throw new Error('expected a batch reading');
    expect(batch.files[0]).toMatchObject({ ok: true, conforms: false });
    expect(batch.conformed).toBe(0);

    const ruleShapes = `@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.test/> .
ex:AreaShape a sh:NodeShape ;
  sh:targetNode ex:alice ;
  sh:rule ex:areaRule .
ex:areaRule a sh:JSRule ;
  sh:jsFunctionName "computeArea" ;
  sh:jsLibrary [ sh:jsLibraryURL "${JS_LIBRARY}" ] .
`;
    const ruleLibrary = {
      [JS_LIBRARY]:
        'function computeArea($this) { return [[$this, TermFactory.namedNode("https://example.test/area"), TermFactory.literal("56")]]; }',
    };
    const ruleData = { fileName: 'data.ttl', bytes: bytes(AGE_DATA) };
    const unbound = await readInference(
      { fileName: 'shapes.ttl', bytes: bytes(ruleShapes) },
      ruleData,
      'acme',
    );
    expect(unbound.ok && unbound.failures).toEqual([
      'sh:rule on I<https://example.test/AreaShape> was not executed: no JavaScript port is bound',
    ]);
    const inferred = await readInference(
      { fileName: 'shapes.ttl', bytes: bytes(ruleShapes) },
      ruleData,
      'acme',
      undefined,
      port(ruleLibrary),
    );
    expect(inferred.ok).toBe(true);
    if (!inferred.ok) throw new Error('expected an inference reading');
    expect(inferred.failures).toEqual([]);
    expect(inferred.inferred).toEqual([`${EX}alice ${EX}area "56" .`]);
    expect(inferred.applications[0]?.rule).toBe(`${EX}areaRule`);
  });
});

const roots: string[] = [];
const servers: RunningPlayground[] = [];

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'javascript port',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/js-port.ts',
  };
}

async function serve(jsPort?: ReturnType<typeof port>): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-js-port-'));
  roots.push(root);
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: 'js-port-key',
    store: openQueueFile(join(root, 'queue.json')),
    ...(jsPort === undefined ? {} : { jsPort }),
  });
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

describe('the portal server over a bound JsPort', () => {
  it('runs an uploaded sh:js constraint through /api/validate when the host binds a port', async () => {
    const form = new FormData();
    form.set('shapes', new Blob([AGE_SHAPES], { type: 'text/turtle' }), 'shapes.ttl');
    form.set('data', new Blob([AGE_DATA], { type: 'text/turtle' }), 'data.ttl');

    const unbound = await serve();
    const withoutPort = await fetch(`${unbound.url}/api/validate`, { method: 'POST', body: form });
    expect(withoutPort.status).toBe(200);
    const unboundPayload = (await withoutPort.json()) as {
      validation: { conforms: boolean; failures?: string[]; results: unknown[] };
    };
    expect(unboundPayload.validation.conforms).toBe(false);
    expect(unboundPayload.validation.failures).toEqual([
      'sh:js on I<https://example.test/AgeShape> was not evaluated: no JavaScript port is bound',
    ]);
    expect(unboundPayload.validation.results).toEqual([]);

    const bound = await serve(port(AGE_LIBRARY));
    const form2 = new FormData();
    form2.set('shapes', new Blob([AGE_SHAPES], { type: 'text/turtle' }), 'shapes.ttl');
    form2.set('data', new Blob([AGE_DATA], { type: 'text/turtle' }), 'data.ttl');
    const withPort = await fetch(`${bound.url}/api/validate`, { method: 'POST', body: form2 });
    expect(withPort.status).toBe(200);
    const boundPayload = (await withPort.json()) as {
      validation: {
        conforms: boolean;
        failures?: string[];
        results: { focus: string; component: string; message?: string }[];
      };
    };
    expect(boundPayload.validation.conforms).toBe(false);
    expect(boundPayload.validation.failures).toBeUndefined();
    expect(boundPayload.validation.results).toEqual([
      expect.objectContaining({
        focus: `${EX}alice`,
        component: 'sh:JSConstraintComponent',
        message: 'age must be at least 18',
      }),
    ]);
  });
});
