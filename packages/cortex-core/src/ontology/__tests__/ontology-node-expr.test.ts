import { describe, expect, it } from 'vitest';

import { evaluateStandaloneNodeExpression, readShapesGraph, validateShapes } from '../shapes.js';
import {
  SHNEX,
  compareNodeValues,
  evaluateNodeExpression,
  type NodeExprOutcome,
} from '../node-expr.js';
import { indexQuads } from '../quad-index.js';
import {
  RDF,
  RDFS,
  SH,
  XSD,
  iri,
  langLiteral,
  literal,
  tripleTerm,
  type Quad,
  type Term,
} from '../terms.js';

const EX = 'https://example.test/';
const SPARQL = 'http://www.w3.org/ns/sparql#';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const shnex = (name: string): Term => iri(`${SHNEX}${name}`);
const sparql = (name: string): Term => iri(`${SPARQL}${name}`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });
const b = (label: string): Term => ({ kind: 'blank', label });
const int = (value: number): Term => literal(String(value), `${XSD}integer`);
const dec = (value: string): Term => literal(value, `${XSD}decimal`);
const str = (value: string): Term => literal(value);
const bool = (value: boolean): Term => literal(String(value), `${XSD}boolean`);

let listCounter = 0;

/** A SHACL list of constant members under the blank node `head`. */
function listQuads(head: Term, items: readonly Term[]): Quad[] {
  const quads: Quad[] = [];
  let cursor = head;
  items.forEach((item, index) => {
    quads.push(q(cursor, iri(`${RDF}first`), item));
    const next =
      index === items.length - 1 ? iri(`${RDF}nil`) : b(`list-${String((listCounter += 1))}`);
    quads.push(q(cursor, iri(`${RDF}rest`), next));
    cursor = next;
  });
  if (items.length === 0) quads.push(q(head, iri(`${RDF}rest`), iri(`${RDF}nil`)));
  return quads;
}

function nodesOf(outcome: NodeExprOutcome): readonly Term[] {
  if (!outcome.ok) throw new Error(`expected nodes: ${JSON.stringify(outcome)}`);
  return outcome.nodes;
}

function evalOf(
  expression: Term,
  shapes: readonly Quad[],
  options: {
    readonly focusNode?: Term;
    readonly scope?: Readonly<Record<string, Term>>;
    readonly data?: readonly Quad[];
  } = {},
): NodeExprOutcome {
  return evaluateStandaloneNodeExpression({
    expression,
    shapes,
    data: options.data ?? shapes,
    ...(options.focusNode === undefined ? {} : { focusNode: options.focusNode }),
    ...(options.scope === undefined ? {} : { scope: options.scope }),
  });
}

describe('node expression syntax and basic expressions', () => {
  it('evaluates constants, triple terms, the empty expression and list expressions', () => {
    expect(evalOf(ex('thing'), [])).toEqual({ ok: true, nodes: [ex('thing')] });
    expect(evalOf(int(42), [])).toEqual({ ok: true, nodes: [int(42)] });
    const triple = tripleTerm(ex('s'), iri(`${EX}p`), ex('o'));
    expect(evalOf(triple, [])).toEqual({ ok: true, nodes: [triple] });
    // A blank node that is the subject of no triple is the empty expression.
    expect(evalOf(b('nothing'), [])).toEqual({ ok: true, nodes: [] });
    // rdf:nil is an IRI, so it is a constant expression that returns itself.
    expect(nodesOf(evalOf(iri(`${RDF}nil`), []))).toEqual([iri(`${RDF}nil`)]);
    const list = b('lst');
    expect(nodesOf(evalOf(list, listQuads(list, [int(2), int(1), int(2)])))).toEqual([
      int(2),
      int(1),
      int(2),
    ]);
  });

  it('reports malformed expressions as named problems', () => {
    const badVar = b('badVar');
    expect(evalOf(badVar, [q(badVar, shnex('var'), literal(''))]).ok).toBe(false);
    const extra = b('extra');
    const outcome = evalOf(extra, [
      q(extra, shnex('var'), str('x')),
      q(extra, shnex('arg'), int(1)),
    ]);
    expect(outcome).toMatchObject({ ok: false, failure: expect.stringContaining('states') });
    const unknown = b('unknown');
    expect(evalOf(unknown, [q(unknown, shnex('frobnicate'), int(1))])).toMatchObject({
      ok: false,
      failure: expect.stringContaining('unknown node expression function'),
    });
    const multi = b('multi');
    expect(evalOf(multi, [q(multi, ex('one'), int(1)), q(multi, ex('two'), int(2))])).toMatchObject(
      {
        ok: false,
        blocked: expect.stringContaining('example.test/one'),
      },
    );
  });

  it('evaluates var expressions against the focus node and the scope', () => {
    const expr = b('v');
    const quads = [q(expr, shnex('var'), str('name'))];
    expect(nodesOf(evalOf(expr, quads, { scope: { name: str('x') } }))).toEqual([str('x')]);
    expect(nodesOf(evalOf(expr, quads, {}))).toEqual([]);
    const focusVar = b('f');
    const focusQuads = [q(focusVar, shnex('var'), str('focusNode'))];
    expect(nodesOf(evalOf(focusVar, focusQuads, { focusNode: ex('a') }))).toEqual([ex('a')]);
    expect(evalOf(focusVar, focusQuads).ok).toBe(false);
  });

  it('evaluates a SPARQL function and blocks an undeclared custom function', () => {
    const abs = b('abs');
    expect(nodesOf(evalOf(abs, [q(abs, sparql('abs'), int(-4))]))).toEqual([int(4)]);
    const unknown = b('unknownSparql');
    expect(evalOf(unknown, [q(unknown, sparql('frobnicate'), int(-4))])).toMatchObject({
      ok: false,
      blocked: expect.stringContaining('sparql#frobnicate'),
    });
    const custom = b('custom');
    const outcome = evalOf(custom, [
      q(custom, ex('double'), int(2)),
      q(custom, ex('prefix'), str('p')),
    ]);
    expect(outcome).toMatchObject({
      ok: false,
      blocked: expect.stringContaining('example.test/double'),
    });
  });
});

describe('node expression library', () => {
  const alice = ex('alice');

  it('evaluates path values with sequences, an explicit focus node and failures', () => {
    const data = [
      q(alice, ex('name'), str('Alice')),
      q(alice, ex('child'), ex('bob')),
      q(ex('bob'), ex('name'), str('Bob')),
    ];
    const pv = b('pv');
    expect(
      nodesOf(evalOf(pv, [q(pv, shnex('pathValues'), ex('name'))], { data, focusNode: alice })),
    ).toEqual([str('Alice')]);
    const seq = b('seq');
    const chain = b('chain');
    expect(
      nodesOf(
        evalOf(
          seq,
          [q(seq, shnex('pathValues'), chain), ...listQuads(chain, [ex('child'), ex('name')])],
          { data, focusNode: alice },
        ),
      ),
    ).toEqual([str('Bob')]);
    const focusExpr = b('focusExpr');
    const two = b('two');
    expect(
      evalOf(
        focusExpr,
        [
          q(focusExpr, shnex('pathValues'), ex('name')),
          q(focusExpr, shnex('focusNode'), two),
          ...listQuads(two, [alice, ex('bob')]),
        ],
        { data, focusNode: alice },
      ),
    ).toMatchObject({ ok: false, failure: expect.stringContaining('more than one') });
    expect(evalOf(pv, [q(pv, shnex('pathValues'), ex('name'))], { data }).ok).toBe(false);
    const emptyFocus = b('emptyFocus');
    expect(
      nodesOf(
        evalOf(emptyFocus, [
          q(emptyFocus, shnex('pathValues'), ex('name')),
          q(emptyFocus, shnex('focusNode'), b('noNodes')),
        ]),
      ),
    ).toEqual([]);
    const singleFocus = b('singleFocusExpr');
    const focusVar = b('focusVar');
    expect(
      nodesOf(
        evalOf(
          singleFocus,
          [
            q(singleFocus, shnex('pathValues'), ex('name')),
            q(singleFocus, shnex('focusNode'), focusVar),
            q(focusVar, shnex('var'), str('focusNode')),
          ],
          { data, focusNode: ex('bob') },
        ),
      ),
    ).toEqual([str('Bob')]);
  });

  it('evaluates exists, if, distinct, intersection, concat and remove', () => {
    const exists = b('exists');
    expect(nodesOf(evalOf(exists, [q(exists, shnex('exists'), int(1))]))).toEqual([bool(true)]);
    const existsEmpty = b('existsEmpty');
    expect(nodesOf(evalOf(existsEmpty, [q(existsEmpty, shnex('exists'), b('none'))]))).toEqual([
      bool(false),
    ]);

    const ifExpr = b('ifExpr');
    expect(
      nodesOf(
        evalOf(ifExpr, [
          q(ifExpr, shnex('if'), bool(true)),
          q(ifExpr, shnex('then'), str('yes')),
          q(ifExpr, shnex('else'), b('exploding')),
        ]),
      ),
    ).toEqual([str('yes')]);
    const elseOnly = b('elseOnly');
    expect(
      nodesOf(
        evalOf(elseOnly, [
          q(elseOnly, shnex('if'), bool(false)),
          q(elseOnly, shnex('else'), b('exploding')),
        ]),
      ),
    ).toEqual([]);
    const elseFails = b('elseFails');
    expect(
      evalOf(elseFails, [
        q(elseFails, shnex('if'), bool(false)),
        q(elseFails, shnex('else'), b('exploding2')),
        q(b('exploding2'), shnex('instancesOf'), int(42)),
      ]).ok,
    ).toBe(false);
    const noBranch = b('noBranch');
    expect(evalOf(noBranch, [q(noBranch, shnex('if'), bool(true))]).ok).toBe(false);

    const distinct = b('distinct');
    const dlist = b('dlist');
    expect(
      nodesOf(
        evalOf(distinct, [
          q(distinct, shnex('distinct'), dlist),
          ...listQuads(dlist, [int(1), int(1), int(2)]),
        ]),
      ),
    ).toEqual([int(1), int(2)]);

    const inter = b('inter');
    const first = b('first');
    const second = b('second');
    expect(
      nodesOf(
        evalOf(inter, [
          q(inter, shnex('intersection'), b('members')),
          ...listQuads(b('members'), [first, second]),
          ...listQuads(first, [int(1), int(2), int(3)]),
          ...listQuads(second, [int(2), int(3), int(4)]),
        ]),
      ),
    ).toEqual([int(2), int(3)]);

    const concat = b('concat');
    const cl = b('cl');
    expect(
      nodesOf(evalOf(concat, [q(concat, shnex('concat'), cl), ...listQuads(cl, [int(1), int(2)])])),
    ).toEqual([int(1), int(2)]);

    const remove = b('remove');
    const rl = b('rl');
    const rv = b('rv');
    expect(
      nodesOf(
        evalOf(remove, [
          q(remove, shnex('remove'), rv),
          q(remove, shnex('nodes'), rl),
          ...listQuads(rl, [int(1), int(2), int(3)]),
          ...listQuads(rv, [int(2)]),
        ]),
      ),
    ).toEqual([int(1), int(3)]);
  });

  it('evaluates limit, offset and orderBy with SPARQL ordering', () => {
    const limit = b('limit');
    const ll = b('ll');
    const values = listQuads(ll, [int(3), int(1), int(2)]);
    expect(
      nodesOf(
        evalOf(limit, [q(limit, shnex('limit'), int(2)), q(limit, shnex('nodes'), ll), ...values]),
      ),
    ).toEqual([int(3), int(1)]);
    const offset = b('offset');
    expect(
      nodesOf(
        evalOf(offset, [
          q(offset, shnex('offset'), int(1)),
          q(offset, shnex('nodes'), ll),
          ...values,
        ]),
      ),
    ).toEqual([int(1), int(2)]);
    const badLimit = b('badLimit');
    expect(
      evalOf(badLimit, [
        q(badLimit, shnex('limit'), int(-1)),
        q(badLimit, shnex('nodes'), ll),
        ...values,
      ]).ok,
    ).toBe(false);

    const order = b('order');
    const ol = b('ol');
    const orderKey = b('orderKey');
    expect(
      nodesOf(
        evalOf(order, [
          q(order, shnex('orderBy'), orderKey),
          q(order, shnex('nodes'), ol),
          q(orderKey, shnex('var'), str('focusNode')),
          ...listQuads(ol, [str('b'), ex('b'), str('a'), ex('a')]),
        ]),
      ),
    ).toEqual([ex('a'), ex('b'), str('a'), str('b')]);
    const desc = b('desc');
    const dl = b('dl');
    const descKey = b('descKey');
    expect(
      nodesOf(
        evalOf(desc, [
          q(desc, shnex('orderBy'), descKey),
          q(desc, shnex('desc'), bool(true)),
          q(desc, shnex('nodes'), dl),
          q(descKey, shnex('var'), str('focusNode')),
          ...listQuads(dl, [int(8), int(2), int(3)]),
        ]),
      ),
    ).toEqual([int(8), int(3), int(2)]);
    expect(compareNodeValues(undefined, int(1))).toBe(-1);
    expect(compareNodeValues(int(1), undefined)).toBe(1);
    expect(compareNodeValues(undefined, undefined)).toBe(0);
    expect(compareNodeValues(dec('1.5'), int(2))).toBeLessThan(0);
    expect(compareNodeValues(bool(false), bool(true))).toBeLessThan(0);
    expect(compareNodeValues(str('a'), str('a'))).toBe(0);
  });

  it('evaluates flatMap, findFirst, matchAll and count/sum/min/max', () => {
    const flat = b('flat');
    const input = b('input');
    const body = b('flatBody');
    expect(
      nodesOf(
        evalOf(flat, [
          q(flat, shnex('flatMap'), body),
          q(flat, shnex('nodes'), input),
          q(body, shnex('var'), str('focusNode')),
          ...listQuads(input, [ex('a'), ex('b')]),
        ]),
      ),
    ).toEqual([ex('a'), ex('b')]);
    const noInput = b('noInput');
    expect(evalOf(noInput, [q(noInput, shnex('flatMap'), body)]).ok).toBe(false);

    const first = b('first');
    const firstIn = b('firstIn');
    const minShape = b('minShape');
    expect(
      nodesOf(
        evalOf(first, [
          q(first, shnex('findFirst'), minShape),
          q(first, shnex('nodes'), firstIn),
          q(minShape, sh('minInclusive'), int(3)),
          ...listQuads(firstIn, [int(2), int(1), int(4), int(3)]),
        ]),
      ),
    ).toEqual([int(4)]);
    const all = b('all');
    const allIn = b('allIn');
    expect(
      nodesOf(
        evalOf(all, [
          q(all, shnex('matchAll'), minShape),
          q(all, shnex('nodes'), allIn),
          q(minShape, sh('minInclusive'), int(3)),
          ...listQuads(allIn, [int(4), int(3)]),
        ]),
      ),
    ).toEqual([bool(true)]);

    const count = b('count');
    const cntIn = b('cntIn');
    expect(
      nodesOf(
        evalOf(count, [q(count, shnex('count'), cntIn), ...listQuads(cntIn, [int(1), int(2)])]),
      ),
    ).toEqual([int(2)]);
    const sum = b('sum');
    const sumIn = b('sumIn');
    expect(
      nodesOf(
        evalOf(sum, [
          q(sum, shnex('sum'), sumIn),
          ...listQuads(sumIn, [int(4), dec('5.1'), int(3)]),
        ]),
      ),
    ).toEqual([dec('12.1')]);
    const sumEmpty = b('sumEmpty');
    expect(nodesOf(evalOf(sumEmpty, [q(sumEmpty, shnex('sum'), b('void'))]))).toEqual([int(0)]);
    const sumBad = b('sumBad');
    const sumBadIn = b('sumBadIn');
    expect(
      evalOf(sumBad, [q(sumBad, shnex('sum'), sumBadIn), ...listQuads(sumBadIn, [str('x')])]).ok,
    ).toBe(false);
    const min = b('min');
    const minIn = b('minIn');
    expect(
      nodesOf(
        evalOf(min, [
          q(min, shnex('min'), minIn),
          ...listQuads(minIn, [int(3), dec('1.5'), int(2)]),
        ]),
      ),
    ).toEqual([dec('1.5')]);
    const max = b('max');
    const maxIn = b('maxIn');
    expect(
      nodesOf(
        evalOf(max, [q(max, shnex('max'), maxIn), ...listQuads(maxIn, [int(3), int(5), int(2)])]),
      ),
    ).toEqual([int(5)]);
  });

  it('evaluates filterShape, nodesMatching and instancesOf over the data graph', () => {
    const data = [
      q(ex('Org'), iri(`${RDF}type`), iri(`${RDFS}Class`)),
      q(ex('Company'), iri(`${RDFS}subClassOf`), ex('Org')),
      q(ex('c1'), iri(`${RDF}type`), ex('Company')),
      q(ex('c2'), iri(`${RDF}type`), ex('Company')),
      q(ex('o1'), iri(`${RDF}type`), ex('Org')),
    ];
    const filter = b('filter');
    const filterIn = b('filterIn');
    const intShape = b('intShape');
    expect(
      nodesOf(
        evalOf(
          filter,
          [
            q(filter, shnex('filterShape'), intShape),
            q(filter, shnex('nodes'), filterIn),
            q(intShape, sh('datatype'), iri(`${XSD}integer`)),
            ...listQuads(filterIn, [int(3), dec('2.2'), int(1)]),
          ],
          { data },
        ),
      ),
    ).toEqual([int(3), int(1)]);

    const inst = b('inst');
    const classes = b('classes');
    expect(
      nodesOf(
        evalOf(
          inst,
          [q(inst, shnex('instancesOf'), classes), ...listQuads(classes, [ex('Company')])],
          { data },
        ),
      ),
    ).toEqual([ex('c1'), ex('c2')]);
    const instBad = b('instBad');
    expect(evalOf(instBad, [q(instBad, shnex('instancesOf'), str('x'))]).ok).toBe(false);

    const matching = b('matching');
    const classShape = b('classShape');
    expect(
      nodesOf(
        evalOf(
          matching,
          [q(matching, shnex('nodesMatching'), classShape), q(classShape, sh('class'), ex('Org'))],
          { data },
        ),
      ),
    ).toEqual([ex('c1'), ex('c2'), ex('o1')]);
  });

  it('evaluates conformsToShape over an IRI shape and reports argument failures', () => {
    const data = [
      q(ex('valid'), ex('label'), str('Some label')),
      q(ex('invalid'), ex('other'), str('no label')),
    ];
    const shapeQuads = [
      q(ex('LabelShape'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('LabelShape'), sh('property'), b('labelProperty')),
      q(b('labelProperty'), sh('path'), ex('label')),
      q(b('labelProperty'), sh('minCount'), int(1)),
    ];
    const conforms = b('conforms');
    const pair = b('pair');
    const trueResult = nodesOf(
      evalOf(
        conforms,
        [
          q(conforms, shnex('conformsToShape'), pair),
          ...listQuads(pair, [ex('valid'), ex('LabelShape')]),
          ...shapeQuads,
        ],
        { data },
      ),
    );
    expect(trueResult).toEqual([bool(true)]);
    const invalidConforms = b('invalidConforms');
    const invalidPair = b('invalidPair');
    expect(
      nodesOf(
        evalOf(
          invalidConforms,
          [
            q(invalidConforms, shnex('conformsToShape'), invalidPair),
            ...listQuads(invalidPair, [ex('invalid'), ex('LabelShape')]),
            ...shapeQuads,
          ],
          { data },
        ),
      ),
    ).toEqual([bool(false)]);
    const emptyArg = b('emptyArg');
    const emptyNode = b('emptyNode');
    expect(
      nodesOf(
        evalOf(emptyArg, [
          q(emptyArg, shnex('conformsToShape'), b('emptyPair')),
          ...listQuads(b('emptyPair'), [emptyNode, ex('LabelShape')]),
          q(emptyNode, shnex('var'), str('unbound')),
        ]),
      ),
    ).toEqual([]);
  });

  it('evaluates sh:expression, sh:nodeByExpression and sh:values through validation', () => {
    const expressionQuads: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('value1')),
      q(ex('S'), sh('property'), ex('p')),
      q(ex('p'), sh('path'), ex('tag')),
      q(ex('p'), sh('expression'), b('expr')),
      q(b('expr'), shnex('exists'), b('inner')),
      q(b('inner'), shnex('var'), str('value')),
    ];
    const report = validateShapes(
      [q(ex('value1'), ex('tag'), str('ok'))],
      readShapesGraph(expressionQuads),
    );
    expect(report.failures).toBeUndefined();
    expect(report.results).toHaveLength(0);

    const failingQuads: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('value1')),
      q(ex('S'), sh('expression'), bool(false)),
    ];
    const failing = validateShapes([], readShapesGraph(failingQuads));
    expect(failing.conforms).toBe(false);
    expect(failing.results[0]).toMatchObject({
      focusNode: ex('value1'),
      sourceConstraintComponent: 'sh:ExpressionConstraintComponent',
      value: ex('value1'),
    });

    const broken: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('value1')),
      q(ex('S'), sh('expression'), b('badExpr')),
      q(b('badExpr'), shnex('instancesOf'), int(42)),
    ];
    const failedReport = validateShapes([], readShapesGraph(broken));
    expect(failedReport.conforms).toBe(false);
    expect(failedReport.failures?.join('\n')).toContain('sh:expression on');

    const nodeByExpressionQuads: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('holder')),
      q(ex('S'), sh('property'), ex('p')),
      q(ex('p'), sh('path'), ex('item')),
      q(ex('p'), sh('nodeByExpression'), ex('ItemShape')),
      q(ex('ItemShape'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('ItemShape'), sh('datatype'), iri(`${XSD}integer`)),
    ];
    const nodeBy = validateShapes(
      [q(ex('holder'), ex('item'), str('not an integer'))],
      readShapesGraph(nodeByExpressionQuads),
    );
    expect(nodeBy.results[0]).toMatchObject({
      sourceConstraintComponent: 'sh:NodeByExpressionConstraintComponent',
      value: str('not an integer'),
    });

    const valuesQuads: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetClass'), ex('Thing')),
      q(ex('S'), sh('property'), ex('total')),
      q(ex('total'), sh('path'), ex('total')),
      q(ex('total'), sh('minCount'), int(1)),
      q(ex('total'), sh('values'), b('countExpr')),
      q(b('countExpr'), shnex('count'), b('itemsExpr')),
      q(b('itemsExpr'), shnex('pathValues'), ex('item')),
    ];
    const valuesReport = validateShapes(
      [q(ex('t'), iri(`${RDF}type`), ex('Thing')), q(ex('t'), ex('item'), ex('i1'))],
      readShapesGraph(valuesQuads),
    );
    expect(valuesReport.results).toHaveLength(0);
  });
});

function failureText(outcome: NodeExprOutcome): string {
  if (outcome.ok) throw new Error(`expected a failure, got ${String(outcome.nodes.length)} nodes`);
  if ('blocked' in outcome) throw new Error(`expected a failure, got blocked: ${outcome.blocked}`);
  return outcome.failure;
}

describe('reading malformed node expressions', () => {
  it('names an unreadable predicate, list or list member', () => {
    const nonIri = b('nonIri');
    expect(failureText(evalOf(nonIri, [q(nonIri, str('p'), int(1))]))).toContain(
      'predicate that is not an IRI',
    );

    const badList = b('badList');
    expect(
      failureText(
        evalOf(badList, [
          q(badList, iri(`${RDF}first`), int(1)),
          q(badList, iri(`${RDF}rest`), str('oops')),
        ]),
      ),
    ).toContain('not a well-formed SHACL list');

    const nestedMember = b('nestedMember');
    expect(failureText(evalOf(nestedMember, listQuads(nestedMember, [b('inner')])))).toContain(
      'member is not a constant node expression',
    );
  });

  it('refuses extra, repeated or badly typed parameters of every built-in function', () => {
    const expectFailure = (quads: Quad[], text: string): void => {
      const head = quads[0]?.s as Term;
      expect(failureText(evalOf(head, quads))).toContain(text);
    };

    const varTyped = b('varTyped');
    expectFailure([q(varTyped, shnex('var'), int(1))], 'shnex:var is not a non-empty string');
    const varRepeated = b('varRepeated');
    expectFailure(
      [q(varRepeated, shnex('var'), str('x')), q(varRepeated, shnex('var'), str('y'))],
      '(repeated)',
    );
    const varExtra = b('varExtra');
    expectFailure(
      [q(varExtra, shnex('var'), str('x')), q(varExtra, shnex('exists'), int(1))],
      'states',
    );

    const pvRepeated = b('pvRepeated');
    expectFailure(
      [q(pvRepeated, shnex('pathValues'), ex('p1')), q(pvRepeated, shnex('pathValues'), ex('p2'))],
      '(repeated)',
    );
    const pvFocusRepeated = b('pvFocusRepeated');
    expectFailure(
      [
        q(pvFocusRepeated, shnex('pathValues'), ex('p')),
        q(pvFocusRepeated, shnex('focusNode'), ex('a')),
        q(pvFocusRepeated, shnex('focusNode'), ex('b')),
      ],
      'focusNode (repeated)',
    );
    const pvExtra = b('pvExtra');
    expectFailure(
      [q(pvExtra, shnex('pathValues'), ex('p')), q(pvExtra, shnex('exists'), int(1))],
      'states',
    );
    const pvBadPath = b('pvBadPath');
    expectFailure(
      [q(pvBadPath, shnex('pathValues'), str('p'))],
      'not a well-formed SHACL property path',
    );

    const existsRepeated = b('existsRepeated');
    expectFailure(
      [q(existsRepeated, shnex('exists'), int(1)), q(existsRepeated, shnex('exists'), int(2))],
      '(repeated)',
    );
    const existsExtra = b('existsExtra');
    expectFailure(
      [q(existsExtra, shnex('exists'), int(1)), q(existsExtra, shnex('var'), str('x'))],
      'states',
    );

    const ifRepeated = b('ifRepeated');
    expectFailure(
      [q(ifRepeated, shnex('if'), bool(true)), q(ifRepeated, shnex('if'), bool(false))],
      '(repeated)',
    );
    const ifExtra = b('ifExtra');
    expectFailure(
      [
        q(ifExtra, shnex('if'), bool(true)),
        q(ifExtra, shnex('then'), int(1)),
        q(ifExtra, shnex('var'), str('x')),
      ],
      'states',
    );

    const distinctRepeated = b('distinctRepeated');
    expectFailure(
      [
        q(distinctRepeated, shnex('distinct'), int(1)),
        q(distinctRepeated, shnex('distinct'), int(2)),
      ],
      '(repeated)',
    );
    const distinctExtra = b('distinctExtra');
    expectFailure(
      [q(distinctExtra, shnex('distinct'), int(1)), q(distinctExtra, shnex('exists'), int(1))],
      'states',
    );

    const interRepeated = b('interRepeated');
    expectFailure(
      [
        q(interRepeated, shnex('intersection'), int(1)),
        q(interRepeated, shnex('intersection'), int(2)),
      ],
      '(repeated)',
    );
    const interBad = b('interBad');
    expectFailure(
      [q(interBad, shnex('intersection'), str('not a list'))],
      'not a well-formed SHACL list',
    );
    const interExtra = b('interExtra');
    expectFailure(
      [q(interExtra, shnex('intersection'), ex('m')), q(interExtra, shnex('exists'), int(1))],
      'states',
    );
    const concatBad = b('concatBad');
    expectFailure(
      [q(concatBad, shnex('concat'), str('not a list'))],
      'not a well-formed SHACL list',
    );

    const removeMissing = b('removeMissing');
    expectFailure(
      [q(removeMissing, shnex('remove'), ex('r'))],
      'needs one shnex:remove and one shnex:nodes',
    );
    const removeExtra = b('removeExtra');
    expectFailure(
      [
        q(removeExtra, shnex('remove'), ex('r')),
        q(removeExtra, shnex('nodes'), ex('n')),
        q(removeExtra, shnex('exists'), int(1)),
      ],
      'states',
    );

    const filterMissing = b('filterMissing');
    expectFailure([q(filterMissing, shnex('filterShape'), ex('S'))], 'needs shnex:nodes');
    const filterLiteral = b('filterLiteral');
    expectFailure(
      [q(filterLiteral, shnex('filterShape'), str('S')), q(filterLiteral, shnex('nodes'), ex('n'))],
      'shnex:filterShape is not a shape',
    );
    const filterExtra = b('filterExtra');
    expectFailure(
      [
        q(filterExtra, shnex('filterShape'), ex('S')),
        q(filterExtra, shnex('nodes'), ex('n')),
        q(filterExtra, shnex('exists'), int(1)),
      ],
      'states',
    );

    const limitTyped = b('limitTyped');
    expectFailure(
      [q(limitTyped, shnex('limit'), str('2')), q(limitTyped, shnex('nodes'), ex('n'))],
      'needs a non-negative integer and shnex:nodes',
    );
    const limitExtra = b('limitExtra');
    expectFailure(
      [
        q(limitExtra, shnex('limit'), int(1)),
        q(limitExtra, shnex('nodes'), ex('n')),
        q(limitExtra, shnex('exists'), int(1)),
      ],
      'states',
    );
    const offsetTyped = b('offsetTyped');
    expectFailure(
      [q(offsetTyped, shnex('offset'), int(-1)), q(offsetTyped, shnex('nodes'), ex('n'))],
      'needs a non-negative integer and shnex:nodes',
    );

    const orderMissing = b('orderMissing');
    expectFailure(
      [q(orderMissing, shnex('orderBy'), ex('k'))],
      'needs shnex:orderBy and shnex:nodes',
    );
    const orderDescLiteral = b('orderDescLiteral');
    expectFailure(
      [
        q(orderDescLiteral, shnex('orderBy'), ex('k')),
        q(orderDescLiteral, shnex('nodes'), ex('n')),
        q(orderDescLiteral, shnex('desc'), str('yes')),
      ],
      'shnex:desc is not a boolean',
    );
    const orderDescIri = b('orderDescIri');
    expectFailure(
      [
        q(orderDescIri, shnex('orderBy'), ex('k')),
        q(orderDescIri, shnex('nodes'), ex('n')),
        q(orderDescIri, shnex('desc'), ex('yes')),
      ],
      'shnex:desc is not a boolean',
    );
    const orderExtra = b('orderExtra');
    expectFailure(
      [
        q(orderExtra, shnex('orderBy'), ex('k')),
        q(orderExtra, shnex('nodes'), ex('n')),
        q(orderExtra, shnex('exists'), int(1)),
      ],
      'states',
    );

    const flatExtra = b('flatExtra');
    expectFailure(
      [
        q(flatExtra, shnex('flatMap'), ex('f')),
        q(flatExtra, shnex('nodes'), ex('n')),
        q(flatExtra, shnex('exists'), int(1)),
      ],
      'states',
    );
    const findLiteral = b('findLiteral');
    expectFailure([q(findLiteral, shnex('findFirst'), str('S'))], 'shnex:findFirst is not a shape');
    const matchLiteral = b('matchLiteral');
    expectFailure([q(matchLiteral, shnex('matchAll'), str('S'))], 'shnex:matchAll is not a shape');

    for (const name of ['count', 'min', 'max', 'sum'] as const) {
      const repeated = b(`${name}Repeated`);
      expectFailure(
        [q(repeated, shnex(name), int(1)), q(repeated, shnex(name), int(2))],
        '(repeated)',
      );
      const extra = b(`${name}Extra`);
      expectFailure([q(extra, shnex(name), int(1)), q(extra, shnex('exists'), int(1))], 'states');
    }
    const instExtra = b('instExtra');
    expectFailure(
      [q(instExtra, shnex('instancesOf'), ex('C')), q(instExtra, shnex('exists'), int(1))],
      'states',
    );

    const nodesMatchingLiteral = b('nodesMatchingLiteral');
    expectFailure(
      [q(nodesMatchingLiteral, shnex('nodesMatching'), str('S'))],
      'shnex:nodesMatching is not a shape',
    );
    const nodesMatchingExtra = b('nodesMatchingExtra');
    expectFailure(
      [
        q(nodesMatchingExtra, shnex('nodesMatching'), ex('S')),
        q(nodesMatchingExtra, shnex('exists'), int(1)),
      ],
      'states',
    );

    const argExtra = b('argExtra');
    expectFailure(
      [q(argExtra, shnex('arg'), str('k')), q(argExtra, shnex('exists'), int(1))],
      'states',
    );

    const conformsExtra = b('conformsExtra');
    const conformsList = b('conformsList');
    expectFailure(
      [
        q(conformsExtra, shnex('conformsToShape'), conformsList),
        ...listQuads(conformsList, [ex('a'), ex('S')]),
        q(conformsExtra, shnex('exists'), int(1)),
      ],
      'states',
    );
    const conformsShort = b('conformsShort');
    const shortList = b('shortList');
    expectFailure(
      [q(conformsShort, shnex('conformsToShape'), shortList), ...listQuads(shortList, [ex('a')])],
      'list of two node expressions',
    );
    const conformsNotList = b('conformsNotList');
    expectFailure(
      [q(conformsNotList, shnex('conformsToShape'), str('x'))],
      'list of two node expressions',
    );
  });

  it('names an extra parameter on each remaining function', () => {
    const cases: readonly (readonly [string, readonly Quad[]])[] = [
      ['exists+if', [q(b('e1'), shnex('exists'), int(1)), q(b('e1'), shnex('if'), bool(true))]],
      [
        'distinct+intersection',
        [q(b('d1'), shnex('distinct'), int(1)), q(b('d1'), shnex('intersection'), ex('m'))],
      ],
      [
        'intersection+concat',
        [q(b('i1'), shnex('intersection'), ex('m')), q(b('i1'), shnex('concat'), ex('n'))],
      ],
      [
        'concat+remove',
        [q(b('c1'), shnex('concat'), ex('m')), q(b('c1'), shnex('remove'), ex('r'))],
      ],
      [
        'remove+filterShape',
        [
          q(b('r1'), shnex('remove'), ex('r')),
          q(b('r1'), shnex('nodes'), ex('n')),
          q(b('r1'), shnex('filterShape'), ex('S')),
        ],
      ],
      [
        'filterShape+limit',
        [
          q(b('f1'), shnex('filterShape'), ex('S')),
          q(b('f1'), shnex('nodes'), ex('n')),
          q(b('f1'), shnex('limit'), int(1)),
        ],
      ],
      [
        'limit+orderBy',
        [
          q(b('l1'), shnex('limit'), int(1)),
          q(b('l1'), shnex('nodes'), ex('n')),
          q(b('l1'), shnex('orderBy'), ex('k')),
        ],
      ],
      [
        'offset+orderBy',
        [
          q(b('o1'), shnex('offset'), int(1)),
          q(b('o1'), shnex('nodes'), ex('n')),
          q(b('o1'), shnex('orderBy'), ex('k')),
        ],
      ],
      [
        'orderBy+flatMap',
        [
          q(b('b1'), shnex('orderBy'), ex('k')),
          q(b('b1'), shnex('nodes'), ex('n')),
          q(b('b1'), shnex('flatMap'), ex('f')),
        ],
      ],
      [
        'flatMap+count',
        [q(b('m1'), shnex('flatMap'), ex('f')), q(b('m1'), shnex('count'), ex('c'))],
      ],
      [
        'findFirst+count',
        [q(b('h1'), shnex('findFirst'), ex('S')), q(b('h1'), shnex('count'), ex('c'))],
      ],
      [
        'matchAll+count',
        [q(b('a1'), shnex('matchAll'), ex('S')), q(b('a1'), shnex('count'), ex('c'))],
      ],
      [
        'count+instancesOf',
        [q(b('n1'), shnex('count'), ex('c')), q(b('n1'), shnex('instancesOf'), ex('C'))],
      ],
      [
        'min+instancesOf',
        [q(b('n2'), shnex('min'), ex('c')), q(b('n2'), shnex('instancesOf'), ex('C'))],
      ],
      [
        'max+instancesOf',
        [q(b('n3'), shnex('max'), ex('c')), q(b('n3'), shnex('instancesOf'), ex('C'))],
      ],
      [
        'sum+instancesOf',
        [q(b('n4'), shnex('sum'), ex('c')), q(b('n4'), shnex('instancesOf'), ex('C'))],
      ],
      [
        'instancesOf+nodesMatching',
        [q(b('n5'), shnex('instancesOf'), ex('C')), q(b('n5'), shnex('nodesMatching'), ex('S'))],
      ],
      [
        'nodesMatching+arg',
        [q(b('n6'), shnex('nodesMatching'), ex('S')), q(b('n6'), shnex('arg'), str('k'))],
      ],
      [
        'arg+conformsToShape',
        [q(b('n7'), shnex('arg'), str('k')), q(b('n7'), shnex('conformsToShape'), ex('L'))],
      ],
      [
        'conformsToShape+unknown',
        [q(b('n8'), shnex('conformsToShape'), ex('L')), q(b('n8'), shnex('frobnicate'), int(1))],
      ],
    ];
    for (const [label, quads] of cases) {
      const head = quads[0]?.s as Term;
      expect(failureText(evalOf(head, quads)), label).toContain('states');
    }
  });

  it('blocks an unknown single-predicate function once and refuses repeated or unknown ones', () => {
    const customSingle = b('customSingle');
    expect(evalOf(customSingle, [q(customSingle, ex('double'), int(2))])).toMatchObject({
      ok: false,
      blocked: expect.stringContaining('example.test/double'),
    });
    const customRepeated = b('customRepeated');
    expect(
      failureText(
        evalOf(customRepeated, [
          q(customRepeated, ex('double'), int(1)),
          q(customRepeated, ex('double'), int(2)),
        ]),
      ),
    ).toContain('stated more than once');
    const unknownMulti = b('unknownMulti');
    expect(
      failureText(
        evalOf(unknownMulti, [
          q(unknownMulti, shnex('alpha'), int(1)),
          q(unknownMulti, shnex('beta'), int(2)),
        ]),
      ),
    ).toContain('not a well-formed node expression');
  });
});

describe('node expression evaluation edge cases', () => {
  const bomb = b('bomb');
  const bombQuads: readonly Quad[] = [q(bomb, shnex('instancesOf'), int(42))];

  const hostWith = (): {
    index: ReturnType<typeof indexQuads>;
    conforms: () => { readonly ok: true; readonly value: boolean };
    valuesForPath: () => { readonly ok: true; readonly nodes: readonly [] };
  } => ({
    index: indexQuads([]),
    conforms: () => ({ ok: true as const, value: true }),
    valuesForPath: () => ({ ok: true as const, nodes: [] as const }),
  });

  it('evaluates blocked, problem and arg nodes directly', () => {
    const host = hostWith();
    expect(
      evaluateNodeExpression({ kind: 'arg', key: str('x') }, undefined, {}, host),
    ).toMatchObject({ ok: false, failure: expect.stringContaining('arg expression') });
    expect(
      evaluateNodeExpression({ kind: 'problem', reason: 'broken' }, undefined, {}, host),
    ).toEqual({ ok: false, failure: 'broken' });
    expect(
      evaluateNodeExpression({ kind: 'blocked', reason: 'no function' }, undefined, {}, host),
    ).toEqual({ ok: false, blocked: 'no function' });
  });

  it('propagates nested failures through every combinator', () => {
    const expr = b('expr');
    const members = b('members');
    expect(failureText(evalOf(expr, [q(expr, shnex('exists'), bomb), ...bombQuads]))).toContain(
      'instancesOf produced a node that is not an IRI',
    );
    expect(
      failureText(
        evalOf(expr, [q(expr, shnex('if'), bomb), q(expr, shnex('then'), int(1)), ...bombQuads]),
      ),
    ).toContain('instancesOf');
    expect(failureText(evalOf(expr, [q(expr, shnex('distinct'), bomb), ...bombQuads]))).toContain(
      'instancesOf',
    );
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('intersection'), members),
          ...listQuads(members, [bomb]),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('concat'), members),
          ...listQuads(members, [bomb]),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('remove'), bomb),
          q(expr, shnex('nodes'), ex('n')),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('remove'), ex('r')),
          q(expr, shnex('nodes'), bomb),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('filterShape'), ex('S')),
          q(expr, shnex('nodes'), bomb),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('limit'), int(1)),
          q(expr, shnex('nodes'), bomb),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('offset'), int(1)),
          q(expr, shnex('nodes'), bomb),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('orderBy'), ex('k')),
          q(expr, shnex('nodes'), bomb),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('orderBy'), bomb),
          q(expr, shnex('nodes'), ex('a')),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('flatMap'), int(1)),
          q(expr, shnex('nodes'), bomb),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [q(expr, shnex('flatMap'), bomb), ...bombQuads], { focusNode: ex('a') }),
      ),
    ).toContain('instancesOf');
    expect(failureText(evalOf(expr, [q(expr, shnex('count'), bomb), ...bombQuads]))).toContain(
      'instancesOf',
    );
    expect(failureText(evalOf(expr, [q(expr, shnex('sum'), bomb), ...bombQuads]))).toContain(
      'instancesOf',
    );
    expect(failureText(evalOf(expr, [q(expr, shnex('min'), bomb), ...bombQuads]))).toContain(
      'instancesOf',
    );
    expect(failureText(evalOf(expr, [q(expr, shnex('max'), bomb), ...bombQuads]))).toContain(
      'instancesOf',
    );
    expect(
      failureText(evalOf(expr, [q(expr, shnex('instancesOf'), bomb), ...bombQuads])),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('pathValues'), ex('item')),
          q(expr, shnex('focusNode'), bomb),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
  });

  it('propagates a conformance failure from filterShape, findFirst, matchAll and nodesMatching', () => {
    const brokenShape = b('shapeFailure');
    const broken = [q(brokenShape, sh('expression'), bomb), ...bombQuads];
    const expr = b('exprConforms');

    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('filterShape'), brokenShape),
          q(expr, shnex('nodes'), ex('a')),
          ...broken,
        ]),
      ),
    ).toContain('sh:expression on');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('findFirst'), brokenShape),
          q(expr, shnex('nodes'), ex('a')),
          ...broken,
        ]),
      ),
    ).toContain('sh:expression on');
    expect(
      failureText(
        evalOf(expr, [
          q(expr, shnex('matchAll'), brokenShape),
          q(expr, shnex('nodes'), ex('a')),
          ...broken,
        ]),
      ),
    ).toContain('sh:expression on');
    expect(
      failureText(
        evalOf(expr, [q(expr, shnex('nodesMatching'), brokenShape), ...broken], {
          data: [q(ex('a'), ex('p'), ex('b'))],
        }),
      ),
    ).toContain('sh:expression on');

    // A shape the shapes graph does not declare conforms vacuously: it states no constraint.
    expect(
      nodesOf(
        evalOf(expr, [
          q(expr, shnex('filterShape'), ex('UnknownShape')),
          q(expr, shnex('nodes'), ex('a')),
        ]),
      ),
    ).toEqual([ex('a')]);
  });

  it('evaluates findFirst with no match and matchAll with a non-conforming node', () => {
    const minShape = b('minShape');
    const shapes = [q(minShape, sh('minInclusive'), int(3))];
    const first = b('firstNone');
    expect(
      nodesOf(
        evalOf(first, [
          q(first, shnex('findFirst'), minShape),
          q(first, shnex('nodes'), int(1)),
          ...shapes,
        ]),
      ),
    ).toEqual([]);
    const all = b('allFalse');
    expect(
      nodesOf(
        evalOf(all, [
          q(all, shnex('matchAll'), minShape),
          q(all, shnex('nodes'), int(1)),
          ...shapes,
        ]),
      ),
    ).toEqual([bool(false)]);
  });

  it('evaluates empty intersection, if without one branch and a stable orderBy tie', () => {
    const inter = b('interEmpty');
    expect(nodesOf(evalOf(inter, [q(inter, shnex('intersection'), iri(`${RDF}nil`))]))).toEqual([]);

    const ifTrue = b('ifTrueNoThen');
    expect(
      nodesOf(
        evalOf(ifTrue, [q(ifTrue, shnex('if'), bool(true)), q(ifTrue, shnex('else'), int(1))]),
      ),
    ).toEqual([]);
    const ifFalse = b('ifFalseNoElse');
    expect(
      nodesOf(
        evalOf(ifFalse, [q(ifFalse, shnex('if'), bool(false)), q(ifFalse, shnex('then'), int(1))]),
      ),
    ).toEqual([]);

    const order = b('orderTie');
    const same = b('sameKey');
    expect(
      nodesOf(
        evalOf(order, [
          q(order, shnex('orderBy'), ex('constantKey')),
          q(order, shnex('nodes'), same),
          ...listQuads(same, [str('b'), str('a')]),
        ]),
      ),
    ).toEqual([str('b'), str('a')]);
  });

  it('evaluates min and max of an empty list as the empty list', () => {
    const min = b('minEmpty');
    expect(nodesOf(evalOf(min, [q(min, shnex('min'), b('voidMin'))]))).toEqual([]);
    const max = b('maxEmpty');
    expect(nodesOf(evalOf(max, [q(max, shnex('max'), b('voidMax'))]))).toEqual([]);
  });

  it('reaches the values closure of a property shape and reports its failure or block', () => {
    const target = ex('T');
    const prop = b('valueProp');
    const failingValues = b('failingValues');
    const shapes = [
      q(ex('TShape'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('TShape'), sh('targetNode'), target),
      q(ex('TShape'), sh('property'), prop),
      q(prop, sh('path'), ex('item')),
      q(prop, sh('values'), failingValues),
      q(failingValues, shnex('instancesOf'), int(42)),
    ];
    const pv = b('pvShape');
    expect(
      failureText(
        evalOf(pv, [q(pv, shnex('pathValues'), ex('item')), ...shapes], { focusNode: target }),
      ),
    ).toContain('instancesOf');

    const blockedValues = b('blockedValues');
    const blockedShapes = [
      q(ex('TShape'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('TShape'), sh('targetNode'), target),
      q(ex('TShape'), sh('property'), prop),
      q(prop, sh('path'), ex('item')),
      q(prop, sh('values'), blockedValues),
      q(blockedValues, sparql('frobnicate'), int(1)),
    ];
    expect(
      failureText(
        evalOf(pv, [q(pv, shnex('pathValues'), ex('item')), ...blockedShapes], {
          focusNode: target,
        }),
      ),
    ).toContain('not implemented');
  });

  it('collects values from a property shape only when the focus is its target', () => {
    const sequence = b('sequencePath');
    const seqShape = b('seqShape');
    const otherPath = b('otherPathShape');
    const noValues = b('noValues');
    const notFocused = b('notFocused');
    const selfTarget = b('selfTarget');
    const shapes = [
      q(ex('NoPath'), iri(`${RDF}type`), sh('NodeShape')),
      ...listQuads(sequence, [ex('item'), ex('sub')]),
      q(seqShape, sh('path'), sequence),
      q(seqShape, sh('targetNode'), ex('t')),
      q(otherPath, sh('path'), ex('other')),
      q(otherPath, sh('targetNode'), ex('t')),
      q(noValues, sh('path'), ex('item')),
      q(noValues, sh('targetNode'), ex('t')),
      q(ex('Owner'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('Owner'), sh('targetNode'), ex('elsewhere')),
      q(ex('Owner'), sh('property'), notFocused),
      q(notFocused, sh('path'), ex('item')),
      q(notFocused, sh('values'), ex('otherOnly')),
      q(selfTarget, sh('path'), ex('item')),
      q(selfTarget, sh('targetNode'), ex('t')),
      q(selfTarget, sh('values'), ex('fromTarget')),
    ];
    const pv = b('pvSkip');
    expect(
      nodesOf(
        evalOf(pv, [q(pv, shnex('pathValues'), ex('item')), ...shapes], { focusNode: ex('t') }),
      ),
    ).toEqual([ex('fromTarget')]);
  });
});

describe('node value ordering and sum arithmetic', () => {
  const date = (value: string): Term => literal(value, `${XSD}date`);
  const dbl = (value: string): Term => literal(value, `${XSD}double`);

  it('orders nodes with the SPARQL total order', () => {
    expect(compareNodeValues(b('a'), b('b'))).toBeLessThan(0);
    expect(compareNodeValues(b('a'), ex('a'))).toBeLessThan(0);
    expect(compareNodeValues(ex('a'), int(1))).toBeLessThan(0);
    expect(compareNodeValues(ex('a'), ex('b'))).toBeLessThan(0);
    expect(compareNodeValues(int(1), str('a'))).toBeLessThan(0);
    expect(compareNodeValues(str('a'), int(1))).toBeGreaterThan(0);
    expect(compareNodeValues(dbl('Infinity'), int(1))).toBeGreaterThan(0);
    expect(compareNodeValues(date('2024-01-01'), date('2024-06-01'))).toBeLessThan(0);
    expect(compareNodeValues(date('2024-01-01'), date('2024-01-01'))).toBe(0);
    expect(compareNodeValues(date('not-a-date'), date('2024-01-01'))).not.toBe(0);
    expect(compareNodeValues(date('2024-01-01'), str('2024-01-01'))).not.toBe(0);
    expect(compareNodeValues(bool(true), bool(false))).toBeGreaterThan(0);
    expect(compareNodeValues(literal('maybe', `${XSD}boolean`), bool(true))).not.toBe(0);
    expect(compareNodeValues(str('a'), str('b'))).toBeLessThan(0);
    expect(compareNodeValues(langLiteral('a', 'en'), langLiteral('a', 'fr'))).toBeLessThan(0);
    expect(compareNodeValues(langLiteral('a', 'en'), langLiteral('a', 'en'))).toBe(0);
    expect(compareNodeValues(str('a'), literal('a', `${XSD}token`))).not.toBe(0);
  });

  it('sums integers, decimals, doubles and refuses non-numeric lists', () => {
    let counter = 0;
    const sumOutcome = (items: readonly Term[]): NodeExprOutcome => {
      counter += 1;
      const head = b(`sum-${String(counter)}`);
      const input = b(`sumIn-${String(counter)}`);
      return evalOf(head, [q(head, shnex('sum'), input), ...listQuads(input, items)]);
    };
    expect(nodesOf(sumOutcome([int(2), int(3)]))).toEqual([int(5)]);
    expect(nodesOf(sumOutcome([dec('2'), int(3)]))).toEqual([dec('5')]);
    expect(nodesOf(sumOutcome([int(5), dec('-7.1')]))).toEqual([dec('-2.1')]);
    expect(nodesOf(sumOutcome([dbl('1.5'), dbl('2.5')]))).toEqual([dbl('4')]);
    expect(failureText(sumOutcome([literal('abc', `${XSD}integer`)]))).toContain('needs numeric');
    expect(failureText(sumOutcome([dec('1.2.3')]))).toContain('needs numeric');
    expect(failureText(sumOutcome([ex('notALiteral')]))).toContain('needs numeric');
    expect(failureText(sumOutcome([dbl('1.5'), str('x')]))).toContain('needs numeric');
  });

  it('instancesOf skips non-IRI subclass and type edges', () => {
    const data = [
      q(ex('Org'), iri(`${RDF}type`), iri(`${RDFS}Class`)),
      q(ex('Sub'), iri(`${RDFS}subClassOf`), ex('Org')),
      q(ex('Org'), iri(`${RDFS}subClassOf`), str('not an IRI')),
      q(b('anonSubclass'), iri(`${RDFS}subClassOf`), ex('Org')),
      q(ex('i'), iri(`${RDF}type`), ex('Sub')),
      q(ex('k'), iri(`${RDF}type`), int(1)),
    ];
    const inst = b('instSkip');
    const classes = b('instClasses');
    expect(
      nodesOf(
        evalOf(inst, [q(inst, shnex('instancesOf'), classes), ...listQuads(classes, [ex('Org')])], {
          data,
        }),
      ),
    ).toEqual([ex('i')]);
  });

  it('conformsToShape refuses argument failures, multi-node arguments and a non-IRI shape', () => {
    const bomb = b('conformsBomb');
    const bombQuads = [q(bomb, shnex('instancesOf'), int(42))];
    const conforms = b('conformsEdges');
    const pair = b('conformsPairEdges');
    const multi = b('multiNodes');
    const twoMembers: Quad[] = listQuads(multi, [ex('a'), ex('b')]);
    const failed = (nodes: readonly Term[]): string =>
      failureText(
        evalOf(conforms, [q(conforms, shnex('conformsToShape'), pair), ...listQuads(pair, nodes)]),
      );
    expect(
      failureText(
        evalOf(conforms, [
          q(conforms, shnex('conformsToShape'), pair),
          ...listQuads(pair, [bomb, ex('S')]),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(conforms, [
          q(conforms, shnex('conformsToShape'), pair),
          ...listQuads(pair, [ex('a'), bomb]),
          ...bombQuads,
        ]),
      ),
    ).toContain('instancesOf');
    expect(
      failureText(
        evalOf(conforms, [
          q(conforms, shnex('conformsToShape'), pair),
          ...listQuads(pair, [multi, ex('S')]),
          ...twoMembers,
        ]),
      ),
    ).toContain('more than one');
    expect(
      failureText(
        evalOf(conforms, [
          q(conforms, shnex('conformsToShape'), pair),
          ...listQuads(pair, [ex('a'), multi]),
          ...twoMembers,
        ]),
      ),
    ).toContain('more than one');
    expect(failed([ex('a'), str('not an IRI')])).toContain('not an IRI');

    const brokenShape = ex('BrokenShape');
    const shapes = [
      q(brokenShape, iri(`${RDF}type`), sh('NodeShape')),
      q(brokenShape, sh('targetNode'), ex('z')),
      q(brokenShape, sh('expression'), bomb),
      ...bombQuads,
    ];
    expect(
      failureText(
        evalOf(conforms, [
          q(conforms, shnex('conformsToShape'), pair),
          ...listQuads(pair, [ex('a'), brokenShape]),
          ...shapes,
          ...bombQuads,
        ]),
      ),
    ).toContain('sh:expression on');
  });
});

describe('validation integration for expression constraints and values', () => {
  const bomb = b('validationBomb');
  const bombQuads = [q(bomb, shnex('instancesOf'), int(42))];

  it('reports blocked sh:expression evaluation and a non-boolean result', () => {
    const blockedExpr = b('blockedExpression');
    const blockedShapes: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('v')),
      q(ex('S'), sh('expression'), blockedExpr),
      q(blockedExpr, sparql('frobnicate'), int(1)),
    ];
    const blockedReport = validateShapes([], readShapesGraph(blockedShapes));
    expect(blockedReport.failures?.join('\n')).toContain('sh:expression on');
    expect(blockedReport.failures?.join('\n')).toContain('not implemented');

    const emptyExpr = b('emptyExpression');
    const emptyShapes: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('v')),
      q(ex('S'), sh('expression'), emptyExpr),
    ];
    const emptyReport = validateShapes([], readShapesGraph(emptyShapes));
    expect(emptyReport.results).toHaveLength(1);
    expect(emptyReport.results[0]?.sourceConstraintComponent).toBe(
      'sh:ExpressionConstraintComponent',
    );
  });

  it('reports every sh:nodeByExpression failure path and accepts a conforming value', () => {
    const failingShapes: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('v')),
      q(ex('S'), sh('nodeByExpression'), bomb),
      ...bombQuads,
    ];
    expect(validateShapes([], readShapesGraph(failingShapes)).failures?.join('\n')).toContain(
      'sh:nodeByExpression on',
    );

    const blocked = b('nbxBlocked');
    const blockedShapes: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('v')),
      q(ex('S'), sh('nodeByExpression'), blocked),
      q(blocked, sparql('frobnicate'), int(1)),
    ];
    expect(validateShapes([], readShapesGraph(blockedShapes)).failures?.join('\n')).toContain(
      'not implemented',
    );

    const literalOut: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('v')),
      q(ex('S'), sh('nodeByExpression'), str('a literal')),
    ];
    expect(validateShapes([], readShapesGraph(literalOut)).failures?.join('\n')).toContain(
      'not a well-formed shape',
    );

    const missingShape: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('v')),
      q(ex('S'), sh('nodeByExpression'), ex('NoSuchShape')),
    ];
    expect(validateShapes([], readShapesGraph(missingShape)).failures?.join('\n')).toContain(
      'not a well-formed shape',
    );

    const innerBroken = ex('InnerBroken');
    const innerShapes: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('v')),
      q(ex('S'), sh('nodeByExpression'), innerBroken),
      q(innerBroken, iri(`${RDF}type`), sh('NodeShape')),
      q(innerBroken, sh('targetNode'), ex('z')),
      q(innerBroken, sh('expression'), bomb),
      ...bombQuads,
    ];
    expect(validateShapes([], readShapesGraph(innerShapes)).failures?.join('\n')).toContain(
      'sh:nodeByExpression on',
    );

    const passing: Quad[] = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('holder')),
      q(ex('S'), sh('property'), ex('p')),
      q(ex('p'), sh('path'), ex('item')),
      q(ex('p'), sh('nodeByExpression'), ex('IntShape')),
      q(ex('IntShape'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('IntShape'), sh('datatype'), iri(`${XSD}integer`)),
    ];
    const report = validateShapes([q(ex('holder'), ex('item'), int(7))], readShapesGraph(passing));
    expect(report.failures).toBeUndefined();
    expect(report.results).toHaveLength(0);
  });

  it('reports a sh:values expression that fails or is blocked and keeps the shape constraints', () => {
    const failingValues = b('valuesFailure');
    const failingShapes: Quad[] = [
      q(ex('T'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('T'), sh('targetNode'), ex('t')),
      q(ex('T'), sh('property'), b('valuesProp1')),
      q(b('valuesProp1'), sh('path'), ex('item')),
      q(b('valuesProp1'), sh('minCount'), int(1)),
      q(b('valuesProp1'), sh('values'), failingValues),
      q(failingValues, shnex('instancesOf'), int(42)),
    ];
    const failingReport = validateShapes([], readShapesGraph(failingShapes));
    expect(failingReport.failures?.join('\n')).toContain('sh:values on');
    expect(failingReport.results).toHaveLength(1);

    const blockedValues = b('valuesBlocked');
    const blockedShapes: Quad[] = [
      q(ex('T'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('T'), sh('targetNode'), ex('t')),
      q(ex('T'), sh('property'), b('valuesProp2')),
      q(b('valuesProp2'), sh('path'), ex('item')),
      q(b('valuesProp2'), sh('values'), blockedValues),
      q(blockedValues, sparql('frobnicate'), int(1)),
    ];
    expect(validateShapes([], readShapesGraph(blockedShapes)).failures?.join('\n')).toContain(
      'not implemented',
    );
  });
});
