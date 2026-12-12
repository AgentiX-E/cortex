/**
 * Eighteen rules, two kinds of head, and the arithmetic that refuses to round up.
 *
 * Three things are asserted that a "reasoner works" test would miss:
 *
 * 1. **Each triple-producing rule derives the quad the specification names**, in one seed graph small
 *    enough that the expected closure can be written down by hand.
 * 2. **Each false-headed rule produces a witness with a rule id**, because "inconsistent" without a
 *    witness is a sentence a caller cannot act on — and because a reasoner that reports 100% of the
 *    triple rules while being unable to detect a contradiction is a reasoner that will be trusted
 *    where it is blind.
 * 3. **The coverage denominator is the specification's 78, not the length of the table.** A test that
 *    asserted `implemented === RULES.length` would pass for a table of one rule.
 */

import { describe, expect, it } from 'vitest';

import { OWL2_RL_DECLARED_RULES, OWL2_RL_FALSE_HEADED, RULES, materializeRl } from '../rl.js';
import { OWL, RDF, RDFS, fingerprintQuads, iri, quadKey, type Quad } from '../terms.js';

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
const SUBCLASS = iri(`${RDFS}subClassOf`);
const SUBPROPERTY = iri(`${RDFS}subPropertyOf`);
const DOMAIN = iri(`${RDFS}domain`);
const RANGE = iri(`${RDFS}range`);
const SAME_AS = iri(`${OWL}sameAs`);
const DIFFERENT_FROM = iri(`${OWL}differentFrom`);
const INVERSE = iri(`${OWL}inverseOf`);
const DISJOINT = iri(`${OWL}disjointWith`);

const quad = (s: typeof X, p: typeof P, o: typeof X): Quad => ({ s, p, o });
const typed = (s: typeof X, o: typeof A): Quad => ({ s, p: TYPE, o });
// Structural, not by identity: the seed terms in a test are their own objects, so an identity
// comparison would report every derivation as missing while the reasoner was right.
const has = (closure: readonly Quad[], wanted: Quad): boolean =>
  closure.some((entry) => quadKey(entry) === quadKey(wanted));

describe('triple-producing rules', () => {
  it('scm-sco composes subsumption', () => {
    const closure = materializeRl([quad(A, SUBCLASS, B), quad(B, SUBCLASS, C)]);
    expect(has(closure.derived, quad(A, SUBCLASS, C))).toBe(true);
  });

  it('cax-sco types an instance of a subclass as an instance of the superclass', () => {
    const closure = materializeRl([typed(X, A), quad(A, SUBCLASS, B)]);
    expect(has(closure.derived, typed(X, B))).toBe(true);
  });

  it('scm-spo composes sub-properties', () => {
    const closure = materializeRl([quad(P, SUBPROPERTY, Q), quad(Q, SUBPROPERTY, R)]);
    expect(has(closure.derived, quad(P, SUBPROPERTY, R))).toBe(true);
  });

  it('scm-dom1 and scm-rng1 lift a declaration up the class hierarchy', () => {
    const closure = materializeRl([quad(P, DOMAIN, A), quad(P, RANGE, A), quad(A, SUBCLASS, B)]);
    expect(has(closure.derived, quad(P, DOMAIN, B))).toBe(true);
    expect(has(closure.derived, quad(P, RANGE, B))).toBe(true);
  });

  it('prp-dom and prp-rng type the subject and the object of a use', () => {
    const closure = materializeRl([quad(P, DOMAIN, A), quad(P, RANGE, B), quad(X, P, Y)]);
    expect(has(closure.derived, typed(X, A))).toBe(true);
    expect(has(closure.derived, typed(Y, B))).toBe(true);
  });

  it('prp-symp closes a symmetric property in the other direction', () => {
    const closure = materializeRl([typed(P, iri(`${OWL}SymmetricProperty`)), quad(X, P, Y)]);
    expect(has(closure.derived, quad(Y, P, X))).toBe(true);
  });

  it('prp-trp composes a transitive property', () => {
    const closure = materializeRl([
      typed(P, iri(`${OWL}TransitiveProperty`)),
      quad(X, P, Y),
      quad(Y, P, Z),
    ]);
    expect(has(closure.derived, quad(X, P, Z))).toBe(true);
  });

  it('prp-inv1 and prp-inv2 follow an inverse in both directions', () => {
    const closure = materializeRl([quad(P, INVERSE, Q), quad(X, P, Y), quad(Z, Q, X)]);
    expect(has(closure.derived, quad(Y, Q, X))).toBe(true);
    expect(has(closure.derived, quad(X, P, Z))).toBe(true);
  });

  it('eq-sym and eq-trans close identity', () => {
    const closure = materializeRl([quad(X, SAME_AS, Y), quad(Y, SAME_AS, Z)]);
    expect(has(closure.derived, quad(Y, SAME_AS, X))).toBe(true);
    expect(has(closure.derived, quad(X, SAME_AS, Z))).toBe(true);
  });
});

describe('false-headed rules', () => {
  const kinds = (quads: readonly Quad[]): readonly string[] =>
    materializeRl(quads).inconsistencies.map((entry) => entry.ruleId);

  it('eq-diff1 reports sameAs together with differentFrom', () => {
    expect(kinds([quad(X, SAME_AS, Y), quad(X, DIFFERENT_FROM, Y)])).toContain('eq-diff1');
    // Without the second quad there is nothing to report: the rule is not "sameAs is suspicious".
    expect(kinds([quad(X, SAME_AS, Y)])).not.toContain('eq-diff1');
  });

  it('prp-irp reports a reflexive use of an irreflexive property', () => {
    expect(kinds([typed(P, iri(`${OWL}IrreflexiveProperty`)), quad(X, P, X)])).toContain('prp-irp');
    expect(kinds([typed(P, iri(`${OWL}IrreflexiveProperty`)), quad(X, P, Y)])).not.toContain(
      'prp-irp',
    );
  });

  it('prp-asyp reports a two-way use of an asymmetric property', () => {
    const clash = [typed(P, iri(`${OWL}AsymmetricProperty`)), quad(X, P, Y), quad(Y, P, X)];
    expect(kinds(clash)).toContain('prp-asyp');
    expect(kinds([typed(P, iri(`${OWL}AsymmetricProperty`)), quad(X, P, Y)])).not.toContain(
      'prp-asyp',
    );
  });

  it('cax-dw reports an instance of two disjoint classes', () => {
    const clash = [quad(A, DISJOINT, B), typed(X, A), typed(X, B)];
    expect(kinds(clash)).toContain('cax-dw');
    // An instance of only one of the two classes is not a clash -- and this is the case that
    // exercises the "instance of D but not of C" arm, which is different from "no instance of D".
    expect(kinds([quad(A, DISJOINT, B), typed(X, B)])).not.toContain('cax-dw');
    expect(kinds([quad(A, DISJOINT, B), typed(X, A)])).not.toContain('cax-dw');
  });

  it('cls-nothing2 reports an instance of owl:Nothing', () => {
    expect(kinds([typed(X, iri(`${OWL}Nothing`))])).toContain('cls-nothing2');
  });

  it('carries the premises that produced the witness', () => {
    const closure = materializeRl([quad(X, SAME_AS, Y), quad(X, DIFFERENT_FROM, Y)]);
    const witness = closure.inconsistencies.find((entry) => entry.ruleId === 'eq-diff1');
    expect(witness?.quads).toHaveLength(2);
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

  it('leaves an empty graph empty and still reports a fixpoint', () => {
    const closure = materializeRl([]);
    expect(closure.quads).toEqual([]);
    expect(closure.derived).toEqual([]);
    expect(closure.reachedFixpoint).toBe(true);
    expect(closure.inconsistencies).toEqual([]);
  });
});

describe('coverage arithmetic', () => {
  it('counts the specification’s denominator, not the table’s', () => {
    const closure = materializeRl([]);
    expect(closure.coverage.declared).toBe(OWL2_RL_DECLARED_RULES);
    expect(closure.coverage.declared).toBe(78);
    expect(closure.coverage.implemented).toBe(RULES.length);
    expect(closure.coverage.implemented).toBe(18);
  });

  it('counts false-headed rules apart from triple-producing ones', () => {
    const closure = materializeRl([]);
    expect(closure.coverage.falseHeadedDeclared).toBe(OWL2_RL_FALSE_HEADED);
    expect(closure.coverage.falseHeadedDeclared).toBe(17);
    expect(closure.coverage.falseHeadedImplemented).toBe(5);
    expect(closure.coverage.falseHeadedImplemented).toBeLessThan(
      closure.coverage.falseHeadedDeclared,
    );
  });

  it('declares a table and a head for every implemented rule', () => {
    const ids = RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(RULES.every((rule) => rule.statement.length > 0)).toBe(true);
    expect(RULES.filter((rule) => rule.head === 'triple')).toHaveLength(13);
    expect(RULES.filter((rule) => rule.head === 'false')).toHaveLength(5);
  });
});
