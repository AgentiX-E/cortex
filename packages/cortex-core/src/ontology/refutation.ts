/**
 * The refutation lane: negative facts decided by asserting the negation and re-chasing.
 *
 * ## The gap this closes
 *
 * A forward chase over the 78 OWL 2 RL rules derives assertional triples and `false`; it does not
 * derive `owl:differentFrom` between named individuals or membership in a named complement class.
 * A premise can still entail such a fact, and the profile's own inconsistency calculus decides it:
 * if the premise is consistent and asserting the negation produces a clash, the negation is
 * refuted and the negative fact holds. The seventeen `false`-headed rules are that calculus; this
 * module adds no rule and widens no table.
 *
 * ## Why the premise's consistency comes first
 *
 * The soundness argument is "KB consistent and KB ∪ {¬α} inconsistent implies KB ⊨ α". The first
 * clause is load-bearing: an inconsistent KB makes every extension inconsistent, so the same
 * computation would prove every fact whatsoever. `materializeRl` therefore runs on the premise
 * alone before any refutation, and an inconsistent premise returns `inconsistent-premise` for
 * every query — never `entailed`.
 *
 * ## What a failed refutation licenses, and what it does not
 *
 * A consistent extension proves nothing on its own: completeness of the clash calculus holds for
 * premises inside the OWL 2 RL syntax, which is a precondition this module does not re-establish.
 * A failed refutation is reported as `not-established` (`consistent-extension`) and never as
 * `false` or `not entailed`.
 *
 * ## Determinism and the budget
 *
 * Facts are decided in caller order; every chase is a pure function of its canonical input, so
 * two runs over the same premise and facts produce the same witnesses. `refutationBudget` bounds
 * decisions, not verdicts: exhausting it yields `undecided` (`budget`), and an invalid fact yields
 * `undecided` (`invalid-fact`) without spending a decision.
 */
import { materializeRl, type Inconsistency, type RlClosure, type RlOptions } from './rl.js';
import { OWL, RDF, iri, type Iri, type Quad, type Term } from './terms.js';

/** A fact that a forward chase cannot derive and the clash calculus can refute. */
export type NegativeFact =
  | { readonly kind: 'distinct'; readonly left: Term; readonly right: Term }
  | { readonly kind: 'not-instance-of'; readonly individual: Term; readonly class: Iri };

/** Decisions per `refuteNegativeFacts` call unless the caller states another bound. */
export const REFUTATION_BUDGET = 64;

/** The verdict for one queried negative fact. */
export type NegativeRefutation =
  | {
      readonly fact: NegativeFact;
      readonly verdict: 'entailed';
      /** The clash that refuted the asserted negation. */
      readonly witness: Inconsistency;
    }
  | {
      readonly fact: NegativeFact;
      readonly verdict: 'not-established';
      readonly reason: 'consistent-extension';
    }
  | {
      readonly fact: NegativeFact;
      readonly verdict: 'undecided';
      readonly reason: 'budget' | 'inconsistent-premise' | 'invalid-fact';
    };

/** The premise's state, the per-fact verdicts, and the budget arithmetic. */
export type RefutationReport = {
  readonly premise: {
    readonly consistent: boolean;
    readonly witness: Inconsistency | null;
    readonly coverage: RlClosure['coverage'];
  };
  readonly results: readonly NegativeRefutation[];
  readonly budget: {
    readonly limit: number;
    readonly spent: number;
    readonly exhausted: boolean;
  };
};

/** Options for the lane: the closure's options plus its own decision bound. */
export type RefutationOptions = RlOptions & {
  readonly refutationBudget?: number;
};

const SAME_AS = iri(`${OWL}sameAs`);
const RDF_TYPE = iri(`${RDF}type`);

/** The assertional triple whose clash proves a negative fact. */
export function negationOf(fact: NegativeFact): Quad {
  if (fact.kind === 'distinct') {
    return { s: fact.left, p: SAME_AS, o: fact.right };
  }
  return { s: fact.individual, p: RDF_TYPE, o: fact.class };
}

function isValidFact(fact: NegativeFact): boolean {
  if (fact.kind === 'distinct') return true;
  return fact.class.kind === 'iri' && fact.class.value !== '';
}

/**
 * Decide negative facts over one consistent premise by refutation.
 *
 * Every `entailed` carries the clash witness; `not-established` claims only that the extension
 * was consistent under this calculus; `undecided` never masquerades as either.
 */
export function refuteNegativeFacts(
  quads: readonly Quad[],
  facts: readonly NegativeFact[],
  options: RefutationOptions = {},
): RefutationReport {
  const limit = options.refutationBudget ?? REFUTATION_BUDGET;
  if (!Number.isInteger(limit) || limit < 0) {
    throw new RangeError(
      `refutationBudget must be a non-negative integer, received ${String(limit)}`,
    );
  }
  const premiseClosure = materializeRl(quads, options);
  const premiseWitness = premiseClosure.inconsistencies[0] ?? null;
  const premise = {
    consistent: premiseWitness === null,
    witness: premiseWitness,
    coverage: premiseClosure.coverage,
  };
  if (!premise.consistent) {
    return {
      premise,
      results: facts.map((fact) => ({
        fact,
        verdict: 'undecided' as const,
        reason: 'inconsistent-premise' as const,
      })),
      budget: { limit, spent: 0, exhausted: false },
    };
  }
  let spent = 0;
  let exhausted = false;
  const results: NegativeRefutation[] = [];
  for (const fact of facts) {
    if (!isValidFact(fact)) {
      results.push({ fact, verdict: 'undecided', reason: 'invalid-fact' });
      continue;
    }
    if (spent >= limit) {
      exhausted = true;
      results.push({ fact, verdict: 'undecided', reason: 'budget' });
      continue;
    }
    spent += 1;
    const extended = materializeRl([...quads, negationOf(fact)], options);
    const witness = extended.inconsistencies[0];
    if (witness !== undefined) {
      results.push({ fact, verdict: 'entailed', witness });
    } else {
      results.push({ fact, verdict: 'not-established', reason: 'consistent-extension' });
    }
  }
  return { premise, results, budget: { limit, spent, exhausted } };
}
