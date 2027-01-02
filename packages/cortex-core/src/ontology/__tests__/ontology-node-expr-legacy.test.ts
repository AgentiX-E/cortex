import { describe, expect, it } from 'vitest';

import {
  evaluateStandaloneNodeExpression,
  executeRules,
  readShapesGraph,
  validateShapes,
} from '../shapes.js';
import type { NodeExprOutcome } from '../node-expr.js';
import type { QueryOutcome, QueryPort, QueryRequest } from '../query-port.js';
import { RDF, SH, XSD, iri, literal, termKey, type Quad, type Term } from '../terms.js';

const EX = 'https://example.test/';
const SHNEX = 'http://www.w3.org/ns/shacl-node-expr#';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const shnex = (name: string): Term => iri(`${SHNEX}${name}`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });
const b = (label: string): Term => ({ kind: 'blank', label });
const int = (value: number): Term => literal(String(value), `${XSD}integer`);
const str = (value: string): Term => literal(value);
const bool = (value: boolean): Term => literal(String(value), `${XSD}boolean`);

let listCounter = 0;

/** A SHACL list of `items` under `head`; a fresh cell label per step keeps lists apart. */
function listQuads(head: Term, items: readonly Term[]): Quad[] {
  const quads: Quad[] = [];
  let cursor = head;
  items.forEach((item, index) => {
    quads.push(q(cursor, iri(`${RDF}first`), item));
    const next =
      index === items.length - 1 ? iri(`${RDF}nil`) : b(`listTail-${String((listCounter += 1))}`);
    quads.push(q(cursor, iri(`${RDF}rest`), next));
    cursor = next;
  });
  if (items.length === 0) quads.push(q(head, iri(`${RDF}rest`), iri(`${RDF}nil`)));
  return quads;
}

function evalOf(
  expression: Term,
  shapes: readonly Quad[],
  options: {
    readonly focusNode?: Term;
    readonly data?: readonly Quad[];
    readonly queryPort?: QueryPort;
  } = {},
): NodeExprOutcome {
  return evaluateStandaloneNodeExpression({
    expression,
    shapes,
    data: options.data ?? [],
    ...(options.focusNode === undefined ? {} : { focusNode: options.focusNode }),
    ...(options.queryPort === undefined ? {} : { queryPort: options.queryPort }),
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

function problemOf(expression: Term, shapes: readonly Quad[]): string {
  return failureOf(evalOf(expression, shapes));
}

/** Literal lexical forms in code point order, so the assertion does not depend on graph order. */
function lexicalsOf(outcome: NodeExprOutcome): string[] {
  return nodesOf(outcome)
    .map((node) => (node.kind === 'literal' ? node.value : termKey(node)))
    .sort();
}

function recordingQueryPort(answer: (request: QueryRequest) => QueryOutcome): {
  readonly port: QueryPort;
  readonly requests: QueryRequest[];
} {
  const requests: QueryRequest[] = [];
  const port: QueryPort = (request) => {
    requests.push(request);
    return answer(request);
  };
  return { port, requests };
}

function pathExpression(
  label: string,
  path: string,
): { readonly node: Term; readonly quads: Quad[] } {
  const node = b(label);
  return { node, quads: [q(node, sh('path'), ex(path))] };
}

describe('SHACL-AF 1.0 legacy node expressions (sh:)', () => {
  it('reads sh:this as the focus node while every other IRI and literal stays a constant', () => {
    expect(nodesOf(evalOf(sh('this'), [], { focusNode: ex('alice') }))).toEqual([ex('alice')]);
    expect(nodesOf(evalOf(ex('thing'), []))).toEqual([ex('thing')]);
    expect(nodesOf(evalOf(str('text'), []))).toEqual([str('text')]);
    // §6.2 excludes sh:this from the constant terms, so without a focus node it cannot answer.
    expect(failureOf(evalOf(sh('this'), []))).toContain('no focus node');
  });

  it('reads a legacy path expression from the focus node, including sequences and inverses', () => {
    const path = pathExpression('legacyPath', 'knows');
    const sequence = b('legacySequence');
    const sequenceList = b('legacySequenceList');
    const inversePath = b('legacyInversePath');
    const inverse = b('legacyInverse');
    const shapes = [
      ...path.quads,
      q(sequence, sh('path'), sequenceList),
      ...listQuads(sequenceList, [ex('knows'), ex('name')]),
      q(inverse, sh('path'), inversePath),
      q(inversePath, sh('inversePath'), ex('knows')),
    ];
    const data = [
      q(ex('alice'), ex('knows'), ex('bob')),
      q(ex('bob'), ex('name'), str('Bob')),
      q(ex('maria'), ex('knows'), ex('alice')),
    ];
    expect(lexicalsOf(evalOf(path.node, shapes, { data, focusNode: ex('alice') }))).toEqual([
      termKey(ex('bob')),
    ]);
    expect(lexicalsOf(evalOf(sequence, shapes, { data, focusNode: ex('alice') }))).toEqual(['Bob']);
    expect(lexicalsOf(evalOf(inverse, shapes, { data, focusNode: ex('alice') }))).toEqual([
      termKey(ex('maria')),
    ]);
  });

  it('reads sh:nodes as every start node of a legacy path expression', () => {
    // §6.5: the values of the path from all nodes the sh:nodes expression produces, as a set.
    const members = pathExpression('nodesStart', 'member');
    const expression = b('pathWithNodes');
    const shapes = [
      ...members.quads,
      q(expression, sh('path'), ex('label')),
      q(expression, sh('nodes'), members.node),
    ];
    const data = [
      q(ex('group'), ex('member'), ex('alice')),
      q(ex('group'), ex('member'), ex('bob')),
      q(ex('alice'), ex('label'), str('same')),
      q(ex('bob'), ex('label'), str('same')),
      q(ex('bob'), ex('label'), str('other')),
    ];
    expect(lexicalsOf(evalOf(expression, shapes, { data, focusNode: ex('group') }))).toEqual([
      'other',
      'same',
    ]);
  });

  it('filters the nodes of a legacy filter shape expression through the shape graph', () => {
    const property = b('ageProperty');
    const members = pathExpression('filterMembers', 'member');
    const expression = b('filterExpression');
    const shapes = [
      q(ex('AdultShape'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('AdultShape'), sh('property'), property),
      q(property, sh('path'), ex('age')),
      q(property, sh('minInclusive'), int(18)),
      ...members.quads,
      q(expression, sh('filterShape'), ex('AdultShape')),
      q(expression, sh('nodes'), members.node),
    ];
    const data = [
      q(ex('group'), ex('member'), ex('alice')),
      q(ex('group'), ex('member'), ex('bob')),
      q(ex('alice'), ex('age'), int(20)),
      q(ex('bob'), ex('age'), int(12)),
    ];
    expect(nodesOf(evalOf(expression, shapes, { data, focusNode: ex('group') }))).toEqual([
      ex('alice'),
    ]);
  });

  it('intersects and unions the member result sets, the union with set semantics', () => {
    const left = pathExpression('leftPath', 'left');
    const right = pathExpression('rightPath', 'right');
    const intersection = b('legacyIntersection');
    const intersectionList = b('legacyIntersectionList');
    const union = b('legacyUnion');
    const unionList = b('legacyUnionList');
    const shapes = [
      ...left.quads,
      ...right.quads,
      q(intersection, sh('intersection'), intersectionList),
      ...listQuads(intersectionList, [left.node, right.node]),
      q(union, sh('union'), unionList),
      ...listQuads(unionList, [left.node, right.node]),
    ];
    const data = [
      q(ex('alice'), ex('left'), str('a')),
      q(ex('alice'), ex('left'), str('both')),
      q(ex('alice'), ex('right'), str('b')),
      q(ex('alice'), ex('right'), str('both')),
    ];
    expect(lexicalsOf(evalOf(intersection, shapes, { data, focusNode: ex('alice') }))).toEqual([
      'both',
    ]);
    // §6.7 is a set: `both` is in both members and answers once.
    expect(lexicalsOf(evalOf(union, shapes, { data, focusNode: ex('alice') }))).toEqual([
      'a',
      'b',
      'both',
    ]);
    // sh:this as a member contributes the focus node itself.
    const withThis = b('legacyUnionWithThis');
    const withThisList = b('legacyUnionWithThisList');
    const thisShapes = [
      ...shapes,
      q(withThis, sh('union'), withThisList),
      ...listQuads(withThisList, [sh('this'), left.node]),
    ];
    expect(lexicalsOf(evalOf(withThis, thisShapes, { data, focusNode: ex('alice') }))).toEqual([
      termKey(ex('alice')),
      'a',
      'both',
    ]);
  });

  it('nests each spelling inside the other', () => {
    // A SHACL 1.2 concat over a legacy path expression and `sh:this`, and a legacy union over a
    // SHACL 1.2 limit over a legacy path expression: the two vocabularies compose.
    const first = pathExpression('mixedFirst', 'p');
    const second = pathExpression('mixedSecond', 'q');
    const limitedNodes = pathExpression('mixedLimited', 'q');
    const concat = b('mixedConcat');
    const concatList = b('mixedConcatList');
    const limited = b('mixedLimit');
    const union = b('mixedUnion');
    const unionList = b('mixedUnionList');
    const shapes = [
      ...first.quads,
      ...second.quads,
      ...limitedNodes.quads,
      q(concat, shnex('concat'), concatList),
      ...listQuads(concatList, [first.node, sh('this')]),
      q(limited, shnex('limit'), int(1)),
      q(limited, shnex('nodes'), limitedNodes.node),
      q(union, sh('union'), unionList),
      ...listQuads(unionList, [second.node, limited]),
    ];
    const data = [
      q(ex('alice'), ex('p'), str('P')),
      q(ex('alice'), ex('q'), str('Q1')),
      q(ex('alice'), ex('q'), str('Q2')),
    ];
    expect(lexicalsOf(evalOf(concat, shapes, { data, focusNode: ex('alice') }))).toEqual([
      termKey(ex('alice')),
      'P',
    ]);
    expect(lexicalsOf(evalOf(union, shapes, { data, focusNode: ex('alice') }))).toEqual([
      'Q1',
      'Q2',
    ]);
  });

  it('reports malformed legacy expressions as named problems', () => {
    const unionOne = b('unionOne');
    const unionOneList = b('unionOneList');
    expect(
      problemOf(unionOne, [
        q(unionOne, sh('union'), unionOneList),
        ...listQuads(unionOneList, [ex('a')]),
      ]),
    ).toBe('a union expression needs at least two members');

    const intersectionOne = b('intersectionOne');
    const intersectionOneList = b('intersectionOneList');
    expect(
      problemOf(intersectionOne, [
        q(intersectionOne, sh('intersection'), intersectionOneList),
        ...listQuads(intersectionOneList, [ex('a')]),
      ]),
    ).toBe('an intersection expression needs at least two members');

    const unionNotList = b('unionNotList');
    expect(problemOf(unionNotList, [q(unionNotList, sh('union'), ex('notList'))])).toBe(
      'sh:union is not a well-formed SHACL list',
    );

    const intersectionLiteral = b('intersectionLiteral');
    expect(
      problemOf(intersectionLiteral, [q(intersectionLiteral, sh('intersection'), str('x'))]),
    ).toBe('sh:intersection is not a well-formed SHACL list');

    const pathLiteral = b('pathLiteral');
    expect(problemOf(pathLiteral, [q(pathLiteral, sh('path'), str('x'))])).toBe(
      'sh:path is not a well-formed SHACL property path',
    );

    const badPath = b('badPathNode');
    const pathUnknown = b('pathUnknown');
    expect(
      problemOf(pathUnknown, [
        q(pathUnknown, sh('path'), badPath),
        q(badPath, ex('weird'), ex('x')),
      ]),
    ).toBe('sh:path is not a well-formed SHACL property path');

    const pathExtra = b('pathExtra');
    expect(
      problemOf(pathExtra, [
        q(pathExtra, sh('path'), ex('p')),
        q(pathExtra, ex('extra'), str('x')),
      ]),
    ).toBe(`a path expression states ${EX}extra`);

    const filterNoNodes = b('filterNoNodes');
    expect(problemOf(filterNoNodes, [q(filterNoNodes, sh('filterShape'), ex('S'))])).toBe(
      'a filter shape expression needs sh:filterShape and sh:nodes',
    );

    const filterLiteral = b('filterLiteral');
    expect(
      problemOf(filterLiteral, [
        q(filterLiteral, sh('filterShape'), str('x')),
        q(filterLiteral, sh('nodes'), sh('this')),
      ]),
    ).toBe('sh:filterShape is not a shape');

    const filterExtra = b('filterExtra');
    expect(
      problemOf(filterExtra, [
        q(filterExtra, sh('filterShape'), ex('S')),
        q(filterExtra, sh('nodes'), sh('this')),
        q(filterExtra, sh('message'), str('m')),
      ]),
    ).toBe(`a filter shape expression states ${SH}message`);

    const both = b('bothForms');
    const bothUnionList = b('bothUnionList');
    expect(
      problemOf(both, [
        q(both, sh('intersection'), intersectionOneList),
        q(both, sh('union'), bothUnionList),
        ...listQuads(bothUnionList, [ex('a'), ex('b')]),
      ]),
    ).toBe(`an intersection expression states ${SH}union`);

    const unionExtra = b('unionExtra');
    const unionExtraList = b('unionExtraList');
    expect(
      problemOf(unionExtra, [
        q(unionExtra, sh('union'), unionExtraList),
        q(unionExtra, sh('message'), str('m')),
        ...listQuads(unionExtraList, [ex('a'), ex('b')]),
      ]),
    ).toBe(`a union expression states ${SH}message`);

    const unionRepeated = b('unionRepeated');
    const unionFirst = b('unionFirstList');
    const unionSecond = b('unionSecondList');
    expect(
      problemOf(unionRepeated, [
        q(unionRepeated, sh('union'), unionFirst),
        q(unionRepeated, sh('union'), unionSecond),
        ...listQuads(unionFirst, [ex('a'), ex('b')]),
        ...listQuads(unionSecond, [ex('a'), ex('b')]),
      ]),
    ).toBe(`a union expression states ${SH}union (repeated)`);
  });

  it('stops reading a node expression that nests itself, and still reads a shared subexpression', () => {
    // SHACL-AF §6 forbids a node expression from containing itself; before the guard this was a
    // stack overflow rather than a problem.
    const self = b('selfRef');
    expect(problemOf(self, [q(self, shnex('limit'), int(1)), q(self, shnex('nodes'), self)])).toBe(
      'the node expression B_:selfRef is recursive',
    );

    const first = b('cycleFirst');
    const second = b('cycleSecond');
    const firstList = b('cycleFirstList');
    const secondList = b('cycleSecondList');
    expect(
      failureOf(
        evalOf(first, [
          q(first, sh('union'), firstList),
          ...listQuads(firstList, [second, ex('x')]),
          q(second, sh('union'), secondList),
          ...listQuads(secondList, [first, ex('y')]),
        ]),
      ),
    ).toBe('the node expression B_:cycleFirst is recursive');

    // A sibling that reuses the same subexpression is a DAG, not a cycle: the node leaves the
    // reading path when its own read returns.
    const leaf = pathExpression('sharedLeaf', 'p');
    const shared = b('sharedUnion');
    const sharedList = b('sharedUnionList');
    const data = [q(ex('alice'), ex('p'), str('x'))];
    expect(
      nodesOf(
        evalOf(
          shared,
          [
            ...leaf.quads,
            q(shared, sh('union'), sharedList),
            ...listQuads(sharedList, [leaf.node, leaf.node]),
          ],
          { data, focusNode: ex('alice') },
        ),
      ),
    ).toEqual([str('x')]);
  });

  it('validates a sh:expression constraint written in the legacy spelling', () => {
    const shape = ex('ExprShape');
    const expression = pathExpression('legacyExpression', 'flag');
    const shapes = [
      q(shape, iri(`${RDF}type`), sh('NodeShape')),
      q(shape, sh('targetClass'), ex('Thing')),
      q(shape, sh('expression'), expression.node),
      ...expression.quads,
    ];
    const data = [
      q(ex('a'), iri(`${RDF}type`), ex('Thing')),
      q(ex('a'), ex('flag'), bool(true)),
      q(ex('b'), iri(`${RDF}type`), ex('Thing')),
      q(ex('b'), ex('flag'), bool(false)),
      q(ex('c'), iri(`${RDF}type`), ex('Thing')),
    ];
    const report = validateShapes(data, readShapesGraph(shapes));
    expect(report.failures).toBeUndefined();
    expect(report.results.map((result) => result.sourceConstraintComponent)).toEqual([
      'sh:ExpressionConstraintComponent',
      'sh:ExpressionConstraintComponent',
    ]);
    expect(report.results.map((result) => termKey(result.focusNode)).sort()).toEqual([
      termKey(ex('b')),
      termKey(ex('c')),
    ]);
  });

  it('evaluates the SHACL-AF §6.4 example through a rule, with legacy path arguments', () => {
    const personShape = ex('PersonShape');
    const rule = ex('rule');
    const call = b('concatCall');
    const args = b('concatArgs');
    const firstName = pathExpression('firstNamePath', 'firstName');
    const lastName = pathExpression('lastNamePath', 'lastName');
    const shapes = readShapesGraph([
      q(ex('concat'), iri(`${RDF}type`), sh('SPARQLFunction')),
      q(ex('concat'), sh('select'), str('SELECT (?a AS ?result) WHERE {}')),
      q(ex('concat'), sh('parameter'), b('concatParamA')),
      q(b('concatParamA'), sh('path'), ex('a')),
      q(ex('concat'), sh('parameter'), b('concatParamB')),
      q(b('concatParamB'), sh('path'), ex('b')),
      ...firstName.quads,
      ...lastName.quads,
      q(call, ex('concat'), args),
      ...listQuads(args, [firstName.node, lastName.node]),
      q(personShape, iri(`${RDF}type`), sh('NodeShape')),
      q(personShape, sh('targetClass'), ex('Person')),
      q(personShape, sh('rule'), rule),
      q(rule, iri(`${RDF}type`), sh('TripleRule')),
      q(rule, sh('subject'), sh('this')),
      q(rule, sh('predicate'), ex('fullName')),
      q(rule, sh('object'), call),
    ]);
    const data = [
      q(ex('alice'), iri(`${RDF}type`), ex('Person')),
      q(ex('alice'), ex('firstName'), str('Alice')),
      q(ex('alice'), ex('lastName'), str('Smith')),
    ];
    const { port, requests } = recordingQueryPort((request) => {
      const first = request.bindings?.['a'];
      const second = request.bindings?.['b'];
      const joined = `${first !== undefined && first.kind === 'literal' ? first.value : ''} ${
        second !== undefined && second.kind === 'literal' ? second.value : ''
      }`;
      return {
        ok: true,
        kind: 'select',
        variables: ['result'],
        rows: [{ result: str(joined) }],
      };
    });
    const execution = executeRules(data, shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(execution.inferred).toEqual([q(ex('alice'), ex('fullName'), str('Alice Smith'))]);
    // One call per fixpoint pass: the pass that infers the triple and the pass that confirms it.
    expect(requests.map((request) => request.bindings)).toEqual([
      { a: str('Alice'), b: str('Smith') },
      { a: str('Alice'), b: str('Smith') },
    ]);
  });

  it('reads a legacy path expression used by a shape without adding a constraint or a target', () => {
    // A shape carrying `sh:expression [ sh:path ex:flag ]`: the expression blank node states
    // `sh:path`, which the shapes reader also sees as an implicit property shape. It must impose
    // nothing of its own — no constraint, no target — so the shape's constraint is the only one.
    const shape = ex('FlagShape');
    const expression = pathExpression('legacyFlag', 'flag');
    const graph = readShapesGraph([
      q(shape, iri(`${RDF}type`), sh('NodeShape')),
      q(shape, sh('targetClass'), ex('Thing')),
      q(shape, sh('expression'), expression.node),
      ...expression.quads,
    ]);
    const implicit = graph.shapes.find((entry) => entry.id === 'B_:legacyFlag');
    expect(implicit).toBeDefined();
    expect(implicit?.constraints).toEqual([]);
    expect(implicit?.targets).toEqual([]);
    expect(graph.ignored).toEqual([]);
  });
});
