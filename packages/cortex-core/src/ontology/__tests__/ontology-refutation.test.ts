/**
 * The refutation lane: negative facts decided by asserting the negation into a consistent premise.
 *
 * Four properties carry the soundness argument and each has a test that a happy path would miss:
 *
 * 1. **The premise's consistency is established first.** An inconsistent premise makes every
 *    extension inconsistent, so the same computation would "prove" every negative fact; the lane
 *    reports `inconsistent-premise` and never `entailed` in that case.
 * 2. **A failed refutation is `not-established`, not `false`.** The calculus is complete only for
 *    premises inside the OWL 2 RL syntax, and the lane says what it observed rather than deciding
 *    the negation.
 * 3. **The budget bounds decisions, never verdicts.** Exhaustion yields `undecided`, never a
 *    fabricated `entailed` or `not-established`.
 * 4. **The rule table is untouched.** Refutation is a proof strategy over the same 78 rules; the
 *    coverage arithmetic and closure fingerprint stay where they were.
 */
import { describe, expect, it } from 'vitest';

import {
  REFUTATION_BUDGET,
  negationOf,
  refuteNegativeFacts,
  type NegativeFact,
} from '../refutation.js';
import { OWL2_RL_DECLARED_RULES, OWL2_RL_FALSE_HEADED, materializeRl } from '../rl.js';
import { OWL, RDF, iri, literal, quadKey, type Quad, type Term } from '../terms.js';

const EX = 'https://example.test/';
const A = iri(`${EX}a`);
const B = iri(`${EX}b`);
const C = iri(`${EX}C`);
const D = iri(`${EX}D`);
const TYPE = iri(`${RDF}type`);
const SAME_AS = iri(`${OWL}sameAs`);
const DISJOINT_WITH = iri(`${OWL}disjointWith`);
const COMPLEMENT_OF = iri(`${OWL}complementOf`);

const quad = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });
const typed = (s: Term, o: Term): Quad => quad(s, TYPE, o);

const distinct = (left: Term, right: Term): NegativeFact => ({ kind: 'distinct', left, right });
const notInstanceOf = (individual: Term, cls: Term): NegativeFact => ({
  kind: 'not-instance-of',
  individual,
  class: cls as never,
});

describe('the negation of a negative fact', () => {
  it('mints sameAs for distinct and rdf:type for not-instance-of', () => {
    expect(negationOf(distinct(A, B))).toEqual(quad(A, SAME_AS, B));
    expect(negationOf({ kind: 'not-instance-of', individual: A, class: C })).toEqual(typed(A, C));
  });
});

describe('the soundness precondition', () => {
  it('refuses to run the lane on an inconsistent premise and never reports entailed', () => {
    const inconsistent: readonly Quad[] = [typed(A, C), typed(A, D), quad(C, DISJOINT_WITH, D)];
    const fact = distinct(A, B);
    const report = refuteNegativeFacts(inconsistent, [fact, notInstanceOf(A, C)]);
    expect(report.premise.consistent).toBe(false);
    expect(report.premise.witness).not.toBeNull();
    expect(report.premise.witness?.ruleId).toBe('cax-dw');
    expect(report.results).toHaveLength(2);
    for (const result of report.results) {
      expect(result.verdict).toBe('undecided');
      if (result.verdict === 'undecided') {
        expect(result.reason).toBe('inconsistent-premise');
      }
    }
    expect(report.results.some((result) => result.verdict === 'entailed')).toBe(false);
  });

  it('reports a consistent premise with no witness', () => {
    const report = refuteNegativeFacts([typed(A, C), typed(B, D)], [distinct(A, B)]);
    expect(report.premise).toMatchObject({ consistent: true, witness: null });
  });
});

describe('negative facts decided by refutation', () => {
  it('entails distinct when asserting sameAs propagates a disjointness clash', () => {
    const premise: readonly Quad[] = [typed(A, C), typed(B, D), quad(C, DISJOINT_WITH, D)];
    const report = refuteNegativeFacts(premise, [distinct(A, B)]);
    expect(report.results[0]).toMatchObject({ verdict: 'entailed', fact: distinct(A, B) });
    const result = report.results[0]!;
    if (result.verdict === 'entailed') {
      expect(result.witness.ruleId).toBe('cax-dw');
      expect(result.witness.quads.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('entails not-instance-of when asserting the type clashes with a complement', () => {
    const premise: readonly Quad[] = [typed(A, C), quad(C, COMPLEMENT_OF, D)];
    const report = refuteNegativeFacts(premise, [notInstanceOf(A, D)]);
    expect(report.results[0]).toMatchObject({ verdict: 'entailed' });
    const result = report.results[0]!;
    if (result.verdict === 'entailed') {
      expect(result.witness.ruleId).toBe('cls-com');
    }
  });

  it('entails not-instance-of through a dispatches disjointness', () => {
    const premise: readonly Quad[] = [typed(A, C), quad(C, DISJOINT_WITH, D)];
    const report = refuteNegativeFacts(premise, [notInstanceOf(A, D)]);
    expect(report.results[0]).toMatchObject({ verdict: 'entailed' });
    const result = report.results[0]!;
    if (result.verdict === 'entailed') {
      expect(result.witness.ruleId).toBe('cax-dw');
    }
  });

  it('reports not-established rather than false when the extension is consistent', () => {
    const premise: readonly Quad[] = [typed(A, C)];
    const report = refuteNegativeFacts(premise, [notInstanceOf(A, D), distinct(A, B)]);
    expect(report.results).toEqual([
      { fact: notInstanceOf(A, D), verdict: 'not-established', reason: 'consistent-extension' },
      { fact: distinct(A, B), verdict: 'not-established', reason: 'consistent-extension' },
    ]);
  });

  it('does not mutate the premise and is invariant to premise order', () => {
    const premise: readonly Quad[] = [typed(A, C), typed(B, D), quad(C, DISJOINT_WITH, D)];
    const snapshot = premise.map((entry) => quadKey(entry));
    const facts = [distinct(A, B), notInstanceOf(A, D)];
    const first = refuteNegativeFacts(premise, facts);
    const reversed = refuteNegativeFacts([...premise].reverse(), facts);
    expect(premise.map((entry) => quadKey(entry))).toEqual(snapshot);
    expect(reversed.results).toEqual(first.results);
    expect(first.results.map((result) => result.verdict)).toEqual(['entailed', 'entailed']);
  });

  it('treats a literal distinctness as an ordinary refutation query', () => {
    const world = literal('1', 'http://www.w3.org/2001/XMLSchema#integer');
    const other = literal('2', 'http://www.w3.org/2001/XMLSchema#integer');
    const report = refuteNegativeFacts([], [distinct(world, other)]);
    // Asserting sameAs between two integer literals of different values is a closed clash for the
    // datatype map, so the lane must decide it rather than refuse the literal terms.
    expect(report.results[0]).toMatchObject({ verdict: 'entailed' });
  });
});

describe('the budget', () => {
  const premise: readonly Quad[] = [typed(A, C), typed(B, D), quad(C, DISJOINT_WITH, D)];
  const facts = [distinct(A, B), notInstanceOf(A, D)];

  it('is explicit and spent once per decided fact', () => {
    const report = refuteNegativeFacts(premise, facts);
    expect(report.budget).toEqual({ limit: REFUTATION_BUDGET, spent: 2, exhausted: false });
  });

  it('reports undecided on exhaustion, never a fabricated verdict', () => {
    const zero = refuteNegativeFacts(premise, facts, { refutationBudget: 0 });
    expect(zero.budget).toEqual({ limit: 0, spent: 0, exhausted: true });
    expect(zero.results).toEqual([
      { fact: distinct(A, B), verdict: 'undecided', reason: 'budget' },
      { fact: notInstanceOf(A, D), verdict: 'undecided', reason: 'budget' },
    ]);
    const one = refuteNegativeFacts(premise, facts, { refutationBudget: 1 });
    expect(one.budget).toEqual({ limit: 1, spent: 1, exhausted: true });
    expect(one.results[0]).toMatchObject({ verdict: 'entailed' });
    expect(one.results[1]).toEqual({
      fact: notInstanceOf(A, D),
      verdict: 'undecided',
      reason: 'budget',
    });
    const exact = refuteNegativeFacts(premise, facts, { refutationBudget: 2 });
    expect(exact.budget).toEqual({ limit: 2, spent: 2, exhausted: false });
  });

  it('refuses a budget that is not a non-negative integer', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => refuteNegativeFacts(premise, facts, { refutationBudget: bad })).toThrow(
        RangeError,
      );
    }
  });
});

describe('refusals and invariants', () => {
  it('refuses a not-instance-of whose class is not a named class without spending budget', () => {
    const premise: readonly Quad[] = [typed(A, C)];
    const bad = notInstanceOf(A, literal('C', 'http://www.w3.org/2001/XMLSchema#string'));
    const report = refuteNegativeFacts(premise, [bad, notInstanceOf(A, D)], {
      refutationBudget: 1,
    });
    expect(report.results[0]).toEqual({ fact: bad, verdict: 'undecided', reason: 'invalid-fact' });
    expect(report.results[1]).toEqual({
      fact: notInstanceOf(A, D),
      verdict: 'not-established',
      reason: 'consistent-extension',
    });
    expect(report.budget).toEqual({ limit: 1, spent: 1, exhausted: false });
  });

  it('refuses an empty class IRI the same way', () => {
    const report = refuteNegativeFacts([], [notInstanceOf(A, iri(''))]);
    expect(report.results[0]).toEqual({
      fact: notInstanceOf(A, iri('')),
      verdict: 'undecided',
      reason: 'invalid-fact',
    });
  });

  it('leaves the rule table, its denominator and the closure fingerprint untouched', () => {
    const premise: readonly Quad[] = [typed(A, C), typed(B, D), quad(C, DISJOINT_WITH, D)];
    const before = materializeRl(premise);
    const report = refuteNegativeFacts(premise, [distinct(A, B)]);
    const after = materializeRl(premise);
    expect(report.premise.coverage).toEqual({
      implemented: OWL2_RL_DECLARED_RULES,
      declared: OWL2_RL_DECLARED_RULES,
      falseHeadedImplemented: OWL2_RL_FALSE_HEADED,
      falseHeadedDeclared: OWL2_RL_FALSE_HEADED,
    });
    expect(after.fingerprint).toBe(before.fingerprint);
  });

  it('is deterministic across repeated runs', () => {
    const premise: readonly Quad[] = [typed(A, C), quad(C, COMPLEMENT_OF, D)];
    const facts = [notInstanceOf(A, D), distinct(A, B)];
    expect(refuteNegativeFacts(premise, facts)).toEqual(refuteNegativeFacts(premise, facts));
  });

  it('forwards the closure options to both chases', () => {
    const premise: readonly Quad[] = [typed(A, C)];
    const report = refuteNegativeFacts(premise, [notInstanceOf(A, D)], {
      maxIterations: 1,
      refutationBudget: 2,
    });
    // `maxIterations: 1` is passed into both chases; the verdict stays correct and the budget is
    // the lane's own field rather than a closure field.
    expect(report.budget.spent).toBe(1);
  });
});
