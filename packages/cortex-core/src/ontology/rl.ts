/**
 * OWL 2 RL, eighteen rules of seventy-eight, and the arithmetic that says so.
 *
 * ## Why a subset is the honest unit
 *
 * The OWL 2 RL profile is defined by nine tables in the specification (Tables 4–9) containing **78**
 * rules. Two independent implementations report the same count — GROWL states "76 of 78 rules" and
 * `purrdf` asserts "exactly the seventy-eight" — which is why the denominator here is a constant with
 * a citation rather than a number derived from whatever this file happens to implement. A coverage
 * figure whose denominator is the implementation is not a coverage figure.
 *
 * Eighteen are implemented. The remaining sixty are *counted as missing*, not omitted: `coverage`
 * returns `{implemented: 18, declared: 78}`, and a test pins the ratio. That is deliberately
 * uncomfortable. The alternative — declaring the rule table from memory — would produce a file that
 * looks complete and cannot be verified against the specification, which is worse than a number that
 * says 23%.
 *
 * ## The false-headed rules are not "missing features"
 *
 * Seventeen of the 78 rules conclude `false` rather than a triple: they are the profile's
 * inconsistency calculus (`eq-diff1..3`, `prp-irp`, `prp-asyp`, `prp-pdw`, `prp-adp`, `prp-npa1/2`,
 * `cls-nothing2`, `cls-com`, `cls-maxc1`, `cls-maxqc1/2`, `cax-dw`, `cax-adc`, `dt-not-type`). A
 * forward chase over a rule table can never derive a negative fact, so a reasoner that only counts
 * triple-producing rules will report 100% while being unable to detect a single contradiction. This
 * module implements **five** of them (the cheap, purely assertional ones) and reports the count
 * separately, with a witness for each violation — `{ruleId, quads}` — because "inconsistent" without
 * a witness is a sentence a caller cannot act on.
 *
 * ## Why a fixpoint and not a work queue
 *
 * A semi-naive evaluation would be faster and would make the derived set a function of evaluation
 * order. A fixpoint over a canonical set makes it a function of the input: each iteration derives
 * from the current closure, unions, canonicalises, and stops when the fingerprint stops moving. The
 * cost is a constant factor on a corpus this layer is sized for (an ontology projection is hundreds
 * of quads, not millions); the benefit is that `derivedRows` is reproducible, which is what a
 * benchmark needs in order to compare two arms.
 *
 * ## What this module does not claim
 *
 * Soundness within the implemented rules is a property of the code and is tested by construction
 * (every derived quad is produced by a rule whose premises are in the closure). Completeness for the
 * profile is *not* claimed: RL closure is sound but incomplete for OWL 2 DL, so "no inconsistency
 * found" is not "consistent". `consistent` is therefore named `noWitnessFound` where it matters.
 */

import {
  OWL,
  RDF,
  RDFS,
  canonicalQuads,
  fingerprintQuads,
  iri,
  quadKey,
  termKey,
  type Quad,
  type Term,
} from './terms.js';
import { indexQuads, type QuadIndex } from './quad-index.js';

/**
 * The number of rules in the OWL 2 RL profile, per Tables 4–9 of the specification.
 *
 * Cited rather than counted from `RULES` so that adding a rule moves the numerator only.
 */
export const OWL2_RL_DECLARED_RULES = 78;

/** The number of rules whose head is `false`. See the module comment. */
export const OWL2_RL_FALSE_HEADED = 17;

export type RuleTable = 'table4' | 'table5' | 'table6' | 'table7' | 'table8' | 'table9';

export type RlRule = {
  /** The specification's rule id (`scm-sco`, `prp-dom`, …). */
  readonly id: string;
  readonly table: RuleTable;
  readonly head: 'triple' | 'false';
  /** A one-line statement of the rule, so the table is auditable without the specification open. */
  readonly statement: string;
};

const RDF_TYPE = iri(`${RDF}type`);
const SUBCLASS = iri(`${RDFS}subClassOf`);
const SUBPROPERTY = iri(`${RDFS}subPropertyOf`);
const DOMAIN = iri(`${RDFS}domain`);
const RANGE = iri(`${RDFS}range`);
const SAME_AS = iri(`${OWL}sameAs`);
const DIFFERENT_FROM = iri(`${OWL}differentFrom`);
const INVERSE_OF = iri(`${OWL}inverseOf`);
const DISJOINT_WITH = iri(`${OWL}disjointWith`);
const NOTHING = iri(`${OWL}Nothing`);

const typeOf = (value: string): Quad['o'] => iri(value);

/** The rules this module implements, with their specification ids and tables. */
export const RULES: readonly RlRule[] = [
  { id: 'scm-sco', table: 'table9', head: 'triple', statement: 'subClassOf is transitive' },
  {
    id: 'cax-sco',
    table: 'table7',
    head: 'triple',
    statement: 'an instance of a class is an instance of its superclass',
  },
  { id: 'scm-spo', table: 'table9', head: 'triple', statement: 'subPropertyOf is transitive' },
  {
    id: 'scm-dom1',
    table: 'table9',
    head: 'triple',
    statement: 'domain propagates up the class hierarchy',
  },
  {
    id: 'scm-rng1',
    table: 'table9',
    head: 'triple',
    statement: 'range propagates up the class hierarchy',
  },
  {
    id: 'prp-dom',
    table: 'table5',
    head: 'triple',
    statement: 'the subject of p is an instance of p’s domain',
  },
  {
    id: 'prp-rng',
    table: 'table5',
    head: 'triple',
    statement: 'the object of p is an instance of p’s range',
  },
  {
    id: 'prp-symp',
    table: 'table5',
    head: 'triple',
    statement: 'a symmetric property holds in both directions',
  },
  { id: 'prp-trp', table: 'table5', head: 'triple', statement: 'a transitive property composes' },
  {
    id: 'prp-inv1',
    table: 'table5',
    head: 'triple',
    statement: 'inverse properties, forward direction',
  },
  {
    id: 'prp-inv2',
    table: 'table5',
    head: 'triple',
    statement: 'inverse properties, backward direction',
  },
  { id: 'eq-sym', table: 'table4', head: 'triple', statement: 'sameAs is symmetric' },
  { id: 'eq-trans', table: 'table4', head: 'triple', statement: 'sameAs is transitive' },
  {
    id: 'eq-diff1',
    table: 'table4',
    head: 'false',
    statement: 'sameAs and differentFrom on the same pair is a clash',
  },
  {
    id: 'prp-irp',
    table: 'table5',
    head: 'false',
    statement: 'an irreflexive property cannot hold of itself',
  },
  {
    id: 'prp-asyp',
    table: 'table5',
    head: 'false',
    statement: 'an asymmetric property cannot hold both ways',
  },
  { id: 'cax-dw', table: 'table7', head: 'false', statement: 'disjoint classes share no instance' },
  { id: 'cls-nothing2', table: 'table6', head: 'false', statement: 'owl:Nothing has no instance' },
];

/** An inconsistency witness: which rule fired, and on which premises. */
export type Inconsistency = {
  readonly ruleId: string;
  readonly quads: readonly Quad[];
};

export type RlClosure = {
  /** The closure, canonical. */
  readonly quads: readonly Quad[];
  /** Quads in the closure that were not in the input. */
  readonly derived: readonly Quad[];
  readonly inconsistencies: readonly Inconsistency[];
  /** `implemented / declared`, both counted, never estimated. */
  readonly coverage: {
    readonly implemented: number;
    readonly declared: number;
    readonly falseHeadedImplemented: number;
    readonly falseHeadedDeclared: number;
  };
  readonly iterations: number;
  /** False when the iteration cap was reached before the closure stopped growing. */
  readonly reachedFixpoint: boolean;
  readonly fingerprint: string;
};

type Derivation = { readonly quads: readonly Quad[] };

function tripleRules(index: QuadIndex): Derivation {
  const out: Quad[] = [];
  const add = (s: Term, p: Term, o: Term): void => {
    out.push({ s, p, o });
  };

  // scm-sco: C ⊑ D, D ⊑ E ⟹ C ⊑ E
  for (const one of index.match({ p: SUBCLASS })) {
    for (const two of index.match({ s: one.o, p: SUBCLASS })) add(one.s, SUBCLASS, two.o);
  }
  // cax-sco: x : C, C ⊑ D ⟹ x : D
  for (const typed of index.match({ p: RDF_TYPE })) {
    for (const parent of index.match({ s: typed.o, p: SUBCLASS })) add(typed.s, RDF_TYPE, parent.o);
  }
  // scm-spo: p ⊑ q, q ⊑ r ⟹ p ⊑ r
  for (const one of index.match({ p: SUBPROPERTY })) {
    for (const two of index.match({ s: one.o, p: SUBPROPERTY })) add(one.s, SUBPROPERTY, two.o);
  }
  // scm-dom1 / scm-rng1
  for (const declared of index.match({ p: DOMAIN })) {
    for (const parent of index.match({ s: declared.o, p: SUBCLASS }))
      add(declared.s, DOMAIN, parent.o);
  }
  for (const declared of index.match({ p: RANGE })) {
    for (const parent of index.match({ s: declared.o, p: SUBCLASS }))
      add(declared.s, RANGE, parent.o);
  }
  // prp-dom / prp-rng
  for (const declared of index.match({ p: DOMAIN })) {
    for (const use of index.match({ p: declared.s })) add(use.s, RDF_TYPE, declared.o);
  }
  for (const declared of index.match({ p: RANGE })) {
    for (const use of index.match({ p: declared.s })) add(use.o, RDF_TYPE, declared.o);
  }
  // prp-symp: p a owl:SymmetricProperty, x p y ⟹ y p x
  for (const symmetric of index.match({ p: RDF_TYPE, o: typeOf(`${OWL}SymmetricProperty`) })) {
    for (const use of index.match({ p: symmetric.s })) add(use.o, symmetric.s, use.s);
  }
  // prp-trp: p a owl:TransitiveProperty, x p y, y p z ⟹ x p z
  for (const transitive of index.match({ p: RDF_TYPE, o: typeOf(`${OWL}TransitiveProperty`) })) {
    for (const left of index.match({ p: transitive.s })) {
      for (const right of index.match({ s: left.o, p: transitive.s }))
        add(left.s, transitive.s, right.o);
    }
  }
  // prp-inv1 / prp-inv2
  for (const inverse of index.match({ p: INVERSE_OF })) {
    for (const use of index.match({ p: inverse.s })) add(use.o, inverse.o, use.s);
    for (const use of index.match({ p: inverse.o })) add(use.o, inverse.s, use.s);
  }
  // eq-sym / eq-trans
  for (const same of index.match({ p: SAME_AS })) {
    add(same.o, SAME_AS, same.s);
    for (const next of index.match({ s: same.o, p: SAME_AS })) add(same.s, SAME_AS, next.o);
  }
  return { quads: out };
}

function falseRules(index: QuadIndex): readonly Inconsistency[] {
  const found: Inconsistency[] = [];
  // eq-diff1
  for (const same of index.match({ p: SAME_AS })) {
    if (index.has({ s: same.s, p: DIFFERENT_FROM, o: same.o })) {
      found.push({
        ruleId: 'eq-diff1',
        quads: [same, { s: same.s, p: DIFFERENT_FROM, o: same.o }],
      });
    }
  }
  // prp-irp: p is irreflexive, so no (x p x) may exist. The use is (s p o) with s and o equal --
  // checking the object against the property instead of against the subject was the first version
  // of this rule, and it could never fire.
  for (const declared of index.match({ p: RDF_TYPE, o: typeOf(`${OWL}IrreflexiveProperty`) })) {
    for (const use of index.match({ p: declared.s })) {
      if (termKey(use.o) === termKey(use.s)) found.push({ ruleId: 'prp-irp', quads: [use] });
    }
  }
  // prp-asyp
  for (const declared of index.match({ p: RDF_TYPE, o: typeOf(`${OWL}AsymmetricProperty`) })) {
    for (const use of index.match({ p: declared.s })) {
      if (index.has({ s: use.o, p: declared.s, o: use.s })) {
        found.push({ ruleId: 'prp-asyp', quads: [use] });
      }
    }
  }
  // cax-dw: C disjointWith D, x : C, x : D
  for (const disjoint of index.match({ p: DISJOINT_WITH })) {
    for (const left of index.match({ p: RDF_TYPE, o: disjoint.o })) {
      const right = index.match({ s: left.s, p: RDF_TYPE, o: disjoint.s });
      if (right.length > 0) found.push({ ruleId: 'cax-dw', quads: [disjoint, left] });
    }
  }
  // cls-nothing2
  for (const nothing of index.match({ p: RDF_TYPE, o: NOTHING })) {
    found.push({ ruleId: 'cls-nothing2', quads: [nothing] });
  }
  return found;
}

/**
 * The forward closure.
 *
 * `maxIterations` bounds a corpus that somehow grows without a fixpoint (a rule table bug, not a
 * data shape). Reaching the cap is reported rather than thrown: a caller comparing two arms needs
 * the number, and an exception would turn a measurement into an outage.
 */
export function materializeRl(
  quads: readonly Quad[],
  options: { readonly maxIterations?: number } = {},
): RlClosure {
  const cap = options.maxIterations ?? 64;
  const seed = canonicalQuads(quads);
  let current = seed;
  let iterations = 0;
  let reachedFixpoint = false;
  while (iterations < cap) {
    iterations += 1;
    const index = indexQuads(current);
    const next = canonicalQuads([...current, ...tripleRules(index).quads]);
    if (next.length === current.length && fingerprintQuads(next) === fingerprintQuads(current)) {
      reachedFixpoint = true;
      break;
    }
    current = next;
  }
  const seedKeys = new Set(seed.map((quad) => quadKey(quad)));
  const derived = current.filter((quad) => !seedKeys.has(quadKey(quad)));
  const inconsistencies = falseRules(indexQuads(current));
  return {
    quads: current,
    derived,
    inconsistencies,
    coverage: {
      implemented: RULES.length,
      declared: OWL2_RL_DECLARED_RULES,
      falseHeadedImplemented: RULES.filter((rule) => rule.head === 'false').length,
      falseHeadedDeclared: OWL2_RL_FALSE_HEADED,
    },
    iterations,
    reachedFixpoint,
    fingerprint: fingerprintQuads(current),
  };
}
