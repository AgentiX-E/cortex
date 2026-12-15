/**
 * OWL 2 RL: seventy-eight rules, the arithmetic that counts them, and witnesses for the ones that
 * conclude `false`.
 *
 * ## The denominator is the specification's, and this round it was read
 *
 * The OWL 2 RL profile is defined by six tables in the specification — Tables 4 through 9 — and the
 * count is **78**: 9 equality rules, 20 about properties, 19 about classes, 5 class axioms, 5
 * datatype rules and 20 schema-vocabulary rules. The number is a constant here with a citation, not
 * `RULES.length`, because a coverage figure whose denominator is the implementation is not a
 * coverage figure: it rises when a rule is deleted.
 *
 * This file used to implement 18 of the 78 and report `18/78` — a number that was honest about being
 * 23% and useless for anything else. The remaining sixty were declared unimplementable "from
 * memory", which was true, and the reason it was true is that the rule table cannot be recalled
 * reliably: `prp-spo2` composes an arbitrary chain, `cls-maxqc3` is `cls-maxc2` with a class filter,
 * and `scm-avf2` runs in the opposite direction to `scm-avf1`. So the table was read out of the
 * specification instead — the rule ids are `<span class="name" id="…">` cells in Tables 4–9 — and the
 * per-table counts above are that parse, asserted by a test.
 *
 * ## The false-headed rules are half the profile's value
 *
 * Seventeen of the 78 conclude `false`: they are the inconsistency calculus (`eq-diff1..3`,
 * `prp-irp`, `prp-asyp`, `prp-pdw`, `prp-adp`, `prp-npa1/2`, `cls-nothing2`, `cls-com`, `cls-maxc1`,
 * `cls-maxqc1/2`, `cax-dw`, `cax-adc`, `dt-not-type`). A forward chase never derives a negative
 * fact, so a reasoner that counts only the rules that produce triples reports high coverage while
 * being unable to detect a single contradiction. All seventeen are implemented, each producing a
 * witness `{ruleId, quads}` — "inconsistent" without a witness is a sentence a caller cannot act on.
 *
 * ## Three things a rule table needs that a list of triples does not give it
 *
 * 1. **Lists.** `prp-spo2`, `prp-key`, `cls-int1/2`, `cls-uni`, `cls-oo`, `eq-diff2/3`, `prp-adp`,
 *    `cax-adc`, `scm-int` and `scm-uni` take an RDF list as a premise. `readList` walks
 *    `rdf:first`/`rdf:rest` to `rdf:nil` and returns `null` for a malformed or cyclic list rather
 *    than partial results, because a truncated list silently changes which rule fired.
 * 2. **Datatypes.** `dt-type1`/`dt-type2`/`dt-eq`/`dt-diff`/`dt-not-type` quantify over literals.
 *    The layer therefore declares a **datatype map** — the datatypes it can compare — and the four
 *    rules are complete with respect to it. A datatype outside the map is not typed by `dt-type1`
 *    and `dt-not-type` can never fire on it; that limitation is stated here rather than discovered
 *    by a user whose `xsd:hexBinary` passed validation.
 * 3. **A bound on the quadratic rule.** `dt-diff` concludes `differentFrom` for every pair of
 *    distinct same-datatype literals, which is O(n²) pairs. The bound is explicit
 *    (`datatypePairLimit`, default 512) and a truncated run **says so** in `datatypePairs.truncated`
 *    instead of quietly checking fewer pairs than it claims.
 *
 * ## Why a fixpoint and not a work queue
 *
 * A semi-naive evaluation would be faster and would make the derived set a function of evaluation
 * order. A fixpoint over a canonical set makes it a function of the input: each iteration derives
 * from the current closure, unions, canonicalises, and stops when the fingerprint stops moving. The
 * cost is a constant factor on a corpus this layer is sized for (an ontology projection is hundreds
 * of quads, not millions); the benefit is that `derived` is reproducible, which is what a benchmark
 * needs in order to compare two arms.
 *
 * ## What this module still does not claim
 *
 * Soundness within the implemented rules is a property of the code and is tested by construction.
 * Completeness for the profile is claimed **for these 78 rules** and for nothing else: RL closure is
 * asked for by OWL 2 DL applications that reason in the other direction, so "no witness found" is
 * not "consistent". The field is named `noWitnessFound` where it matters.
 */

import {
  OWL,
  RDF,
  RDFS,
  XSD,
  canonicalQuads,
  codePointCompare,
  fingerprintQuads,
  iri,
  quadKey,
  termKey,
  type Quad,
  type Literal,
  type Term,
} from './terms.js';
import { indexQuads, type QuadIndex } from './quad-index.js';

/**
 * The number of rules in the OWL 2 RL profile, per Tables 4–9 of the specification.
 *
 * The per-table split is `TABLE_COUNTS`, and a test re-adds it. Cited rather than counted from
 * `RULES` so that adding a rule moves the numerator only.
 */
export const OWL2_RL_DECLARED_RULES = 78;

/** The number of rules whose head is `false`. See the module comment. */
export const OWL2_RL_FALSE_HEADED = 17;

/** Rules per specification table, in table order. Sums to `OWL2_RL_DECLARED_RULES`. */
export const OWL2_RL_TABLE_COUNTS = Object.freeze({
  table4: 9,
  table5: 20,
  table6: 19,
  table7: 5,
  table8: 5,
  table9: 20,
});

export type RuleTable = keyof typeof OWL2_RL_TABLE_COUNTS;

export type RlRule = {
  /** The specification's rule id (`scm-sco`, `prp-dom`, …). */
  readonly id: string;
  readonly table: RuleTable;
  readonly head: 'triple' | 'false';
  /** A one-line statement of the rule, so the table is auditable without the specification open. */
  readonly statement: string;
};

const RDF_TYPE = iri(`${RDF}type`);
const RDF_FIRST = iri(`${RDF}first`);
const RDF_REST = iri(`${RDF}rest`);
const RDF_NIL = iri(`${RDF}nil`);
const SUBCLASS = iri(`${RDFS}subClassOf`);
const SUBPROPERTY = iri(`${RDFS}subPropertyOf`);
const DOMAIN = iri(`${RDFS}domain`);
const RANGE = iri(`${RDFS}range`);
const DATATYPE = iri(`${RDFS}Datatype`);
const SAME_AS = iri(`${OWL}sameAs`);
const DIFFERENT_FROM = iri(`${OWL}differentFrom`);
const INVERSE_OF = iri(`${OWL}inverseOf`);
const DISJOINT_WITH = iri(`${OWL}disjointWith`);
const EQUIVALENT_CLASS = iri(`${OWL}equivalentClass`);
const EQUIVALENT_PROPERTY = iri(`${OWL}equivalentProperty`);
const PROPERTY_DISJOINT_WITH = iri(`${OWL}propertyDisjointWith`);
const THING = iri(`${OWL}Thing`);
const NOTHING = iri(`${OWL}Nothing`);
const OWL_CLASS = iri(`${OWL}Class`);
const ALL_DIFFERENT = iri(`${OWL}AllDifferent`);
const ALL_DISJOINT_CLASSES = iri(`${OWL}AllDisjointClasses`);
const ALL_DISJOINT_PROPERTIES = iri(`${OWL}AllDisjointProperties`);
const MEMBERS = iri(`${OWL}members`);
const DISTINCT_MEMBERS = iri(`${OWL}distinctMembers`);
const INTERSECTION_OF = iri(`${OWL}intersectionOf`);
const UNION_OF = iri(`${OWL}unionOf`);
const ONE_OF = iri(`${OWL}oneOf`);
const COMPLEMENT_OF = iri(`${OWL}complementOf`);
const ON_PROPERTY = iri(`${OWL}onProperty`);
const ON_CLASS = iri(`${OWL}onClass`);
const SOME_VALUES_FROM = iri(`${OWL}someValuesFrom`);
const ALL_VALUES_FROM = iri(`${OWL}allValuesFrom`);
const HAS_VALUE = iri(`${OWL}hasValue`);
const MAX_CARDINALITY = iri(`${OWL}maxCardinality`);
const MAX_QUALIFIED_CARDINALITY = iri(`${OWL}maxQualifiedCardinality`);
const PROPERTY_CHAIN_AXIOM = iri(`${OWL}propertyChainAxiom`);
const HAS_KEY = iri(`${OWL}hasKey`);
const SOURCE_INDIVIDUAL = iri(`${OWL}sourceIndividual`);
const ASSERTION_PROPERTY = iri(`${OWL}assertionProperty`);
const TARGET_INDIVIDUAL = iri(`${OWL}targetIndividual`);
const TARGET_VALUE = iri(`${OWL}targetValue`);
const FUNCTIONAL_PROPERTY = iri(`${OWL}FunctionalProperty`);
const INVERSE_FUNCTIONAL_PROPERTY = iri(`${OWL}InverseFunctionalProperty`);
const IRREFLEXIVE_PROPERTY = iri(`${OWL}IrreflexiveProperty`);
const SYMMETRIC_PROPERTY = iri(`${OWL}SymmetricProperty`);
const ASYMMETRIC_PROPERTY = iri(`${OWL}AsymmetricProperty`);
const TRANSITIVE_PROPERTY = iri(`${OWL}TransitiveProperty`);
const OBJECT_PROPERTY = iri(`${OWL}ObjectProperty`);
const DATATYPE_PROPERTY = iri(`${OWL}DatatypeProperty`);
const ANNOTATION_PROPERTY = iri(`${OWL}AnnotationProperty`);

/**
 * The built-in annotation properties, which `prp-ap` types as `owl:AnnotationProperty`.
 *
 * Eight from RDFS/OWL 2 plus `owl:deprecated`. The list is the rule's entire content: `prp-ap` has no
 * premise, it *is* this enumeration, which is why leaving it out would be invisible in every test
 * that looks at derivations from a seed graph.
 */
const BUILT_IN_ANNOTATION_PROPERTIES: readonly string[] = [
  `${RDFS}label`,
  `${RDFS}comment`,
  `${RDFS}seeAlso`,
  `${RDFS}isDefinedBy`,
  `${OWL}versionInfo`,
  `${OWL}priorVersion`,
  `${OWL}backwardCompatibleWith`,
  `${OWL}incompatibleWith`,
  `${OWL}deprecated`,
];

/**
 * The datatypes this layer compares, in the vocabulary the specification's datatype rules use.
 *
 * `dt-type1` types each member as `rdfs:Datatype`; `dt-diff` and `dt-eq` compare literals only when
 * their datatype is a member; `dt-not-type` fires only for a member. The map is deliberately the
 * **value-comparable** subset rather than every datatype OWL 2 names: `xsd:hexBinary` can be typed
 * and printed but this layer will not decide whether two of them are the same value, and a rule
 * that half-decides equality is worse than one that declines and says which datatypes it declined.
 */
export const DATATYPE_MAP: readonly string[] = [
  `${XSD}string`,
  `${XSD}boolean`,
  `${XSD}decimal`,
  `${XSD}integer`,
  `${XSD}nonNegativeInteger`,
  `${XSD}double`,
  `${XSD}float`,
  `${XSD}dateTime`,
  `${XSD}dateTimeStamp`,
  `${XSD}date`,
  `${XSD}time`,
  `${XSD}gYear`,
  `${XSD}gYearMonth`,
  `${XSD}duration`,
  `${XSD}anyURI`,
  `${XSD}language`,
  `${XSD}normalizedString`,
  `${XSD}token`,
  `${XSD}Name`,
  `${XSD}NCName`,
];

const NUMERIC_DATATYPES = new Set([
  `${XSD}decimal`,
  `${XSD}integer`,
  `${XSD}nonNegativeInteger`,
  `${XSD}double`,
  `${XSD}float`,
]);

/** The rules this module implements, in specification order, with their ids and tables. */
export const RULES: readonly RlRule[] = [
  // Table 4 — equality
  { id: 'eq-ref', table: 'table4', head: 'triple', statement: 'every term is the same as itself' },
  { id: 'eq-sym', table: 'table4', head: 'triple', statement: 'sameAs is symmetric' },
  { id: 'eq-trans', table: 'table4', head: 'triple', statement: 'sameAs is transitive' },
  {
    id: 'eq-rep-s',
    table: 'table4',
    head: 'triple',
    statement: 'sameAs on the subject replaces the subject',
  },
  {
    id: 'eq-rep-p',
    table: 'table4',
    head: 'triple',
    statement: 'sameAs on the predicate replaces the predicate',
  },
  {
    id: 'eq-rep-o',
    table: 'table4',
    head: 'triple',
    statement: 'sameAs on the object replaces the object',
  },
  {
    id: 'eq-diff1',
    table: 'table4',
    head: 'false',
    statement: 'sameAs and differentFrom on the same pair is a clash',
  },
  {
    id: 'eq-diff2',
    table: 'table4',
    head: 'false',
    statement: 'a member of an owl:members AllDifferent declared sameAs another member is a clash',
  },
  {
    id: 'eq-diff3',
    table: 'table4',
    head: 'false',
    statement: 'the owl:distinctMembers form of eq-diff2',
  },
  // Table 5 — property axioms
  {
    id: 'prp-ap',
    table: 'table5',
    head: 'triple',
    statement: 'each built-in annotation property is an owl:AnnotationProperty',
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
    id: 'prp-fp',
    table: 'table5',
    head: 'triple',
    statement: 'a functional property has one object per subject, up to sameAs',
  },
  {
    id: 'prp-ifp',
    table: 'table5',
    head: 'triple',
    statement: 'an inverse-functional property has one subject per object, up to sameAs',
  },
  {
    id: 'prp-irp',
    table: 'table5',
    head: 'false',
    statement: 'an irreflexive property cannot hold of itself',
  },
  {
    id: 'prp-symp',
    table: 'table5',
    head: 'triple',
    statement: 'a symmetric property holds in both directions',
  },
  {
    id: 'prp-asyp',
    table: 'table5',
    head: 'false',
    statement: 'an asymmetric property cannot hold both ways',
  },
  { id: 'prp-trp', table: 'table5', head: 'triple', statement: 'a transitive property composes' },
  {
    id: 'prp-spo1',
    table: 'table5',
    head: 'triple',
    statement: 'a sub-property use entails the super-property use',
  },
  {
    id: 'prp-spo2',
    table: 'table5',
    head: 'triple',
    statement: 'a property chain axiom composes its chain',
  },
  {
    id: 'prp-eqp1',
    table: 'table5',
    head: 'triple',
    statement: 'equivalent properties, forward direction',
  },
  {
    id: 'prp-eqp2',
    table: 'table5',
    head: 'triple',
    statement: 'equivalent properties, backward direction',
  },
  {
    id: 'prp-pdw',
    table: 'table5',
    head: 'false',
    statement: 'disjoint properties cannot relate the same pair',
  },
  {
    id: 'prp-adp',
    table: 'table5',
    head: 'false',
    statement: 'two members of an AllDisjointProperties relate the same pair',
  },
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
  {
    id: 'prp-key',
    table: 'table5',
    head: 'triple',
    statement: 'two instances of a class agreeing on every key property are the same individual',
  },
  {
    id: 'prp-npa1',
    table: 'table5',
    head: 'false',
    statement: 'a negative property assertion contradicted by the graph is a clash',
  },
  {
    id: 'prp-npa2',
    table: 'table5',
    head: 'false',
    statement: 'the literal form of prp-npa1',
  },
  // Table 6 — classes
  { id: 'cls-thing', table: 'table6', head: 'triple', statement: 'owl:Thing is a class' },
  { id: 'cls-nothing1', table: 'table6', head: 'triple', statement: 'owl:Nothing is a class' },
  {
    id: 'cls-nothing2',
    table: 'table6',
    head: 'false',
    statement: 'owl:Nothing has no instance',
  },
  {
    id: 'cls-int1',
    table: 'table6',
    head: 'triple',
    statement: 'an instance of every member of an intersection is an instance of the intersection',
  },
  {
    id: 'cls-int2',
    table: 'table6',
    head: 'triple',
    statement: 'an instance of an intersection is an instance of each member',
  },
  {
    id: 'cls-uni',
    table: 'table6',
    head: 'triple',
    statement: 'an instance of a member of a union is an instance of the union',
  },
  {
    id: 'cls-com',
    table: 'table6',
    head: 'false',
    statement: 'complementary classes share no instance',
  },
  {
    id: 'cls-svf1',
    table: 'table6',
    head: 'triple',
    statement: 'a someValuesFrom restriction is satisfied by a typed filler',
  },
  {
    id: 'cls-svf2',
    table: 'table6',
    head: 'triple',
    statement: 'someValuesFrom owl:Thing is satisfied by any value',
  },
  {
    id: 'cls-avf',
    table: 'table6',
    head: 'triple',
    statement: 'an allValuesFrom restriction types every value of the property',
  },
  {
    id: 'cls-hv1',
    table: 'table6',
    head: 'triple',
    statement: 'a hasValue restriction entails the property assertion',
  },
  {
    id: 'cls-hv2',
    table: 'table6',
    head: 'triple',
    statement: 'a hasValue restriction is satisfied by the asserted value',
  },
  {
    id: 'cls-maxc1',
    table: 'table6',
    head: 'false',
    statement: 'maxCardinality 0 forbids any value of the property',
  },
  {
    id: 'cls-maxc2',
    table: 'table6',
    head: 'triple',
    statement: 'maxCardinality 1 makes two values the same',
  },
  {
    id: 'cls-maxqc1',
    table: 'table6',
    head: 'false',
    statement: 'maxQualifiedCardinality 0 with an owl:onClass forbids a typed value',
  },
  {
    id: 'cls-maxqc2',
    table: 'table6',
    head: 'false',
    statement: 'maxQualifiedCardinality 0 with owl:onClass owl:Thing forbids any value',
  },
  {
    id: 'cls-maxqc3',
    table: 'table6',
    head: 'triple',
    statement: 'maxQualifiedCardinality 1 with an owl:onClass makes two typed values the same',
  },
  {
    id: 'cls-maxqc4',
    table: 'table6',
    head: 'triple',
    statement: 'the owl:onClass owl:Thing form of cls-maxqc3',
  },
  {
    id: 'cls-oo',
    table: 'table6',
    head: 'triple',
    statement: 'every member of an owl:oneOf enumeration is an instance of the class',
  },
  // Table 7 — class axioms
  {
    id: 'cax-sco',
    table: 'table7',
    head: 'triple',
    statement: 'an instance of a class is an instance of its superclass',
  },
  {
    id: 'cax-eqc1',
    table: 'table7',
    head: 'triple',
    statement: 'equivalent classes, forward direction',
  },
  {
    id: 'cax-eqc2',
    table: 'table7',
    head: 'triple',
    statement: 'equivalent classes, backward direction',
  },
  { id: 'cax-dw', table: 'table7', head: 'false', statement: 'disjoint classes share no instance' },
  {
    id: 'cax-adc',
    table: 'table7',
    head: 'false',
    statement: 'two members of an AllDisjointClasses share an instance',
  },
  // Table 8 — datatypes
  {
    id: 'dt-type1',
    table: 'table8',
    head: 'triple',
    statement: 'each datatype in the map is an rdfs:Datatype',
  },
  {
    id: 'dt-type2',
    table: 'table8',
    head: 'triple',
    statement: 'a literal is an instance of its datatype',
  },
  {
    id: 'dt-eq',
    table: 'table8',
    head: 'triple',
    statement: 'literals with equal values are the same',
  },
  {
    id: 'dt-diff',
    table: 'table8',
    head: 'triple',
    statement: 'literals with different values are different',
  },
  {
    id: 'dt-not-type',
    table: 'table8',
    head: 'false',
    statement: 'a literal typed with a datatype other than its own is a clash',
  },
  // Table 9 — schema vocabulary
  {
    id: 'scm-cls',
    table: 'table9',
    head: 'triple',
    statement: 'a class is its own subclass and equivalent class, below Thing and above Nothing',
  },
  {
    id: 'scm-sco',
    table: 'table9',
    head: 'triple',
    statement: 'subClassOf is transitive',
  },
  {
    id: 'scm-eqc1',
    table: 'table9',
    head: 'triple',
    statement: 'equivalent classes subsume each other',
  },
  {
    id: 'scm-eqc2',
    table: 'table9',
    head: 'triple',
    statement: 'mutual subsumption is equivalence',
  },
  {
    id: 'scm-op',
    table: 'table9',
    head: 'triple',
    statement: 'an object property is its own sub- and equivalent property',
  },
  {
    id: 'scm-dp',
    table: 'table9',
    head: 'triple',
    statement: 'a datatype property is its own sub- and equivalent property',
  },
  {
    id: 'scm-spo',
    table: 'table9',
    head: 'triple',
    statement: 'subPropertyOf is transitive',
  },
  {
    id: 'scm-eqp1',
    table: 'table9',
    head: 'triple',
    statement: 'equivalent properties subsume each other',
  },
  {
    id: 'scm-eqp2',
    table: 'table9',
    head: 'triple',
    statement: 'mutual sub-property is equivalence',
  },
  {
    id: 'scm-dom1',
    table: 'table9',
    head: 'triple',
    statement: 'domain propagates up the class hierarchy',
  },
  {
    id: 'scm-dom2',
    table: 'table9',
    head: 'triple',
    statement: 'domain propagates down the property hierarchy',
  },
  {
    id: 'scm-rng1',
    table: 'table9',
    head: 'triple',
    statement: 'range propagates up the class hierarchy',
  },
  {
    id: 'scm-rng2',
    table: 'table9',
    head: 'triple',
    statement: 'range propagates down the property hierarchy',
  },
  {
    id: 'scm-hv',
    table: 'table9',
    head: 'triple',
    statement: 'two hasValue restrictions on related properties are ordered',
  },
  {
    id: 'scm-svf1',
    table: 'table9',
    head: 'triple',
    statement: 'someValuesFrom is monotone in the filler',
  },
  {
    id: 'scm-svf2',
    table: 'table9',
    head: 'triple',
    statement: 'someValuesFrom is antitone in the property',
  },
  {
    id: 'scm-avf1',
    table: 'table9',
    head: 'triple',
    statement: 'allValuesFrom is monotone in the filler',
  },
  {
    id: 'scm-avf2',
    table: 'table9',
    head: 'triple',
    statement: 'allValuesFrom is monotone in the property',
  },
  {
    id: 'scm-int',
    table: 'table9',
    head: 'triple',
    statement: 'an intersection is a subclass of each member',
  },
  {
    id: 'scm-uni',
    table: 'table9',
    head: 'triple',
    statement: 'each member of a union is a subclass of the union',
  },
];

/** An inconsistency witness: which rule fired, and on which premises. */
export type Inconsistency = {
  readonly ruleId: string;
  readonly quads: readonly Quad[];
};

export type DatatypePairCensus = {
  /** Pairs the rule actually compared. */
  readonly compared: number;
  /** The bound, after which no further pairs are compared. */
  readonly limit: number;
  /** True when the bound stopped the rule before it had compared every pair. */
  readonly truncated: boolean;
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
  /** How much of the quadratic datatype rule ran; see the module comment. */
  readonly datatypePairs: DatatypePairCensus;
};

/**
 * The refusal reason when a guarded run hits `datatypePairLimit` before comparing every pair.
 *
 * A truncated closure is not a wrong closure, but it is a *partial* one: `dt-diff` compared a
 * prefix of the pairs. A host that treats the closure as a complete entailment must be able to say
 * so by name, not by inspecting a boolean three fields down.
 */
export const RL_TRUNCATION_REFUSAL_REASON =
  'datatypePairLimit reached before all pairs were compared';

/** Options for the guarded closure: the ordinary options plus what to do on truncation. */
export type RlGuardOptions = RlOptions & {
  readonly onTruncated?: 'report' | 'refuse';
};

/** The named refusal a guarded run returns instead of a truncated closure. */
export type RlGuardRefusal = {
  readonly refused: true;
  readonly reason: string;
};

/**
 * The closure, or a refusal when the quadratic rule was truncated under `onTruncated: 'refuse'`.
 *
 * This is a thin guard over `materializeRl`, not a second reasoner: it passes the options through
 * unchanged, returns the same `RlClosure` object shape, and keeps the 78-rule and 17-false-headed
 * denominators and the closure fingerprint exactly where they were. `report` (the default when the
 * field is absent) returns the closure with `datatypePairs.truncated` set; `refuse` turns the same
 * condition into `{ refused: true, reason }` with the reason named above.
 */
export function materializeRlGuarded(
  quads: readonly Quad[],
  options: RlGuardOptions,
): RlClosure | RlGuardRefusal {
  const closure = materializeRl(quads, options);
  if (options.onTruncated === 'refuse' && closure.datatypePairs.truncated) {
    return Object.freeze({ refused: true as const, reason: RL_TRUNCATION_REFUSAL_REASON });
  }
  return closure;
}

/** The list spine. Equality replacement does not rewrite it; see the note in `tripleRules`. */
const STRUCTURAL_PREDICATES = new Set([termKey(RDF_FIRST), termKey(RDF_REST)]);

function structural(predicate: Term): boolean {
  return STRUCTURAL_PREDICATES.has(termKey(predicate));
}

type Derivation = { readonly quads: readonly Quad[] };

export type RlOptions = {
  /** Iteration cap. Reaching it is reported, not thrown. */
  readonly maxIterations?: number;
  /**
   * Emit the profile's axiomatic triples (`prp-ap`, `cls-thing`, `cls-nothing1`, `dt-type1`).
   *
   * **Off by default**, and the reason is measured rather than stylistic: those rules derive 74
   * quads and take a three-quad closure from 8 ms to 107 ms, because every datatype and built-in
   * annotation property then goes through `scm-cls` and `eq-ref` like any other term. A caller that
   * asks "what does my graph entail" does not want the profile's own vocabulary typed back at it;
   * a caller that wants the specification's axiomatic closure asks for it and pays for it.
   */
  readonly axiomatic?: boolean;
  /** Bound on `dt-diff`/`dt-eq` pairs. A truncated run says so. */
  readonly datatypePairLimit?: number;
  /** Longest RDF list a rule will read. */
  readonly listLimit?: number;
};

/**
 * Read an RDF list from its head, or `null` when it is not a well-formed list.
 *
 * A partial read is worse than no read: `cls-int1` with half a list licenses a conclusion from a
 * premise the graph does not state, and the closure cannot tell the difference afterwards.
 */
function readList(index: QuadIndex, head: Term, limit: number): readonly Term[] | null {
  const out: Term[] = [];
  let cursor = head;
  for (let step = 0; step < limit; step += 1) {
    if (termKey(cursor) === termKey(RDF_NIL)) return out;
    const first = index.match({ s: cursor, p: RDF_FIRST });
    const rest = index.match({ s: cursor, p: RDF_REST });
    const head = first[0];
    const tail = rest[0];
    if (first.length !== 1 || rest.length !== 1 || head === undefined || tail === undefined) {
      return null;
    }
    out.push(head.o);
    cursor = tail.o;
  }
  return null;
}

/** `"0"^^xsd:nonNegativeInteger` (or the same value written as `xsd:integer`), for the cardinality rules. */
function integerValue(term: Term): number | null {
  if (term.kind !== 'literal') return null;
  if (!NUMERIC_DATATYPES.has(term.datatype)) return null;
  const value = Number(term.value);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) return null;
  return value;
}

/** The value a literal carries, in the domain its datatype names, or `null` when incomparable. */
function literalValue(literal: Literal): string | number | null {
  if (!DATATYPE_MAP.includes(literal.datatype)) return null;
  if (NUMERIC_DATATYPES.has(literal.datatype)) {
    const value = Number(literal.value);
    return Number.isFinite(value) ? value : null;
  }
  if (literal.datatype === `${XSD}boolean`) {
    if (literal.value === 'true' || literal.value === '1') return 1;
    if (literal.value === 'false' || literal.value === '0') return 0;
    return null;
  }
  // The lexical form IS the value for strings, IRIs and the calendar types this layer compares:
  // `xsd:date` and `xsd:dateTime` are ordered lexically in their canonical forms, and normalising
  // the many spellings of one instant is a calendar library, not a rule.
  return literal.value;
}

function sameDatatypeValue(left: Literal, right: Literal): boolean | null {
  const a = literalValue(left);
  const b = literalValue(right);
  if (a === null || b === null) return null;
  return a === b;
}

/**
 * One iteration of the triple-headed rules.
 *
 * The rules are grouped by table, in specification order, and each group is a direct transcription
 * of its row: `?x` becomes a loop over `index.match`, and the head becomes `add`. Nothing is
 * inferred beyond what a row says, so a reviewer can diff this function against Tables 4–9 line by
 * line — which is the only audit that matters for a rule table.
 */
function tripleRules(index: QuadIndex, options: RlOptions): Derivation {
  const out: Quad[] = [];
  const listLimit = options.listLimit ?? 64;
  const add = (s: Term, p: Term, o: Term): void => {
    out.push({ s, p, o });
  };

  // ---- Table 4: equality ----------------------------------------------------------------
  // eq-ref
  for (const one of index.quads) {
    add(one.s, SAME_AS, one.s);
    add(one.p, SAME_AS, one.p);
    add(one.o, SAME_AS, one.o);
  }
  for (const same of index.match({ p: SAME_AS })) {
    // eq-sym
    add(same.o, SAME_AS, same.s);
    // eq-trans
    for (const next of index.match({ s: same.o, p: SAME_AS })) add(same.s, SAME_AS, next.o);
    // eq-rep-s / eq-rep-p / eq-rep-o, except across the list spine.
    //
    // The exception is load-bearing and it was found by a failing test rather than by reading the
    // specification. `readList` requires exactly one `rdf:first` and one `rdf:rest` per node, and
    // `eq-rep-o` will happily give a node a second `rdf:first` when two of its members are equal:
    // `_:l rdf:first ex:A` with `ex:A owl:sameAs ex:B` derives `_:l rdf:first ex:B`. Every rule that
    // consumes a list then reads `first.length !== 1` and declines -- silently, and exactly in the
    // case (`eq-diff2`, `cls-int1`, `prp-key`) where the equality was the point. The specification's
    // list premises presuppose a well-formed list, which is a syntactic condition that equality
    // replacement can destroy; so the spine is structural vocabulary here and is not rewritten.
    for (const use of index.match({ s: same.s })) {
      if (!structural(use.p)) add(same.o, use.p, use.o);
    }
    for (const use of index.match({ p: same.s })) {
      if (!structural(same.s)) add(use.s, same.o, use.o);
    }
    for (const use of index.match({ o: same.s })) {
      if (!structural(use.p)) add(use.s, use.p, same.o);
    }
  }

  // ---- Table 5: property axioms ----------------------------------------------------------
  // prp-ap
  if (options.axiomatic === true) {
    for (const property of BUILT_IN_ANNOTATION_PROPERTIES) {
      add(iri(property), RDF_TYPE, ANNOTATION_PROPERTY);
    }
  }
  for (const declared of index.match({ p: DOMAIN })) {
    // scm-dom1
    for (const parent of index.match({ s: declared.o, p: SUBCLASS })) {
      add(declared.s, DOMAIN, parent.o);
    }
    // prp-dom
    for (const use of index.match({ p: declared.s })) add(use.s, RDF_TYPE, declared.o);
  }
  for (const declared of index.match({ p: RANGE })) {
    // scm-rng1
    for (const parent of index.match({ s: declared.o, p: SUBCLASS })) {
      add(declared.s, RANGE, parent.o);
    }
    // prp-rng
    for (const use of index.match({ p: declared.s })) add(use.o, RDF_TYPE, declared.o);
  }
  for (const declared of index.match({ p: DOMAIN })) {
    // scm-dom2: a sub-property inherits the domain of its super-property
    for (const sub of index.match({ o: declared.s, p: SUBPROPERTY })) {
      add(sub.s, DOMAIN, declared.o);
    }
  }
  for (const declared of index.match({ p: RANGE })) {
    // scm-rng2
    for (const sub of index.match({ o: declared.s, p: SUBPROPERTY })) {
      add(sub.s, RANGE, declared.o);
    }
  }
  for (const functional of index.match({ p: RDF_TYPE, o: FUNCTIONAL_PROPERTY })) {
    // prp-fp
    for (const left of index.match({ p: functional.s })) {
      for (const right of index.match({ s: left.s, p: functional.s })) {
        if (termKey(left.o) !== termKey(right.o)) add(left.o, SAME_AS, right.o);
      }
    }
  }
  for (const functional of index.match({ p: RDF_TYPE, o: INVERSE_FUNCTIONAL_PROPERTY })) {
    // prp-ifp
    for (const left of index.match({ p: functional.s })) {
      for (const right of index.match({ o: left.o, p: functional.s })) {
        if (termKey(left.s) !== termKey(right.s)) add(left.s, SAME_AS, right.s);
      }
    }
  }
  for (const symmetric of index.match({ p: RDF_TYPE, o: SYMMETRIC_PROPERTY })) {
    // prp-symp
    for (const use of index.match({ p: symmetric.s })) add(use.o, symmetric.s, use.s);
  }
  for (const transitive of index.match({ p: RDF_TYPE, o: TRANSITIVE_PROPERTY })) {
    // prp-trp
    for (const left of index.match({ p: transitive.s })) {
      for (const right of index.match({ s: left.o, p: transitive.s })) {
        add(left.s, transitive.s, right.o);
      }
    }
  }
  for (const sub of index.match({ p: SUBPROPERTY })) {
    // prp-spo1
    for (const use of index.match({ p: sub.s })) add(use.s, sub.o, use.o);
    // scm-spo
    for (const next of index.match({ s: sub.o, p: SUBPROPERTY })) add(sub.s, SUBPROPERTY, next.o);
    // scm-eqp2
    if (index.has({ s: sub.o, p: SUBPROPERTY, o: sub.s })) {
      add(sub.s, EQUIVALENT_PROPERTY, sub.o);
    }
  }
  for (const chain of index.match({ p: PROPERTY_CHAIN_AXIOM })) {
    // prp-spo2
    const chainList = readList(index, chain.o, listLimit);
    const first = chainList?.[0];
    if (chainList === null || first === undefined) continue;
    let pairs: readonly { readonly start: Term; readonly end: Term }[] = index
      .match({ p: first })
      .map((use) => ({ start: use.s, end: use.o }));
    for (const link of chainList.slice(1)) {
      const next: { readonly start: Term; readonly end: Term }[] = [];
      for (const pair of pairs) {
        for (const use of index.match({ s: pair.end, p: link })) {
          next.push({ start: pair.start, end: use.o });
        }
      }
      pairs = next;
      if (pairs.length === 0) break;
    }
    for (const pair of pairs) add(pair.start, chain.s, pair.end);
  }
  for (const equivalent of index.match({ p: EQUIVALENT_PROPERTY })) {
    // prp-eqp1 / prp-eqp2
    for (const use of index.match({ p: equivalent.s })) add(use.s, equivalent.o, use.o);
    for (const use of index.match({ p: equivalent.o })) add(use.s, equivalent.s, use.o);
    // scm-eqp1
    add(equivalent.s, SUBPROPERTY, equivalent.o);
    add(equivalent.o, SUBPROPERTY, equivalent.s);
  }
  for (const inverse of index.match({ p: INVERSE_OF })) {
    // prp-inv1 / prp-inv2
    for (const use of index.match({ p: inverse.s })) add(use.o, inverse.o, use.s);
    for (const use of index.match({ p: inverse.o })) add(use.o, inverse.s, use.s);
  }
  for (const key of index.match({ p: HAS_KEY })) {
    // prp-key
    const properties = readList(index, key.o, listLimit);
    if (properties === null || properties.length === 0) continue;
    const instances = index.match({ p: RDF_TYPE, o: key.s });
    for (const left of instances) {
      for (const right of instances) {
        if (termKey(left.s) === termKey(right.s)) continue;
        let agrees = true;
        for (const property of properties) {
          const leftValues = index.match({ s: left.s, p: property });
          const rightValues = index.match({ s: right.s, p: property });
          const shared = leftValues.some((one) =>
            rightValues.some((two) => termKey(one.o) === termKey(two.o)),
          );
          if (!shared) {
            agrees = false;
            break;
          }
        }
        if (agrees) add(left.s, SAME_AS, right.s);
      }
    }
  }

  // ---- Table 6: classes ------------------------------------------------------------------
  if (options.axiomatic === true) {
    // cls-thing / cls-nothing1
    add(THING, RDF_TYPE, OWL_CLASS);
    add(NOTHING, RDF_TYPE, OWL_CLASS);
  }
  for (const intersection of index.match({ p: INTERSECTION_OF })) {
    const members = readList(index, intersection.o, listLimit);
    if (members === null) continue;
    // cls-int1
    const firstMember = members[0];
    if (firstMember !== undefined) {
      const faithful = index.match({ p: RDF_TYPE, o: firstMember });
      for (const candidate of faithful) {
        const satisfiesAll = members.every((member) =>
          index.has({ s: candidate.s, p: RDF_TYPE, o: member }),
        );
        if (satisfiesAll) add(candidate.s, RDF_TYPE, intersection.s);
      }
    }
    // cls-int2
    for (const instance of index.match({ p: RDF_TYPE, o: intersection.s })) {
      for (const member of members) add(instance.s, RDF_TYPE, member);
    }
    // scm-int
    for (const member of members) add(intersection.s, SUBCLASS, member);
  }
  for (const union of index.match({ p: UNION_OF })) {
    const members = readList(index, union.o, listLimit);
    if (members === null) continue;
    // cls-uni
    for (const member of members) {
      for (const instance of index.match({ p: RDF_TYPE, o: member })) {
        add(instance.s, RDF_TYPE, union.s);
      }
      // scm-uni
      add(member, SUBCLASS, union.s);
    }
  }
  for (const enumeration of index.match({ p: ONE_OF })) {
    // cls-oo
    const members = readList(index, enumeration.o, listLimit);
    if (members === null) continue;
    for (const member of members) add(member, RDF_TYPE, enumeration.s);
  }
  // Every rule in this group starts from a restriction node -- one with an owl:onProperty -- so the
  // nodes are read once and the rules below reduce to their premises.
  type Restriction = {
    readonly node: Term;
    readonly property: Term;
    readonly some: readonly Term[];
    readonly all: readonly Term[];
    readonly hv: readonly Term[];
  };
  const restrictions: Restriction[] = [];
  for (const declared of index.match({ p: ON_PROPERTY })) {
    restrictions.push({
      node: declared.s,
      property: declared.o,
      some: index.match({ s: declared.s, p: SOME_VALUES_FROM }).map((entry) => entry.o),
      all: index.match({ s: declared.s, p: ALL_VALUES_FROM }).map((entry) => entry.o),
      hv: index.match({ s: declared.s, p: HAS_VALUE }).map((entry) => entry.o),
    });
  }
  for (const restriction of restrictions) {
    // cls-svf1 / cls-svf2: a value of the property satisfies the restriction
    for (const use of index.match({ p: restriction.property })) {
      for (const filler of restriction.some) {
        if (termKey(filler) === termKey(THING)) {
          add(use.s, RDF_TYPE, restriction.node);
        } else if (index.has({ s: use.o, p: RDF_TYPE, o: filler })) {
          add(use.s, RDF_TYPE, restriction.node);
        }
      }
    }
    for (const instance of index.match({ p: RDF_TYPE, o: restriction.node })) {
      // cls-avf: every value of the property carries the filler type
      for (const use of index.match({ s: instance.s, p: restriction.property })) {
        for (const filler of restriction.all) add(use.o, RDF_TYPE, filler);
      }
      // cls-hv1: the restriction entails the assertion
      for (const value of restriction.hv) add(instance.s, restriction.property, value);
      // cls-maxc2: two values of a max-1 property are the same value
      for (const cardinality of index.match({ s: restriction.node, p: MAX_CARDINALITY })) {
        if (integerValue(cardinality.o) !== 1) continue;
        const uses = index.match({ s: instance.s, p: restriction.property });
        for (const left of uses) {
          for (const right of uses) {
            if (termKey(left.o) !== termKey(right.o)) add(left.o, SAME_AS, right.o);
          }
        }
      }
      // cls-maxqc3 / cls-maxqc4: the same, restricted to values of the qualifying class
      for (const cardinality of index.match({
        s: restriction.node,
        p: MAX_QUALIFIED_CARDINALITY,
      })) {
        if (integerValue(cardinality.o) !== 1) continue;
        const onClass = index.match({ s: restriction.node, p: ON_CLASS });
        if (onClass.length !== 1) continue;
        const qualifier = onClass[0];
        if (qualifier === undefined) continue;
        const onlyThing = termKey(qualifier.o) === termKey(THING);
        const eligible = index
          .match({ s: instance.s, p: restriction.property })
          .filter((use) => onlyThing || index.has({ s: use.o, p: RDF_TYPE, o: qualifier.o }));
        for (const left of eligible) {
          for (const right of eligible) {
            if (termKey(left.o) !== termKey(right.o)) add(left.o, SAME_AS, right.o);
          }
        }
      }
    }
    // cls-hv2: an asserted value satisfies the restriction
    for (const value of restriction.hv) {
      for (const use of index.match({ p: restriction.property, o: value })) {
        add(use.s, RDF_TYPE, restriction.node);
      }
    }
    // The five schema rules compare two restrictions with each other.
    for (const other of restrictions) {
      if (termKey(other.node) === termKey(restriction.node)) continue;
      // scm-hv: same value on related properties orders the restrictions
      for (const value of restriction.hv) {
        const shared = other.hv.some((entry) => termKey(entry) === termKey(value));
        if (shared && index.has({ s: restriction.property, p: SUBPROPERTY, o: other.property })) {
          add(restriction.node, SUBCLASS, other.node);
        }
      }
      for (const filler of restriction.some) {
        const shared = other.some.some((entry) => termKey(entry) === termKey(filler));
        // scm-svf2: same filler on the narrower property
        if (shared && index.has({ s: restriction.property, p: SUBPROPERTY, o: other.property })) {
          add(restriction.node, SUBCLASS, other.node);
        }
      }
      if (termKey(restriction.property) === termKey(other.property)) {
        // scm-svf1: same property, narrower filler
        for (const narrow of restriction.some) {
          for (const wide of other.some) {
            if (index.has({ s: narrow, p: SUBCLASS, o: wide })) {
              add(restriction.node, SUBCLASS, other.node);
            }
          }
        }
        // scm-avf1: same property, narrower filler
        for (const narrow of restriction.all) {
          for (const wide of other.all) {
            if (index.has({ s: narrow, p: SUBCLASS, o: wide })) {
              add(restriction.node, SUBCLASS, other.node);
            }
          }
        }
      }
      // scm-avf2 runs the other way: same filler, and the WIDER property's restriction is the
      // subclass. The premise (`p1 rdfs:subPropertyOf p2`) is the same as scm-svf2's; the conclusion
      // is reversed, which is why the two are written separately rather than shared.
      for (const filler of restriction.all) {
        const shared = other.all.some((entry) => termKey(entry) === termKey(filler));
        if (shared && index.has({ s: restriction.property, p: SUBPROPERTY, o: other.property })) {
          add(other.node, SUBCLASS, restriction.node);
        }
      }
    }
  }

  // ---- Table 7: class axioms -------------------------------------------------------------
  for (const sub of index.match({ p: SUBCLASS })) {
    // cax-sco
    for (const typed of index.match({ p: RDF_TYPE, o: sub.s })) add(typed.s, RDF_TYPE, sub.o);
    // scm-sco
    for (const next of index.match({ s: sub.o, p: SUBCLASS })) add(sub.s, SUBCLASS, next.o);
    // scm-eqc2
    if (index.has({ s: sub.o, p: SUBCLASS, o: sub.s })) add(sub.s, EQUIVALENT_CLASS, sub.o);
  }
  for (const equivalent of index.match({ p: EQUIVALENT_CLASS })) {
    // cax-eqc1 / cax-eqc2
    for (const typed of index.match({ p: RDF_TYPE, o: equivalent.s })) {
      add(typed.s, RDF_TYPE, equivalent.o);
    }
    for (const typed of index.match({ p: RDF_TYPE, o: equivalent.o })) {
      add(typed.s, RDF_TYPE, equivalent.s);
    }
    // scm-eqc1
    add(equivalent.s, SUBCLASS, equivalent.o);
    add(equivalent.o, SUBCLASS, equivalent.s);
  }

  // ---- Table 8: datatypes ----------------------------------------------------------------
  if (options.axiomatic === true) {
    // dt-type1
    for (const datatype of DATATYPE_MAP) add(iri(datatype), RDF_TYPE, DATATYPE);
  }
  const literals = new Map<string, Literal>();
  for (const one of index.quads) {
    for (const term of [one.s, one.p, one.o]) {
      if (term.kind === 'literal') literals.set(termKey(term), term);
    }
  }
  for (const literal of literals.values()) {
    // dt-type2
    add(literal, RDF_TYPE, iri(literal.datatype));
  }

  // ---- Table 9: schema vocabulary --------------------------------------------------------
  for (const typed of index.match({ p: RDF_TYPE, o: OWL_CLASS })) {
    // scm-cls
    add(typed.s, SUBCLASS, typed.s);
    add(typed.s, EQUIVALENT_CLASS, typed.s);
    add(typed.s, SUBCLASS, THING);
    add(NOTHING, SUBCLASS, typed.s);
  }
  for (const typed of index.match({ p: RDF_TYPE, o: OBJECT_PROPERTY })) {
    // scm-op
    add(typed.s, SUBPROPERTY, typed.s);
    add(typed.s, EQUIVALENT_PROPERTY, typed.s);
  }
  for (const typed of index.match({ p: RDF_TYPE, o: DATATYPE_PROPERTY })) {
    // scm-dp
    add(typed.s, SUBPROPERTY, typed.s);
    add(typed.s, EQUIVALENT_PROPERTY, typed.s);
  }
  return { quads: out };
}

/**
 * The datatype rules that quantify over literal pairs, with their bound.
 *
 * Returned separately because they are the only rules whose cost is quadratic, and the census has to
 * be reported rather than assumed: a run that compared 512 of 4,000 pairs and one that compared all
 * of them produce the same `reachedFixpoint: true`.
 */
function datatypePairRules(
  index: QuadIndex,
  options: RlOptions,
): Derivation & { readonly census: DatatypePairCensus } {
  const limit = options.datatypePairLimit ?? 512;
  const out: Quad[] = [];
  const literals = new Map<string, Literal>();
  for (const one of index.quads) {
    for (const term of [one.s, one.p, one.o]) {
      if (term.kind === 'literal' && DATATYPE_MAP.includes(term.datatype)) {
        literals.set(termKey(term), term);
      }
    }
  }
  // Canonical order, so which pairs the bound keeps does not depend on traversal order.
  const ordered = [...literals.entries()]
    .sort((left, right) => codePointCompare(left[0], right[0]))
    .map(([, literal]) => literal);
  let compared = 0;
  let truncated = false;
  outer: for (const [index, left] of ordered.entries()) {
    for (const right of ordered.slice(index + 1)) {
      if (left.datatype !== right.datatype) continue;
      if (compared >= limit) {
        truncated = true;
        break outer;
      }
      compared += 1;
      const equal = sameDatatypeValue(left, right);
      if (equal === true) out.push({ s: left, p: SAME_AS, o: right });
      if (equal === false) out.push({ s: left, p: DIFFERENT_FROM, o: right });
    }
  }
  return { quads: out, census: { compared, limit, truncated } };
}

function falseRules(index: QuadIndex, options: RlOptions): readonly Inconsistency[] {
  const listLimit = options.listLimit ?? 64;
  const found: Inconsistency[] = [];
  const report = (ruleId: string, quads: readonly Quad[]): void => {
    found.push({ ruleId, quads });
  };

  // eq-diff1
  for (const same of index.match({ p: SAME_AS })) {
    const clash = index.match({ s: same.s, p: DIFFERENT_FROM, o: same.o })[0];
    if (clash !== undefined) report('eq-diff1', [same, clash]);
  }
  // eq-diff2 / eq-diff3
  for (const all of index.match({ p: RDF_TYPE, o: ALL_DIFFERENT })) {
    for (const [predicate, ruleId] of [
      [MEMBERS, 'eq-diff2'],
      [DISTINCT_MEMBERS, 'eq-diff3'],
    ] as const) {
      for (const membership of index.match({ s: all.s, p: predicate })) {
        const members = readList(index, membership.o, listLimit);
        if (members === null) continue;
        for (const left of members) {
          for (const right of members) {
            if (termKey(left) === termKey(right)) continue;
            if (index.has({ s: left, p: SAME_AS, o: right })) {
              report(ruleId, [membership, { s: left, p: SAME_AS, o: right }]);
            }
          }
        }
      }
    }
  }
  // prp-irp
  for (const declared of index.match({ p: RDF_TYPE, o: IRREFLEXIVE_PROPERTY })) {
    for (const use of index.match({ p: declared.s })) {
      if (termKey(use.o) === termKey(use.s)) report('prp-irp', [use]);
    }
  }
  // prp-asyp
  for (const declared of index.match({ p: RDF_TYPE, o: ASYMMETRIC_PROPERTY })) {
    for (const use of index.match({ p: declared.s })) {
      if (index.has({ s: use.o, p: declared.s, o: use.s })) report('prp-asyp', [use]);
    }
  }
  // prp-pdw
  for (const disjoint of index.match({ p: PROPERTY_DISJOINT_WITH })) {
    for (const use of index.match({ p: disjoint.s })) {
      if (index.has({ s: use.s, p: disjoint.o, o: use.o })) report('prp-pdw', [disjoint, use]);
    }
  }
  // prp-adp
  for (const all of index.match({ p: RDF_TYPE, o: ALL_DISJOINT_PROPERTIES })) {
    for (const membership of index.match({ s: all.s, p: MEMBERS })) {
      const members = readList(index, membership.o, listLimit);
      if (members === null) continue;
      for (const left of members) {
        for (const right of members) {
          if (termKey(left) === termKey(right)) continue;
          for (const use of index.match({ p: left })) {
            if (index.has({ s: use.s, p: right, o: use.o })) {
              report('prp-adp', [membership, use]);
            }
          }
        }
      }
    }
  }
  // prp-npa1 / prp-npa2
  for (const source of index.match({ p: SOURCE_INDIVIDUAL })) {
    const declared = index.match({ s: source.s, p: ASSERTION_PROPERTY })[0];
    if (declared === undefined) continue;
    for (const target of index.match({ s: source.s, p: TARGET_INDIVIDUAL })) {
      if (index.has({ s: source.o, p: declared.o, o: target.o })) {
        report('prp-npa1', [source, declared, target]);
      }
    }
    for (const target of index.match({ s: source.s, p: TARGET_VALUE })) {
      if (index.has({ s: source.o, p: declared.o, o: target.o })) {
        report('prp-npa2', [source, declared, target]);
      }
    }
  }
  // cls-nothing2
  for (const nothing of index.match({ p: RDF_TYPE, o: NOTHING })) report('cls-nothing2', [nothing]);
  // cls-com
  for (const complement of index.match({ p: COMPLEMENT_OF })) {
    for (const typed of index.match({ p: RDF_TYPE, o: complement.s })) {
      if (index.has({ s: typed.s, p: RDF_TYPE, o: complement.o })) {
        report('cls-com', [complement, typed]);
      }
    }
  }
  // cls-maxc1
  for (const cardinality of index.match({ p: MAX_CARDINALITY })) {
    if (integerValue(cardinality.o) !== 0) continue;
    const property = index.match({ s: cardinality.s, p: ON_PROPERTY })[0];
    if (property === undefined) continue;
    for (const typed of index.match({ p: RDF_TYPE, o: cardinality.s })) {
      for (const use of index.match({ s: typed.s, p: property.o })) {
        report('cls-maxc1', [cardinality, property, use]);
      }
    }
  }
  // cls-maxqc1 / cls-maxqc2
  for (const cardinality of index.match({ p: MAX_QUALIFIED_CARDINALITY })) {
    if (integerValue(cardinality.o) !== 0) continue;
    const property = index.match({ s: cardinality.s, p: ON_PROPERTY })[0];
    const onClass = index.match({ s: cardinality.s, p: ON_CLASS })[0];
    if (property === undefined || onClass === undefined) continue;
    const onlyThing = termKey(onClass.o) === termKey(THING);
    for (const typed of index.match({ p: RDF_TYPE, o: cardinality.s })) {
      for (const use of index.match({ s: typed.s, p: property.o })) {
        if (onlyThing) {
          report('cls-maxqc2', [cardinality, property, use]);
          continue;
        }
        if (index.has({ s: use.o, p: RDF_TYPE, o: onClass.o })) {
          report('cls-maxqc1', [cardinality, property, onClass, use]);
        }
      }
    }
  }
  // cax-dw
  for (const disjoint of index.match({ p: DISJOINT_WITH })) {
    for (const left of index.match({ p: RDF_TYPE, o: disjoint.s })) {
      if (index.has({ s: left.s, p: RDF_TYPE, o: disjoint.o })) report('cax-dw', [disjoint, left]);
    }
  }
  // cax-adc
  for (const all of index.match({ p: RDF_TYPE, o: ALL_DISJOINT_CLASSES })) {
    for (const membership of index.match({ s: all.s, p: MEMBERS })) {
      const members = readList(index, membership.o, listLimit);
      if (members === null) continue;
      for (const left of members) {
        for (const right of members) {
          if (termKey(left) === termKey(right)) continue;
          for (const typed of index.match({ p: RDF_TYPE, o: left })) {
            if (index.has({ s: typed.s, p: RDF_TYPE, o: right })) {
              report('cax-adc', [membership, typed]);
            }
          }
        }
      }
    }
  }
  // dt-not-type
  for (const typed of index.match({ p: RDF_TYPE })) {
    if (typed.s.kind !== 'literal') continue;
    const declared = typed.o;
    if (declared.kind !== 'iri' || !DATATYPE_MAP.includes(declared.value)) continue;
    if (declared.value !== typed.s.datatype) report('dt-not-type', [typed]);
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
export function materializeRl(quads: readonly Quad[], options: RlOptions = {}): RlClosure {
  const cap = options.maxIterations ?? 64;
  const seed = canonicalQuads(quads);
  let current = seed;
  let iterations = 0;
  let reachedFixpoint = false;
  let datatypeCensus: DatatypePairCensus = {
    compared: 0,
    limit: options.datatypePairLimit ?? 512,
    truncated: false,
  };
  while (iterations < cap) {
    iterations += 1;
    const index = indexQuads(current);
    const rules = tripleRules(index, options);
    const pairs = datatypePairRules(index, options);
    datatypeCensus = pairs.census;
    const next = canonicalQuads([...current, ...rules.quads, ...pairs.quads]);
    if (next.length === current.length && fingerprintQuads(next) === fingerprintQuads(current)) {
      reachedFixpoint = true;
      break;
    }
    current = next;
  }
  const seedKeys = new Set(seed.map((quad) => quadKey(quad)));
  const derived = current.filter((quad) => !seedKeys.has(quadKey(quad)));
  const inconsistencies = falseRules(indexQuads(current), options);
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
    datatypePairs: datatypeCensus,
  };
}
