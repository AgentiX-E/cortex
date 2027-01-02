/**
 * Ontology reasoning: the subclass closure, inherited properties and model warnings a portal shows.
 *
 * ## What this is and what it deliberately is not
 *
 * A portal over a knowledge graph has to answer three structural questions a reader can check by
 * hand: what is this class a subclass of, which properties apply to it, and where does the model
 * contradict itself or point outside itself. This module answers exactly those three from a single
 * ontology document and nothing else — no external reasoner, no model call, no clock. Under the
 * RDFS reading (RDFS 1.1 §3.4) `subClassOf` is transitive, so a class's ancestors are the
 * transitive closure of its stated parents, itself excluded; a property's `domain` licenses its use
 * on that class or any ancestor of it (the same licence `cortex-core`'s `traverseTyped` enforces at
 * a hop), so a class inherits the properties declared for its ancestors.
 *
 * ## The OWL axioms read on top of the tree
 *
 * Six OWL 2 constructs make the answer richer without making the module a full DL reasoner:
 *
 * 1. `equivalentClass` between named classes merges them into one class for every calculation —
 *    they share ancestors, inherited properties and disjointness — while `equivalents` names the
 *    other members of the group so the merge is visible rather than silent. A merge is not a cycle:
 *    the cycle predicate runs on the quotient graph of groups, so two equivalent classes that each
 *    state no parents are not reported as a loop while their parents' parents are.
 * 2. `subPropertyOf` between properties narrows the domain licence rather than widening it: using
 *    a sub-property entails using every super-property (OWL 2 RL `prp-spo1`), so a class inherits
 *    a property only when the property's own domain and every declared super-property domain hold
 *    for that class — the stated domain of the property and every stated domain above it are all
 *    in the class's closure. The transitive super-property list is reported as `superProperties`,
 *    so a reader can see which statements produced the licence.
 * 3. `disjointWith` between named classes contradicts any class whose closure (itself, its
 *    equivalent group and its ancestors) contains both ends — an unsatisfiable class. A disjoint
 *    class with itself is the same rule with both ends equal.
 * 4. Named `intersection` and `union` class expressions (`owl:intersectionOf`, `owl:unionOf`)
 *    follow the sound OWL 2 RL rules over a finite term universe: an intersection is a subclass
 *    of each operand (`cls-int2`), a class that is a subclass of every operand is a subclass of
 *    the intersection (`cls-int1`), each operand is a subclass of the union (`cls-uni`), and a
 *    union is a subclass of every class that is a superclass of all its operands (union
 *    elimination). Expressions may be nested; operands that name no declared class are kept as
 *    referenced classes, so an open model stays open.
 * 5. A `complement` expression (`owl:complementOf`) is read through disjointness: `X subClassOf
 *    ¬A` means that `X` is disjoint with `A`, so a class whose closure contains both `X` and `A`
 *    is unsatisfiable. A complement whose operand is another expression derives no named
 *    disjoint pair and is carried only for the `definitions` text; the reading never claims an
 *    inference it did not make.
 *
 * 6. Named `hasValue`, `someValuesFrom`, `allValuesFrom`, `maxCardinality` and
 *    `maxQualifiedCardinality` restrictions (`restrictions`) are anonymous classes over a declared
 *    object property; the rules of OWL 2 RL Table 6 derive types from facts (`cls-hv2`, `cls-svf1`,
 *    `cls-svf2`, `cls-avf`) and facts from types (`cls-hv1`), closed together with the fact store,
 *    derive equality from a one-cardinality restriction (`cls-maxc2`, `cls-maxqc3`, `cls-maxqc4`)
 *    and refuse a zero-cardinality one (`cls-maxc1`, `cls-maxqc1`, `cls-maxqc2`). Their ids are
 *    class terms like expression ids and render as `∃p.C`, `∀p.C`, `∃p.{a}`, `≤n p` and `≤n p.C`
 *    in `definitions`. A class may also enumerate its members (`oneOf`), which types every member
 *    with the class (`cls-oo`).
 *
 * A class whose `equivalentClass` list names an expression carries the rendered expression in
 * `definitions` (`A ⊓ B`, `A ⊔ B`, `¬A`), so a reader sees why the inferred ancestors are there.
 *
 * ## Individuals and property chains
 *
 * A sixth group of rules runs over the named individuals the document declares (optionally), over
 * object property assertions between them and — for the datatype property rules only — over
 * literal-valued assertions of declared datatype properties (`literalFacts`, collected separately
 * from the object fact store; see "Datatype property literals and literal negative assertions").
 * The profiles stay the sound subset a reader can replay by hand:
 *
 * - `prp-dom` and `prp-rng`: an assertion `(x, p, y)` types `x` with every class implied by `p`'s
 *   domain and `y` with every class implied by `p`'s range. An implied class is the term's
 *   subsumption closure: its equivalence group, every named ancestor, and — when the term is a
 *   class expression — every named class above the expression, the same closure the class reading
 *   prints.
 * - `prp-spo1`: an assertion of a sub-property entails the assertion of every super-property, so
 *   the fact store is closed under `superProperties`.
 * - `prp-spo2`: a property `p` with a `chain` `[p₁, …, pₙ]` (the ordered list the document
 *   states) derives `(x, p, z)` whenever `x -p₁-> … -pₙ-> z` is already in the store. The list is
 *   the one field kept in stated order, because a chain is a composition and not a set; the
 *   fixpoint runs until neither a super-property nor a chain adds a fact, so a chain built on a
 *   derived fact or a derived property reaches its own conclusion.
 * - Type closure: an individual's types are closed under the class subsumption computed above
 *   (equivalence groups, ancestors and class-expression rules), so a type derived through an
 *   intersection or a union is reported like any other.
 * - Contradiction: an individual whose type closure holds both ends of a `disjointWith` pair is
 *   reported in `individualContradictions` with the pair — the individual-level sibling of the
 *   unsatisfiable-class list, kept separate because "this class cannot have members" and "this
 *   member cannot belong to the class it belongs to" are different sentences.
 *
 * `types` and `facts` are the closures; `inferredTypes` and `inferredFacts` are the members of each
 * that the document did not state, so a page can mark what the rules added rather than showing an
 * unlabelled blend of both.
 *
 * ## Individual equality
 *
 * Equality between named individuals is read as its own equivalence relation over the individuals
 * the document declares (OWL 2 Profiles §4.3 Table 4). `sameAs` merges the individuals that state
 * it, transitively; every member of a merged group carries the group's types and facts (`eq-rep-s`
 * and `eq-rep-o`), while `inferredTypes` and `inferredFacts` still name only what the individual
 * itself did not assert. `differentFrom` is symmetric; the pair is carried across the same groups,
 * so a group is reported different from every member of the group it was stated against.
 *
 * A stated `differentFrom` pair whose two individuals fall in one `sameAs` group — including an
 * individual stated different from itself — is a contradiction (`eq-diff1`): the pair is reported
 * in `equalityClashes` rather than refused. `owl:AllDifferent` lists are expanded to pairwise
 * `differentFrom` by the importer, so a member of an `AllDifferent` list that is also stated
 * `sameAs` another individual reports the same clash (`eq-diff2`, `eq-diff3`). `eq-rep-p`, the
 * replacement of a predicate through a property equality, is not read: property equality is not a
 * field this document carries.
 *
 * ## Functional properties, inverse functional properties and keys
 *
 * Three more property rules derive equality instead of being stated as `sameAs` (OWL 2 Profiles
 * §4.3 Table 5). `functional: true` on an object property reads `prp-fp`: two values of one
 * subject are the same individual. `inverseFunctional: true` reads `prp-ifp`: two subjects with
 * one value are the same individual. A class `hasKey` list of object property ids reads
 * `prp-key`: two members of the class that share every key value are the same individual; a
 * member that states no value for a key property cannot match on that key and is skipped. Every
 * derived equality merges the two `sameAs` groups exactly as a stated `sameAs` does, and the
 * group table, the fact store and the type closures are rebuilt until a round derives no new
 * equality — so a functional property whose merged value completes a chain, a key, or another
 * functional property reaches its own conclusion. Each merged pair is reported in
 * `inferredEqualities` with the rule and the property or class it came from, sorted by rule, via
 * then pair; a derived equality that puts two stated-different individuals in one group lands in
 * `equalityClashes` like a stated one (eq-diff1).
 *
 * ## Inverse properties and disjoint properties
 *
 * Two more property axioms make the object property graph behave like a graph rather than a
 * directional table. `inverseOf: [q]` on an object property reads `prp-inv1` and `prp-inv2` (OWL 2
 * Profiles §4.3 Table 5): an assertion `(x, p, y)` entails `(y, q, x)` and an assertion
 * `(y, q, x)` entails `(x, p, y)`. The axiom is symmetric, so both ends list each other whether the
 * document stated one side or both, and the reverse facts join the same inner fixpoint as
 * super-properties and chains — an inverse fact therefore triggers `prp-spo1`, `prp-spo2` and the
 * domain and range types like any other fact. A self-inverse property (`p inverseOf p`) is read
 * the same way and gives `(y, p, x)` for `(x, p, y)`.
 *
 * `disjointWith: [q]` on an object property reads `prp-pdw`: an assertion `(x, p, y)` and an
 * assertion `(x, q, y)` for two disjoint properties make the model inconsistent. The axiom is
 * symmetric and `p disjointWith p` is allowed: every assertion of a self-disjoint property is a
 * clash. A clash is reported in `propertyClashes` with the two properties sorted and the subject
 * then object of the shared assertion (both are `sameAs` group roots), sorted by properties then
 * individuals. The pair is directional: `(x, p, y)` and `(y, q, x)` are not a clash. The
 * importer expands `owl:AllDisjointProperties` lists to pairwise `disjointWith` statements
 * (`prp-adp`), so the same reading covers both the pairwise and the list form.
 *
 * ## Symmetric, transitive, asymmetric and irreflexive properties
 *
 * Four property characteristics complete the OWL 2 RL Table 5 property rules. `symmetric: true` on
 * an object property reads `prp-symp`: `(x, p, y)` entails `(y, p, x)`. `transitive: true` reads
 * `prp-trp`: `(x, p, y)` with `(y, p, z)` entails `(x, p, z)`, closed to a fixpoint inside the same
 * inner loop as super-properties, chains and inverses, so symmetric and transitive facts feed
 * `prp-spo1`, `prp-spo2` and the domain and range types like any other fact. The two are
 * inferences and report nothing on their own.
 *
 * `asymmetric: true` reads `prp-asyp` and `irreflexive: true` reads `prp-irp`: both are
 * inconsistency rules, so an assertion that violates them lands in `propertyViolations` rather
 * than being refused. An asymmetric property with both `(x, p, y)` and `(y, p, x)` (including a
 * self-loop `(x, p, x)`) is one violation reported as the unordered pair sorted by code point; an
 * irreflexive property with `(x, p, x)` is a violation with the self-pair. A property that is both
 * asymmetric and irreflexive reports a self-loop under both rules, because each rule stands on its
 * own. Violations carry the property, the rule (`prp-asyp` or `prp-irp`) and the pair, sorted by
 * property, rule, then pair, on the `sameAs` group roots after the model is closed.
 *
 * ## Equivalent properties and negative property assertions
 *
 * `equivalentProperty: [q]` on an object property reads `prp-eqp1` and `prp-eqp2` (OWL 2 Profiles
 * §4.3 Table 5): an assertion `(x, p, y)` entails `(x, q, y)` and an assertion `(x, q, y)` entails
 * `(x, p, y)`. The axiom is symmetric, so both ends list each other whether the document stated one
 * side or both, and the copied facts join the same inner fixpoint as super-properties, chains,
 * inverses and the property characteristics — so an equal fact triggers every other property rule
 * like any stated one.
 *
 * `negativeAssertions: [{ source, property, target }]` reads `prp-npa1`: the document denies that
 * `(source, property, target)` holds (`owl:NegativePropertyAssertion`). The pair is checked
 * against the closed fact store, so a denial contradicted by a stated fact, by a `sameAs` merge,
 * by a sub-property or by an equivalent property is reported in `propertyViolations` under rule
 * `prp-npa1`, with the property and the pair as `sameAs` group roots in the denial's direction.
 * A negative assertion is never an inference: when the pair is absent it reports nothing.
 *
 * ## Datatype property literals and literal negative assertions
 *
 * An individual may also carry `literalFacts: [{ property, value, datatype?, language? }]`, the
 * literal-valued assertions of declared datatype properties (`value` is the lexical form, possibly
 * empty; `datatype` is an optional IRI and `language` an optional tag, never both). A literal's
 * RDF term identity is its lexical form, datatype (the absent default is `xsd:string`, and a
 * language tag implies `rdf:langString`) and lower-cased language tag; the canonical term
 * printed by the reading is `"value"`, `"value"@language` or `"value"^^<datatype>`, with `"`, `\`,
 * newline, carriage return and tab escaped. Literal facts are collected on the `sameAs` group root
 * and close under `subPropertyOf` between datatype properties (`prp-spo1`), and a literal fact
 * types its subject with the domain of its datatype property (`prp-dom`); a literal is not an
 * individual, so `prp-rng` adds no type for one. Literal facts never enter the object property
 * rules (chains, inverses, symmetry, transitivity, functionality, keys).
 *
 * `negativeLiteralAssertions: [{ source, property, value, datatype?, language? }]` reads
 * `prp-npa2`: the document denies that `(source, property, literal)` holds. When the final closed
 * store relates the source's `sameAs` group root to that exact literal term by the property (stated,
 * merged, or inherited through a `subPropertyOf` chain), the denial is reported in
 * `literalViolations` as `{ source, property, literal }` with the source as its group root; when
 * the literal is absent it reports nothing. The reading echoes the denials in
 * `negativeLiteralAssertions` as `{ source, property, literal }` with the canonical literal term.
 * A literal fact on a property that is not a declared datatype property, a malformed literal
 * (non-string value, blank datatype or language, both at once) and a negative literal assertion on
 * a non-datatype property or with an undeclared source are named errors.
 *
 * ## Property restrictions
 *
 * A document may carry `restrictions: [{ id, kind, onProperty, value | onClass, subClassOf,
 * equivalentClass }]`, each one an anonymous class (`owl:Restriction`) naming a declared object
 * property and one of three fillers read by OWL 2 Profiles §4.3 Table 6 ("The Semantics of
 * Classes"):
 *
 * - `hasValue` names an individual: `cls-hv1` gives every member `(u, p, a)`, and `cls-hv2` types
 *   every individual that already has `(u, p, a)` with the restriction.
 * - `someValuesFrom` names a class term: `cls-svf1` types `u` with the restriction when `u` has a
 *   `p` fact whose object belongs to the filler, and `cls-svf2` does the same for
 *   `owl:someValuesFrom owl:Thing`, the implicit top class every declared individual belongs to
 *   without it being added to the reported `types`.
 * - `allValuesFrom` names a class term: `cls-avf` types every `p` value of a member with the
 *   filler; an `allValuesFrom owl:Thing` restriction adds nothing, because every individual is
 *   already in the top class.
 *
 * A restriction id is a class term like an expression id: it takes part in the subsumption closure
 * (a class `subClassOf` a restriction inherits it, a restriction's own `subClassOf` and
 * `equivalentClass` give the closure and the rendered definition `∃p.C`, `∀p.C`, `∃p.{a}`), it is
 * reported in `restrictionCount` rather than `expressionCount`, and it is never a named class.
 * Satisfaction depends on facts, so the type closure is recomputed from the fact store to a
 * fixpoint together with the fact closure: a type gained by a restriction rule can produce a
 * `cls-hv1` fact, and a fact gained anywhere can satisfy another restriction. Derived types and
 * facts appear in `types`, `inferredTypes`, `facts` and `inferredFacts` like any other inference,
 * and feed the contradictions, functional and key equalities and negative-assertion checks.
 *
 * ## Cardinality restrictions and class enumerations
 *
 * Two more restriction kinds complete OWL 2 RL Table 6 ("The Semantics of Classes").
 * `maxCardinality` carries a `cardinality` of 0 or 1 and no `onClass`; `maxQualifiedCardinality`
 * carries a `cardinality` of 0 or 1 and an `onClass` (the top class `owl:Thing` is allowed and
 * makes the two forms agree: `cls-maxc1` is `cls-maxqc2` and `cls-maxc2` is `cls-maxqc4`).
 *
 * - A zero-cardinality restriction refuses every value: a member `(u, rdf:type, R)` with a `p`
 *   value `y` is reported in `cardinalityClashes` under `cls-maxc1` (unqualified),
 *   `cls-maxqc1` (qualified, `y` belongs to the filler) or `cls-maxqc2` (`owl:Thing`). Each
 *   clash names the restriction, the rule, the property, the individual and the value, sorted by
 *   restriction, individual then value; the closed fact store is read after all other rules.
 * - A one-cardinality restriction equates its values (`cls-maxc2`, `cls-maxqc3` when both values
 *   belong to the filler, `cls-maxqc4` for `owl:Thing`): two values of one member are the same
 *   individual. The merge joins the same outer `sameAs` fixpoint as the functional, inverse
 *   functional and key rules, so a merged value completes a chain, key or restriction in the next
 *   round, and a derived equality that clashes with a stated `differentFrom` lands in
 *   `equalityClashes` like a stated one. Each merge is reported in `inferredEqualities` with the
 *   rule and the restriction id as `via`.
 * - A class's `oneOf` list enumerates its members (`owl:oneOf`); `cls-oo` types every listed
 *   individual with the class, so an enumerated member joins the class's disjointness, domain and
 *   range, restriction and equality rules like any asserted member. The list is sorted by code
 *   point in the reading and renders as `{a, b}` in `definitions`.
 *
 * ## What the document refuses by name
 *
 * A property chain shorter than two members, a chain on a datatype property, a chain member that
 * names no declared object property, a `functional`, `inverseFunctional`, `symmetric`, `transitive`,
 * `asymmetric` or `irreflexive` flag that is not a boolean, any of those flags on a datatype
 * property, a `hasKey` member that names no declared object
 * property, an `inverseOf`, `disjointWith` or `equivalentProperty` entry on a datatype property or
 * one that names no declared object property, an individual id that is also a class or property id,
 * a type that names an expression, a fact whose property is not a declared object property, a fact
 * whose object is not a declared individual, a `sameAs` or `differentFrom` entry that names no
 * declared individual, a negative assertion whose property is not a declared object property or
 * whose ends name no declared individuals, a literal fact whose property is not a declared
 * datatype property, a negative literal assertion on a non-datatype property or with an
 * undeclared source, a literal whose value is not a string or that carries a datatype and a
 * language tag at once, a restriction whose `onProperty` names no declared
 * object property, a `hasValue` restriction whose `value` names no declared individual, a
 * cardinality restriction whose `cardinality` is not 0 or 1, a `maxQualifiedCardinality`
 * restriction without a non-blank `onClass`, a `oneOf` member that names no declared individual
 * and a restriction id that is also a class or class expression id are each a named error. A type
 * or an
 * object that names a class the document
 * does not declare stays legal: the model is open there, and the name is reported in `undeclared`
 * instead of being refused.
 *
 * ## How the warnings are drawn
 *
 * A subclass cycle (`A subClassOf B`, `B subClassOf A`) is a modelling defect, not a reason to
 * refuse the document: every class on a cycle reaches itself through its parents, which is exactly
 * the predicate reported in `cyclic` while the closure still terminates. A class that states
 * itself as its own parent (`A subClassOf A`) is reported the same way even though the quotient
 * edge is dropped from the ancestor walk. The cycle predicate runs on the stated named-class
 * graph (equivalence groups collapsed), never on expression-derived edges, because a definition
 * cycle (`C ≡ A ⊓ B`, `A ⊑ B`) is semantic equivalence rather than a modelling loop. A reference
 * to a class the document does not declare (`subClassOf`, `equivalentClass`, `disjointWith`, a
 * property `domain`, an object property's `range`, an expression operand or an expression's own
 * axioms) is recorded in `undeclared` — the model is open at that point, and a view that hid it
 * would present an incomplete model as a complete one. Datatype property ranges are XSD
 * datatypes, not classes, so they are never counted as undeclared class references.
 *
 * ## Determinism
 *
 * Classes and properties are sorted by code point, and so are every ancestor list, inherited
 * property list, equivalent list, super-property list, definition list and warning list, so the
 * same document always produces the same reading regardless of the order the classes, parents or
 * axioms were written in. Equivalence groups take the smallest code point as their root, which
 * makes every group-derived answer independent of which class was named first. `definition` text
 * sorts operands by code point for the same reason. Inverse and disjoint property links are
 * symmetric and sorted by code point, equivalent property links are symmetric and sorted the same
 * way, property clashes are sorted by properties then subject then object, negative assertions by
 * source, property then target, property violations by property, rule then pair and cardinality
 * clashes by restriction, individual then value. Individuals are sorted by id, their
 * types and
 * inferred types by code point, their facts by property then object, and their `sameAs` and
 * `differentFrom` lists by code point; an equality group takes its smallest id as its root, so a
 * group's shared types, facts and differences do not depend on which member stated them. The one
 * field that keeps its stated order is a property's `chain`, because composition is ordered.
 * `links` is the number of closure edges (the sum of every class's ancestor count), including the
 * edges contributed by a cycle and the ancestors derived through class expressions.
 */

import { codePointCompare } from '@agentix-e/cortex-core/ontology';

/** The top class: every declared individual belongs to it without it being reported as a type. */
const OWL_THING = 'http://www.w3.org/2002/07/owl#Thing';

/** The plain literal datatype: an absent `datatype` field and this IRI name the same term. */
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

/** One class with its inferred ancestors, inherited properties and equivalent classes. */
export type ReasoningClass = {
  readonly id: string;
  /** Transitive `subClassOf` ancestors, excluding the class and its equivalent group. */
  readonly ancestors: readonly string[];
  /** Property ids whose domain is the class or one of its ancestors, sorted by code point. */
  readonly inherited: readonly string[];
  /** The other declared or referenced classes equivalent to this one, sorted by code point. */
  readonly equivalents: readonly string[];
  /** Rendered class expressions this class is equivalent to, sorted by code point. */
  readonly definitions?: readonly string[];
  /** Object property ids whose values identify a member (`owl:hasKey`), sorted by code point. */
  readonly hasKey?: readonly string[];
  /** Individuals the class enumerates (`owl:oneOf`, cls-oo), sorted by code point. */
  readonly oneOf?: readonly string[];
};

/** One property as the reasoning reading carries it, with its transitive super-properties. */
export type ReasoningProperty = {
  readonly id: string;
  readonly kind: 'object' | 'datatype';
  readonly domain: string;
  readonly range: string;
  /** Transitive `subPropertyOf` ancestors, excluding the property itself, sorted by code point. */
  readonly superProperties: readonly string[];
  /**
   * The ordered property chain this property is composed from (`owl:propertyChainAxiom`), when the
   * document states one; the list keeps its stated composition order.
   */
  readonly chain?: readonly string[];
  /** True when the property is functional (`owl:FunctionalProperty`, prp-fp); absent otherwise. */
  readonly functional?: boolean;
  /**
   * True when the property is inverse functional (`owl:InverseFunctionalProperty`, prp-ifp);
   * absent otherwise.
   */
  readonly inverseFunctional?: boolean;
  /** True when the property is symmetric (`owl:SymmetricProperty`, prp-symp); absent otherwise. */
  readonly symmetric?: boolean;
  /** True when the property is transitive (`owl:TransitiveProperty`, prp-trp); absent otherwise. */
  readonly transitive?: boolean;
  /** True when the property is asymmetric (`owl:AsymmetricProperty`, prp-asyp); absent otherwise. */
  readonly asymmetric?: boolean;
  /** True when the property is irreflexive (`owl:IrreflexiveProperty`, prp-irp); absent otherwise. */
  readonly irreflexive?: boolean;
  /**
   * The object properties this one is the inverse of (`owl:inverseOf`, prp-inv1/prp-inv2), sorted
   * by code point; symmetric, so both ends name each other.
   */
  readonly inverseOf?: readonly string[];
  /**
   * The object properties this one is disjoint with (`owl:propertyDisjointWith`, prp-pdw), sorted
   * by code point; symmetric, so both ends name each other.
   */
  readonly disjointWith?: readonly string[];
  /**
   * The object properties equivalent to this one (`owl:equivalentProperty`, prp-eqp1/prp-eqp2),
   * sorted by code point; symmetric, so both ends name each other.
   */
  readonly equivalentProperty?: readonly string[];
};

/** One object property assertion between two named individuals. */
export type ReasoningFact = {
  readonly property: string;
  readonly object: string;
};

/** One literal assertion of a datatype property; `datatype` and `language` are exclusive. */
export type ReasoningLiteralFact = {
  readonly property: string;
  /** The lexical form, possibly empty. */
  readonly value: string;
  /** The datatype IRI; absent for the `xsd:string` default and for language-tagged literals. */
  readonly datatype?: string;
  /** The lower-cased language tag; absent when the literal has no tag. */
  readonly language?: string;
};

/** One individual: the closure of its types and object property facts, asserted and inferred. */
export type ReasoningIndividual = {
  readonly id: string;
  /** Every type the individual holds, asserted or inferred, sorted by code point. */
  readonly types: readonly string[];
  /** The members of `types` the rules derived rather than the document stating them. */
  readonly inferredTypes: readonly string[];
  /** Every object property fact of the individual, sorted by property then object. */
  readonly facts: readonly ReasoningFact[];
  /** The members of `facts` the rules derived rather than the document stating them. */
  readonly inferredFacts: readonly ReasoningFact[];
  /**
   * Every datatype property literal fact of the individual, sorted by property then canonical
   * literal; absent when the individual has none.
   */
  readonly literalFacts?: readonly ReasoningLiteralFact[];
  /**
   * The members of `literalFacts` the closure derived rather than the document stating them;
   * absent when empty.
   */
  readonly inferredLiteralFacts?: readonly ReasoningLiteralFact[];
  /** The other members of this individual's `sameAs` group, sorted by code point. */
  readonly sameAs?: readonly string[];
  /** Individuals in another group this individual's group is stated `differentFrom`, sorted. */
  readonly differentFrom?: readonly string[];
};

/** One individual that carries both ends of a `disjointWith` pair. */
export type ReasoningIndividualContradiction = {
  readonly individual: string;
  /** The two disjoint classes, sorted by code point; both equal for a self-disjoint class. */
  readonly disjoint: readonly [string, string];
};

/** One equality the property or cardinality rules derived: two individuals merged by a rule. */
export type ReasoningInferredEquality = {
  /**
   * The OWL 2 RL rule that fired: functional property, inverse functional property, a key or a
   * one-cardinality restriction (unqualified, qualified on a class, qualified on `owl:Thing`).
   */
  readonly rule: 'prp-fp' | 'prp-ifp' | 'prp-key' | 'cls-maxc2' | 'cls-maxqc3' | 'cls-maxqc4';
  /** The two individuals the rule merged, sorted by code point. */
  readonly individuals: readonly [string, string];
  /** The property (prp-fp, prp-ifp), class (prp-key) or restriction (cls-maxc*) the rule fired on. */
  readonly via: string;
};

/** One pair of individuals the document states both the same and different. */
export type ReasoningEqualityClash = {
  /** The two individuals, sorted by code point; both equal for a self-difference. */
  readonly individuals: readonly [string, string];
};

/** One pair of individuals two disjoint properties both relate the same way (prp-pdw, prp-adp). */
export type ReasoningPropertyClash = {
  /** The two disjoint object properties, sorted by code point; both equal for a self-disjoint one. */
  readonly properties: readonly [string, string];
  /** The shared assertion's subject then object, as `sameAs` group roots; not sorted as a pair. */
  readonly individuals: readonly [string, string];
};

/** One stated negative property assertion (`owl:NegativePropertyAssertion`, prp-npa1). */
export type ReasoningNegativeAssertion = {
  readonly source: string;
  readonly property: string;
  readonly target: string;
};

/** One stated negative datatype property assertion (prp-npa2), with the canonical literal term. */
export type ReasoningNegativeLiteralAssertion = {
  readonly source: string;
  readonly property: string;
  /** The canonical literal term: `"value"`, `"value"@tag` or `"value"^^<datatype>`. */
  readonly literal: string;
};

/** One literal assertion a negative datatype property assertion denies (prp-npa2). */
export type ReasoningLiteralViolation = {
  /** The denial's source individual, as its `sameAs` group root. */
  readonly source: string;
  readonly property: string;
  /** The canonical literal term the source holds. */
  readonly literal: string;
};

/**
 * One assertion that violates an asymmetric, irreflexive or negatively asserted property
 * (prp-asyp, prp-irp, prp-npa1).
 */
export type ReasoningPropertyViolation = {
  /** The object property that carries the characteristic or the denied assertion. */
  readonly property: string;
  /** The OWL 2 RL rule the assertion violates. */
  readonly rule: 'prp-asyp' | 'prp-irp' | 'prp-npa1';
  /**
   * The pair the violation is about: sorted by code point for prp-asyp (both directions hold, so
   * the order carries no meaning), `[x, x]` for a prp-irp self-loop and the denial's source then
   * target for prp-npa1.
   */
  readonly individuals: readonly [string, string];
};

/**
 * One value a zero-cardinality restriction refuses: a member of the restriction has the value by
 * the restricted property (cls-maxc1, cls-maxqc1 or cls-maxqc2).
 */
export type ReasoningCardinalityClash = {
  /** The zero-cardinality restriction the individual belongs to. */
  readonly restriction: string;
  /** The OWL 2 RL rule the value violates. */
  readonly rule: 'cls-maxc1' | 'cls-maxqc1' | 'cls-maxqc2';
  /** The object property the restriction is on. */
  readonly property: string;
  /** The individual the restriction types, as a `sameAs` group root. */
  readonly individual: string;
  /** The value the individual has, as a `sameAs` group root. */
  readonly value: string;
};

/** One unsatisfiable class: both ends of a `disjointWith` pair lie inside its closure. */
export type ReasoningContradiction = {
  readonly class: string;
  /** The two disjoint classes, sorted by code point; both equal for a self-disjoint class. */
  readonly disjoint: readonly [string, string];
};

/** The reasoning reading of one ontology document. */
export type OntologyReasoning = {
  readonly id: string;
  /** Every declared class, sorted by code point. */
  readonly classes: readonly ReasoningClass[];
  /** Every declared property, sorted by code point. */
  readonly properties: readonly ReasoningProperty[];
  /** Referenced class ids the document does not declare, sorted by code point. */
  readonly undeclared: readonly string[];
  /** Classes that reach themselves through `subClassOf`, sorted by code point. */
  readonly cyclic: readonly string[];
  /** Unsatisfiable classes and the disjoint pair that makes them so, sorted by class then pair. */
  readonly contradictions: readonly ReasoningContradiction[];
  /** The number of closure edges: the sum of every class's ancestor count. */
  readonly links: number;
  /** How many named class expressions the document carries. */
  readonly expressionCount: number;
  /** How many property restrictions the document carries. */
  readonly restrictionCount: number;
  /** Every declared individual, sorted by code point. */
  readonly individuals: readonly ReasoningIndividual[];
  /** Individuals that carry both ends of a disjoint pair, sorted by individual then pair. */
  readonly individualContradictions: readonly ReasoningIndividualContradiction[];
  /** Pairs stated both the same and different, sorted by first then second individual. */
  readonly equalityClashes: readonly ReasoningEqualityClash[];
  /** Assertions of two disjoint properties on one pair, sorted by properties then individuals. */
  readonly propertyClashes: readonly ReasoningPropertyClash[];
  /** Assertions violating an asymmetric, irreflexive or denied property, by property, rule, pair. */
  readonly propertyViolations: readonly ReasoningPropertyViolation[];
  /** Values a zero-cardinality restriction refuses, by restriction, individual then value. */
  readonly cardinalityClashes: readonly ReasoningCardinalityClash[];
  /** The stated negative assertions, sorted by source, property then target. */
  readonly negativeAssertions: readonly ReasoningNegativeAssertion[];
  /** The stated negative literal assertions, sorted by source, property then canonical literal. */
  readonly negativeLiteralAssertions: readonly ReasoningNegativeLiteralAssertion[];
  /** Literal assertions violating a negative literal assertion (prp-npa2), sorted. */
  readonly literalViolations: readonly ReasoningLiteralViolation[];
  /** Equalities derived by the functional, key and cardinality rules, by rule, via then pair. */
  readonly inferredEqualities: readonly ReasoningInferredEquality[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Read an optional list of non-blank ids; the field's own name and noun go into the refusal. */
function checkIdList(value: unknown, field: string, noun: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !isNonBlankString(item))) {
    throw new Error(`reasonOntology needs ${field} to be an array of non-blank ${noun} ids`);
  }
  return value as readonly string[];
}

type CheckedClass = {
  readonly id: string;
  readonly parents: readonly string[];
  readonly equivalents: readonly string[];
  readonly disjoint: readonly string[];
  readonly hasKey: readonly string[];
  readonly oneOf: readonly string[];
};

function checkClass(raw: unknown, anonymousIds: ReadonlySet<string>): CheckedClass {
  if (!isRecord(raw) || !isNonBlankString(raw['id'])) {
    throw new Error('reasonOntology needs every class to carry a non-blank id');
  }
  const disjoint = checkIdList(raw['disjointWith'], 'disjointWith', 'class');
  if (disjoint.some((id) => anonymousIds.has(id))) {
    throw new Error('reasonOntology needs disjointWith to name classes, not class expressions');
  }
  const hasKey = [...checkIdList(raw['hasKey'], 'hasKey', 'property')].sort(codePointCompare);
  const oneOf = [...new Set(checkIdList(raw['oneOf'], 'oneOf', 'individual'))].sort(
    codePointCompare,
  );
  return {
    id: raw['id'],
    parents: checkIdList(raw['subClassOf'], 'subClassOf', 'class'),
    equivalents: checkIdList(raw['equivalentClass'], 'equivalentClass', 'class'),
    disjoint,
    hasKey,
    oneOf,
  };
}

type CheckedProperty = {
  readonly id: string;
  readonly kind: 'object' | 'datatype';
  readonly domain: string;
  readonly range: string;
  readonly parents: readonly string[];
  readonly chain: readonly string[];
  readonly functional: boolean;
  readonly inverseFunctional: boolean;
  readonly symmetric: boolean;
  readonly transitive: boolean;
  readonly asymmetric: boolean;
  readonly irreflexive: boolean;
  readonly inverseOf: readonly string[];
  readonly disjointWith: readonly string[];
  readonly equivalentProperty: readonly string[];
};

/** Read an optional boolean property characteristic, named on refusal. */
function checkFlag(value: unknown, field: string, propertyId: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw new Error(
      `reasonOntology needs the ${field} flag of property "${propertyId}" to be true or false`,
    );
  }
  return value;
}

function checkProperty(raw: unknown): CheckedProperty {
  if (!isRecord(raw) || !isNonBlankString(raw['id'])) {
    throw new Error('reasonOntology needs every property to carry a non-blank id');
  }
  const kind = raw['kind'];
  if (kind !== 'object' && kind !== 'datatype') {
    throw new Error('reasonOntology needs every property kind to be object or datatype');
  }
  const domain = raw['domain'];
  const range = raw['range'];
  if (!isNonBlankString(domain) || !isNonBlankString(range)) {
    throw new Error('reasonOntology needs every property to carry a non-blank domain and range');
  }
  const chain = checkIdList(raw['chain'], 'chain', 'property');
  if (chain.length === 1) {
    throw new Error('reasonOntology needs a property chain to name at least two properties');
  }
  if (chain.length > 0 && kind !== 'object') {
    throw new Error('reasonOntology needs a property chain to belong to an object property');
  }
  const functional = checkFlag(raw['functional'], 'functional', raw['id']);
  const inverseFunctional = checkFlag(raw['inverseFunctional'], 'inverseFunctional', raw['id']);
  if (functional && kind !== 'object') {
    throw new Error('reasonOntology needs a functional property to be an object property');
  }
  if (inverseFunctional && kind !== 'object') {
    throw new Error('reasonOntology needs an inverse functional property to be an object property');
  }
  const symmetric = checkFlag(raw['symmetric'], 'symmetric', raw['id']);
  if (symmetric && kind !== 'object') {
    throw new Error('reasonOntology needs a symmetric property to be an object property');
  }
  const transitive = checkFlag(raw['transitive'], 'transitive', raw['id']);
  if (transitive && kind !== 'object') {
    throw new Error('reasonOntology needs a transitive property to be an object property');
  }
  const asymmetric = checkFlag(raw['asymmetric'], 'asymmetric', raw['id']);
  if (asymmetric && kind !== 'object') {
    throw new Error('reasonOntology needs an asymmetric property to be an object property');
  }
  const irreflexive = checkFlag(raw['irreflexive'], 'irreflexive', raw['id']);
  if (irreflexive && kind !== 'object') {
    throw new Error('reasonOntology needs an irreflexive property to be an object property');
  }
  const inverseOf = checkIdList(raw['inverseOf'], 'inverseOf', 'property');
  const disjointWith = checkIdList(raw['disjointWith'], 'disjointWith', 'property');
  const equivalentProperty = checkIdList(
    raw['equivalentProperty'],
    'equivalentProperty',
    'property',
  );
  if (inverseOf.length > 0 && kind !== 'object') {
    throw new Error('reasonOntology needs a property with an inverseOf to be an object property');
  }
  if (disjointWith.length > 0 && kind !== 'object') {
    throw new Error('reasonOntology needs a disjoint property to be an object property');
  }
  if (equivalentProperty.length > 0 && kind !== 'object') {
    throw new Error(
      'reasonOntology needs a property with an equivalentProperty to be an object property',
    );
  }
  return {
    id: raw['id'],
    kind,
    domain,
    range,
    parents: checkIdList(raw['subPropertyOf'], 'subPropertyOf', 'property'),
    chain,
    functional,
    inverseFunctional,
    symmetric,
    transitive,
    asymmetric,
    irreflexive,
    inverseOf,
    disjointWith,
    equivalentProperty,
  };
}

type CheckedFact = {
  readonly property: string;
  readonly object: string;
};

type CheckedIndividual = {
  readonly id: string;
  readonly types: readonly string[];
  readonly facts: readonly CheckedFact[];
  readonly literalFacts: readonly CheckedLiteralFact[];
  readonly sameAs: readonly string[];
  readonly differentFrom: readonly string[];
};

/** One list of individual ids on an individual: `sameAs` or `differentFrom`, named on refusal. */
function checkIndividualLinks(
  value: unknown,
  field: string,
  individualId: string,
): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !isNonBlankString(item))) {
    throw new Error(
      `reasonOntology needs the ${field} of individual "${individualId}" to be individual ids`,
    );
  }
  return value as readonly string[];
}

/** The stated types of one individual: a list of non-blank class ids, never an expression id. */
function checkIndividualTypes(
  value: unknown,
  individualId: string,
  anonymousIds: ReadonlySet<string>,
): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !isNonBlankString(item))) {
    throw new Error(
      `reasonOntology needs the types of individual "${individualId}" to be class ids`,
    );
  }
  const types = value as readonly string[];
  if (types.some((type) => anonymousIds.has(type))) {
    throw new Error(
      `reasonOntology needs the types of individual "${individualId}" to name classes, not class expressions`,
    );
  }
  return types;
}

/** The stated facts of one individual: a list of `{property, object}` pairs of non-blank ids. */
function checkIndividualFacts(value: unknown, individualId: string): readonly CheckedFact[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(
      `reasonOntology needs the facts of individual "${individualId}" to be an array`,
    );
  }
  return value.map((raw) => {
    if (!isRecord(raw) || !isNonBlankString(raw['property']) || !isNonBlankString(raw['object'])) {
      throw new Error(
        `reasonOntology needs every fact of individual "${individualId}" to carry a non-blank property and object`,
      );
    }
    return { property: raw['property'], object: raw['object'] };
  });
}

/** A validated literal: its lexical form, datatype or language and canonical term. */
type CheckedLiteral = {
  readonly value: string;
  readonly datatype?: string;
  readonly language?: string;
  /** The canonical RDF 1.1 term: `"value"`, `"value"@tag` or `"value"^^<datatype>`. */
  readonly term: string;
};

/** One stated literal fact of a datatype property. */
type CheckedLiteralFact = {
  readonly property: string;
  readonly literal: CheckedLiteral;
};

/** One stated negative literal assertion. */
type CheckedNegativeLiteral = {
  readonly source: string;
  readonly property: string;
  readonly literal: CheckedLiteral;
};

/** Escape a lexical form for the canonical N-Triples-like literal term. */
function escapeLiteral(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/**
 * Read the literal term of one record (`value`, optional `datatype` and `language`) and its
 * canonical form. `subject` names the record in every refusal. `xsd:string` is the default
 * datatype and is not repeated; a language tag is lower-cased, because RDF language tags compare
 * case-insensitively; a datatype and a language tag at once are refused.
 */
function readLiteral(raw: Record<string, unknown>, subject: string): CheckedLiteral {
  const value = raw['value'];
  if (typeof value !== 'string') {
    throw new Error(`reasonOntology needs ${subject} to carry a string value`);
  }
  const rawDatatype = raw['datatype'];
  const rawLanguage = raw['language'];
  if (rawDatatype !== undefined && !isNonBlankString(rawDatatype)) {
    throw new Error(
      `reasonOntology needs ${subject} to carry a non-blank datatype when it has one`,
    );
  }
  if (rawLanguage !== undefined && !isNonBlankString(rawLanguage)) {
    throw new Error(
      `reasonOntology needs ${subject} to carry a non-blank language tag when it has one`,
    );
  }
  if (rawDatatype !== undefined && rawLanguage !== undefined) {
    throw new Error(`reasonOntology needs ${subject} to carry a datatype or a language, not both`);
  }
  const datatype =
    rawDatatype === undefined || rawDatatype === XSD_STRING ? undefined : (rawDatatype as string);
  const language = rawLanguage === undefined ? undefined : (rawLanguage as string).toLowerCase();
  const quoted = `"${escapeLiteral(value)}"`;
  const term =
    language !== undefined
      ? `${quoted}@${language}`
      : datatype === undefined
        ? quoted
        : `${quoted}^^<${datatype}>`;
  return {
    value,
    ...(datatype === undefined ? {} : { datatype }),
    ...(language === undefined ? {} : { language }),
    term,
  };
}

/** The stated literal facts of one individual: `{property, value, datatype?, language?}` pairs. */
function checkIndividualLiteralFacts(
  value: unknown,
  individualId: string,
): readonly CheckedLiteralFact[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(
      `reasonOntology needs the literalFacts of individual "${individualId}" to be an array`,
    );
  }
  return value.map((raw) => {
    if (!isRecord(raw) || !isNonBlankString(raw['property'])) {
      throw new Error(
        `reasonOntology needs every literal fact of individual "${individualId}" to carry a non-blank property and a string value`,
      );
    }
    return {
      property: raw['property'],
      literal: readLiteral(raw, `the literal fact of individual "${individualId}"`),
    };
  });
}

type ExpressionKind = 'intersection' | 'union' | 'complement';

type CheckedExpression = {
  readonly id: string;
  readonly kind: ExpressionKind;
  readonly operands: readonly string[];
  readonly parents: readonly string[];
  readonly equivalents: readonly string[];
};

function checkExpression(raw: unknown): CheckedExpression {
  if (!isRecord(raw) || !isNonBlankString(raw['id'])) {
    throw new Error('reasonOntology needs every class expression to carry a non-blank id');
  }
  const kind = raw['kind'];
  if (kind !== 'intersection' && kind !== 'union' && kind !== 'complement') {
    throw new Error(
      'reasonOntology needs every class expression kind to be intersection, union or complement',
    );
  }
  const operands = raw['of'];
  if (
    !Array.isArray(operands) ||
    operands.length === 0 ||
    operands.some((item) => !isNonBlankString(item))
  ) {
    throw new Error(
      'reasonOntology needs every class expression to carry a non-empty operand list',
    );
  }
  if (kind === 'complement' && operands.length !== 1) {
    throw new Error('reasonOntology needs a complement expression to carry exactly one operand');
  }
  return {
    id: raw['id'],
    kind,
    operands: operands as readonly string[],
    parents: checkIdList(raw['subClassOf'], 'subClassOf', 'class'),
    equivalents: checkIdList(raw['equivalentClass'], 'equivalentClass', 'class'),
  };
}

type RestrictionKind =
  'hasValue' | 'someValuesFrom' | 'allValuesFrom' | 'maxCardinality' | 'maxQualifiedCardinality';

type CheckedRestriction = {
  readonly id: string;
  readonly kind: RestrictionKind;
  readonly onProperty: string;
  /**
   * The individual id for hasValue, the class term for someValuesFrom, allValuesFrom and
   * maxQualifiedCardinality, and `owl:Thing` for the unqualified maxCardinality, whose rules read
   * the top class as the filler.
   */
  readonly operand: string;
  /** 0 or 1 for the cardinality kinds; 0 for the other kinds, which never read it. */
  readonly cardinality: 0 | 1;
  readonly parents: readonly string[];
  readonly equivalents: readonly string[];
};

function checkRestriction(raw: unknown): CheckedRestriction {
  if (!isRecord(raw) || !isNonBlankString(raw['id'])) {
    throw new Error('reasonOntology needs every restriction to carry a non-blank id');
  }
  const kind = raw['kind'];
  if (
    kind !== 'hasValue' &&
    kind !== 'someValuesFrom' &&
    kind !== 'allValuesFrom' &&
    kind !== 'maxCardinality' &&
    kind !== 'maxQualifiedCardinality'
  ) {
    throw new Error(
      'reasonOntology needs every restriction kind to be hasValue, someValuesFrom, allValuesFrom, maxCardinality or maxQualifiedCardinality',
    );
  }
  const onProperty = raw['onProperty'];
  if (!isNonBlankString(onProperty)) {
    throw new Error('reasonOntology needs every restriction to carry a non-blank onProperty');
  }
  const cardinalityKind = kind === 'maxCardinality' || kind === 'maxQualifiedCardinality';
  const cardinality = raw['cardinality'];
  if (cardinalityKind && cardinality !== 0 && cardinality !== 1) {
    throw new Error(
      'reasonOntology needs a maxCardinality or maxQualifiedCardinality restriction to carry a cardinality of 0 or 1',
    );
  }
  let operand: string;
  if (kind === 'maxCardinality') {
    operand = OWL_THING;
  } else {
    const rawOperand = kind === 'hasValue' ? raw['value'] : raw['onClass'];
    if (!isNonBlankString(rawOperand)) {
      throw new Error(
        kind === 'hasValue'
          ? 'reasonOntology needs a hasValue restriction to carry a non-blank value'
          : kind === 'maxQualifiedCardinality'
            ? 'reasonOntology needs a maxQualifiedCardinality restriction to carry a non-blank onClass'
            : 'reasonOntology needs a someValuesFrom or allValuesFrom restriction to carry a non-blank onClass',
      );
    }
    operand = rawOperand;
  }
  return {
    id: raw['id'],
    kind,
    onProperty,
    operand,
    cardinality: cardinalityKind ? (cardinality as 0 | 1) : 0,
    parents: checkIdList(raw['subClassOf'], 'subClassOf', 'class'),
    equivalents: checkIdList(raw['equivalentClass'], 'equivalentClass', 'class'),
  };
}

/** Join sorted operands with one operator and wrap the result, for the `definitions` text. */
function renderExpression(
  id: string,
  expressions: ReadonlyMap<string, CheckedExpression>,
  restrictions: ReadonlyMap<string, CheckedRestriction>,
  seen: ReadonlySet<string>,
): string {
  if (id === OWL_THING) return 'owl:Thing';
  const restriction = restrictions.get(id);
  if (restriction !== undefined) {
    if (seen.has(id)) return id;
    const next = new Set(seen);
    next.add(id);
    if (restriction.kind === 'hasValue') {
      return `∃${restriction.onProperty}.{${restriction.operand}}`;
    }
    if (restriction.kind === 'maxCardinality') {
      return `≤${restriction.cardinality} ${restriction.onProperty}`;
    }
    const filler = renderExpression(restriction.operand, expressions, restrictions, next);
    if (restriction.kind === 'someValuesFrom') return `∃${restriction.onProperty}.${filler}`;
    if (restriction.kind === 'allValuesFrom') return `∀${restriction.onProperty}.${filler}`;
    return `≤${restriction.cardinality} ${restriction.onProperty}.${filler}`;
  }
  const expression = expressions.get(id);
  if (expression === undefined || seen.has(id)) return id;
  const next = new Set(seen);
  next.add(id);
  const operands = [...expression.operands]
    .sort(codePointCompare)
    .map((operand) => renderExpression(operand, expressions, restrictions, next));
  if (expression.kind === 'intersection') return `(${operands.join(' ⊓ ')})`;
  if (expression.kind === 'union') return `(${operands.join(' ⊔ ')})`;
  return `¬${operands[0]}`;
}

/**
 * The equivalence partition of every named class id the document mentions, declared or
 * referenced. Expression ids are never members: equivalence with an expression is carried by the
 * subsumption closure and reported as a definition, not merged into `equivalents`.
 */
function equivalenceGroups(
  classes: readonly CheckedClass[],
  namedIds: ReadonlySet<string>,
): {
  readonly groupOf: (id: string) => string;
  readonly members: ReadonlyMap<string, readonly string[]>;
} {
  const parent = new Map<string, string>();
  const node = (id: string): void => {
    if (!parent.has(id)) parent.set(id, id);
  };
  const find = (id: string): string => {
    node(id);
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    let cursor = id;
    while (cursor !== root) {
      const next = parent.get(cursor) as string;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (left: string, right: string): void => {
    const a = find(left);
    const b = find(right);
    if (a === b) return;
    if (codePointCompare(a, b) <= 0) parent.set(b, a);
    else parent.set(a, b);
  };
  for (const id of namedIds) node(id);
  for (const entry of classes) {
    for (const equivalent of entry.equivalents) {
      if (namedIds.has(equivalent)) union(entry.id, equivalent);
    }
  }
  const members = new Map<string, string[]>();
  for (const id of parent.keys()) {
    const root = find(id);
    const list = members.get(root);
    if (list === undefined) members.set(root, [id]);
    else list.push(id);
  }
  for (const list of members.values()) list.sort(codePointCompare);
  return { groupOf: find, members };
}

/**
 * Reason over one ontology document: subclass closure, inherited properties, equivalent classes,
 * disjoint contradictions, class expressions and model warnings.
 *
 * Throws a named error for a malformed document (wrong shapes, blank ids, unknown property kind,
 * duplicate class, property or expression id, an expression id that is also a class id); a
 * well-formed document always produces a reading, including one with cycles, contradictions,
 * undeclared references or an unused expression, which are reported rather than refused.
 */
export function reasonOntology(document: unknown): OntologyReasoning {
  if (!isRecord(document)) {
    throw new Error('reasonOntology needs an ontology document object');
  }
  const id = document['id'];
  if (!isNonBlankString(id)) {
    throw new Error('reasonOntology needs the ontology id as a non-blank string');
  }
  const rawClasses = document['classes'];
  if (!Array.isArray(rawClasses)) throw new Error('reasonOntology needs classes as an array');
  const rawProperties = document['properties'];
  if (!Array.isArray(rawProperties)) throw new Error('reasonOntology needs properties as an array');

  const checkedExpressions: CheckedExpression[] = [];
  const expressionById = new Map<string, CheckedExpression>();
  const rawExpressions = document['expressions'];
  if (rawExpressions !== undefined) {
    if (!Array.isArray(rawExpressions)) {
      throw new Error('reasonOntology needs expressions as an array');
    }
    for (const raw of rawExpressions) {
      const expression = checkExpression(raw);
      if (expressionById.has(expression.id)) {
        throw new Error(`reasonOntology received duplicate class expression id "${expression.id}"`);
      }
      expressionById.set(expression.id, expression);
      checkedExpressions.push(expression);
    }
  }
  const checkedRestrictions: CheckedRestriction[] = [];
  const restrictionById = new Map<string, CheckedRestriction>();
  const rawRestrictions = document['restrictions'];
  if (rawRestrictions !== undefined) {
    if (!Array.isArray(rawRestrictions)) {
      throw new Error('reasonOntology needs restrictions as an array');
    }
    for (const raw of rawRestrictions) {
      const restriction = checkRestriction(raw);
      if (restrictionById.has(restriction.id)) {
        throw new Error(`reasonOntology received duplicate restriction id "${restriction.id}"`);
      }
      if (expressionById.has(restriction.id)) {
        throw new Error(
          `reasonOntology received a restriction id "${restriction.id}" that is also a class expression id`,
        );
      }
      restrictionById.set(restriction.id, restriction);
      checkedRestrictions.push(restriction);
    }
  }
  const anonymousIds = new Set<string>([...expressionById.keys(), ...restrictionById.keys()]);

  const declared = new Set<string>();
  const checkedClasses: CheckedClass[] = [];
  for (const raw of rawClasses) {
    const checked = checkClass(raw, anonymousIds);
    if (expressionById.has(checked.id)) {
      throw new Error(
        `reasonOntology received a class expression id "${checked.id}" that is also a class id`,
      );
    }
    if (restrictionById.has(checked.id)) {
      throw new Error(
        `reasonOntology received a restriction id "${checked.id}" that is also a class id`,
      );
    }
    if (declared.has(checked.id)) {
      throw new Error(`reasonOntology received duplicate class id "${checked.id}"`);
    }
    declared.add(checked.id);
    checkedClasses.push(checked);
  }

  const checkedById = new Map<string, CheckedProperty>();
  for (const raw of rawProperties) {
    const property = checkProperty(raw);
    if (checkedById.has(property.id)) {
      throw new Error(`reasonOntology received duplicate property id "${property.id}"`);
    }
    checkedById.set(property.id, property);
  }
  for (const property of checkedById.values()) {
    for (const member of property.chain) {
      if (checkedById.get(member)?.kind !== 'object') {
        throw new Error(
          `reasonOntology needs the property chain of "${property.id}" to name declared object properties, not "${member}"`,
        );
      }
    }
    for (const [field, members] of [
      ['inverseOf', property.inverseOf],
      ['disjointWith', property.disjointWith],
      ['equivalentProperty', property.equivalentProperty],
    ] as const) {
      for (const member of members) {
        if (checkedById.get(member)?.kind !== 'object') {
          throw new Error(
            `reasonOntology needs the ${field} of property "${property.id}" to name declared object properties, not "${member}"`,
          );
        }
      }
    }
  }
  for (const entry of checkedClasses) {
    for (const member of entry.hasKey) {
      if (checkedById.get(member)?.kind !== 'object') {
        throw new Error(
          `reasonOntology needs the hasKey of class "${entry.id}" to name declared object properties, not "${member}"`,
        );
      }
    }
  }

  const rawIndividuals = document['individuals'];
  const checkedIndividuals: CheckedIndividual[] = [];
  const individualIds = new Set<string>();
  if (rawIndividuals !== undefined) {
    if (!Array.isArray(rawIndividuals)) {
      throw new Error('reasonOntology needs individuals as an array');
    }
    for (const raw of rawIndividuals) {
      if (!isRecord(raw) || !isNonBlankString(raw['id'])) {
        throw new Error('reasonOntology needs every individual to carry a non-blank id');
      }
      const individualId = raw['id'];
      if (individualIds.has(individualId)) {
        throw new Error(`reasonOntology received duplicate individual id "${individualId}"`);
      }
      if (declared.has(individualId)) {
        throw new Error(
          `reasonOntology received an individual id "${individualId}" that is also a class id`,
        );
      }
      if (checkedById.has(individualId)) {
        throw new Error(
          `reasonOntology received an individual id "${individualId}" that is also a property id`,
        );
      }
      individualIds.add(individualId);
      checkedIndividuals.push({
        id: individualId,
        types: checkIndividualTypes(raw['types'], individualId, anonymousIds),
        facts: checkIndividualFacts(raw['facts'], individualId),
        literalFacts: checkIndividualLiteralFacts(raw['literalFacts'], individualId),
        sameAs: checkIndividualLinks(raw['sameAs'], 'sameAs', individualId),
        differentFrom: checkIndividualLinks(raw['differentFrom'], 'differentFrom', individualId),
      });
    }
  }
  for (const individual of checkedIndividuals) {
    for (const fact of individual.facts) {
      if (checkedById.get(fact.property)?.kind !== 'object') {
        throw new Error(
          `reasonOntology needs the facts of individual "${individual.id}" to name declared object properties, not "${fact.property}"`,
        );
      }
      if (!individualIds.has(fact.object)) {
        throw new Error(
          `reasonOntology needs the facts of individual "${individual.id}" to name a declared individual, not "${fact.object}"`,
        );
      }
    }
    for (const fact of individual.literalFacts) {
      if (checkedById.get(fact.property)?.kind !== 'datatype') {
        throw new Error(
          `reasonOntology needs the literalFacts of individual "${individual.id}" to name declared datatype properties, not "${fact.property}"`,
        );
      }
    }
    for (const [field, links] of [
      ['sameAs', individual.sameAs],
      ['differentFrom', individual.differentFrom],
    ] as const) {
      for (const other of links) {
        if (!individualIds.has(other)) {
          throw new Error(
            `reasonOntology needs the ${field} of individual "${individual.id}" to name a declared individual, not "${other}"`,
          );
        }
      }
    }
  }
  for (const entry of checkedClasses) {
    for (const member of entry.oneOf) {
      if (!individualIds.has(member)) {
        throw new Error(
          `reasonOntology needs the oneOf of class "${entry.id}" to name declared individuals, not "${member}"`,
        );
      }
    }
  }

  const rawNegatives = document['negativeAssertions'];
  const checkedNegatives: ReasoningNegativeAssertion[] = [];
  if (rawNegatives !== undefined) {
    if (!Array.isArray(rawNegatives)) {
      throw new Error('reasonOntology needs negativeAssertions as an array');
    }
    for (const raw of rawNegatives) {
      if (
        !isRecord(raw) ||
        !isNonBlankString(raw['source']) ||
        !isNonBlankString(raw['property']) ||
        !isNonBlankString(raw['target'])
      ) {
        throw new Error(
          'reasonOntology needs every negative assertion to carry a non-blank source, property and target',
        );
      }
      checkedNegatives.push({
        source: raw['source'],
        property: raw['property'],
        target: raw['target'],
      });
    }
    for (const negative of checkedNegatives) {
      if (checkedById.get(negative.property)?.kind !== 'object') {
        throw new Error(
          `reasonOntology needs the negative assertion on "${negative.property}" to name a declared object property`,
        );
      }
      for (const end of [negative.source, negative.target]) {
        if (!individualIds.has(end)) {
          throw new Error(
            `reasonOntology needs the negative assertion to name declared individuals, not "${end}"`,
          );
        }
      }
    }
  }

  const rawNegativeLiterals = document['negativeLiteralAssertions'];
  const checkedNegativeLiterals: CheckedNegativeLiteral[] = [];
  if (rawNegativeLiterals !== undefined) {
    if (!Array.isArray(rawNegativeLiterals)) {
      throw new Error('reasonOntology needs negativeLiteralAssertions as an array');
    }
    for (const raw of rawNegativeLiterals) {
      if (
        !isRecord(raw) ||
        !isNonBlankString(raw['source']) ||
        !isNonBlankString(raw['property'])
      ) {
        throw new Error(
          'reasonOntology needs every negative literal assertion to carry a non-blank source, property and literal value',
        );
      }
      checkedNegativeLiterals.push({
        source: raw['source'],
        property: raw['property'],
        literal: readLiteral(raw, 'the literal of a negative literal assertion'),
      });
    }
    for (const negative of checkedNegativeLiterals) {
      if (checkedById.get(negative.property)?.kind !== 'datatype') {
        throw new Error(
          `reasonOntology needs the negative literal assertion on "${negative.property}" to name a declared datatype property`,
        );
      }
      if (!individualIds.has(negative.source)) {
        throw new Error(
          `reasonOntology needs the negative literal assertion to name a declared individual source, not "${negative.source}"`,
        );
      }
    }
  }

  for (const restriction of checkedRestrictions) {
    if (checkedById.get(restriction.onProperty)?.kind !== 'object') {
      throw new Error(
        `reasonOntology needs the restriction on "${restriction.onProperty}" to name a declared object property`,
      );
    }
    if (restriction.kind === 'hasValue' && !individualIds.has(restriction.operand)) {
      throw new Error(
        `reasonOntology needs the hasValue restriction to name a declared individual, not "${restriction.operand}"`,
      );
    }
  }

  // Every named id the document mentions takes part in the equivalence partition and the term
  // universe; expression and restriction ids live only in the anonymous term set.
  const namedIds = new Set<string>();
  for (const entry of checkedClasses) {
    namedIds.add(entry.id);
    for (const parentId of entry.parents) if (!anonymousIds.has(parentId)) namedIds.add(parentId);
    for (const equivalent of entry.equivalents) {
      if (!anonymousIds.has(equivalent)) namedIds.add(equivalent);
    }
    for (const other of entry.disjoint) namedIds.add(other);
  }
  for (const expression of checkedExpressions) {
    for (const operand of expression.operands) {
      if (!anonymousIds.has(operand)) namedIds.add(operand);
    }
    for (const parentId of expression.parents) {
      if (!anonymousIds.has(parentId)) namedIds.add(parentId);
    }
    for (const equivalent of expression.equivalents) {
      if (!anonymousIds.has(equivalent)) namedIds.add(equivalent);
    }
  }
  for (const restriction of checkedRestrictions) {
    if (
      restriction.kind !== 'hasValue' &&
      restriction.operand !== OWL_THING &&
      !anonymousIds.has(restriction.operand)
    ) {
      namedIds.add(restriction.operand);
    }
    for (const parentId of restriction.parents) {
      if (!anonymousIds.has(parentId)) namedIds.add(parentId);
    }
    for (const equivalent of restriction.equivalents) {
      if (!anonymousIds.has(equivalent)) namedIds.add(equivalent);
    }
  }
  for (const property of checkedById.values()) {
    if (!anonymousIds.has(property.domain)) namedIds.add(property.domain);
    if (property.kind === 'object' && !anonymousIds.has(property.range)) {
      namedIds.add(property.range);
    }
  }
  for (const individual of checkedIndividuals) {
    for (const type of individual.types) namedIds.add(type);
  }

  // Equivalence groups: named class answers are computed on groups, never on a raw id.
  const { groupOf, members } = equivalenceGroups(checkedClasses, namedIds);
  const nodeOf = (term: string): string => (anonymousIds.has(term) ? term : groupOf(term));

  /**
   * The members of one group: every named id registered a group, so a group that came from the
   * partition is never absent and the lookup needs no fallback.
   */
  const membersOfGroup = (group: string): readonly string[] =>
    members.get(group) as readonly string[];

  // Subsumption over every named group root and every expression id, reflexive, then closed
  // under transitivity and the sound intersection/union rules.
  const sup = new Map<string, Set<string>>();
  const node = (term: string): string => {
    const canonical = nodeOf(term);
    if (!sup.has(canonical)) sup.set(canonical, new Set([canonical]));
    return canonical;
  };
  for (const named of namedIds) node(named);
  for (const expression of checkedExpressions) sup.set(expression.id, new Set([expression.id]));
  for (const restriction of checkedRestrictions) {
    sup.set(restriction.id, new Set([restriction.id]));
  }
  const addEdge = (from: string, to: string): void => {
    const source = node(from);
    const target = node(to);
    if (source === target) return;
    (sup.get(source) as Set<string>).add(target);
  };

  for (const entry of checkedClasses) {
    for (const parentId of entry.parents) addEdge(entry.id, parentId);
    for (const equivalent of entry.equivalents) {
      if (!anonymousIds.has(equivalent)) continue;
      addEdge(entry.id, equivalent);
      addEdge(equivalent, entry.id);
    }
  }
  for (const expression of checkedExpressions) {
    if (expression.kind === 'intersection') {
      for (const operand of expression.operands) addEdge(expression.id, operand);
    } else if (expression.kind === 'union') {
      for (const operand of expression.operands) addEdge(operand, expression.id);
    }
    for (const parentId of expression.parents) addEdge(expression.id, parentId);
    for (const equivalent of expression.equivalents) {
      addEdge(expression.id, equivalent);
      addEdge(equivalent, expression.id);
    }
  }
  for (const restriction of checkedRestrictions) {
    for (const parentId of restriction.parents) addEdge(restriction.id, parentId);
    for (const equivalent of restriction.equivalents) {
      addEdge(restriction.id, equivalent);
      addEdge(equivalent, restriction.id);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const reachable of sup.values()) {
      for (const middle of [...reachable]) {
        // Every reachable node was inserted into `sup` when its group or expression was made,
        // so the lookup is always present.
        const above = sup.get(middle) as Set<string>;
        for (const target of above) {
          if (!reachable.has(target)) {
            reachable.add(target);
            changed = true;
          }
        }
      }
    }
    for (const expression of checkedExpressions) {
      if (expression.kind === 'intersection') {
        const operands = expression.operands.map(nodeOf);
        for (const reachable of sup.values()) {
          if (reachable.has(expression.id)) continue;
          if (operands.every((operand) => reachable.has(operand))) {
            reachable.add(expression.id);
            changed = true;
          }
        }
      } else if (expression.kind === 'union') {
        const operandSets = expression.operands.map(
          (operand) => sup.get(nodeOf(operand)) as Set<string>,
        );
        const first = operandSets[0] as Set<string>;
        const reachable = sup.get(expression.id) as Set<string>;
        for (const candidate of first) {
          if (reachable.has(candidate)) continue;
          if (operandSets.every((set) => set.has(candidate))) {
            reachable.add(candidate);
            changed = true;
          }
        }
      }
    }
  }

  // Cycle predicate: the stated named-parent quotient graph, untouched by expressions.
  const parentsOfGroup = new Map<string, Set<string>>();
  const selfParent = new Set<string>();
  for (const entry of checkedClasses) {
    const group = groupOf(entry.id);
    for (const parentId of entry.parents) {
      if (anonymousIds.has(parentId)) continue;
      if (parentId === entry.id) selfParent.add(entry.id);
      const parentGroup = groupOf(parentId);
      if (parentGroup === group) continue;
      const set = parentsOfGroup.get(group);
      if (set === undefined) parentsOfGroup.set(group, new Set([parentGroup]));
      else set.add(parentGroup);
    }
  }
  const groupIsCyclic = (start: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(parentsOfGroup.get(start) ?? [])];
    while (stack.length > 0) {
      const group = stack.pop() as string;
      if (group === start) return true;
      if (seen.has(group)) continue;
      seen.add(group);
      for (const parent of parentsOfGroup.get(group) ?? []) stack.push(parent);
    }
    return false;
  };

  /** Every named class above one group root, excluding that root's own group members. */
  const namedAncestorsOf = (group: string): Set<string> => {
    const own = new Set(membersOfGroup(group));
    const found = new Set<string>();
    for (const term of sup.get(group) as Set<string>) {
      if (anonymousIds.has(term)) continue;
      for (const member of membersOfGroup(term)) {
        if (!own.has(member)) found.add(member);
      }
    }
    return found;
  };

  /** Transitive `subPropertyOf` closure of one property, itself excluded. */
  const superPropertiesOf = (propertyId: string): ReadonlySet<string> => {
    const seen = new Set<string>();
    const stack = [...(checkedById.get(propertyId) as CheckedProperty).parents];
    while (stack.length > 0) {
      const parent = stack.pop() as string;
      if (seen.has(parent)) continue;
      seen.add(parent);
      for (const next of checkedById.get(parent)?.parents ?? []) stack.push(next);
    }
    seen.delete(propertyId);
    return seen;
  };

  /** Symmetric closure of one property link list: both ends name each other, lists sorted. */
  const symmetricLinks = (
    pick: (property: CheckedProperty) => readonly string[],
  ): ReadonlyMap<string, readonly string[]> => {
    const links = new Map<string, Set<string>>();
    const add = (left: string, right: string): void => {
      const set = links.get(left);
      if (set === undefined) links.set(left, new Set([right]));
      else set.add(right);
    };
    for (const property of checkedById.values()) {
      for (const other of pick(property)) {
        add(property.id, other);
        add(other, property.id);
      }
    }
    const result = new Map<string, readonly string[]>();
    for (const [id, set] of links) result.set(id, Object.freeze([...set].sort(codePointCompare)));
    return result;
  };
  const inverseLinks = symmetricLinks((property) => property.inverseOf);
  const disjointPropertyLinks = symmetricLinks((property) => property.disjointWith);
  const equivalentPropertyLinks = symmetricLinks((property) => property.equivalentProperty);

  const properties: ReasoningProperty[] = [...checkedById.values()]
    .sort((left, right) => codePointCompare(left.id, right.id))
    .map((property) => {
      const inverseOf = inverseLinks.get(property.id);
      const disjointWith = disjointPropertyLinks.get(property.id);
      const equivalentProperty = equivalentPropertyLinks.get(property.id);
      return Object.freeze({
        id: property.id,
        kind: property.kind,
        domain: property.domain,
        range: property.range,
        superProperties: Object.freeze([...superPropertiesOf(property.id)].sort(codePointCompare)),
        ...(property.chain.length === 0
          ? {}
          : { chain: Object.freeze([...property.chain]) as readonly string[] }),
        ...(property.functional ? { functional: true } : {}),
        ...(property.inverseFunctional ? { inverseFunctional: true } : {}),
        ...(property.symmetric ? { symmetric: true } : {}),
        ...(property.transitive ? { transitive: true } : {}),
        ...(property.asymmetric ? { asymmetric: true } : {}),
        ...(property.irreflexive ? { irreflexive: true } : {}),
        ...(inverseOf === undefined ? {} : { inverseOf }),
        ...(disjointWith === undefined ? {} : { disjointWith }),
        ...(equivalentProperty === undefined ? {} : { equivalentProperty }),
      });
    });

  const sortedClasses = [...checkedClasses].sort((left, right) =>
    codePointCompare(left.id, right.id),
  );
  const cyclic: string[] = [];
  /** The closure of one declared class: itself, its equivalent group and every named ancestor. */
  const closures = new Map<string, ReadonlySet<string>>();
  const ancestorsByClass = new Map<string, ReadonlySet<string>>();
  for (const entry of sortedClasses) {
    const group = groupOf(entry.id);
    if (groupIsCyclic(group) || selfParent.has(entry.id)) cyclic.push(entry.id);
    const ancestors = namedAncestorsOf(group);
    ancestorsByClass.set(entry.id, ancestors);
    const closure = new Set<string>(membersOfGroup(group));
    for (const ancestor of ancestors) closure.add(ancestor);
    closures.set(entry.id, closure);
  }

  const definitionIdsOf = (entry: CheckedClass): Set<string> => {
    const found = new Set<string>();
    for (const equivalent of entry.equivalents) {
      if (anonymousIds.has(equivalent)) found.add(equivalent);
    }
    for (const expression of checkedExpressions) {
      if (expression.equivalents.includes(entry.id)) found.add(expression.id);
    }
    for (const restriction of checkedRestrictions) {
      if (restriction.equivalents.includes(entry.id)) found.add(restriction.id);
    }
    return found;
  };

  const classes: ReasoningClass[] = sortedClasses.map((entry) => {
    const closure = closures.get(entry.id) as ReadonlySet<string>;
    const ancestors = [...(ancestorsByClass.get(entry.id) as ReadonlySet<string>)].sort(
      codePointCompare,
    );
    const equivalents = [...membersOfGroup(groupOf(entry.id))]
      .filter((member) => member !== entry.id)
      .sort(codePointCompare);
    const inherited = properties
      .filter((property) => {
        if (!closure.has(property.domain)) return false;
        return property.superProperties.every((superId) => {
          const parent = checkedById.get(superId);
          return parent === undefined || closure.has(parent.domain);
        });
      })
      .map((property) => property.id);
    const definitionTexts = [...definitionIdsOf(entry)].map((expressionId) =>
      renderExpression(expressionId, expressionById, restrictionById, new Set()),
    );
    if (entry.oneOf.length > 0) definitionTexts.push(`{${entry.oneOf.join(', ')}}`);
    const definitions = definitionTexts.sort(codePointCompare);
    return Object.freeze({
      id: entry.id,
      ancestors: Object.freeze(ancestors),
      inherited: Object.freeze(inherited),
      equivalents: Object.freeze(equivalents),
      ...(definitions.length === 0 ? {} : { definitions: Object.freeze(definitions) }),
      ...(entry.hasKey.length === 0
        ? {}
        : { hasKey: Object.freeze([...entry.hasKey]) as readonly string[] }),
      ...(entry.oneOf.length === 0
        ? {}
        : { oneOf: Object.freeze([...entry.oneOf]) as readonly string[] }),
    });
  });

  const referenced = new Set<string>();
  for (const entry of sortedClasses) {
    for (const member of membersOfGroup(groupOf(entry.id))) {
      if (member !== entry.id && !declared.has(member)) referenced.add(member);
    }
    for (const ancestor of ancestorsByClass.get(entry.id) as ReadonlySet<string>) {
      if (!declared.has(ancestor)) referenced.add(ancestor);
    }
    for (const other of entry.disjoint) {
      if (!declared.has(other) && !anonymousIds.has(other)) referenced.add(other);
    }
  }
  for (const expression of checkedExpressions) {
    for (const operand of expression.operands) {
      if (!declared.has(operand) && !anonymousIds.has(operand)) referenced.add(operand);
    }
    for (const target of expression.parents) {
      if (!declared.has(target) && !anonymousIds.has(target)) referenced.add(target);
    }
    for (const target of expression.equivalents) {
      if (!declared.has(target) && !anonymousIds.has(target)) referenced.add(target);
    }
  }
  for (const restriction of checkedRestrictions) {
    if (
      restriction.kind !== 'hasValue' &&
      restriction.operand !== OWL_THING &&
      !declared.has(restriction.operand) &&
      !anonymousIds.has(restriction.operand)
    ) {
      referenced.add(restriction.operand);
    }
    for (const target of restriction.parents) {
      if (!declared.has(target) && !anonymousIds.has(target)) referenced.add(target);
    }
    for (const target of restriction.equivalents) {
      if (!declared.has(target) && !anonymousIds.has(target)) referenced.add(target);
    }
  }
  for (const property of properties) {
    if (!declared.has(property.domain) && !anonymousIds.has(property.domain)) {
      referenced.add(property.domain);
    }
    if (
      property.kind === 'object' &&
      !declared.has(property.range) &&
      !anonymousIds.has(property.range)
    ) {
      referenced.add(property.range);
    }
  }
  for (const individual of checkedIndividuals) {
    for (const type of individual.types) {
      if (!declared.has(type)) referenced.add(type);
    }
  }

  const disjointPairs: [string, string][] = [];
  const seenPairs = new Set<string>();
  const addPair = (left: string, right: string): void => {
    const [first, second] = codePointCompare(left, right) <= 0 ? [left, right] : [right, left];
    const key = `${first}\u0000${second}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);
    disjointPairs.push([first, second]);
  };
  for (const entry of sortedClasses) {
    for (const other of entry.disjoint) addPair(entry.id, other);
  }
  for (const expression of checkedExpressions) {
    if (expression.kind !== 'complement') continue;
    const negated = expression.operands[0];
    if (negated === undefined || anonymousIds.has(negated)) continue;
    for (const entry of sortedClasses) {
      const reachable = sup.get(groupOf(entry.id)) as Set<string>;
      if (reachable.has(expression.id)) addPair(entry.id, negated);
    }
  }
  disjointPairs.sort(
    (left, right) => codePointCompare(left[0], right[0]) || codePointCompare(left[1], right[1]),
  );
  const contradictions: ReasoningContradiction[] = [];
  for (const entry of sortedClasses) {
    const closure = closures.get(entry.id) as ReadonlySet<string>;
    for (const [first, second] of disjointPairs) {
      if (closure.has(first) && closure.has(second)) {
        contradictions.push(
          Object.freeze({
            class: entry.id,
            disjoint: Object.freeze([first, second]) as readonly [string, string],
          }),
        );
      }
    }
  }

  // Individuals: `sameAs` merges individuals into groups that share types and facts (eq-sym,
  // eq-trans, eq-rep-s, eq-rep-o). Functional properties (prp-fp), inverse functional properties
  // (prp-ifp), class keys (prp-key) and one-cardinality restrictions (cls-maxc2, cls-maxqc3,
  // cls-maxqc4) derive further equalities, so the group table, the fact
  // store and the type closures are rebuilt until a round derives no new equality. Inside a
  // round, facts close under super-properties (prp-spo1), property chains (prp-spo2), inverse
  // properties (prp-inv1/prp-inv2), symmetric properties (prp-symp) and transitive properties
  // (prp-trp), and types close under the subsumption closure plus the domain and range of every
  // fact (prp-dom, prp-rng).
  const orderedIndividuals = [...checkedIndividuals].sort((left, right) =>
    codePointCompare(left.id, right.id),
  );
  const individualParent = new Map<string, string>();
  for (const individual of orderedIndividuals) individualParent.set(individual.id, individual.id);
  /** The group root of one individual: the smallest code point of its `sameAs` group. */
  const individualRoot = (id: string): string => {
    let root = id;
    while (individualParent.get(root) !== root) root = individualParent.get(root) as string;
    let cursor = id;
    while (cursor !== root) {
      const next = individualParent.get(cursor) as string;
      individualParent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const mergeIndividuals = (left: string, right: string): boolean => {
    const a = individualRoot(left);
    const b = individualRoot(right);
    if (a === b) return false;
    if (codePointCompare(a, b) <= 0) individualParent.set(b, a);
    else individualParent.set(a, b);
    return true;
  };
  for (const individual of orderedIndividuals) {
    for (const other of individual.sameAs) mergeIndividuals(individual.id, other);
  }

  /** Stated `differentFrom` pairs, both directions deduplicated, sorted by first then second. */
  const statedDifferences: [string, string][] = [];
  const differenceKeys = new Set<string>();
  for (const individual of orderedIndividuals) {
    for (const other of individual.differentFrom) {
      const [first, second] =
        codePointCompare(individual.id, other) <= 0
          ? [individual.id, other]
          : [other, individual.id];
      const key = `${first}\u0000${second}`;
      if (differenceKeys.has(key)) continue;
      differenceKeys.add(key);
      statedDifferences.push([first, second]);
    }
  }
  statedDifferences.sort(
    (left, right) => codePointCompare(left[0], right[0]) || codePointCompare(left[1], right[1]),
  );

  const assertedFacts = new Set<string>();
  for (const individual of checkedIndividuals) {
    for (const fact of individual.facts) {
      assertedFacts.add(factKey(individual.id, fact.property, fact.object));
    }
  }
  const assertedLiteralFacts = new Set<string>();
  for (const individual of checkedIndividuals) {
    for (const fact of individual.literalFacts) {
      assertedLiteralFacts.add(factKey(individual.id, fact.property, fact.literal.term));
    }
  }
  /** The datatype properties a literal fact reaches through `subPropertyOf` (`prp-spo1`). */
  const literalPropertyClosure = (propertyId: string): readonly string[] => {
    const reachable = [propertyId];
    for (const above of [...superPropertiesOf(propertyId)].sort(codePointCompare)) {
      if (checkedById.get(above)?.kind === 'datatype') reachable.push(above);
    }
    return reachable;
  };
  const inferredEqualities: ReasoningInferredEquality[] = [];
  /** Merge two individuals one rule equates; record the pair only when a group actually changed. */
  const recordMerge = (
    rule: ReasoningInferredEquality['rule'],
    via: string,
    left: string,
    right: string,
  ): boolean => {
    if (!mergeIndividuals(left, right)) return false;
    const [first, second] = [left, right].sort(codePointCompare);
    inferredEqualities.push(
      Object.freeze({
        rule,
        via,
        individuals: Object.freeze([first, second]) as readonly [string, string],
      }),
    );
    return true;
  };

  let groupMembers = new Map<string, string[]>();
  let groupRoots: string[] = [];
  let factStore = new Map<string, Map<string, Set<string>>>();
  /** Literal facts by datatype property, then `sameAs` group root, then canonical literal term. */
  let literalStore = new Map<string, Map<string, Map<string, CheckedLiteral>>>();
  let typeClosures = new Map<string, Set<string>>();
  /** Every class term each group root belongs to, rebuilt by `closeTypes` on each pass. */
  let typeTerms = new Map<string, Set<string>>();
  let growing = true;
  while (growing) {
    growing = false;
    groupMembers = new Map<string, string[]>();
    for (const individual of orderedIndividuals) {
      const root = individualRoot(individual.id);
      const list = groupMembers.get(root);
      if (list === undefined) groupMembers.set(root, [individual.id]);
      else list.push(individual.id);
    }
    groupRoots = [...groupMembers.keys()].sort(codePointCompare);
    factStore = new Map<string, Map<string, Set<string>>>();
    const addFact = (property: string, subject: string, object: string): boolean => {
      let edges = factStore.get(property);
      if (edges === undefined) {
        edges = new Map();
        factStore.set(property, edges);
      }
      let objects = edges.get(subject);
      if (objects === undefined) {
        objects = new Set();
        edges.set(subject, objects);
      }
      if (objects.has(object)) return false;
      objects.add(object);
      return true;
    };
    for (const individual of checkedIndividuals) {
      for (const fact of individual.facts) {
        addFact(fact.property, individualRoot(individual.id), individualRoot(fact.object));
      }
    }
    literalStore = new Map<string, Map<string, Map<string, CheckedLiteral>>>();
    const addLiteral = (property: string, subject: string, literal: CheckedLiteral): void => {
      let bySubject = literalStore.get(property);
      if (bySubject === undefined) {
        bySubject = new Map();
        literalStore.set(property, bySubject);
      }
      let terms = bySubject.get(subject);
      if (terms === undefined) {
        terms = new Map();
        bySubject.set(subject, terms);
      }
      if (terms.has(literal.term)) return;
      terms.set(literal.term, literal);
    };
    for (const individual of checkedIndividuals) {
      const root = individualRoot(individual.id);
      for (const fact of individual.literalFacts) {
        for (const property of literalPropertyClosure(fact.property)) {
          addLiteral(property, root, fact.literal);
        }
      }
    }
    /** Every object root reachable from `from` by following `chain` left to right. */
    const walkChain = (chain: readonly string[], from: string): Set<string> => {
      let frontier = new Set<string>([from]);
      for (const step of chain) {
        const edges = factStore.get(step);
        const next = new Set<string>();
        for (const node of frontier) {
          for (const target of edges?.get(node) ?? []) next.add(target);
        }
        frontier = next;
      }
      return frontier;
    };
    /**
     * Close the class terms of every group root: the subsumption closure of every stated type,
     * the domain and range of every fact (prp-dom, prp-rng) and the restriction rules cls-hv2,
     * cls-svf1, cls-svf2 and cls-avf, run to a fixpoint because one rule's type satisfies the
     * next. A term is a named group root, an expression id or a restriction id.
     */
    const closeTypes = (): Map<string, Set<string>> => {
      const terms = new Map<string, Set<string>>();
      for (const root of groupRoots) terms.set(root, new Set<string>());
      const addTerm = (root: string, term: string): boolean => {
        const holder = terms.get(root) as Set<string>;
        let added = false;
        for (const reachable of sup.get(nodeOf(term)) as Set<string>) {
          if (holder.has(reachable)) continue;
          holder.add(reachable);
          added = true;
        }
        return added;
      };
      for (const individual of orderedIndividuals) {
        const root = individualRoot(individual.id);
        for (const type of individual.types) addTerm(root, type);
      }
      let typeGrowth = true;
      while (typeGrowth) {
        typeGrowth = false;
        for (const property of properties) {
          if (property.kind !== 'object') continue;
          const edges = factStore.get(property.id);
          if (edges === undefined) continue;
          for (const [subject, objects] of edges) {
            if (addTerm(subject, property.domain)) typeGrowth = true;
            for (const object of objects) {
              if (addTerm(object, property.range)) typeGrowth = true;
            }
          }
        }
        // prp-dom on datatype property literals: the subject of a literal fact belongs to the
        // property's domain class; the literal itself is not an individual, so prp-rng adds no
        // type for it.
        for (const property of properties) {
          if (property.kind !== 'datatype') continue;
          const edges = literalStore.get(property.id);
          if (edges === undefined) continue;
          for (const subject of edges.keys()) {
            if (addTerm(subject, property.domain)) typeGrowth = true;
          }
        }
        // cls-oo: every member of an enumerated class belongs to the class.
        for (const entry of sortedClasses) {
          for (const member of entry.oneOf) {
            if (addTerm(individualRoot(member), entry.id)) typeGrowth = true;
          }
        }
        for (const restriction of checkedRestrictions) {
          if (
            restriction.kind === 'maxCardinality' ||
            restriction.kind === 'maxQualifiedCardinality'
          ) {
            continue;
          }
          const edges = factStore.get(restriction.onProperty);
          if (restriction.kind === 'allValuesFrom') {
            if (restriction.operand === OWL_THING || edges === undefined) continue;
            for (const root of groupRoots) {
              if (!(terms.get(root) as Set<string>).has(restriction.id)) continue;
              for (const object of edges.get(root) ?? []) {
                if (addTerm(object, restriction.operand)) typeGrowth = true;
              }
            }
            continue;
          }
          if (edges === undefined) continue;
          if (restriction.kind === 'hasValue') {
            const target = individualRoot(restriction.operand);
            for (const [subject, objects] of edges) {
              if (objects.has(target) && addTerm(subject, restriction.id)) typeGrowth = true;
            }
            continue;
          }
          // someValuesFrom: cls-svf1 matches a value typed with the filler class, cls-svf2
          // matches any value when the filler is owl:Thing.
          const top = restriction.operand === OWL_THING;
          const filler = nodeOf(restriction.operand);
          for (const [subject, objects] of edges) {
            for (const object of objects) {
              if (!top && !(terms.get(object) as Set<string>).has(filler)) continue;
              if (addTerm(subject, restriction.id)) typeGrowth = true;
              break;
            }
          }
        }
      }
      return terms;
    };

    let rulesGrowth = true;
    typeTerms = new Map<string, Set<string>>();
    while (rulesGrowth) {
      rulesGrowth = false;
      let closureGrowth = true;
      while (closureGrowth) {
        closureGrowth = false;
        for (const property of properties) {
          const edges = factStore.get(property.id);
          if (edges === undefined) continue;
          for (const superId of property.superProperties) {
            for (const [subject, objects] of edges) {
              for (const object of objects) {
                if (addFact(superId, subject, object)) closureGrowth = true;
              }
            }
          }
        }
        for (const property of properties) {
          if (property.chain === undefined) continue;
          for (const root of groupRoots) {
            for (const target of walkChain(property.chain, root)) {
              if (addFact(property.id, root, target)) closureGrowth = true;
            }
          }
        }
        // prp-inv1/prp-inv2: every assertion of a property entails the reversed assertion of each
        // inverse property; the link table is symmetric, so one pass over each direction closes both.
        for (const property of properties) {
          const inverses = inverseLinks.get(property.id);
          if (inverses === undefined) continue;
          const edges = factStore.get(property.id);
          if (edges === undefined) continue;
          for (const [subject, objects] of edges) {
            for (const object of objects) {
              for (const inverseId of inverses) {
                if (addFact(inverseId, object, subject)) closureGrowth = true;
              }
            }
          }
        }
        // prp-eqp1/prp-eqp2: every assertion of a property entails the assertion of each equivalent
        // property; the link table is symmetric, so one pass over each direction closes both.
        for (const property of properties) {
          const equivalents = equivalentPropertyLinks.get(property.id);
          if (equivalents === undefined) continue;
          const edges = factStore.get(property.id);
          if (edges === undefined) continue;
          for (const [subject, objects] of edges) {
            for (const object of objects) {
              for (const equivalentId of equivalents) {
                if (addFact(equivalentId, subject, object)) closureGrowth = true;
              }
            }
          }
        }
        // prp-symp: an assertion of a symmetric property entails the reversed assertion.
        for (const property of properties) {
          if (!property.symmetric) continue;
          const edges = factStore.get(property.id);
          if (edges === undefined) continue;
          for (const [subject, objects] of [...edges]) {
            for (const object of [...objects]) {
              if (addFact(property.id, object, subject)) closureGrowth = true;
            }
          }
        }
        // prp-trp: two assertions of a transitive property chain their endpoints; the outer closure
        // loop repeats until no new pair is added.
        for (const property of properties) {
          if (!property.transitive) continue;
          const edges = factStore.get(property.id);
          if (edges === undefined) continue;
          for (const [subject, objects] of [...edges]) {
            for (const middle of [...objects]) {
              for (const target of edges.get(middle) ?? []) {
                if (addFact(property.id, subject, target)) closureGrowth = true;
              }
            }
          }
        }
        // cls-hv1: a member of a hasValue restriction has the asserted fact.
        for (const restriction of checkedRestrictions) {
          if (restriction.kind !== 'hasValue') continue;
          const target = individualRoot(restriction.operand);
          for (const root of groupRoots) {
            if (!(typeTerms.get(root)?.has(restriction.id) ?? false)) continue;
            if (addFact(restriction.onProperty, root, target)) closureGrowth = true;
          }
        }
      }
      const nextTerms = closeTypes();
      for (const [root, next] of nextTerms) {
        if (next.size > (typeTerms.get(root)?.size ?? 0)) {
          rulesGrowth = true;
          break;
        }
      }
      typeTerms = nextTerms;
    }
    typeClosures = new Map<string, Set<string>>();
    for (const root of groupRoots) {
      const names = new Set<string>();
      for (const term of typeTerms.get(root) as Set<string>) {
        if (anonymousIds.has(term)) continue;
        for (const member of membersOfGroup(term)) names.add(member);
      }
      typeClosures.set(root, names);
    }
    // prp-fp: a functional property gives one value per subject, so two values of one subject
    // are the same individual; the smallest root is kept and every other merges into it.
    for (const property of properties) {
      if (property.kind !== 'object' || property.functional !== true) continue;
      const edges = factStore.get(property.id);
      if (edges === undefined) continue;
      for (const subject of [...edges.keys()].sort(codePointCompare)) {
        const objects = [...(edges.get(subject) as Set<string>)].sort(codePointCompare);
        const first = objects[0] as string;
        for (const other of objects.slice(1)) {
          if (recordMerge('prp-fp', property.id, first, other)) growing = true;
        }
      }
    }
    // prp-ifp: an inverse functional property gives one subject per value.
    for (const property of properties) {
      if (property.kind !== 'object' || property.inverseFunctional !== true) continue;
      const edges = factStore.get(property.id);
      if (edges === undefined) continue;
      const subjectsByObject = new Map<string, Set<string>>();
      for (const [subject, objects] of edges) {
        for (const object of objects) {
          let subjects = subjectsByObject.get(object);
          if (subjects === undefined) {
            subjects = new Set();
            subjectsByObject.set(object, subjects);
          }
          subjects.add(subject);
        }
      }
      for (const object of [...subjectsByObject.keys()].sort(codePointCompare)) {
        const subjects = [...(subjectsByObject.get(object) as Set<string>)].sort(codePointCompare);
        const first = subjects[0] as string;
        for (const other of subjects.slice(1)) {
          if (recordMerge('prp-ifp', property.id, first, other)) growing = true;
        }
      }
    }
    // prp-key: two members of one class that share every key value are the same individual; a
    // member that has no value for a key property cannot match on it and is skipped.
    for (const entry of sortedClasses) {
      if (entry.hasKey.length === 0) continue;
      const members = groupRoots.filter((root) =>
        (typeClosures.get(root) as Set<string>).has(entry.id),
      );
      if (members.length < 2) continue;
      const firstByTuple = new Map<string, string>();
      for (const root of members) {
        const values: string[][] = [];
        let usable = true;
        for (const keyProperty of entry.hasKey) {
          const objects = factStore.get(keyProperty)?.get(root);
          if (objects === undefined) {
            usable = false;
            break;
          }
          values.push([...objects].sort(codePointCompare));
        }
        if (!usable) continue;
        let tuples: string[][] = [[]];
        for (const options of values) {
          const next: string[][] = [];
          for (const prefix of tuples) {
            for (const option of options) next.push([...prefix, option]);
          }
          tuples = next;
        }
        for (const tuple of tuples) {
          const key = tuple.join('\u0000');
          const first = firstByTuple.get(key);
          if (first === undefined) {
            firstByTuple.set(key, root);
            continue;
          }
          if (recordMerge('prp-key', entry.id, first, root)) growing = true;
        }
      }
    }
    // cls-maxc2, cls-maxqc3 and cls-maxqc4: a member of a one-cardinality restriction whose
    // property has two permitted values makes those values the same individual. The unqualified
    // form reads the top class as its filler, so cls-maxc2 is cls-maxqc4 and cls-maxqc3 is the
    // qualified form with a named filler.
    for (const restriction of checkedRestrictions) {
      if (restriction.cardinality !== 1) continue;
      const edges = factStore.get(restriction.onProperty);
      if (edges === undefined) continue;
      const filler = restriction.operand === OWL_THING ? undefined : nodeOf(restriction.operand);
      const rule =
        restriction.kind === 'maxCardinality'
          ? 'cls-maxc2'
          : filler === undefined
            ? 'cls-maxqc4'
            : 'cls-maxqc3';
      for (const root of groupRoots) {
        if (!(typeTerms.get(root) as Set<string>).has(restriction.id)) continue;
        const values = edges.get(root);
        if (values === undefined) continue;
        const candidates = [...values]
          .filter(
            (value) => filler === undefined || (typeTerms.get(value) as Set<string>).has(filler),
          )
          .sort(codePointCompare);
        if (candidates.length < 2) continue;
        const first = candidates[0] as string;
        for (const other of candidates.slice(1)) {
          if (recordMerge(rule, restriction.id, first, other)) growing = true;
        }
      }
    }
  }

  // cls-maxc1, cls-maxqc1 and cls-maxqc2: a member of a zero-cardinality restriction has no
  // permitted value, so every value the closed fact store gives it contradicts the restriction.
  // The qualified forms report only values that belong to the filler class; the owl:Thing filler
  // and the unqualified form refuse every value.
  const cardinalityClashes: ReasoningCardinalityClash[] = [];
  for (const restriction of checkedRestrictions) {
    if (restriction.kind !== 'maxCardinality' && restriction.kind !== 'maxQualifiedCardinality') {
      continue;
    }
    if (restriction.cardinality !== 0) continue;
    const edges = factStore.get(restriction.onProperty);
    if (edges === undefined) continue;
    const filler =
      restriction.kind === 'maxQualifiedCardinality' && restriction.operand !== OWL_THING
        ? nodeOf(restriction.operand)
        : undefined;
    const rule: ReasoningCardinalityClash['rule'] =
      restriction.kind === 'maxCardinality'
        ? 'cls-maxc1'
        : filler === undefined
          ? 'cls-maxqc2'
          : 'cls-maxqc1';
    for (const root of groupRoots) {
      if (!(typeTerms.get(root) as Set<string>).has(restriction.id)) continue;
      const values = edges.get(root);
      if (values === undefined) continue;
      for (const value of [...values].sort(codePointCompare)) {
        if (filler !== undefined && !(typeTerms.get(value) as Set<string>).has(filler)) continue;
        cardinalityClashes.push(
          Object.freeze({
            restriction: restriction.id,
            rule,
            property: restriction.onProperty,
            individual: root,
            value,
          }),
        );
      }
    }
  }
  cardinalityClashes.sort(
    (left, right) =>
      codePointCompare(left.restriction, right.restriction) ||
      codePointCompare(left.individual, right.individual) ||
      codePointCompare(left.value, right.value),
  );

  const equalityClashes: ReasoningEqualityClash[] = [];
  /** Pairs of different group roots, sorted by first then second. */
  const groupDifferences: [string, string][] = [];
  const groupDifferenceKeys = new Set<string>();
  for (const [first, second] of statedDifferences) {
    const left = individualRoot(first);
    const right = individualRoot(second);
    if (left === right) {
      equalityClashes.push(
        Object.freeze({
          individuals: Object.freeze([first, second]) as readonly [string, string],
        }),
      );
      continue;
    }
    const [low, high] = codePointCompare(left, right) <= 0 ? [left, right] : [right, left];
    const key = `${low}\u0000${high}`;
    if (groupDifferenceKeys.has(key)) continue;
    groupDifferenceKeys.add(key);
    groupDifferences.push([low, high]);
  }
  /** Every fact of one group root: each fact, with the members of its object's group. */
  const factsOf = (root: string): ReasoningFact[] => {
    const found: ReasoningFact[] = [];
    for (const property of properties) {
      const objects = factStore.get(property.id)?.get(root);
      if (objects === undefined) continue;
      for (const objectRoot of objects) {
        for (const member of groupMembers.get(objectRoot) as string[]) {
          found.push({ property: property.id, object: member });
        }
      }
    }
    found.sort(
      (left, right) =>
        codePointCompare(left.property, right.property) ||
        codePointCompare(left.object, right.object),
    );
    return found;
  };
  /** One literal fact entry as the reading prints it: property plus lexical form and tag fields. */
  const literalFactOf = (entry: {
    readonly property: string;
    readonly literal: CheckedLiteral;
  }): ReasoningLiteralFact =>
    Object.freeze({
      property: entry.property,
      value: entry.literal.value,
      ...(entry.literal.datatype === undefined ? {} : { datatype: entry.literal.datatype }),
      ...(entry.literal.language === undefined ? {} : { language: entry.literal.language }),
    });
  /** Every literal fact of one group root, sorted by property then canonical literal term. */
  const literalEntriesOf = (
    root: string,
  ): { readonly property: string; readonly literal: CheckedLiteral }[] => {
    const entries: { readonly property: string; readonly literal: CheckedLiteral }[] = [];
    for (const property of properties) {
      const terms = literalStore.get(property.id)?.get(root);
      if (terms === undefined) continue;
      for (const literal of terms.values()) entries.push({ property: property.id, literal });
    }
    entries.sort(
      (left, right) =>
        codePointCompare(left.property, right.property) ||
        codePointCompare(left.literal.term, right.literal.term),
    );
    return entries;
  };
  /** Every declared individual of another group this group root is stated different from. */
  const differentFromOf = (root: string): string[] => {
    const found = new Set<string>();
    for (const [left, right] of groupDifferences) {
      if (left !== root && right !== root) continue;
      const other = left === root ? right : left;
      for (const member of groupMembers.get(other) as string[]) found.add(member);
    }
    return [...found].sort(codePointCompare);
  };
  const individuals: ReasoningIndividual[] = orderedIndividuals.map((individual) => {
    const root = individualRoot(individual.id);
    const types = [...(typeClosures.get(root) as Set<string>)].sort(codePointCompare);
    const assertedTypes = new Set(individual.types);
    const facts = factsOf(root);
    const literalEntries = literalEntriesOf(root);
    const literalFacts = literalEntries.map(literalFactOf);
    const inferredLiteralFacts = literalEntries
      .filter(
        (entry) =>
          !assertedLiteralFacts.has(factKey(individual.id, entry.property, entry.literal.term)),
      )
      .map(literalFactOf);
    const sameAs = (groupMembers.get(root) as string[]).filter(
      (member) => member !== individual.id,
    );
    const differentFrom = differentFromOf(root);
    return Object.freeze({
      id: individual.id,
      types: Object.freeze(types),
      inferredTypes: Object.freeze(types.filter((type) => !assertedTypes.has(type))),
      facts: Object.freeze(facts),
      inferredFacts: Object.freeze(
        facts.filter(
          (fact) => !assertedFacts.has(factKey(individual.id, fact.property, fact.object)),
        ),
      ),
      ...(literalFacts.length === 0 ? {} : { literalFacts: Object.freeze(literalFacts) }),
      ...(inferredLiteralFacts.length === 0
        ? {}
        : { inferredLiteralFacts: Object.freeze(inferredLiteralFacts) }),
      ...(sameAs.length === 0 ? {} : { sameAs: Object.freeze(sameAs) }),
      ...(differentFrom.length === 0 ? {} : { differentFrom: Object.freeze(differentFrom) }),
    });
  });

  const individualContradictions: ReasoningIndividualContradiction[] = [];
  for (const individual of individuals) {
    const types = new Set(individual.types);
    for (const [first, second] of disjointPairs) {
      if (types.has(first) && types.has(second)) {
        individualContradictions.push(
          Object.freeze({
            individual: individual.id,
            disjoint: Object.freeze([first, second]) as readonly [string, string],
          }),
        );
      }
    }
  }

  // prp-pdw/prp-adp: one assertion (subject, object) carried by two disjoint properties makes the
  // model inconsistent. The pair is directional, so (x, p, y) with (y, q, x) is not a clash.
  const propertyClashes: ReasoningPropertyClash[] = [];
  for (const [propertyId, others] of [...disjointPropertyLinks.entries()].sort((a, b) =>
    codePointCompare(a[0], b[0]),
  )) {
    for (const other of others) {
      if (codePointCompare(propertyId, other) > 0) continue;
      const left = factStore.get(propertyId);
      const right = factStore.get(other);
      if (left === undefined || right === undefined) continue;
      for (const subject of [...left.keys()].sort(codePointCompare)) {
        const rightObjects = right.get(subject);
        if (rightObjects === undefined) continue;
        for (const object of [...(left.get(subject) as Set<string>)].sort(codePointCompare)) {
          if (!rightObjects.has(object)) continue;
          propertyClashes.push(
            Object.freeze({
              properties: Object.freeze([propertyId, other]) as readonly [string, string],
              individuals: Object.freeze([subject, object]) as readonly [string, string],
            }),
          );
        }
      }
    }
  }
  propertyClashes.sort(
    (left, right) =>
      codePointCompare(left.properties[0], right.properties[0]) ||
      codePointCompare(left.properties[1], right.properties[1]) ||
      codePointCompare(left.individuals[0], right.individuals[0]) ||
      codePointCompare(left.individuals[1], right.individuals[1]),
  );

  // prp-asyp and prp-irp: inconsistency rules rather than inferences. An asymmetric property
  // cannot relate two individuals in both directions (a self-loop counts as both directions); an
  // irreflexive property cannot relate an individual to itself. Both are reported on the group
  // roots of the closed fact store, the asymmetric pair sorted because its direction carries no
  // meaning.
  const propertyViolations: ReasoningPropertyViolation[] = [];
  for (const property of properties) {
    if (!property.asymmetric && !property.irreflexive) continue;
    const edges = factStore.get(property.id);
    if (edges === undefined) continue;
    for (const subject of [...edges.keys()].sort(codePointCompare)) {
      for (const object of [...(edges.get(subject) as Set<string>)].sort(codePointCompare)) {
        if (property.irreflexive && subject === object) {
          propertyViolations.push(
            Object.freeze({
              property: property.id,
              rule: 'prp-irp',
              individuals: Object.freeze([subject, object]) as readonly [string, string],
            }),
          );
        }
        if (!property.asymmetric) continue;
        if (codePointCompare(subject, object) > 0) continue;
        const both = subject === object || (edges.get(object)?.has(subject) ?? false);
        if (!both) continue;
        propertyViolations.push(
          Object.freeze({
            property: property.id,
            rule: 'prp-asyp',
            individuals: Object.freeze([subject, object]) as readonly [string, string],
          }),
        );
      }
    }
  }
  // prp-npa1: a stated negative assertion denies (source, property, target); the closed fact
  // store contradicts the denial when the source's group reaches the target's group.
  const negativeViolationKeys = new Set<string>();
  for (const negative of checkedNegatives) {
    const source = individualRoot(negative.source);
    const target = individualRoot(negative.target);
    if (!(factStore.get(negative.property)?.get(source)?.has(target) ?? false)) continue;
    const key = `${negative.property}\u0000${source}\u0000${target}`;
    if (negativeViolationKeys.has(key)) continue;
    negativeViolationKeys.add(key);
    propertyViolations.push(
      Object.freeze({
        property: negative.property,
        rule: 'prp-npa1',
        individuals: Object.freeze([source, target]) as readonly [string, string],
      }),
    );
  }
  propertyViolations.sort(
    (left, right) =>
      codePointCompare(left.property, right.property) ||
      codePointCompare(left.rule, right.rule) ||
      codePointCompare(left.individuals[0], right.individuals[0]) ||
      codePointCompare(left.individuals[1], right.individuals[1]),
  );
  // prp-npa2: a stated negative literal assertion denies (source, property, literal); the closed
  // literal store contradicts the denial when the source's group holds that exact literal term by
  // the property (stated, merged through sameAs or inherited through subPropertyOf).
  const literalViolations: ReasoningLiteralViolation[] = [];
  const literalViolationKeys = new Set<string>();
  for (const negative of checkedNegativeLiterals) {
    const source = individualRoot(negative.source);
    const held = literalStore.get(negative.property)?.get(source)?.has(negative.literal.term);
    if (held !== true) continue;
    const key = `${negative.property}\u0000${source}\u0000${negative.literal.term}`;
    if (literalViolationKeys.has(key)) continue;
    literalViolationKeys.add(key);
    literalViolations.push(
      Object.freeze({ source, property: negative.property, literal: negative.literal.term }),
    );
  }
  literalViolations.sort(
    (left, right) =>
      codePointCompare(left.source, right.source) ||
      codePointCompare(left.property, right.property) ||
      codePointCompare(left.literal, right.literal),
  );
  const negativeLiteralAssertions: ReasoningNegativeLiteralAssertion[] = [];
  const negativeLiteralKeys = new Set<string>();
  for (const entry of [...checkedNegativeLiterals].sort(
    (left, right) =>
      codePointCompare(left.source, right.source) ||
      codePointCompare(left.property, right.property) ||
      codePointCompare(left.literal.term, right.literal.term),
  )) {
    const key = `${entry.source}\u0000${entry.property}\u0000${entry.literal.term}`;
    if (negativeLiteralKeys.has(key)) continue;
    negativeLiteralKeys.add(key);
    negativeLiteralAssertions.push(
      Object.freeze({
        source: entry.source,
        property: entry.property,
        literal: entry.literal.term,
      }),
    );
  }
  const negativeAssertions: ReasoningNegativeAssertion[] = [];
  const negativeAssertionKeys = new Set<string>();
  for (const entry of [...checkedNegatives].sort(
    (left, right) =>
      codePointCompare(left.source, right.source) ||
      codePointCompare(left.property, right.property) ||
      codePointCompare(left.target, right.target),
  )) {
    const key = `${entry.source}\u0000${entry.property}\u0000${entry.target}`;
    if (negativeAssertionKeys.has(key)) continue;
    negativeAssertionKeys.add(key);
    negativeAssertions.push(Object.freeze({ ...entry }));
  }

  const links = classes.reduce((total, entry) => total + entry.ancestors.length, 0);
  return Object.freeze({
    id,
    classes: Object.freeze(classes),
    properties: Object.freeze(properties),
    undeclared: Object.freeze([...referenced].sort(codePointCompare)),
    cyclic: Object.freeze(cyclic.sort(codePointCompare)),
    contradictions: Object.freeze(contradictions),
    links,
    expressionCount: checkedExpressions.length,
    restrictionCount: checkedRestrictions.length,
    individuals: Object.freeze(individuals),
    individualContradictions: Object.freeze(individualContradictions),
    equalityClashes: Object.freeze(equalityClashes),
    propertyClashes: Object.freeze(propertyClashes),
    propertyViolations: Object.freeze(propertyViolations),
    cardinalityClashes: Object.freeze(cardinalityClashes),
    negativeAssertions: Object.freeze(negativeAssertions),
    negativeLiteralAssertions: Object.freeze(negativeLiteralAssertions),
    literalViolations: Object.freeze(literalViolations),
    inferredEqualities: Object.freeze(
      [...inferredEqualities].sort(
        (left, right) =>
          codePointCompare(left.rule, right.rule) ||
          codePointCompare(left.via, right.via) ||
          codePointCompare(left.individuals[0], right.individuals[0]) ||
          codePointCompare(left.individuals[1], right.individuals[1]),
      ),
    ),
  });
}

function factKey(subject: string, property: string, object: string): string {
  return `${subject}\u0000${property}\u0000${object}`;
}
