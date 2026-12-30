import { describe, expect, it } from 'vitest';

import { evaluateStandaloneNodeExpression, readShapesGraph, validateShapes } from '../shapes.js';
import { SHNEX, readNodeExprFunctions, type NodeExprOutcome } from '../node-expr.js';
import { indexQuads } from '../quad-index.js';
import type { SparqlSource } from '../sparql-functions.js';
import { RDF, RDFS, SH, XSD, blankNode, iri, literal, type Quad, type Term } from '../terms.js';

const EX = 'https://example.test/';
const SPARQL = 'http://www.w3.org/ns/sparql#';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const shnex = (name: string): Term => iri(`${SHNEX}${name}`);
const sparql = (name: string): Term => iri(`${SPARQL}${name}`);
const rdf = (name: string): Term => iri(`${RDF}${name}`);
const rdfs = (name: string): Term => iri(`${RDFS}${name}`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });
const b = (label: string): Term => ({ kind: 'blank', label });
const int = (value: number): Term => literal(String(value), `${XSD}integer`);
const str = (value: string): Term => literal(value);
const bool = (value: boolean): Term => literal(String(value), `${XSD}boolean`);

let listCounter = 0;

function listQuads(head: Term, items: readonly Term[]): Quad[] {
  const quads: Quad[] = [];
  let cursor = head;
  items.forEach((item, index) => {
    quads.push(q(cursor, rdf('first'), item));
    const next =
      index === items.length - 1 ? iri(`${RDF}nil`) : b(`argList-${String((listCounter += 1))}`);
    quads.push(q(cursor, rdf('rest'), next));
    cursor = next;
  });
  if (items.length === 0) quads.push(q(head, rdf('rest'), iri(`${RDF}nil`)));
  return quads;
}

/** Builds a call expression `[predicate object]` under a fresh blank node. */
function call(
  predicate: Term,
  object: Term,
  label?: string,
): {
  readonly node: Term;
  readonly quads: Quad[];
} {
  const node = b(label ?? `call-${String((listCounter += 1))}`);
  return { node, quads: [q(node, predicate, object)] };
}

function evalOf(
  expression: Term,
  shapes: readonly Quad[],
  options: {
    readonly focusNode?: Term;
    readonly scope?: Readonly<Record<string, Term>>;
    readonly data?: readonly Quad[];
    readonly source?: SparqlSource;
  } = {},
): NodeExprOutcome {
  return evaluateStandaloneNodeExpression({
    expression,
    shapes,
    data: options.data ?? [],
    ...(options.focusNode === undefined ? {} : { focusNode: options.focusNode }),
    ...(options.scope === undefined ? {} : { scope: options.scope }),
    ...(options.source === undefined ? {} : { source: options.source }),
  });
}

function nodesOf(outcome: NodeExprOutcome): readonly Term[] {
  if (!outcome.ok) throw new Error(`expected nodes: ${JSON.stringify(outcome)}`);
  return outcome.nodes;
}

function failureOf(outcome: NodeExprOutcome): string {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) return '';
  return 'failure' in outcome ? outcome.failure : `blocked:${outcome.blocked}`;
}

function blockedOf(outcome: NodeExprOutcome): string {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) return '';
  return 'blocked' in outcome ? outcome.blocked : `failure:${outcome.failure}`;
}

/** Declarations and call fixtures shared by the custom function tests. */
function customFunctionQuads(): Quad[] {
  const quads: Quad[] = [];
  const declareNamed = (
    name: string,
    params: readonly {
      readonly id: string;
      readonly path: Term;
      readonly key?: boolean;
      readonly optional?: boolean;
    }[],
  ): Term => {
    const fn = ex(name);
    quads.push(q(fn, rdf('type'), sh('NamedParameterExpressionFunction')));
    quads.push(q(fn, rdfs('subClassOf'), sh('NamedParameterExpression')));
    for (const parameter of params) {
      const node = parameter.id.startsWith(`blank-`) ? b(parameter.id) : ex(parameter.id);
      quads.push(q(fn, sh('parameter'), node));
      quads.push(q(node, rdf('type'), sh('Parameter')));
      quads.push(q(node, sh('path'), parameter.path));
      if (parameter.key === true) quads.push(q(node, sh('keyParameter'), bool(true)));
      if (parameter.optional === true) quads.push(q(node, sh('optional'), bool(true)));
    }
    return fn;
  };
  const setBody = (fn: Term, body: Term): void => {
    quads.push(q(fn, sh('bodyExpression'), body));
  };

  // ex:double (key ex:double) = sparql:multiply ( [shnex:arg ex:double] 2 )
  const doubleFunction = declareNamed('DoubleExpression', [
    { id: 'DoubleExpression-double', path: ex('double'), key: true },
  ]);
  const doubleBody = b('doubleBody');
  const doubleArg = b('doubleArg');
  const doubleArgs = b('doubleArgs');
  quads.push(q(doubleBody, sparql('multiply'), doubleArgs));
  quads.push(q(doubleArg, shnex('arg'), ex('double')));
  quads.push(...listQuads(doubleArgs, [doubleArg, int(2)]));
  setBody(doubleFunction, doubleBody);

  // ex:prefixed (key ex:prefixed, optional ex:prefix) = prefix each node of the argument
  const prefixed = declareNamed('PrefixedExpression', [
    { id: 'PrefixedExpression-prefixed', path: ex('prefixed'), key: true },
    { id: 'PrefixedExpression-prefix', path: ex('prefix'), optional: true },
  ]);
  const prefixedBody = b('prefixedBody');
  const prefixedNodes = b('prefixedNodes');
  const prefixedFlatMap = b('prefixedFlatMap');
  const prefixedCoalesce = b('prefixedCoalesce');
  const prefixedPrefixArg = b('prefixedPrefixArg');
  const prefixedFocusVar = b('prefixedFocusVar');
  const coalesceArgs = b('coalesceArgs');
  const concatArgs = b('concatArgs');
  quads.push(q(prefixedBody, shnex('nodes'), prefixedNodes));
  quads.push(q(prefixedBody, shnex('flatMap'), prefixedFlatMap));
  quads.push(q(prefixedNodes, shnex('arg'), ex('prefixed')));
  quads.push(q(prefixedFlatMap, sparql('concat'), concatArgs));
  quads.push(...listQuads(concatArgs, [prefixedCoalesce, prefixedFocusVar]));
  quads.push(q(prefixedCoalesce, sparql('coalesce'), coalesceArgs));
  quads.push(...listQuads(coalesceArgs, [prefixedPrefixArg, str('')]));
  quads.push(q(prefixedPrefixArg, shnex('arg'), ex('prefix')));
  quads.push(q(prefixedFocusVar, shnex('var'), str('focusNode')));
  setBody(prefixed, prefixedBody);

  // ex:identity (key ex:identity) = [shnex:arg ex:identity]
  const identity = declareNamed('IdentityExpression', [
    { id: 'IdentityExpression-identity', path: ex('identity'), key: true },
  ]);
  const identityBody = b('identityBody');
  quads.push(q(identityBody, shnex('arg'), ex('identity')));
  setBody(identity, identityBody);

  // ex:wrongKind (key ex:x) uses an integer key against a named scope.
  const wrongKind = declareNamed('WrongKindExpression', [
    { id: 'WrongKindExpression-x', path: ex('x'), key: true },
  ]);
  const wrongKindBody = b('wrongKindBody');
  quads.push(q(wrongKindBody, shnex('arg'), int(0)));
  setBody(wrongKind, wrongKindBody);

  // ex:missingArg (key ex:y) asks for an argument that was never declared.
  const missingArg = declareNamed('MissingArgExpression', [
    { id: 'MissingArgExpression-y', path: ex('y'), key: true },
  ]);
  const missingArgBody = b('missingArgBody');
  quads.push(q(missingArgBody, shnex('arg'), ex('missing')));
  setBody(missingArg, missingArgBody);

  // ex:recursive (key ex:rec) calls itself from its body: a recursive definition.
  const recursive = declareNamed('RecursiveExpression', [
    { id: 'RecursiveExpression-rec', path: ex('rec'), key: true },
  ]);
  const recursiveBody = b('recursiveBody');
  quads.push(q(recursiveBody, ex('rec'), int(1)));
  setBody(recursive, recursiveBody);

  // List parameter functions.
  const declareList = (name: string): Term => {
    const fn = ex(name);
    quads.push(q(fn, rdf('type'), sh('ListParameterExpressionFunction')));
    quads.push(q(fn, rdfs('subClassOf'), sh('ListParameterExpression')));
    return fn;
  };
  const declareListParameter = (name: string, path: Term, optional = false): void => {
    const fn = ex(name);
    const param = b(`${name}-param-${String((listCounter += 1))}`);
    quads.push(q(fn, sh('parameter'), param));
    quads.push(q(param, rdf('type'), sh('Parameter')));
    quads.push(q(param, sh('path'), path));
    if (optional) quads.push(q(param, sh('optional'), bool(true)));
  };

  const twice = declareList('twice');
  declareListParameter('twice', iri(`${SHNEX}arg0`));
  const twiceBody = b('twiceBody');
  const twiceArg = b('twiceArg');
  const twiceArgs = b('twiceArgs');
  quads.push(q(twiceBody, sparql('multiply'), twiceArgs));
  quads.push(q(twiceArg, shnex('arg'), int(0)));
  quads.push(...listQuads(twiceArgs, [twiceArg, int(2)]));
  setBody(twice, twiceBody);

  const spaced = declareList('spacedConcat');
  declareListParameter('spacedConcat', iri(`${SHNEX}arg0`));
  declareListParameter('spacedConcat', iri(`${SHNEX}arg1`));
  const spacedBody = b('spacedBody');
  const spacedArg0 = b('spacedArg0');
  const spacedArg1 = b('spacedArg1');
  const spacedArgs = b('spacedArgs');
  quads.push(q(spacedBody, sparql('concat'), spacedArgs));
  quads.push(q(spacedArg0, shnex('arg'), int(0)));
  quads.push(q(spacedArg1, shnex('arg'), int(1)));
  quads.push(...listQuads(spacedArgs, [spacedArg0, str(' '), spacedArg1]));
  setBody(spaced, spacedBody);

  const second = declareList('second');
  declareListParameter('second', iri(`${SHNEX}arg0`));
  declareListParameter('second', iri(`${SHNEX}arg1`), true);
  const secondBody = b('secondBody');
  const secondArg = b('secondArg');
  quads.push(q(secondArg, shnex('arg'), int(1)));
  quads.push(q(secondBody, shnex('arg'), int(1)));
  setBody(second, secondBody);

  const answer = declareList('answer');
  setBody(answer, int(42));

  const echo = declareList('echo');
  const echoBody = b('echoBody');
  const echoArg = b('echoArg');
  quads.push(q(echoArg, shnex('arg'), int(0)));
  quads.push(q(echoBody, shnex('arg'), int(0)));
  setBody(echo, echoBody);

  const oneTwo = declareList('oneTwo');
  const oneTwoBody = b('oneTwoBody');
  quads.push(...listQuads(oneTwoBody, [int(1), int(2)]));
  setBody(oneTwo, oneTwoBody);

  const constant = declareList('constant');
  setBody(constant, int(42));

  const listIriArg = declareList('listIriArg');
  const listIriArgBody = b('listIriArgBody');
  quads.push(q(listIriArgBody, shnex('arg'), ex('foo')));
  setBody(listIriArg, listIriArgBody);

  const listLiteralArg = declareList('listLiteralArg');
  const listLiteralArgBody = b('listLiteralArgBody');
  quads.push(q(listLiteralArgBody, shnex('arg'), str('x')));
  setBody(listLiteralArg, listLiteralArgBody);

  // Subclass-only declarations: no rdf:type, only rdfs:subClassOf to the base class.
  const subclassNamed = ex('SubclassNamed');
  const subclassNamedBody = b('subclassNamedBody');
  const subclassNamedArg = b('subclassNamedArg');
  const subclassNamedArgs = b('subclassNamedArgs');
  quads.push(q(subclassNamed, rdfs('subClassOf'), sh('NamedParameterExpression')));
  quads.push(q(subclassNamed, sh('parameter'), b('subclassNamedParam')));
  quads.push(q(b('subclassNamedParam'), sh('path'), ex('subn')));
  quads.push(q(b('subclassNamedParam'), sh('keyParameter'), bool(true)));
  quads.push(q(subclassNamedBody, sparql('multiply'), subclassNamedArgs));
  quads.push(q(subclassNamedArg, shnex('arg'), ex('subn')));
  quads.push(...listQuads(subclassNamedArgs, [subclassNamedArg, int(2)]));
  quads.push(q(subclassNamed, sh('bodyExpression'), subclassNamedBody));

  const subclassList = ex('SubclassList');
  quads.push(q(subclassList, rdfs('subClassOf'), sh('ListParameterExpression')));
  quads.push(q(subclassList, sh('bodyExpression'), int(7)));

  // Excluded declarations: repeated bodyExpression, blank-node subject, malformed parameters.
  const repeatedBody = ex('RepeatedBody');
  quads.push(q(repeatedBody, rdf('type'), sh('NamedParameterExpressionFunction')));
  quads.push(q(repeatedBody, sh('bodyExpression'), int(1)));
  quads.push(q(repeatedBody, sh('bodyExpression'), int(2)));

  quads.push(q(b('blankFunction'), sh('bodyExpression'), int(1)));

  const malformed = ex('MalformedParams');
  const malformedBody = b('malformedBody');
  const literalParam = str('not a node');
  const noPathParam = b('noPathParam');
  const doublePathParam = b('doublePathParam');
  const badPathParam = b('badPathParam');
  const goodParam = b('goodParam');
  quads.push(q(malformed, rdf('type'), sh('NamedParameterExpressionFunction')));
  quads.push(q(malformed, sh('bodyExpression'), malformedBody));
  quads.push(q(malformedBody, sparql('plus'), b('malformedArgs')));
  quads.push(...listQuads(b('malformedArgs'), [int(1), int(2)]));
  quads.push(q(malformed, sh('parameter'), literalParam));
  quads.push(q(malformed, sh('parameter'), noPathParam));
  quads.push(q(noPathParam, sh('optional'), bool(true)));
  quads.push(q(malformed, sh('parameter'), doublePathParam));
  quads.push(q(doublePathParam, sh('path'), ex('a')));
  quads.push(q(doublePathParam, sh('path'), ex('b')));
  quads.push(q(malformed, sh('parameter'), badPathParam));
  quads.push(q(badPathParam, sh('path'), str('not-an-iri')));
  quads.push(q(malformed, sh('parameter'), goodParam));
  quads.push(q(goodParam, sh('path'), ex('good')));
  quads.push(q(goodParam, sh('keyParameter'), bool(true)));

  return quads;
}

const CUSTOM = customFunctionQuads();

describe('SPARQL function expressions in node expressions', () => {
  it('reads list arguments, single-argument shorthand, empty arguments and malformed lists', () => {
    const concat = call(sparql('concat'), b('concatArgs'), 'concatCall');
    const concatArgs = listQuads(b('concatArgs'), [str('hello'), str(' '), str('world')]);
    expect(nodesOf(evalOf(concat.node, [...concat.quads, ...concatArgs]))).toEqual([
      str('hello world'),
    ]);

    const abs = call(sparql('abs'), int(-4), 'absShorthand');
    expect(nodesOf(evalOf(abs.node, abs.quads))).toEqual([int(4)]);

    const bnode = call(sparql('bnode'), iri(`${RDF}nil`), 'bnodeEmpty');
    const produced = nodesOf(evalOf(bnode.node, bnode.quads));
    expect(produced).toHaveLength(1);
    expect(produced[0]?.kind).toBe('blank');

    const brokenHead = b('brokenArgs');
    const broken = call(sparql('abs'), brokenHead, 'brokenList');
    expect(
      failureOf(evalOf(broken.node, [...broken.quads, q(brokenHead, rdf('first'), int(1))])),
    ).toContain('argument list is not a well-formed SHACL list');
  });

  it('takes the non-deterministic functions from the request source or a deterministic default', () => {
    const injected: SparqlSource = {
      now: '2026-12-30T10:00:00.000Z',
      random: () => 0.5,
      uuid: () => '00000000-0000-4000-8000-000000000000',
      blank: () => 'expr-bnode',
    };
    const now = call(sparql('now'), iri(`${RDF}nil`), 'nowSource');
    expect(nodesOf(evalOf(now.node, now.quads, { source: injected }))).toEqual([
      literal('2026-12-30T10:00:00.000Z', `${XSD}dateTime`),
    ]);
    const rand = call(sparql('rand'), iri(`${RDF}nil`), 'randSource');
    expect(nodesOf(evalOf(rand.node, rand.quads, { source: injected }))).toEqual([
      literal('0.5', `${XSD}double`),
    ]);
    const uuid = call(sparql('uuid'), iri(`${RDF}nil`), 'uuidSource');
    expect(nodesOf(evalOf(uuid.node, uuid.quads, { source: injected }))).toEqual([
      iri('urn:uuid:00000000-0000-4000-8000-000000000000'),
    ]);
    const struuid = call(sparql('struuid'), iri(`${RDF}nil`), 'struuidSource');
    expect(nodesOf(evalOf(struuid.node, struuid.quads, { source: injected }))).toEqual([
      str('00000000-0000-4000-8000-000000000000'),
    ]);
    const bnode = call(sparql('bnode'), iri(`${RDF}nil`), 'bnodeSource');
    expect(nodesOf(evalOf(bnode.node, bnode.quads, { source: injected }))).toEqual([
      blankNode('expr-bnode'),
    ]);
    expect(nodesOf(evalOf(bnode.node, bnode.quads))).toEqual([blankNode('sparql-bnode-1')]);
    const defaultNow = nodesOf(evalOf(now.node, now.quads));
    expect(defaultNow).toEqual([literal('1970-01-01T00:00:00.000Z', `${XSD}dateTime`)]);
  });

  it('takes the non-deterministic source through validation options', () => {
    const shape = ex('NowShape');
    const equality = b('nowEquality');
    const args = b('nowArgs');
    const nowNode = b('nowNode');
    const shapes: Quad[] = [
      q(shape, rdf('type'), sh('NodeShape')),
      q(shape, sh('targetNode'), ex('n')),
      q(shape, sh('expression'), equality),
      q(equality, sparql('equals'), args),
      ...listQuads(args, [nowNode, literal('2026-12-30T10:00:00.000Z', `${XSD}dateTime`)]),
      q(nowNode, sparql('now'), iri(`${RDF}nil`)),
    ];
    const injected: SparqlSource = {
      now: '2026-12-30T10:00:00.000Z',
      random: () => 0,
      uuid: () => 'unused-token',
      blank: () => 'unused-blank',
    };
    const passing = validateShapes([], readShapesGraph(shapes), { source: injected });
    expect(passing.results).toEqual([]);
    expect(passing.failures).toBeUndefined();
    const failing = validateShapes([], readShapesGraph(shapes));
    expect(failing.results).toHaveLength(1);
  });

  it('implements unbound and error precedence for eager functions', () => {
    const unboundVar = b('unboundVar');
    const varQuads = [q(unboundVar, shnex('var'), str('unbound'))];
    const ucaseCall = call(sparql('ucase'), b('ucaseArgs'), 'ucaseCall');
    const ucaseArgs = listQuads(b('ucaseArgs'), [unboundVar]);
    expect(
      nodesOf(evalOf(ucaseCall.node, [...ucaseCall.quads, ...ucaseArgs, ...varQuads])),
    ).toEqual([]);

    const bomb = b('sparqlBomb');
    const bombQuads = [q(bomb, shnex('instancesOf'), int(42))];
    const plusCall = call(sparql('plus'), b('plusArgs'), 'plusCall');
    const plusArgs = listQuads(b('plusArgs'), [unboundVar, bomb]);
    expect(
      failureOf(evalOf(plusCall.node, [...plusCall.quads, ...plusArgs, ...varQuads, ...bombQuads])),
    ).toContain('instancesOf');
    const reversed = listQuads(b('reversedArgs'), [bomb, unboundVar]);
    const reversedCall = call(sparql('plus'), b('reversedArgs'), 'plusReversed');
    expect(
      failureOf(
        evalOf(reversedCall.node, [...reversedCall.quads, ...reversed, ...varQuads, ...bombQuads]),
      ),
    ).toContain('instancesOf');

    const innerList = b('multiArgList');
    const outerList = b('multiArgOuter');
    const multiCall = call(sparql('abs'), outerList, 'multiAbs');
    expect(
      failureOf(
        evalOf(multiCall.node, [
          ...multiCall.quads,
          ...listQuads(outerList, [innerList]),
          ...listQuads(innerList, [int(1), int(2)]),
        ]),
      ),
    ).toContain('more than one node');
  });

  it('evaluates coalesce by skipping unbound, failing and multi-valued arguments', () => {
    const varExpr = b('coalesceVar');
    const varQuads = [q(varExpr, shnex('var'), str('unbound'))];
    const coalesce = (items: readonly Term[], label: string): NodeExprOutcome => {
      const args = b(`${label}Args`);
      const node = call(sparql('coalesce'), args, label);
      return evalOf(node.node, [...node.quads, ...listQuads(args, items), ...varQuads]);
    };
    expect(nodesOf(coalesce([varExpr, str('fallback')], 'coalesceFallback'))).toEqual([
      str('fallback'),
    ]);
    const bomb = b('coalesceBomb');
    const bombQuads = [q(bomb, shnex('instancesOf'), int(42))];
    const skipFailNode = call(
      sparql('coalesce'),
      b('coalesceSkipFailArgs'),
      'coalesceSkipFailCall',
    );
    expect(
      nodesOf(
        evalOf(skipFailNode.node, [
          ...skipFailNode.quads,
          ...listQuads(b('coalesceSkipFailArgs'), [bomb, str('fallback')]),
          ...bombQuads,
        ]),
      ),
    ).toEqual([str('fallback')]);
    const multi = b('coalesceMulti');
    const multiNode = call(sparql('coalesce'), b('coalesceMultiArgs'), 'coalesceMultiCall');
    expect(
      nodesOf(
        evalOf(multiNode.node, [
          ...multiNode.quads,
          ...listQuads(b('coalesceMultiArgs'), [multi, str('ok')]),
          ...listQuads(multi, [int(1), int(2)]),
        ]),
      ),
    ).toEqual([str('ok')]);
    const lateMulti = b('coalesceLateMulti');
    const earlyNode = call(sparql('coalesce'), b('coalesceEarlyArgs'), 'coalesceEarlyCall');
    expect(
      nodesOf(
        evalOf(earlyNode.node, [
          ...earlyNode.quads,
          ...listQuads(b('coalesceEarlyArgs'), [str('ok'), lateMulti]),
          ...listQuads(lateMulti, [int(1), int(2)]),
        ]),
      ),
    ).toEqual([str('ok')]);
    expect(failureOf(coalesce([varExpr, varExpr], 'coalesceAllUnbound'))).toContain(
      'no bound argument',
    );
    const allFailNode = call(sparql('coalesce'), b('coalesceAllFailArgs'), 'coalesceAllFailCall');
    expect(
      failureOf(
        evalOf(allFailNode.node, [
          ...allFailNode.quads,
          ...listQuads(b('coalesceAllFailArgs'), [bomb, bomb]),
          ...bombQuads,
        ]),
      ),
    ).toContain('no bound argument');
    const blockedArg = b('coalesceBlockedArg');
    const blockedArgQuads = [q(blockedArg, sparql('frobnicate'), int(1))];
    const blockedNode = call(sparql('coalesce'), b('coalesceBlockedArgs'), 'coalesceBlockedCall');
    expect(
      blockedOf(
        evalOf(blockedNode.node, [
          ...blockedNode.quads,
          ...listQuads(b('coalesceBlockedArgs'), [blockedArg, str('later')]),
          ...blockedArgQuads,
        ]),
      ),
    ).toContain('sparql#frobnicate');
  });

  it('evaluates if with laziness, unbound branches and invalid conditions', () => {
    const binIf = (items: readonly Term[], quads: readonly Quad[] = [], label = 'ifCall') => {
      const args = b(`${label}Args`);
      const node = call(sparql('if'), args, label);
      return evalOf(node.node, [...node.quads, ...listQuads(args, items), ...quads]);
    };
    expect(nodesOf(binIf([bool(true), str('yes'), str('no')], [], 'ifTrue'))).toEqual([str('yes')]);
    expect(nodesOf(binIf([bool(false), str('yes'), str('no')], [], 'ifFalse'))).toEqual([
      str('no'),
    ]);
    const condition = b('ifCondition');
    const conditionQuads = [q(condition, sparql('greater-than'), b('ifGtArgs'))];
    const gtArgs = listQuads(b('ifGtArgs'), [int(10), int(5)]);
    expect(
      nodesOf(
        binIf(
          [condition, str('big'), str('small')],
          [...conditionQuads, ...gtArgs],
          'ifComputedCondition',
        ),
      ),
    ).toEqual([str('big')]);
    const bomb = b('ifBomb');
    const bombQuads = [q(bomb, shnex('instancesOf'), int(42))];
    expect(nodesOf(binIf([bool(false), bomb, str('no')], bombQuads, 'ifSkipsThen'))).toEqual([
      str('no'),
    ]);
    expect(nodesOf(binIf([bool(true), str('yes'), bomb], bombQuads, 'ifSkipsElse'))).toEqual([
      str('yes'),
    ]);
    const unbound = b('ifUnbound');
    const unboundQuads = [q(unbound, shnex('var'), str('unbound'))];
    expect(
      failureOf(binIf([bool(true), unbound, str('no')], unboundQuads, 'ifUnboundThen')),
    ).toContain('selected sparql:if branch');
    expect(
      failureOf(binIf([bool(false), str('yes'), unbound], unboundQuads, 'ifUnboundElse')),
    ).toContain('selected sparql:if branch');
    expect(failureOf(binIf([bool(true), bomb, str('no')], bombQuads, 'ifFailingThen'))).toContain(
      'instancesOf',
    );
    expect(failureOf(binIf([bool(false), str('yes'), bomb], bombQuads, 'ifFailingElse'))).toContain(
      'instancesOf',
    );
    expect(failureOf(binIf([str('x'), str('a'), str('b')], [], 'ifNonBoolean'))).toContain(
      'not a boolean',
    );
    expect(
      failureOf(binIf([unbound, str('a'), str('b')], unboundQuads, 'ifConditionUnbound')),
    ).toContain('condition');
    const blocked = b('ifBlocked');
    const blockedQuads = [q(blocked, sparql('frobnicate'), int(1))];
    expect(
      blockedOf(binIf([blocked, str('a'), str('b')], blockedQuads, 'ifBlockedCond')),
    ).toContain('sparql#frobnicate');
    expect(
      blockedOf(binIf([bool(true), blocked, str('b')], blockedQuads, 'ifBlockedBranch')),
    ).toContain('sparql#frobnicate');
    const empty = call(sparql('if'), iri(`${RDF}nil`), 'ifNoArgs');
    expect(failureOf(evalOf(empty.node, empty.quads))).toContain('expects three arguments');
  });

  it('evaluates bound on bound, unbound, failing, multi-valued and blocked arguments', () => {
    const evaluateBound = (
      arg: Term,
      extra: readonly Quad[] = [],
      label = 'boundCall',
      scope: Readonly<Record<string, Term>> = {},
    ): NodeExprOutcome => {
      const args = b(`${label}Args`);
      const node = call(sparql('bound'), args, label);
      return evalOf(node.node, [...node.quads, ...listQuads(args, [arg]), ...extra], { scope });
    };
    const varExpr = b('boundVar');
    const unboundQuads = [q(varExpr, shnex('var'), str('v'))];
    expect(nodesOf(evaluateBound(varExpr, [], 'boundUnbound'))).toEqual([bool(false)]);
    expect(nodesOf(evaluateBound(varExpr, unboundQuads, 'boundBound', { v: int(3) }))).toEqual([
      bool(true),
    ]);
    const shorthand = call(sparql('bound'), varExpr, 'boundShorthand');
    expect(
      nodesOf(
        evalOf(shorthand.node, [...shorthand.quads, ...unboundQuads], { scope: { v: int(3) } }),
      ),
    ).toEqual([bool(true)]);
    const bomb = b('boundBomb');
    const bombQuads = [q(bomb, shnex('instancesOf'), int(42))];
    expect(failureOf(evaluateBound(bomb, bombQuads, 'boundFailing'))).toContain('instancesOf');
    const multiList = b('boundMulti');
    expect(
      failureOf(evaluateBound(multiList, listQuads(multiList, [int(1), int(2)]), 'boundMultiCall')),
    ).toContain('more than one node');
    const blocked = b('boundBlocked');
    const blockedQuads = [q(blocked, sparql('frobnicate'), int(1))];
    expect(blockedOf(evaluateBound(blocked, blockedQuads, 'boundBlockedCall'))).toContain(
      'sparql#frobnicate',
    );
    const noArgs = call(sparql('bound'), iri(`${RDF}nil`), 'boundNoArgs');
    expect(failureOf(evalOf(noArgs.node, noArgs.quads))).toContain('expects one argument');
  });

  it('evaluates logical-and and logical-or with the SPARQL truth tables', () => {
    const logical = (
      name: 'logical-and' | 'logical-or',
      left: Term,
      right: Term,
      quads: readonly Quad[] = [],
    ): NodeExprOutcome => {
      const args = b(`${name}-args-${String((listCounter += 1))}`);
      const node = call(sparql(name), args, `${name}-call-${String((listCounter += 1))}`);
      return evalOf(node.node, [...node.quads, ...listQuads(args, [left, right]), ...quads]);
    };
    const bomb = b('logicalBomb');
    const bombQuads = [q(bomb, shnex('instancesOf'), int(42))];
    const unbound = b('logicalUnbound');
    const unboundQuads = [q(unbound, shnex('var'), str('unbound'))];
    expect(nodesOf(logical('logical-and', bool(true), bool(true)))).toEqual([bool(true)]);
    expect(nodesOf(logical('logical-and', bool(false), bool(false)))).toEqual([bool(false)]);
    expect(nodesOf(logical('logical-and', bool(false), bool(true)))).toEqual([bool(false)]);
    expect(nodesOf(logical('logical-and', bool(false), bomb, bombQuads))).toEqual([bool(false)]);
    expect(nodesOf(logical('logical-and', bomb, bool(false), bombQuads))).toEqual([bool(false)]);
    expect(failureOf(logical('logical-and', bool(true), bomb, bombQuads))).toContain('erroring');
    expect(nodesOf(logical('logical-and', bool(false), unbound, unboundQuads))).toEqual([
      bool(false),
    ]);
    expect(failureOf(logical('logical-and', bool(true), unbound, unboundQuads))).toContain(
      'unbound or non-boolean',
    );
    expect(nodesOf(logical('logical-and', int(1), bool(false)))).toEqual([bool(false)]);
    expect(failureOf(logical('logical-and', bool(true), int(1)))).toContain(
      'unbound or non-boolean',
    );
    expect(nodesOf(logical('logical-or', bool(true), bool(false)))).toEqual([bool(true)]);
    expect(nodesOf(logical('logical-or', bool(false), bool(false)))).toEqual([bool(false)]);
    expect(nodesOf(logical('logical-or', bool(true), bomb, bombQuads))).toEqual([bool(true)]);
    expect(nodesOf(logical('logical-or', bomb, bool(true), bombQuads))).toEqual([bool(true)]);
    expect(failureOf(logical('logical-or', bool(false), bomb, bombQuads))).toContain('erroring');
    expect(nodesOf(logical('logical-or', bool(true), unbound, unboundQuads))).toEqual([bool(true)]);
    expect(failureOf(logical('logical-or', bool(false), unbound, unboundQuads))).toContain(
      'unbound or non-boolean',
    );
    expect(failureOf(logical('logical-or', int(1), bool(false)))).toContain(
      'unbound or non-boolean',
    );
    const blocked = b('logicalBlocked');
    const blockedQuads = [q(blocked, sparql('frobnicate'), int(1))];
    expect(blockedOf(logical('logical-and', blocked, bool(false), blockedQuads))).toContain(
      'sparql#frobnicate',
    );
    expect(blockedOf(logical('logical-or', bool(true), blocked, blockedQuads))).toContain(
      'sparql#frobnicate',
    );
    const oneArg = call(sparql('logical-and'), iri(`${RDF}nil`), 'logicalOneArg');
    expect(failureOf(evalOf(oneArg.node, oneArg.quads))).toContain('expects two arguments');
  });

  it('propagates blocked arguments through eager functions and reports errors first', () => {
    const blocked = b('eagerBlocked');
    const blockedQuads = [q(blocked, sparql('frobnicate'), int(1))];
    const node = call(sparql('plus'), b('eagerArgs'), 'eagerCall');
    expect(
      blockedOf(
        evalOf(node.node, [
          ...node.quads,
          ...listQuads(b('eagerArgs'), [blocked, int(1)]),
          ...blockedQuads,
        ]),
      ),
    ).toContain('sparql#frobnicate');
    const bomb = b('eagerBomb');
    const errorNode = call(sparql('plus'), b('eagerErrorArgs'), 'eagerErrorCall');
    expect(
      failureOf(
        evalOf(errorNode.node, [
          ...errorNode.quads,
          ...listQuads(b('eagerErrorArgs'), [blocked, bomb]),
          ...blockedQuads,
          q(bomb, shnex('instancesOf'), int(42)),
        ]),
      ),
    ).toContain('instancesOf');
  });
});

describe('custom node expression functions', () => {
  it('evaluates a custom named parameter function with constants, expressions and nesting', () => {
    const constant = call(ex('double'), int(21), 'doubleConstant');
    expect(nodesOf(evalOf(constant.node, [...CUSTOM, ...constant.quads]))).toEqual([int(42)]);

    const pathValues = b('pathValuesArg');
    const exprCall = call(ex('double'), pathValues, 'doubleExpression');
    const data = [q(ex('TestNode'), ex('value'), int(21))];
    expect(
      nodesOf(
        evalOf(
          exprCall.node,
          [...CUSTOM, ...exprCall.quads, q(pathValues, shnex('pathValues'), ex('value'))],
          { focusNode: ex('TestNode'), data },
        ),
      ),
    ).toEqual([int(42)]);

    const inner = call(ex('double'), int(10), 'innerDouble');
    const outer = call(ex('double'), inner.node, 'outerDouble');
    expect(nodesOf(evalOf(outer.node, [...CUSTOM, ...outer.quads, ...inner.quads]))).toEqual([
      int(40),
    ]);
  });

  it('supports multi-valued arguments, optional parameters and the focus node in the body', () => {
    const multiHead = b('prefixMulti');
    const multiCall = b('prefixedCall');
    const multi = {
      node: multiCall,
      quads: [
        q(multiCall, ex('prefixed'), multiHead),
        q(multiCall, ex('prefix'), str('x-')),
        ...listQuads(multiHead, [str('a'), str('b')]),
      ],
    };
    expect(nodesOf(evalOf(multi.node, [...CUSTOM, ...multi.quads]))).toEqual([
      str('x-a'),
      str('x-b'),
    ]);
    const optionalHead = b('optionalMulti');
    const optionalCall = b('prefixedOptionalCall');
    const optional = {
      node: optionalCall,
      quads: [
        q(optionalCall, ex('prefixed'), optionalHead),
        ...listQuads(optionalHead, [str('a'), str('b')]),
      ],
    };
    expect(nodesOf(evalOf(optional.node, [...CUSTOM, ...optional.quads]))).toEqual([
      str('a'),
      str('b'),
    ]);
  });

  it('evaluates named arguments with an empty scope', () => {
    const inner = b('identityInner');
    const node = call(ex('identity'), inner, 'identityCall');
    expect(
      nodesOf(
        evalOf(node.node, [...CUSTOM, ...node.quads, q(inner, shnex('var'), str('number'))], {
          scope: { number: int(21) },
        }),
      ),
    ).toEqual([]);
    const list = b('identityList');
    const listCall = call(ex('identity'), list, 'identityListCall');
    expect(
      nodesOf(
        evalOf(listCall.node, [
          ...CUSTOM,
          ...listCall.quads,
          ...listQuads(list, [int(1), int(2), int(3)]),
        ]),
      ),
    ).toEqual([int(1), int(2), int(3)]);
  });

  it('returns nothing for arg keys of the wrong scope kind or missing entries', () => {
    const wrong = call(ex('x'), int(1), 'wrongKindCall');
    expect(nodesOf(evalOf(wrong.node, [...CUSTOM, ...wrong.quads]))).toEqual([]);
    const missing = call(ex('y'), int(1), 'missingArgCall');
    expect(nodesOf(evalOf(missing.node, [...CUSTOM, ...missing.quads]))).toEqual([]);
  });

  it('reports malformed and recursive named calls as failures or blocks', () => {
    const repeated = b('repeatedKey');
    expect(
      failureOf(
        evalOf(repeated, [
          ...CUSTOM,
          q(repeated, ex('double'), int(1)),
          q(repeated, ex('double'), int(2)),
        ]),
      ),
    ).toContain('stated more than once');
    const stray = b('strayPredicate');
    expect(
      blockedOf(
        evalOf(stray, [...CUSTOM, q(stray, ex('double'), int(1)), q(stray, ex('other'), int(2))]),
      ),
    ).toContain('example.test/double');
    const optionalOnly = b('optionalOnly');
    expect(
      blockedOf(evalOf(optionalOnly, [...CUSTOM, q(optionalOnly, ex('prefix'), str('x'))])),
    ).toContain('example.test/prefix');
    const unknownSingle = b('unknownSingle');
    expect(
      blockedOf(evalOf(unknownSingle, [...CUSTOM, q(unknownSingle, ex('nothing'), int(1))])),
    ).toContain('example.test/nothing');
    const recursive = call(ex('rec'), int(1), 'recursiveCall');
    expect(failureOf(evalOf(recursive.node, [...CUSTOM, ...recursive.quads]))).toContain(
      'recursive',
    );
  });

  it('evaluates list parameter functions with lists, shorthand and expressions', () => {
    const spacedHead = b('spacedHead');
    const spaced = call(ex('spacedConcat'), spacedHead, 'spacedCall');
    expect(
      nodesOf(
        evalOf(spaced.node, [
          ...CUSTOM,
          ...spaced.quads,
          ...listQuads(spacedHead, [str('Hello'), str('World')]),
        ]),
      ),
    ).toEqual([str('Hello World')]);

    const listHead = b('twiceHead');
    const listCallNode = call(ex('twice'), listHead, 'twiceListCall');
    expect(
      nodesOf(
        evalOf(listCallNode.node, [
          ...CUSTOM,
          ...listCallNode.quads,
          ...listQuads(listHead, [int(21)]),
        ]),
      ),
    ).toEqual([int(42)]);
    const shorthand = call(ex('twice'), int(21), 'twiceShorthand');
    expect(nodesOf(evalOf(shorthand.node, [...CUSTOM, ...shorthand.quads]))).toEqual([int(42)]);

    const pathArg = b('twicePathArg');
    const pathHead = b('twicePathHead');
    const pathCall = call(ex('twice'), pathHead, 'twicePathCall');
    expect(
      nodesOf(
        evalOf(
          pathCall.node,
          [
            ...CUSTOM,
            ...pathCall.quads,
            ...listQuads(pathHead, [pathArg]),
            q(pathArg, shnex('pathValues'), ex('value')),
          ],
          { focusNode: ex('TestNode'), data: [q(ex('TestNode'), ex('value'), int(21))] },
        ),
      ),
    ).toEqual([int(42)]);

    const nestedInner = b('nestedTwice');
    const nestedOuterHead = b('nestedOuterHead');
    const nestedOuter = call(ex('twice'), nestedOuterHead, 'nestedOuterCall');
    expect(
      nodesOf(
        evalOf(nestedOuter.node, [
          ...CUSTOM,
          ...nestedOuter.quads,
          ...listQuads(nestedOuterHead, [nestedInner]),
          ...listQuads(nestedInner, [int(10)]),
        ]),
      ),
    ).toEqual([int(20)]);
  });

  it('evaluates list arguments in the caller scope and supports optional and missing arguments', () => {
    const scopeArg = b('scopeArg');
    const scopeHead = b('scopeHead');
    const scopeCall = call(ex('echo'), scopeHead, 'scopeCall');
    expect(
      nodesOf(
        evalOf(
          scopeCall.node,
          [
            ...CUSTOM,
            ...scopeCall.quads,
            ...listQuads(scopeHead, [scopeArg]),
            q(scopeArg, shnex('var'), str('text')),
          ],
          { scope: { text: str('bound') } },
        ),
      ),
    ).toEqual([str('bound')]);
    const secondHead = b('secondHead');
    const secondCall = call(ex('second'), secondHead, 'secondCall');
    expect(
      nodesOf(
        evalOf(secondCall.node, [
          ...CUSTOM,
          ...secondCall.quads,
          ...listQuads(secondHead, [str('a'), str('b')]),
        ]),
      ),
    ).toEqual([str('b')]);
    const secondMissing = b('secondMissingHead');
    const secondMissingCall = call(ex('second'), secondMissing, 'secondMissingCall');
    expect(
      nodesOf(
        evalOf(secondMissingCall.node, [
          ...CUSTOM,
          ...secondMissingCall.quads,
          ...listQuads(secondMissing, [str('a')]),
        ]),
      ),
    ).toEqual([]);
    const noArgs = call(ex('answer'), iri(`${RDF}nil`), 'answerCall');
    expect(nodesOf(evalOf(noArgs.node, [...CUSTOM, ...noArgs.quads]))).toEqual([int(42)]);
    const constantUnboundVar = b('constantUnboundVar');
    const constantHead = b('constantHead');
    const constantCall = call(ex('constant'), constantHead, 'constantCall');
    expect(
      nodesOf(
        evalOf(constantCall.node, [
          ...CUSTOM,
          ...constantCall.quads,
          ...listQuads(constantHead, [constantUnboundVar]),
          q(constantUnboundVar, shnex('var'), str('unbound')),
        ]),
      ),
    ).toEqual([]);
  });

  it('reports failures and blocks for list functions', () => {
    const multiArg = b('listMultiArg');
    const multiArgHead = b('listMultiArgHead');
    const multiArgCall = call(ex('echo'), multiArgHead, 'listMultiArgCall');
    expect(
      failureOf(
        evalOf(multiArgCall.node, [
          ...CUSTOM,
          ...multiArgCall.quads,
          ...listQuads(multiArgHead, [multiArg]),
          ...listQuads(multiArg, [int(1), int(2)]),
        ]),
      ),
    ).toContain('more than one node');

    const bodyMultiple = call(ex('oneTwo'), iri(`${RDF}nil`), 'oneTwoCall');
    expect(failureOf(evalOf(bodyMultiple.node, [...CUSTOM, ...bodyMultiple.quads]))).toContain(
      'body produced more than one node',
    );

    const unboundVar = b('listUnbound');
    const innerMulti = b('listInnerMulti');
    const failureOrderHead = b('failureOrderHead');
    const failureOrder = call(ex('echo'), failureOrderHead, 'failureOrderCall');
    expect(
      failureOf(
        evalOf(failureOrder.node, [
          ...CUSTOM,
          ...failureOrder.quads,
          ...listQuads(failureOrderHead, [unboundVar, innerMulti]),
          q(unboundVar, shnex('var'), str('unbound')),
          ...listQuads(innerMulti, [int(1), int(2)]),
        ]),
      ),
    ).toContain('more than one node');

    const blockedArg = b('listBlockedArg');
    const blockedHead = b('listBlockedHead');
    const blockedCall = call(ex('echo'), blockedHead, 'listBlockedCall');
    expect(
      blockedOf(
        evalOf(blockedCall.node, [
          ...CUSTOM,
          ...blockedCall.quads,
          ...listQuads(blockedHead, [blockedArg]),
          q(blockedArg, sparql('frobnicate'), int(1)),
        ]),
      ),
    ).toContain('sparql#frobnicate');

    const iriHead = b('listIriHead');
    const iriCall = call(ex('listIriArg'), iriHead, 'listIriArgCall');
    expect(
      nodesOf(evalOf(iriCall.node, [...CUSTOM, ...iriCall.quads, ...listQuads(iriHead, [int(1)])])),
    ).toEqual([]);
    const literalHead = b('listLiteralHead');
    const literalCall = call(ex('listLiteralArg'), literalHead, 'listLiteralArgCall');
    expect(
      nodesOf(
        evalOf(literalCall.node, [
          ...CUSTOM,
          ...literalCall.quads,
          ...listQuads(literalHead, [int(1)]),
        ]),
      ),
    ).toEqual([]);
  });

  it('reads function declarations and tolerates partial or subclass-only declarations', () => {
    const table = readNodeExprFunctions(indexQuads(CUSTOM));
    const named = table.get(`${EX}DoubleExpression`);
    expect(named).toMatchObject({ kind: 'named' });
    if (named !== undefined && named.kind === 'named') {
      expect(named.parameters).toEqual([{ path: `${EX}double`, key: true, optional: false }]);
    }
    const prefixed = table.get(`${EX}PrefixedExpression`);
    if (prefixed !== undefined && prefixed.kind === 'named') {
      expect(prefixed.parameters).toHaveLength(2);
      expect(prefixed.parameters).toEqual(
        expect.arrayContaining([
          { path: `${EX}prefixed`, key: true, optional: false },
          { path: `${EX}prefix`, key: false, optional: true },
        ]),
      );
    }
    expect(table.has(`${EX}RepeatedBody`)).toBe(false);
    expect(table.has(`${EX}SubclassNamed`)).toBe(true);
    expect(table.get(`${EX}SubclassList`)?.kind).toBe('list');
    const malformed = table.get(`${EX}MalformedParams`);
    expect(malformed?.kind).toBe('named');
    if (malformed !== undefined && malformed.kind === 'named') {
      expect(malformed.parameters).toEqual([{ path: `${EX}good`, key: true, optional: false }]);
    }

    const subclassCall = call(ex('subn'), int(21), 'subclassNamedCall');
    expect(nodesOf(evalOf(subclassCall.node, [...CUSTOM, ...subclassCall.quads]))).toEqual([
      int(42),
    ]);
    const subclassListCall = call(ex('SubclassList'), iri(`${RDF}nil`), 'subclassListCall');
    expect(nodesOf(evalOf(subclassListCall.node, [...CUSTOM, ...subclassListCall.quads]))).toEqual([
      int(7),
    ]);

    const repeatedHead = b('repeatedBodyHead');
    const repeatedCall = b('repeatedBodyCall');
    expect(
      blockedOf(
        evalOf(repeatedCall, [
          ...CUSTOM,
          q(repeatedCall, ex('RepeatedBody'), repeatedHead),
          ...listQuads(repeatedHead, [int(1)]),
        ]),
      ),
    ).toContain('example.test/RepeatedBody');
  });

  it('integrates custom functions into shape validation expressions', () => {
    const shape = ex('Shape');
    const property = b('prop');
    const valuesCall = call(ex('twice'), int(21), 'valuesCall');
    const shapes: Quad[] = [
      ...CUSTOM,
      q(shape, rdf('type'), sh('NodeShape')),
      q(shape, sh('targetNode'), ex('n')),
      q(shape, sh('property'), property),
      q(property, sh('path'), ex('item')),
      q(property, sh('minCount'), int(1)),
      q(property, sh('values'), valuesCall.node),
      ...valuesCall.quads,
    ];
    const report = validateShapes([], readShapesGraph(shapes));
    expect(report.failures).toBeUndefined();
    expect(report.results).toEqual([]);
  });
});
