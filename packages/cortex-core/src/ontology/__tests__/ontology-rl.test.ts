/**
 * Seventy-eight rules, two kinds of head, and one test per rule.
 *
 * Four things are asserted that a "reasoner works" test would miss:
 *
 * 1. **The table is the specification's table.** The per-table counts (9 / 20 / 19 / 5 / 5 / 20) are
 *    the parse of Tables 4–9 that produced this file, so a rule dropped from the list is a red
 *    test rather than a lower coverage percentage — and `implemented` is compared against 78, never
 *    against `RULES.length` alone.
 * 2. **Every rule derives the quad its row names**, from a seed small enough that the expected quad
 *    can be written down by hand. Sixty of these did not exist before this file did.
 * 3. **Every false-headed rule produces a witness with a rule id and its premises**, because
 *    "inconsistent" without a witness is a sentence a caller cannot act on.
 * 4. **The rules that cannot fire on a well-formed graph are tested with the graph that makes them
 *    fire**, and then with the graph that does not — `cls-maxqc2` and `cax-dw` in particular have a
 *    "close but not a clash" case that a happy-path test would never reach.
 */

import { describe, expect, it } from 'vitest';

import {
  DATATYPE_MAP,
  OWL2_RL_DECLARED_RULES,
  OWL2_RL_FALSE_HEADED,
  OWL2_RL_TABLE_COUNTS,
  RULES,
  materializeRl,
} from '../rl.js';
import {
  OWL,
  RDF,
  RDFS,
  XSD,
  blankFrom,
  fingerprintQuads,
  iri,
  literal,
  quadKey,
  type Quad,
  type Term,
} from '../terms.js';

const EX = 'https://example.test/';
const A = iri(`${EX}A`);
const B = iri(`${EX}B`);
const C = iri(`${EX}C`);
const P = iri(`${EX}p`);
const Q = iri(`${EX}q`);
const R = iri(`${EX}r`);
const X = iri(`${EX}x`);
const Y = iri(`${EX}y`);
const Z = iri(`${EX}z`);

const TYPE = iri(`${RDF}type`);
const FIRST = iri(`${RDF}first`);
const REST = iri(`${RDF}rest`);
const NIL = iri(`${RDF}nil`);
const SUBCLASS = iri(`${RDFS}subClassOf`);
const SUBPROPERTY = iri(`${RDFS}subPropertyOf`);
const DOMAIN = iri(`${RDFS}domain`);
const RANGE = iri(`${RDFS}range`);
const DATATYPE_CLASS = iri(`${RDFS}Datatype`);
const SAME_AS = iri(`${OWL}sameAs`);
const DIFFERENT_FROM = iri(`${OWL}differentFrom`);
const INVERSE = iri(`${OWL}inverseOf`);
const DISJOINT = iri(`${OWL}disjointWith`);
const EQUIVALENT_CLASS = iri(`${OWL}equivalentClass`);
const EQUIVALENT_PROPERTY = iri(`${OWL}equivalentProperty`);
const PROPERTY_DISJOINT = iri(`${OWL}propertyDisjointWith`);
const THING = iri(`${OWL}Thing`);
const NOTHING = iri(`${OWL}Nothing`);
const OWL_CLASS = iri(`${OWL}Class`);

const quad = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });
const typed = (s: Term, o: Term): Quad => ({ s, p: TYPE, o });
const has = (closure: readonly Quad[], wanted: Quad): boolean =>
  closure.some((entry) => quadKey(entry) === quadKey(wanted));

/**
 * Build an RDF list and return its head, with the spine quads.
 *
 * The list nodes are content-addressed (`blankFrom`) so the same list built twice is the same list,
 * which is what lets a test assert on the closure's fingerprint as well as on its members.
 */
function list(items: readonly Term[]): { readonly head: Term; readonly quads: readonly Quad[] } {
  const quads: Quad[] = [];
  let cursor: Term = NIL;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined) continue;
    const node = blankFrom('list', String(index), String(items.length));
    quads.push(quad(node, FIRST, item), quad(node, REST, cursor));
    cursor = node;
  }
  return { head: cursor, quads };
}

const kinds = (quads: readonly Quad[]): readonly string[] =>
  materializeRl(quads).inconsistencies.map((entry) => entry.ruleId);

const restrictionQuads = (args: {
  readonly some?: Term;
  readonly all?: Term;
  readonly hv?: Term;
  readonly max?: string;
  readonly maxQualified?: string;
  readonly onClass?: Term;
}): readonly Quad[] => {
  const node = blankFrom('restriction', JSON.stringify(args));
  const quads: Quad[] = [quad(node, iri(`${OWL}onProperty`), P)];
  if (args.some !== undefined) quads.push(quad(node, iri(`${OWL}someValuesFrom`), args.some));
  if (args.all !== undefined) quads.push(quad(node, iri(`${OWL}allValuesFrom`), args.all));
  if (args.hv !== undefined) quads.push(quad(node, iri(`${OWL}hasValue`), args.hv));
  if (args.max !== undefined) {
    quads.push(
      quad(node, iri(`${OWL}maxCardinality`), literal(args.max, `${XSD}nonNegativeInteger`)),
    );
  }
  if (args.maxQualified !== undefined) {
    quads.push(
      quad(
        node,
        iri(`${OWL}maxQualifiedCardinality`),
        literal(args.maxQualified, `${XSD}nonNegativeInteger`),
      ),
    );
  }
  if (args.onClass !== undefined) quads.push(quad(node, iri(`${OWL}onClass`), args.onClass));
  return quads;
};

const nodeOf = (quads: readonly Quad[]): Term => {
  const first = quads[0];
  if (first === undefined) throw new Error('empty restriction');
  return first.s;
};

describe('the rule table is the specification’s table', () => {
  it('declares 78 rules split 9/20/19/5/5/20 across Tables 4–9', () => {
    const counts = Object.values(OWL2_RL_TABLE_COUNTS);
    expect(counts).toEqual([9, 20, 19, 5, 5, 20]);
    expect(counts.reduce((total, entry) => total + entry, 0)).toBe(OWL2_RL_DECLARED_RULES);
    for (const [table, declared] of Object.entries(OWL2_RL_TABLE_COUNTS)) {
      expect(RULES.filter((rule) => rule.table === table)).toHaveLength(declared);
    }
  });

  it('implements every rule it declares, and declares every rule it implements', () => {
    expect(RULES).toHaveLength(78);
    expect(new Set(RULES.map((rule) => rule.id)).size).toBe(78);
    expect(RULES.every((rule) => rule.statement.length > 0)).toBe(true);
    expect(RULES.filter((rule) => rule.head === 'false')).toHaveLength(OWL2_RL_FALSE_HEADED);
    expect(RULES.filter((rule) => rule.head === 'triple')).toHaveLength(61);
  });

  it('reports coverage as a ratio of two counted numbers, and it is 78/78', () => {
    const closure = materializeRl([]);
    expect(closure.coverage).toEqual({
      implemented: 78,
      declared: OWL2_RL_DECLARED_RULES,
      falseHeadedImplemented: 17,
      falseHeadedDeclared: OWL2_RL_FALSE_HEADED,
    });
  });
});

describe('Table 4 — equality', () => {
  it('eq-ref makes every term the same as itself', () => {
    const closure = materializeRl([quad(X, P, Y)]);
    expect(has(closure.derived, quad(X, SAME_AS, X))).toBe(true);
    expect(has(closure.derived, quad(P, SAME_AS, P))).toBe(true);
    expect(has(closure.derived, quad(Y, SAME_AS, Y))).toBe(true);
  });

  it('eq-sym and eq-trans close identity', () => {
    const closure = materializeRl([quad(X, SAME_AS, Y), quad(Y, SAME_AS, Z)]);
    expect(has(closure.derived, quad(Y, SAME_AS, X))).toBe(true);
    expect(has(closure.derived, quad(X, SAME_AS, Z))).toBe(true);
  });

  it('eq-rep-s / eq-rep-p / eq-rep-o replace each position of a triple', () => {
    const closure = materializeRl([
      quad(X, SAME_AS, iri(`${EX}x2`)),
      quad(P, SAME_AS, iri(`${EX}p2`)),
      quad(Y, SAME_AS, iri(`${EX}y2`)),
      quad(X, P, Y),
    ]);
    expect(has(closure.derived, quad(iri(`${EX}x2`), P, Y))).toBe(true);
    expect(has(closure.derived, quad(X, iri(`${EX}p2`), Y))).toBe(true);
    expect(has(closure.derived, quad(X, P, iri(`${EX}y2`)))).toBe(true);
  });

  it('eq-diff1 reports sameAs together with differentFrom', () => {
    expect(kinds([quad(X, SAME_AS, Y), quad(X, DIFFERENT_FROM, Y)])).toContain('eq-diff1');
    expect(kinds([quad(X, SAME_AS, Y)])).not.toContain('eq-diff1');
  });

  it('eq-diff2 and eq-diff3 report a sameAs inside an AllDifferent enumeration', () => {
    const members = list([X, Y]);
    const allDifferent = blankFrom('all-different');
    for (const [predicate, ruleId] of [
      [iri(`${OWL}members`), 'eq-diff2'],
      [iri(`${OWL}distinctMembers`), 'eq-diff3'],
    ] as const) {
      const found = kinds([
        typed(allDifferent, iri(`${OWL}AllDifferent`)),
        quad(allDifferent, predicate, members.head),
        ...members.quads,
        quad(X, SAME_AS, Y),
      ]);
      expect(found).toContain(ruleId);
      // Distinct members are not a clash: the rule is about sameAs, not about being listed.
      expect(
        kinds([
          typed(allDifferent, iri(`${OWL}AllDifferent`)),
          quad(allDifferent, predicate, members.head),
          ...members.quads,
          quad(X, DIFFERENT_FROM, Y),
        ]),
      ).not.toContain(ruleId);
    }
  });
});

describe('Table 5 — property axioms', () => {
  it('prp-ap types every built-in annotation property', () => {
    const closure = materializeRl([], { axiomatic: true });
    for (const property of [`${RDFS}label`, `${RDFS}comment`, `${OWL}deprecated`]) {
      expect(has(closure.quads, typed(iri(property), iri(`${OWL}AnnotationProperty`)))).toBe(true);
    }
  });

  it('prp-dom and prp-rng type the subject and the object of a use', () => {
    const closure = materializeRl([quad(P, DOMAIN, A), quad(P, RANGE, B), quad(X, P, Y)]);
    expect(has(closure.derived, typed(X, A))).toBe(true);
    expect(has(closure.derived, typed(Y, B))).toBe(true);
  });

  it('prp-fp makes two values of a functional property the same', () => {
    const closure = materializeRl([
      typed(P, iri(`${OWL}FunctionalProperty`)),
      quad(X, P, Y),
      quad(X, P, Z),
    ]);
    expect(has(closure.derived, quad(Y, SAME_AS, Z))).toBe(true);
  });

  it('prp-ifp makes two subjects of an inverse-functional property the same', () => {
    const closure = materializeRl([
      typed(P, iri(`${OWL}InverseFunctionalProperty`)),
      quad(X, P, Y),
      quad(Z, P, Y),
    ]);
    expect(has(closure.derived, quad(X, SAME_AS, Z))).toBe(true);
  });

  it('prp-irp reports a reflexive use of an irreflexive property', () => {
    expect(kinds([typed(P, iri(`${OWL}IrreflexiveProperty`)), quad(X, P, X)])).toContain('prp-irp');
    expect(kinds([typed(P, iri(`${OWL}IrreflexiveProperty`)), quad(X, P, Y)])).not.toContain(
      'prp-irp',
    );
  });

  it('prp-symp closes a symmetric property in the other direction', () => {
    const closure = materializeRl([typed(P, iri(`${OWL}SymmetricProperty`)), quad(X, P, Y)]);
    expect(has(closure.derived, quad(Y, P, X))).toBe(true);
  });

  it('prp-asyp reports a two-way use of an asymmetric property', () => {
    const clash = [typed(P, iri(`${OWL}AsymmetricProperty`)), quad(X, P, Y), quad(Y, P, X)];
    expect(kinds(clash)).toContain('prp-asyp');
    expect(kinds([typed(P, iri(`${OWL}AsymmetricProperty`)), quad(X, P, Y)])).not.toContain(
      'prp-asyp',
    );
  });

  it('prp-trp composes a transitive property', () => {
    const closure = materializeRl([
      typed(P, iri(`${OWL}TransitiveProperty`)),
      quad(X, P, Y),
      quad(Y, P, Z),
    ]);
    expect(has(closure.derived, quad(X, P, Z))).toBe(true);
  });

  it('prp-spo1 lets a sub-property use satisfy the super-property', () => {
    const closure = materializeRl([quad(P, SUBPROPERTY, Q), quad(X, P, Y)]);
    expect(has(closure.derived, quad(X, Q, Y))).toBe(true);
  });

  it('prp-spo2 composes a property chain', () => {
    const chain = list([P, Q]);
    const closure = materializeRl([
      quad(R, iri(`${OWL}propertyChainAxiom`), chain.head),
      ...chain.quads,
      quad(X, P, Y),
      quad(Y, Q, Z),
    ]);
    expect(has(closure.derived, quad(X, R, Z))).toBe(true);
  });

  it('prp-spo2 derives nothing from a malformed chain list', () => {
    // A chain whose head has a first but no rest: a partial read would licence a conclusion from a
    // premise the graph does not state, and the closure could not tell afterwards.
    const closure = materializeRl([
      quad(R, iri(`${OWL}propertyChainAxiom`), iri(`${EX}broken`)),
      quad(iri(`${EX}broken`), FIRST, P),
      quad(X, P, Y),
    ]);
    expect(has(closure.quads, quad(X, R, Y))).toBe(false);
  });

  it('prp-eqp1 and prp-eqp2 carry a use across equivalent properties', () => {
    const closure = materializeRl([quad(P, EQUIVALENT_PROPERTY, Q), quad(X, P, Y), quad(Z, Q, X)]);
    expect(has(closure.derived, quad(X, Q, Y))).toBe(true);
    expect(has(closure.derived, quad(Z, P, X))).toBe(true);
  });

  it('prp-pdw reports a pair related by two disjoint properties', () => {
    expect(kinds([quad(P, PROPERTY_DISJOINT, Q), quad(X, P, Y), quad(X, Q, Y)])).toContain(
      'prp-pdw',
    );
    // Same two properties, different objects: not a clash.
    expect(kinds([quad(P, PROPERTY_DISJOINT, Q), quad(X, P, Y), quad(X, Q, Z)])).not.toContain(
      'prp-pdw',
    );
  });

  it('prp-adp reports two members of an AllDisjointProperties on one pair', () => {
    const members = list([P, Q]);
    const all = blankFrom('all-disjoint-properties');
    expect(
      kinds([
        typed(all, iri(`${OWL}AllDisjointProperties`)),
        quad(all, iri(`${OWL}members`), members.head),
        ...members.quads,
        quad(X, P, Y),
        quad(X, Q, Y),
      ]),
    ).toContain('prp-adp');
  });

  it('prp-inv1 and prp-inv2 follow an inverse in both directions', () => {
    const closure = materializeRl([quad(P, INVERSE, Q), quad(X, P, Y), quad(Z, Q, X)]);
    expect(has(closure.derived, quad(Y, Q, X))).toBe(true);
    expect(has(closure.derived, quad(X, P, Z))).toBe(true);
  });

  it('prp-key makes two instances that agree on every key the same', () => {
    const key = list([P]);
    const closure = materializeRl([
      quad(C, iri(`${OWL}hasKey`), key.head),
      ...key.quads,
      typed(X, C),
      quad(X, P, Z),
      typed(Y, C),
      quad(Y, P, Z),
    ]);
    expect(has(closure.derived, quad(X, SAME_AS, Y))).toBe(true);
    // A different key value is not the same individual.
    const apart = materializeRl([
      quad(C, iri(`${OWL}hasKey`), key.head),
      ...key.quads,
      typed(X, C),
      quad(X, P, Z),
      typed(Y, C),
      quad(Y, P, A),
    ]);
    expect(has(apart.derived, quad(X, SAME_AS, Y))).toBe(false);
  });

  it('prp-npa1 and prp-npa2 report a negative assertion the graph contradicts', () => {
    const assertion = blankFrom('npa');
    const base = [
      quad(assertion, iri(`${OWL}sourceIndividual`), X),
      quad(assertion, iri(`${OWL}assertionProperty`), P),
    ];
    expect(
      kinds([...base, quad(assertion, iri(`${OWL}targetIndividual`), Y), quad(X, P, Y)]),
    ).toContain('prp-npa1');
    expect(
      kinds([...base, quad(assertion, iri(`${OWL}targetIndividual`), Y), quad(X, P, Z)]),
    ).not.toContain('prp-npa1');
    expect(
      kinds([
        ...base,
        quad(assertion, iri(`${OWL}targetValue`), literal('7', `${XSD}integer`)),
        quad(X, P, literal('7', `${XSD}integer`)),
      ]),
    ).toContain('prp-npa2');
  });
});

describe('Table 6 — classes and restrictions', () => {
  it('cls-thing and cls-nothing1 type the two built-in classes', () => {
    const closure = materializeRl([], { axiomatic: true });
    expect(has(closure.quads, typed(THING, OWL_CLASS))).toBe(true);
    expect(has(closure.quads, typed(NOTHING, OWL_CLASS))).toBe(true);
  });

  it('cls-nothing2 reports an instance of owl:Nothing', () => {
    expect(kinds([typed(X, NOTHING)])).toContain('cls-nothing2');
  });

  it('cls-int1 and cls-int2 relate an intersection to its members', () => {
    const members = list([A, B]);
    const intersection = iri(`${EX}both`);
    const seed = [quad(intersection, iri(`${OWL}intersectionOf`), members.head), ...members.quads];
    const closure = materializeRl([...seed, typed(X, A), typed(X, B)]);
    expect(has(closure.derived, typed(X, intersection))).toBe(true);
    const spread = materializeRl([...seed, typed(X, intersection)]);
    expect(has(spread.derived, typed(X, A))).toBe(true);
    expect(has(spread.derived, typed(X, B))).toBe(true);
  });

  it('cls-uni promotes a member instance to the union', () => {
    const members = list([A, B]);
    const union = iri(`${EX}either`);
    const closure = materializeRl([
      quad(union, iri(`${OWL}unionOf`), members.head),
      ...members.quads,
      typed(X, A),
    ]);
    expect(has(closure.derived, typed(X, union))).toBe(true);
  });

  it('cls-com reports an instance of two complementary classes', () => {
    expect(kinds([quad(A, iri(`${OWL}complementOf`), B), typed(X, A), typed(X, B)])).toContain(
      'cls-com',
    );
    expect(kinds([quad(A, iri(`${OWL}complementOf`), B), typed(X, A)])).not.toContain('cls-com');
  });

  it('cls-svf1 is satisfied by a typed filler', () => {
    const seed = restrictionQuads({ some: B });
    const closure = materializeRl([...seed, quad(X, P, Y), typed(Y, B)]);
    expect(has(closure.derived, typed(X, nodeOf(seed)))).toBe(true);
  });

  it('cls-svf2 is satisfied by any value when the filler is owl:Thing', () => {
    const seed = restrictionQuads({ some: THING });
    const closure = materializeRl([...seed, quad(X, P, Y)]);
    expect(has(closure.derived, typed(X, nodeOf(seed)))).toBe(true);
  });

  it('cls-avf types every value of the property', () => {
    const seed = restrictionQuads({ all: B });
    const closure = materializeRl([...seed, typed(X, nodeOf(seed)), quad(X, P, Y)]);
    expect(has(closure.derived, typed(Y, B))).toBe(true);
  });

  it('cls-hv1 and cls-hv2 relate a hasValue restriction to the assertion', () => {
    const seed = restrictionQuads({ hv: Y });
    const node = nodeOf(seed);
    const forward = materializeRl([...seed, typed(X, node)]);
    expect(has(forward.derived, quad(X, P, Y))).toBe(true);
    const backward = materializeRl([...seed, quad(X, P, Y)]);
    expect(has(backward.derived, typed(X, node))).toBe(true);
  });

  it('cls-maxc1 reports any value of a maxCardinality-0 property', () => {
    const seed = restrictionQuads({ max: '0' });
    expect(kinds([...seed, typed(X, nodeOf(seed)), quad(X, P, Y)])).toContain('cls-maxc1');
    expect(kinds([...seed, typed(X, nodeOf(seed))])).not.toContain('cls-maxc1');
  });

  it('cls-maxc2 makes two values of a maxCardinality-1 property the same', () => {
    const seed = restrictionQuads({ max: '1' });
    const closure = materializeRl([...seed, typed(X, nodeOf(seed)), quad(X, P, Y), quad(X, P, Z)]);
    expect(has(closure.derived, quad(Y, SAME_AS, Z))).toBe(true);
  });

  it('cls-maxqc1 and cls-maxqc2 report a value against a maxQualifiedCardinality-0 property', () => {
    const qualified = restrictionQuads({ maxQualified: '0', onClass: B });
    expect(
      kinds([...qualified, typed(X, nodeOf(qualified)), quad(X, P, Y), typed(Y, B)]),
    ).toContain('cls-maxqc1');
    // The same value without the qualifying class is not a violation of cls-maxqc1 ...
    expect(kinds([...qualified, typed(X, nodeOf(qualified)), quad(X, P, Y)])).not.toContain(
      'cls-maxqc1',
    );
    // ... and with owl:onClass owl:Thing every value qualifies, which is cls-maxqc2.
    const anything = restrictionQuads({ maxQualified: '0', onClass: THING });
    expect(kinds([...anything, typed(X, nodeOf(anything)), quad(X, P, Y)])).toContain('cls-maxqc2');
  });

  it('cls-maxqc3 and cls-maxqc4 make two qualifying values the same', () => {
    const qualified = restrictionQuads({ maxQualified: '1', onClass: B });
    const closure = materializeRl([
      ...qualified,
      typed(X, nodeOf(qualified)),
      quad(X, P, Y),
      quad(X, P, Z),
      typed(Y, B),
      typed(Z, B),
    ]);
    expect(has(closure.derived, quad(Y, SAME_AS, Z))).toBe(true);
    // Only one of the two carries the qualifying class: no conclusion.
    const partial = materializeRl([
      ...qualified,
      typed(X, nodeOf(qualified)),
      quad(X, P, Y),
      quad(X, P, Z),
      typed(Y, B),
    ]);
    expect(has(partial.derived, quad(Y, SAME_AS, Z))).toBe(false);
    const anything = restrictionQuads({ maxQualified: '1', onClass: THING });
    const unqualified = materializeRl([
      ...anything,
      typed(X, nodeOf(anything)),
      quad(X, P, Y),
      quad(X, P, Z),
    ]);
    expect(has(unqualified.derived, quad(Y, SAME_AS, Z))).toBe(true);
  });

  it('cls-oo types every member of an enumeration', () => {
    const members = list([X, Y]);
    const enumeration = iri(`${EX}pair`);
    const closure = materializeRl([
      quad(enumeration, iri(`${OWL}oneOf`), members.head),
      ...members.quads,
    ]);
    expect(has(closure.derived, typed(X, enumeration))).toBe(true);
    expect(has(closure.derived, typed(Y, enumeration))).toBe(true);
  });
});

describe('Table 7 — class axioms', () => {
  it('cax-sco types an instance of a subclass as an instance of the superclass', () => {
    const closure = materializeRl([typed(X, A), quad(A, SUBCLASS, B)]);
    expect(has(closure.derived, typed(X, B))).toBe(true);
  });

  it('cax-eqc1 and cax-eqc2 carry an instance across equivalent classes', () => {
    const closure = materializeRl([quad(A, EQUIVALENT_CLASS, B), typed(X, A), typed(Y, B)]);
    expect(has(closure.derived, typed(X, B))).toBe(true);
    expect(has(closure.derived, typed(Y, A))).toBe(true);
  });

  it('cax-dw reports an instance of two disjoint classes', () => {
    expect(kinds([quad(A, DISJOINT, B), typed(X, A), typed(X, B)])).toContain('cax-dw');
    // An instance of only one of the two is not a clash -- and this exercises the "instance of B but
    // not of A" arm, which is different from "no instance of B at all".
    expect(kinds([quad(A, DISJOINT, B), typed(X, B)])).not.toContain('cax-dw');
  });

  it('cax-adc reports an instance shared by two members of an AllDisjointClasses', () => {
    const members = list([A, B]);
    const all = blankFrom('all-disjoint-classes');
    expect(
      kinds([
        typed(all, iri(`${OWL}AllDisjointClasses`)),
        quad(all, iri(`${OWL}members`), members.head),
        ...members.quads,
        typed(X, A),
        typed(X, B),
      ]),
    ).toContain('cax-adc');
  });
});

describe('Table 8 — datatypes', () => {
  it('dt-type1 types every datatype in the map', () => {
    const closure = materializeRl([], { axiomatic: true });
    for (const datatype of DATATYPE_MAP) {
      expect(has(closure.quads, typed(iri(datatype), DATATYPE_CLASS))).toBe(true);
    }
  });

  it('dt-type2 types a literal with its own datatype', () => {
    const seven = literal('7', `${XSD}integer`);
    const closure = materializeRl([quad(X, P, seven)]);
    expect(has(closure.derived, typed(seven, iri(`${XSD}integer`)))).toBe(true);
  });

  it('dt-eq identifies literals with the same value written differently', () => {
    const closure = materializeRl([
      quad(X, P, literal('7', `${XSD}integer`)),
      quad(Y, P, literal('007', `${XSD}integer`)),
    ]);
    expect(
      has(
        closure.derived,
        quad(literal('7', `${XSD}integer`), SAME_AS, literal('007', `${XSD}integer`)),
      ),
    ).toBe(true);
  });

  it('dt-diff separates literals with different values, and reports its own bound', () => {
    const closure = materializeRl([
      quad(X, P, literal('7', `${XSD}integer`)),
      quad(Y, P, literal('8', `${XSD}integer`)),
    ]);
    expect(
      has(
        closure.derived,
        quad(literal('7', `${XSD}integer`), DIFFERENT_FROM, literal('8', `${XSD}integer`)),
      ),
    ).toBe(true);
    expect(closure.datatypePairs.truncated).toBe(false);
  });

  it('says so when the pair bound stopped the quadratic rule', () => {
    const seed: Quad[] = [];
    for (let index = 0; index < 40; index += 1) {
      seed.push(quad(iri(`${EX}n${index}`), P, literal(String(index), `${XSD}integer`)));
    }
    const closure = materializeRl(seed, { datatypePairLimit: 10 });
    expect(closure.datatypePairs.limit).toBe(10);
    expect(closure.datatypePairs.compared).toBe(10);
    expect(closure.datatypePairs.truncated).toBe(true);
  });

  it('dt-not-type reports a literal typed with a datatype it does not have', () => {
    expect(kinds([typed(literal('7', `${XSD}integer`), iri(`${XSD}string`))])).toContain(
      'dt-not-type',
    );
    expect(kinds([typed(literal('7', `${XSD}integer`), iri(`${XSD}integer`))])).not.toContain(
      'dt-not-type',
    );
  });
});

describe('Table 9 — schema vocabulary', () => {
  it('scm-cls anchors a class to itself, to owl:Thing and from owl:Nothing', () => {
    const closure = materializeRl([typed(A, OWL_CLASS)]);
    expect(has(closure.derived, quad(A, SUBCLASS, A))).toBe(true);
    expect(has(closure.derived, quad(A, EQUIVALENT_CLASS, A))).toBe(true);
    expect(has(closure.derived, quad(A, SUBCLASS, THING))).toBe(true);
    expect(has(closure.derived, quad(NOTHING, SUBCLASS, A))).toBe(true);
  });

  it('scm-sco composes subsumption', () => {
    const closure = materializeRl([quad(A, SUBCLASS, B), quad(B, SUBCLASS, C)]);
    expect(has(closure.derived, quad(A, SUBCLASS, C))).toBe(true);
  });

  it('scm-eqc1 and scm-eqc2 turn equivalence into subsumption and back', () => {
    const forward = materializeRl([quad(A, EQUIVALENT_CLASS, B)]);
    expect(has(forward.derived, quad(A, SUBCLASS, B))).toBe(true);
    expect(has(forward.derived, quad(B, SUBCLASS, A))).toBe(true);
    const backward = materializeRl([quad(A, SUBCLASS, B), quad(B, SUBCLASS, A)]);
    expect(has(backward.derived, quad(A, EQUIVALENT_CLASS, B))).toBe(true);
  });

  it('scm-op and scm-dp make a declared property its own sub-property', () => {
    for (const kind of [`${OWL}ObjectProperty`, `${OWL}DatatypeProperty`]) {
      const closure = materializeRl([typed(P, iri(kind))]);
      expect(has(closure.derived, quad(P, SUBPROPERTY, P))).toBe(true);
      expect(has(closure.derived, quad(P, EQUIVALENT_PROPERTY, P))).toBe(true);
    }
  });

  it('scm-spo composes sub-properties', () => {
    const closure = materializeRl([quad(P, SUBPROPERTY, Q), quad(Q, SUBPROPERTY, R)]);
    expect(has(closure.derived, quad(P, SUBPROPERTY, R))).toBe(true);
  });

  it('scm-eqp1 and scm-eqp2 relate equivalence and sub-property', () => {
    const forward = materializeRl([quad(P, EQUIVALENT_PROPERTY, Q)]);
    expect(has(forward.derived, quad(P, SUBPROPERTY, Q))).toBe(true);
    expect(has(forward.derived, quad(Q, SUBPROPERTY, P))).toBe(true);
    const backward = materializeRl([quad(P, SUBPROPERTY, Q), quad(Q, SUBPROPERTY, P)]);
    expect(has(backward.derived, quad(P, EQUIVALENT_PROPERTY, Q))).toBe(true);
  });

  it('scm-dom1 / scm-rng1 lift a declaration up the class hierarchy', () => {
    const closure = materializeRl([quad(P, DOMAIN, A), quad(P, RANGE, A), quad(A, SUBCLASS, B)]);
    expect(has(closure.derived, quad(P, DOMAIN, B))).toBe(true);
    expect(has(closure.derived, quad(P, RANGE, B))).toBe(true);
  });

  it('scm-dom2 / scm-rng2 push a declaration down the property hierarchy', () => {
    const closure = materializeRl([quad(P, DOMAIN, A), quad(P, RANGE, B), quad(Q, SUBPROPERTY, P)]);
    expect(has(closure.derived, quad(Q, DOMAIN, A))).toBe(true);
    expect(has(closure.derived, quad(Q, RANGE, B))).toBe(true);
  });

  it('scm-hv orders two hasValue restrictions on related properties', () => {
    const narrow = blankFrom('hv-narrow');
    const wide = blankFrom('hv-wide');
    const closure = materializeRl([
      quad(narrow, iri(`${OWL}hasValue`), X),
      quad(narrow, iri(`${OWL}onProperty`), P),
      quad(wide, iri(`${OWL}hasValue`), X),
      quad(wide, iri(`${OWL}onProperty`), Q),
      quad(P, SUBPROPERTY, Q),
    ]);
    expect(has(closure.derived, quad(narrow, SUBCLASS, wide))).toBe(true);
  });

  it('scm-svf1 and scm-svf2 order two someValuesFrom restrictions', () => {
    const narrow = blankFrom('svf-narrow');
    const wide = blankFrom('svf-wide');
    const byFiller = materializeRl([
      quad(narrow, iri(`${OWL}someValuesFrom`), A),
      quad(narrow, iri(`${OWL}onProperty`), P),
      quad(wide, iri(`${OWL}someValuesFrom`), B),
      quad(wide, iri(`${OWL}onProperty`), P),
      quad(A, SUBCLASS, B),
    ]);
    expect(has(byFiller.derived, quad(narrow, SUBCLASS, wide))).toBe(true);
    const byProperty = materializeRl([
      quad(narrow, iri(`${OWL}someValuesFrom`), A),
      quad(narrow, iri(`${OWL}onProperty`), P),
      quad(wide, iri(`${OWL}someValuesFrom`), A),
      quad(wide, iri(`${OWL}onProperty`), Q),
      quad(P, SUBPROPERTY, Q),
    ]);
    expect(has(byProperty.derived, quad(narrow, SUBCLASS, wide))).toBe(true);
  });

  it('scm-avf1 and scm-avf2 order two allValuesFrom restrictions, in opposite directions', () => {
    const narrow = blankFrom('avf-narrow');
    const wide = blankFrom('avf-wide');
    const byFiller = materializeRl([
      quad(narrow, iri(`${OWL}allValuesFrom`), A),
      quad(narrow, iri(`${OWL}onProperty`), P),
      quad(wide, iri(`${OWL}allValuesFrom`), B),
      quad(wide, iri(`${OWL}onProperty`), P),
      quad(A, SUBCLASS, B),
    ]);
    expect(has(byFiller.derived, quad(narrow, SUBCLASS, wide))).toBe(true);
    // scm-avf2: the WIDER property's restriction is the subclass -- the opposite of scm-svf2.
    const byProperty = materializeRl([
      quad(narrow, iri(`${OWL}allValuesFrom`), A),
      quad(narrow, iri(`${OWL}onProperty`), P),
      quad(wide, iri(`${OWL}allValuesFrom`), A),
      quad(wide, iri(`${OWL}onProperty`), Q),
      quad(P, SUBPROPERTY, Q),
    ]);
    expect(has(byProperty.derived, quad(wide, SUBCLASS, narrow))).toBe(true);
  });

  it('scm-int and scm-uni relate a class expression to its members', () => {
    const members = list([A, B]);
    const intersection = iri(`${EX}both`);
    const union = iri(`${EX}either`);
    const closure = materializeRl([
      quad(intersection, iri(`${OWL}intersectionOf`), members.head),
      quad(union, iri(`${OWL}unionOf`), members.head),
      ...members.quads,
    ]);
    expect(has(closure.derived, quad(intersection, SUBCLASS, A))).toBe(true);
    expect(has(closure.derived, quad(intersection, SUBCLASS, B))).toBe(true);
    expect(has(closure.derived, quad(A, SUBCLASS, union))).toBe(true);
    expect(has(closure.derived, quad(B, SUBCLASS, union))).toBe(true);
  });
});

describe('the closure as a value', () => {
  it('reaches a fixpoint and reports the iteration count', () => {
    const closure = materializeRl([quad(A, SUBCLASS, B), quad(B, SUBCLASS, C)]);
    expect(closure.reachedFixpoint).toBe(true);
    expect(closure.iterations).toBeGreaterThanOrEqual(2);
  });

  it('reports an unreached fixpoint rather than throwing when the cap is hit', () => {
    const chain = [
      quad(A, SUBCLASS, B),
      quad(B, SUBCLASS, C),
      quad(C, SUBCLASS, iri(`${EX}D`)),
      quad(iri(`${EX}D`), SUBCLASS, iri(`${EX}E`)),
    ];
    const closure = materializeRl(chain, { maxIterations: 1 });
    expect(closure.reachedFixpoint).toBe(false);
    expect(closure.iterations).toBe(1);
  });

  it('excludes the seed from derived and is independent of input order', () => {
    const seed = [quad(A, SUBCLASS, B), quad(B, SUBCLASS, C)];
    const closure = materializeRl(seed);
    const repeatsSeed = (entry: Quad): boolean =>
      seed.some((given) => quadKey(given) === quadKey(entry));
    expect(closure.derived.some(repeatsSeed)).toBe(false);
    const reversed = materializeRl([...seed].reverse());
    expect(reversed.fingerprint).toBe(closure.fingerprint);
    expect(fingerprintQuads(reversed.quads)).toBe(closure.fingerprint);
  });

  it('leaves an empty graph empty by default, and emits the axiomatic core on request', () => {
    const bare = materializeRl([]);
    expect(bare.quads).toEqual([]);
    expect(bare.derived).toEqual([]);
    expect(bare.reachedFixpoint).toBe(true);
    expect(bare.inconsistencies).toEqual([]);
    // The profile's own vocabulary is 74 quads of bookkeeping; a caller asks for it explicitly.
    const withAxioms = materializeRl([], { axiomatic: true });
    expect(withAxioms.quads.length).toBeGreaterThan(70);
    expect(has(withAxioms.quads, typed(THING, OWL_CLASS))).toBe(true);
  });

  it('carries the premises that produced a witness', () => {
    const closure = materializeRl([quad(X, SAME_AS, Y), quad(X, DIFFERENT_FROM, Y)]);
    const witness = closure.inconsistencies.find((entry) => entry.ruleId === 'eq-diff1');
    expect(witness?.quads).toHaveLength(2);
  });

  it('reports one witness per rule id at most once per premise pair', () => {
    const closure = materializeRl([
      quad(A, DISJOINT, B),
      typed(X, A),
      typed(X, B),
      typed(Y, A),
      typed(Y, B),
    ]);
    const clashes = closure.inconsistencies.filter((entry) => entry.ruleId === 'cax-dw');
    expect(clashes).toHaveLength(2);
    for (const clash of clashes) expect(clash.quads.length).toBeGreaterThan(1);
  });
});

/**
 * Every guard in the table has a graph that reaches it and a graph that does not.
 *
 * These are not padding for a coverage number: each one is a way a rule can silently do nothing.
 * A `readList` that returns a partial list, a cardinality literal that does not parse, an
 * `owl:onClass` that is missing — all three produce the same observable closure as "the graph is
 * consistent", which is the failure mode this whole file exists to make impossible.
 */
describe('guards and boundaries', () => {
  const broken = (label: string): readonly Quad[] => [quad(blankFrom('broken', label), FIRST, A)];

  it('compares boolean literals by their value, and declines one it cannot read', () => {
    const yes = literal('true', `${XSD}boolean`);
    const one = literal('1', `${XSD}boolean`);
    const no = literal('false', `${XSD}boolean`);
    const zero = literal('0', `${XSD}boolean`);
    const maybe = literal('maybe', `${XSD}boolean`);
    const closure = materializeRl([
      quad(X, P, yes),
      quad(Y, P, one),
      quad(Z, P, no),
      quad(A, P, zero),
      quad(B, P, maybe),
    ]);
    expect(has(closure.derived, quad(yes, SAME_AS, one))).toBe(true);
    expect(has(closure.derived, quad(no, SAME_AS, zero))).toBe(true);
    // An unreadable lexical form is not a value, so it is neither the same as nor different from
    // anything: the rule declines rather than guessing.
    expect(has(closure.derived, quad(maybe, SAME_AS, yes))).toBe(false);
    expect(has(closure.derived, quad(maybe, DIFFERENT_FROM, yes))).toBe(false);
  });

  it('reads a numeric lexical form as a value, and a broken one as nothing', () => {
    const closure = materializeRl([
      quad(X, P, literal('7', `${XSD}integer`)),
      quad(Y, P, literal('not-a-number', `${XSD}integer`)),
      quad(Z, P, literal('alpha')),
      quad(A, P, literal('beta')),
    ]);
    // Two pairs: one integer pair and one string pair. Values of different datatypes are never
    // compared, which is why the count is not the number of literal pairs.
    expect(closure.datatypePairs.compared).toBe(2);
    expect(
      has(
        closure.derived,
        quad(
          literal('7', `${XSD}integer`),
          DIFFERENT_FROM,
          literal('not-a-number', `${XSD}integer`),
        ),
      ),
    ).toBe(false);
    // A string's lexical form is its value, so two of them differ for a reason rather than by
    // default.
    expect(has(closure.derived, quad(literal('alpha'), DIFFERENT_FROM, literal('beta')))).toBe(
      true,
    );
  });

  it('leaves two literals of an undeclared datatype incomparable', () => {
    const closure = materializeRl([
      quad(X, P, literal('aa', `${XSD}hexBinary`)),
      quad(Y, P, literal('bb', `${XSD}hexBinary`)),
    ]);
    expect(closure.datatypePairs.compared).toBe(0);
  });

  it('treats a cardinality literal it cannot read as an absent premise', () => {
    const unreadable = blankFrom('cardinality', 'text');
    const negative = blankFrom('cardinality', 'negative');
    const seed = [
      quad(unreadable, iri(`${OWL}onProperty`), P),
      quad(unreadable, iri(`${OWL}maxCardinality`), literal('one', `${XSD}string`)),
      quad(negative, iri(`${OWL}onProperty`), P),
      quad(negative, iri(`${OWL}maxCardinality`), literal('-1', `${XSD}nonNegativeInteger`)),
      typed(X, unreadable),
      typed(X, negative),
      quad(X, P, Y),
    ];
    const found = kinds(seed);
    expect(found).not.toContain('cls-maxc1');
  });

  it('stops at the list limit rather than reading a partial list', () => {
    const members = list([A, B]);
    const enumeration = iri(`${EX}pair`);
    const closure = materializeRl(
      [quad(enumeration, iri(`${OWL}oneOf`), members.head), ...members.quads],
      { listLimit: 1 },
    );
    expect(has(closure.quads, typed(A, enumeration))).toBe(false);
  });

  it('derives nothing from a list whose head has no rest', () => {
    const intersection = iri(`${EX}both`);
    const union = iri(`${EX}either`);
    const enumeration = iri(`${EX}pair`);
    const seed = [
      quad(intersection, iri(`${OWL}intersectionOf`), blankFrom('broken', 'intersection')),
      quad(union, iri(`${OWL}unionOf`), blankFrom('broken', 'union')),
      quad(enumeration, iri(`${OWL}oneOf`), blankFrom('broken', 'oneOf')),
      ...broken('intersection'),
      ...broken('union'),
      ...broken('oneOf'),
      typed(X, A),
    ];
    const closure = materializeRl(seed);
    expect(has(closure.quads, typed(X, intersection))).toBe(false);
    expect(has(closure.quads, typed(X, union))).toBe(false);
    expect(has(closure.quads, typed(A, enumeration))).toBe(false);
  });

  it('declines an intersection with no members', () => {
    const intersection = iri(`${EX}both`);
    const closure = materializeRl([
      quad(intersection, iri(`${OWL}intersectionOf`), NIL),
      typed(X, A),
    ]);
    expect(has(closure.quads, typed(X, intersection))).toBe(false);
  });

  it('declines an intersection the subject does not fully satisfy', () => {
    const members = list([A, B]);
    const intersection = iri(`${EX}both`);
    const closure = materializeRl([
      quad(intersection, iri(`${OWL}intersectionOf`), members.head),
      ...members.quads,
      typed(X, A),
    ]);
    expect(has(closure.quads, typed(X, intersection))).toBe(false);
  });

  it('declines a someValuesFrom whose filler the value does not carry', () => {
    const seed = restrictionQuads({ some: B });
    const closure = materializeRl([...seed, quad(X, P, Y)]);
    expect(has(closure.quads, typed(X, nodeOf(seed)))).toBe(false);
  });

  it('declines a qualified cardinality with no owl:onClass, and one with two', () => {
    const missing = blankFrom('maxqc', 'missing');
    const doubled = blankFrom('maxqc', 'doubled');
    const seed = [
      quad(missing, iri(`${OWL}onProperty`), P),
      quad(missing, iri(`${OWL}maxQualifiedCardinality`), literal('1', `${XSD}nonNegativeInteger`)),
      quad(doubled, iri(`${OWL}onProperty`), P),
      quad(doubled, iri(`${OWL}maxQualifiedCardinality`), literal('1', `${XSD}nonNegativeInteger`)),
      quad(doubled, iri(`${OWL}onClass`), A),
      quad(doubled, iri(`${OWL}onClass`), B),
      typed(X, missing),
      typed(X, doubled),
      quad(X, P, Y),
      quad(X, P, Z),
    ];
    const closure = materializeRl(seed);
    expect(has(closure.quads, quad(Y, SAME_AS, Z))).toBe(false);
  });

  it('declines a key with no properties', () => {
    const closure = materializeRl([quad(C, iri(`${OWL}hasKey`), NIL), typed(X, C), typed(Y, C)]);
    expect(has(closure.quads, quad(X, SAME_AS, Y))).toBe(false);
  });

  it('stops a chain that runs out of links', () => {
    const chain = list([P, Q]);
    const closure = materializeRl([
      quad(R, iri(`${OWL}propertyChainAxiom`), chain.head),
      ...chain.quads,
      quad(X, P, Y),
    ]);
    expect(has(closure.quads, quad(X, R, Z))).toBe(false);
  });

  it('declines an AllDifferent whose members list cannot be read', () => {
    const all = blankFrom('alldifferent', 'broken');
    const found = kinds([
      typed(all, iri(`${OWL}AllDifferent`)),
      quad(all, iri(`${OWL}members`), blankFrom('broken', 'members')),
      ...broken('members'),
      quad(X, SAME_AS, Y),
    ]);
    expect(found).not.toContain('eq-diff2');
  });

  it('declines an AllDisjointProperties whose list cannot be read', () => {
    const all = blankFrom('alldisjoint', 'broken');
    const found = kinds([
      typed(all, iri(`${OWL}AllDisjointProperties`)),
      quad(all, iri(`${OWL}members`), blankFrom('broken', 'properties')),
      ...broken('properties'),
      quad(X, P, Y),
      quad(X, Q, Y),
    ]);
    expect(found).not.toContain('prp-adp');
  });

  it('declines a negative assertion with no assertion property', () => {
    const assertion = blankFrom('npa', 'missing-property');
    const found = kinds([
      quad(assertion, iri(`${OWL}sourceIndividual`), X),
      quad(assertion, iri(`${OWL}targetIndividual`), Y),
      quad(X, P, Y),
    ]);
    expect(found).not.toContain('prp-npa1');
  });

  it('declines a cardinality restriction with no owl:onProperty', () => {
    const unscripted = blankFrom('cardinality', 'no-property');
    const unscriptedQualified = blankFrom('qualified', 'no-property');
    const found = kinds([
      quad(unscripted, iri(`${OWL}maxCardinality`), literal('0', `${XSD}nonNegativeInteger`)),
      typed(X, unscripted),
      quad(
        unscriptedQualified,
        iri(`${OWL}maxQualifiedCardinality`),
        literal('0', `${XSD}nonNegativeInteger`),
      ),
      quad(unscriptedQualified, iri(`${OWL}onClass`), B),
      typed(X, unscriptedQualified),
      quad(X, P, Y),
    ]);
    expect(found).not.toContain('cls-maxc1');
    expect(found).not.toContain('cls-maxqc1');
  });

  it('declines a qualified cardinality with no qualifying class', () => {
    const unscripted = blankFrom('qualified', 'no-class');
    const found = kinds([
      quad(unscripted, iri(`${OWL}onProperty`), P),
      quad(
        unscripted,
        iri(`${OWL}maxQualifiedCardinality`),
        literal('0', `${XSD}nonNegativeInteger`),
      ),
      typed(X, unscripted),
      quad(X, P, Y),
    ]);
    expect(found).not.toContain('cls-maxqc1');
    expect(found).not.toContain('cls-maxqc2');
  });

  it('declines an AllDisjointClasses whose list cannot be read or whose members share nothing', () => {
    const unreadable = blankFrom('adc', 'broken');
    const apart = blankFrom('adc', 'apart');
    const members = list([A, B]);
    const found = kinds([
      typed(unreadable, iri(`${OWL}AllDisjointClasses`)),
      quad(unreadable, iri(`${OWL}members`), blankFrom('broken', 'classes')),
      ...broken('classes'),
      typed(apart, iri(`${OWL}AllDisjointClasses`)),
      quad(apart, iri(`${OWL}members`), members.head),
      ...members.quads,
      typed(X, A),
    ]);
    expect(found).not.toContain('cax-adc');
  });

  it('declines dt-not-type for a subject that is not a literal and for a non-datatype', () => {
    expect(kinds([typed(X, iri(`${XSD}string`))])).not.toContain('dt-not-type');
    expect(kinds([typed(literal('7', `${XSD}integer`), iri(`${EX}Person`))])).not.toContain(
      'dt-not-type',
    );
  });
});
