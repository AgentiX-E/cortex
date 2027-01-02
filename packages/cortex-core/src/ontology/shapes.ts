/**
 * SHACL Core validation, as a value function over two graphs.
 *
 * ## What "as a value" buys here
 *
 * There is no shapes store, no validation session, no `validate()` that must be followed by
 * `close()`. `validateShapes(data, shapes)` takes two quad arrays and returns a report; the same two
 * arguments always produce the same report, in Node and in a browser. That is what makes the
 * conformance claim checkable: a suite of `(data, shapes, expected)` triples is enough to decide
 * whether the validator agrees, and nothing in the decision depends on the machine it ran on.
 *
 * ## One evaluator, two shape kinds
 *
 * A node shape and a property shape differ in exactly one thing: how the *value nodes* are found.
 * For a node shape they are the focus node itself; for a property shape they are the nodes reachable
 * from the focus node along `sh:path`. Every constraint component then applies to value nodes, which
 * is why this file has one `evaluateShape` and no special case per shape kind. The first version had
 * property shapes as a separate structure with their own loop, and that is where the `sh:class`
 * defect lived: the class check was written inside the property loop and assumed every value was an
 * IRI, so a blank node typed with the class was reported as a violation.
 *
 * ## What the reader refuses to guess
 *
 * A shapes graph can contain predicates this build does not implement. Dropping them silently would
 * make the validator *smaller* than the graph it was given and therefore more likely to say
 * "conforms" — the worst possible failure direction. So `readShapesGraph` returns `ignored`: every
 * `sh:` predicate it did not interpret, sorted. A caller that needs an honest number filters on
 * `ignored.length === 0`; a caller that does not still gets an accurate report over the part it
 * asked about. This is the rule `rl.ts` applies with `datatypePairs.truncated`, one layer up.
 *
 * ## Severity does not decide conformance
 *
 * `sh:conforms` is `true` only when there are *no* results at all, not when there are none of
 * severity `Violation`. The suite settles it: `core/misc/severity-001` expects `sh:conforms false`
 * for a report whose single result is a `sh:Warning`. A validator that filtered by severity would
 * pass a case written to fail.
 *
 * ## Why the report is a value and not a rendered string
 *
 * The W3C suite compares reports as graphs, with a normalisation procedure that is easy to get
 * wrong in exactly the way that makes a validator look compliant: `sh:details` nesting must be
 * removed, `sh:resultMessage` must be dropped unless the expected graph contains it, `sh:resultPath`
 * blank-node structures must be cloned per result, and instances must be blank nodes. Those rules
 * exist because the *expected* graph is compared structurally, so any extra predicate fails the
 * comparison.
 *
 * `normalizeReportForFullCompliance` performs that projection on the value: identity becomes the
 * canonical term key, ordering becomes the layer's one comparator, and fields outside the whitelist
 * are dropped by construction (the type has nowhere to put them). What it does *not* do is drop
 * `sh:sourceShape` — an earlier version did, and a report that named the wrong shape compared equal.
 *
 * ## The defect a report-shaped validator hides
 *
 * A validator that returns `conforms: true` with no results cannot be distinguished from one that
 * returned `conforms: true` because it selected no focus nodes at all. `focusCensus` records the
 * focus count per shape, so a suite case with a non-empty expected report and a zero census is
 * visible as `noFocus` rather than passing quietly. This is the same defect class as a benchmark row
 * reporting 100% over zero questions.
 */

import {
  RDF,
  RDFS,
  SH,
  XSD,
  codePointCompare,
  iri,
  literal,
  type Literal,
  type Quad,
  type Term,
  termKey,
} from './terms.js';
import { indexQuads, type QuadIndex } from './quad-index.js';
import {
  evaluatePath,
  readList,
  readPath,
  renderPath,
  renderSparqlPath,
  type PropertyPath,
} from './paths.js';
import { materializeRdfs, RDFS_ENTAILMENT } from './rdfs.js';
import type { QueryPort, QueryRow } from './query-port.js';
import type { JsPort, JsResult } from './js-port.js';
import { deterministicSparqlSource, type SparqlSource } from './sparql-functions.js';
import {
  SHNEX,
  evaluateNodeExpression,
  readNodeExprFunctions,
  readNodeExpression,
  type NodeExpr,
  type NodeExprFunctions,
  type NodeExprHost,
  type NodeExprOutcome,
} from './node-expr.js';

const SHACL = SH;
const OWL = 'http://www.w3.org/2002/07/owl#';

/** The constraint components this build implements, named as the specification names them. */
export const IMPLEMENTED_COMPONENTS = [
  'sh:MinCountConstraintComponent',
  'sh:MaxCountConstraintComponent',
  'sh:DatatypeConstraintComponent',
  'sh:NodeKindConstraintComponent',
  'sh:ClassConstraintComponent',
  'sh:InConstraintComponent',
  'sh:HasValueConstraintComponent',
  'sh:MinLengthConstraintComponent',
  'sh:MaxLengthConstraintComponent',
  'sh:PatternConstraintComponent',
  'sh:MinInclusiveConstraintComponent',
  'sh:MaxInclusiveConstraintComponent',
  'sh:MinExclusiveConstraintComponent',
  'sh:MaxExclusiveConstraintComponent',
  'sh:EqualsConstraintComponent',
  'sh:DisjointConstraintComponent',
  'sh:LessThanConstraintComponent',
  'sh:LessThanOrEqualsConstraintComponent',
  'sh:LanguageInConstraintComponent',
  'sh:UniqueLangConstraintComponent',
  'sh:ClosedConstraintComponent',
  'sh:AndConstraintComponent',
  'sh:OrConstraintComponent',
  'sh:XoneConstraintComponent',
  'sh:NotConstraintComponent',
  'sh:NodeConstraintComponent',
  'sh:QualifiedMinCountConstraintComponent',
  'sh:QualifiedMaxCountConstraintComponent',
  'sh:MinListLengthConstraintComponent',
  'sh:MaxListLengthConstraintComponent',
  'sh:MemberShapeConstraintComponent',
  'sh:UniqueMembersConstraintComponent',
  'sh:SomeValueConstraintComponent',
  'sh:SingleLineConstraintComponent',
  'sh:SubsetOfConstraintComponent',
  'sh:RootClassConstraintComponent',
  'sh:UniqueValuesForConstraintComponent',
  'sh:ReifierShapeConstraintComponent',
  'sh:SPARQLConstraintComponent',
  'sh:JSConstraintComponent',
  'sh:ExpressionConstraintComponent',
  'sh:NodeByExpressionConstraintComponent',
] as const;

export type ConstraintComponent = (typeof IMPLEMENTED_COMPONENTS)[number] | string;

/**
 * A severity: one of the three the specification names, or a custom IRI.
 *
 * `sh:severity` accepts any IRI, and `core/misc/severity-002` uses a custom one. A closed union of
 * three — the first version — made that case unreadable rather than wrong, which is the better of the
 * two failure modes but still a case the validator could not run. The three well-known severities are
 * rendered by local name so a report reads `Violation` rather than the whole namespace, and any other
 * IRI keeps its full form: there is no local name for it, and inventing one would make two different
 * severities look alike.
 */
export type ShapeSeverity = string;

/** The five severities SHACL 1.2 names, in decreasing order of weight. */
export const WELL_KNOWN_SEVERITIES = ['Violation', 'Warning', 'Info', 'Debug', 'Trace'] as const;

export type NodeKind = 'iri' | 'literal' | 'blank' | 'triple';

/** One target selector. A shape may declare several; the focus set is their union. */
export type ShapeTarget =
  | { readonly kind: 'node'; readonly node: Term }
  | { readonly kind: 'class'; readonly classIri: string }
  | { readonly kind: 'subjectsOf'; readonly predicate: string }
  | { readonly kind: 'objectsOf'; readonly predicate: string }
  | { readonly kind: 'where'; readonly shape: string }
  | {
      /**
       * A SHACL-AF custom target (`sh:target`): the SPARQL SELECT query whose `?this` bindings are
       * the focus nodes, with the target type's parameter values (when the declaration is an
       * instance of an `sh:SPARQLTargetType`) pre-bound as variables. `problem` records a
       * read-time refusal that validation reports as a failure rather than a silent empty target.
       */
      readonly kind: 'sparql';
      readonly query: string;
      readonly bindings?: Readonly<Record<string, Term>>;
      readonly problem?: string;
    }
  | {
      /**
       * A SHACL-JS custom target (`sh:JSTarget` or an instance of an `sh:JSTargetType`, SHACL-JS
       * §10): the JavaScript function whose returned array of RDF terms are the focus nodes, with
       * the target type's parameter values bound by local name. `problem` records a read-time
       * refusal that validation reports as a failure rather than a silent empty target.
       */
      readonly kind: 'js';
      readonly functionName: string;
      readonly libraries: readonly string[];
      readonly bindings?: Readonly<Record<string, Term>>;
      readonly problem?: string;
    };

/**
 * Constraint-level overrides declared by reifying a shape's parameter triple (SHACL 1.2).
 *
 * `sh:message` and `sh:severity` on a reifier take precedence over the shape's own declarations,
 * and `sh:deactivated` removes that one constraint rather than the whole shape.
 */
export type ConstraintAnnotations = {
  readonly message?: string;
  readonly severity?: ShapeSeverity;
};

type ConstraintCore =
  | { readonly component: 'sh:MinCountConstraintComponent'; readonly minCount: number }
  | { readonly component: 'sh:MaxCountConstraintComponent'; readonly maxCount: number }
  | {
      readonly component: 'sh:DatatypeConstraintComponent';
      readonly datatypes: readonly string[];
    }
  | {
      readonly component: 'sh:NodeKindConstraintComponent';
      readonly nodeKinds: readonly NodeKind[];
    }
  | { readonly component: 'sh:ClassConstraintComponent'; readonly classIris: readonly string[] }
  | { readonly component: 'sh:InConstraintComponent'; readonly values: readonly Term[] }
  | { readonly component: 'sh:HasValueConstraintComponent'; readonly value: Term }
  | { readonly component: 'sh:MinLengthConstraintComponent'; readonly minLength: number }
  | { readonly component: 'sh:MaxLengthConstraintComponent'; readonly maxLength: number }
  | {
      readonly component: 'sh:PatternConstraintComponent';
      readonly pattern: string;
      readonly flags?: string;
    }
  | { readonly component: 'sh:MinInclusiveConstraintComponent'; readonly bound: Term }
  | { readonly component: 'sh:MaxInclusiveConstraintComponent'; readonly bound: Term }
  | { readonly component: 'sh:MinExclusiveConstraintComponent'; readonly bound: Term }
  | { readonly component: 'sh:MaxExclusiveConstraintComponent'; readonly bound: Term }
  | { readonly component: 'sh:EqualsConstraintComponent'; readonly equals: PropertyPath }
  | { readonly component: 'sh:DisjointConstraintComponent'; readonly disjoint: PropertyPath }
  | { readonly component: 'sh:LessThanConstraintComponent'; readonly lessThan: PropertyPath }
  | {
      readonly component: 'sh:LessThanOrEqualsConstraintComponent';
      readonly lessThanOrEquals: PropertyPath;
    }
  | {
      readonly component: 'sh:LanguageInConstraintComponent';
      readonly languages: readonly string[];
    }
  | { readonly component: 'sh:UniqueLangConstraintComponent' }
  | {
      readonly component: 'sh:ClosedConstraintComponent';
      readonly ignoredProperties: readonly string[];
      readonly byTypes?: true;
    }
  | { readonly component: 'sh:AndConstraintComponent'; readonly shapes: readonly string[] }
  | { readonly component: 'sh:OrConstraintComponent'; readonly shapes: readonly string[] }
  | { readonly component: 'sh:XoneConstraintComponent'; readonly shapes: readonly string[] }
  | { readonly component: 'sh:NotConstraintComponent'; readonly shape: string }
  | { readonly component: 'sh:NodeConstraintComponent'; readonly shape: string }
  | {
      readonly component: 'sh:QualifiedMinCountConstraintComponent';
      readonly shape: string;
      readonly count: number;
      readonly disjoint: boolean;
    }
  | {
      readonly component: 'sh:QualifiedMaxCountConstraintComponent';
      readonly shape: string;
      readonly count: number;
      readonly disjoint: boolean;
    }
  | { readonly component: 'sh:MinListLengthConstraintComponent'; readonly minListLength: number }
  | { readonly component: 'sh:MaxListLengthConstraintComponent'; readonly maxListLength: number }
  | { readonly component: 'sh:MemberShapeConstraintComponent'; readonly shape: string }
  | {
      readonly component: 'sh:UniqueMembersConstraintComponent';
      readonly uniqueMembers: boolean;
    }
  | { readonly component: 'sh:SomeValueConstraintComponent'; readonly shape: string }
  | { readonly component: 'sh:SingleLineConstraintComponent'; readonly singleLine: boolean }
  | { readonly component: 'sh:SubsetOfConstraintComponent'; readonly path: PropertyPath }
  | { readonly component: 'sh:RootClassConstraintComponent'; readonly classIris: readonly string[] }
  | {
      readonly component: 'sh:UniqueValuesForConstraintComponent';
      readonly properties: readonly string[];
    }
  | {
      readonly component: 'sh:ReifierShapeConstraintComponent';
      readonly shape: string;
      readonly required: boolean;
    }
  | {
      readonly component: 'sh:SPARQLConstraintComponent';
      readonly sparql: SparqlConstraint;
    }
  | {
      readonly component: 'sh:JSConstraintComponent';
      readonly js: JsConstraint;
    }
  | {
      readonly component: 'sh:CustomConstraintComponent';
      readonly componentIri: string;
      readonly customBindings: readonly CustomBinding[];
      readonly customValidator: CustomValidator;
      /**
       * The property shape's `sh:path` term when the component's `sh:propertyValidator` is the
       * chosen validator: SHACL-JS §7.3's path mapping binds `path` to it and calls the function
       * once per focus node instead of once per value node. Absent for the value-node mapping.
       */
      readonly customPath?: Term;
    }
  | { readonly component: 'sh:ExpressionConstraintComponent'; readonly expression: NodeExpr }
  | {
      readonly component: 'sh:NodeByExpressionConstraintComponent';
      readonly expression: NodeExpr;
    };

type CustomBinding = { readonly name: string; readonly value: Term };

/**
 * One `sh:resultAnnotation`: a validation result copies the solution's binding for `variable` into
 * the annotation `property`, or the declared `sh:annotationValue` defaults when that variable is
 * unbound (SHACL-AF §4, restated as "Annotation Properties" in the SHACL 1.2 SPARQL draft).
 */
type ResultAnnotation = {
  readonly property: string;
  readonly variable: string;
  readonly values: readonly Term[];
};

/** One annotation a validation result carries: the annotation property and the term it holds. */
type ResultAnnotationValue = {
  readonly property: string;
  readonly value: Term;
};

/**
 * One validator of a custom constraint component: a SPARQL query (`sh:SPARQLAskValidator` at
 * `sh:validator`, `sh:SPARQLSelectValidator` at `sh:nodeValidator` / `sh:propertyValidator`) or a
 * SHACL-JS `sh:JSValidator` (SHACL-JS §7).
 *
 * A `js` validator answers with the §6.3 result tree rather than a query answer, and carries the
 * same executable fields a `sh:js` constraint does (function name, library closure). Its
 * `sh:message` is a template: `{$name}` placeholders are filled from the call's bindings.
 */
type CustomValidator =
  | {
      readonly form: 'ask' | 'select';
      readonly query: string;
      readonly message?: string;
      readonly annotations?: readonly ResultAnnotation[];
      readonly problem?: string;
    }
  | {
      readonly form: 'js';
      readonly functionName: string;
      readonly libraries: readonly string[];
      readonly message?: string;
      readonly problem?: string;
    };

type CustomParameterDecl = {
  readonly name: string;
  readonly path: string;
  readonly optional: boolean;
};

type CustomComponent = {
  readonly iri: string;
  readonly parameters: readonly CustomParameterDecl[];
  readonly validator?: CustomValidator;
  readonly nodeValidator?: CustomValidator;
  readonly propertyValidator?: CustomValidator;
  readonly problem?: string;
};

/**
 * One SPARQL-based constraint (`sh:sparql`), with prefix declarations already folded into
 * `select` as `PREFIX` lines. `problem` records a read-time refusal: the constraint stays in the
 * shape so validation can signal a failure instead of silently dropping the check. `annotations`
 * carries the declared `sh:resultAnnotation` rows the results copy onto themselves.
 */
export type SparqlConstraint = {
  readonly select: string;
  readonly message?: string;
  readonly annotations?: readonly ResultAnnotation[];
  readonly problem?: string;
};

/**
 * One JavaScript-based constraint (`sh:js`, SHACL-JS §6).
 *
 * `functionName` is the value of `sh:jsFunctionName` and `libraries` the script URLs of the
 * `sh:jsLibrary` closure in execution order — dependencies before their dependants, each URL once,
 * because the note forbids executing one library twice and requires a cycle to be reported as a
 * failure. `problem` records a read-time refusal (a syntax rule or a library cycle): the constraint
 * stays on the shape so validation reports a failure instead of a silently dropped check.
 */
type JsConstraint = {
  readonly functionName: string;
  readonly libraries: readonly string[];
  readonly message?: string;
  readonly problem?: string;
};

/** One `sh:parameter` declaration of a `sh:JSFunction`: the `$name` binding and its ordering. */
export type JsFunctionParameter = {
  /** The local name of the parameter's `sh:path`, the `$name` binding without the `$` sigil. */
  readonly name: string;
  /** The full `sh:path` IRI of the parameter declaration. */
  readonly path: string;
  readonly optional: boolean;
};

/**
 * One JavaScript function (`sh:JSFunction`, SHACL-JS §8): an IRI that declares a function an
 * engine can call by that IRI, for example from a SPARQL `FILTER`/`BIND` built on this package's
 * function contract.
 *
 * `parameters` is in call order, which SHACL-AF §5.2 fixes: when any parameter states an
 * `sh:order` they sort ascending by its numeric value (unspecified is 0), otherwise ascending by
 * the local names of their `sh:path` values. `returnType` is the declared `sh:returnType` IRI,
 * which §8.2 rule 3 uses when it casts a Number. `problem` is the named reason the function
 * cannot be called: the declaration stays in the table so a caller reports it instead of treating
 * a malformed function as an absent one.
 */
export type JsFunction = {
  readonly id: string;
  readonly functionName: string;
  readonly libraries: readonly string[];
  readonly parameters: readonly JsFunctionParameter[];
  readonly returnType?: string;
  readonly problem?: string;
};

/**
 * One SPARQL-based function (`sh:SPARQLFunction`, SHACL-AF §5.4): an IRI that declares a function
 * an engine can call as an ASK or SELECT query.
 *
 * `form` is `ask` or `select`, the one query the declaration carries (§5.4: "exactly one value for
 * either `sh:ask` or `sh:select`"); `query` is that query text with its `sh:prefixes` declarations
 * prepended, ready to hand to a {@link QueryPort}. `parameters` is in call order by the same
 * SHACL-AF §5.2 rule the JavaScript function uses, and each argument is pre-bound to the `$name`
 * variable of its parameter (§5.4). `returnType` is documentation here: §5.3 states that the
 * declared type "may serve for documentation purposes only", and a SPARQL query returns the term
 * it binds. `problem` is the named reason the function cannot be called.
 */
export type SparqlFunction = {
  readonly id: string;
  readonly form: 'ask' | 'select';
  readonly query: string;
  readonly parameters: readonly JsFunctionParameter[];
  readonly returnType?: string;
  readonly problem?: string;
};

/**
 * One SHACL rule (`sh:rule`): a SPARQL rule (`sh:SPARQLRule`), a triple rule (`sh:TripleRule`)
 * carrying the node expressions of `sh:subject`/`sh:predicate`/`sh:object`, or a JavaScript rule
 * (`sh:JSRule`, SHACL-JS §9) naming a function and its library closure.
 * `problem` carries the named reason a rule cannot be executed, which is a rules-execution failure
 * rather than a silent pass.
 *
 * `id` is the canonical term key of the rule node: `sh:hasRule` and `sh:rule` name the same node,
 * and two shapes can link the same rule, which is why identity is a field rather than the owner.
 * `order` and `layer` are the rule's own `sh:order` / `sh:layer` (SHACL 1.2 inference rules §3):
 * a shape's `sh:order` does not order its rules.
 */
export type ShaclRule = {
  readonly id: string;
  readonly kind: 'sparql' | 'triple' | 'js';
  readonly construct: string;
  readonly subject?: NodeExpr;
  readonly predicate?: NodeExpr;
  readonly object?: NodeExpr;
  /** The `sh:jsFunctionName` of a JavaScript rule; empty for the other kinds. */
  readonly functionName?: string;
  /** The `sh:jsLibrary` URL closure of a JavaScript rule; empty for the other kinds. */
  readonly libraries?: readonly string[];
  readonly conditions?: readonly string[];
  readonly order: number;
  readonly layer: number;
  readonly runOnce?: boolean;
  /**
   * `sh:expectedPredicate` IRIs: the predicates whose derived triples (`sh:values` / `sh:defaultValue`
   * on a property shape with that path) a non-deactivated property shape computes for the layer.
   */
  readonly expectedPredicates?: readonly string[];
  /**
   * Pre-bound variables of a rule instantiated from a `sh:SPARQLRuleTemplate`: parameter name to its
   * value in the rule instance. Merged into the query's pre-bindings (`this` stays the focus node).
   */
  readonly bindings?: Readonly<Record<string, Term>>;
  readonly problem?: string;
};

/**
 * One `sh:RuleSet`: an IRI naming a subset of the shapes graph's rules through `sh:hasRule` and
 * transitively through `sh:includesRuleSet`. `problem` records a `sh:ruleProcessor` this engine
 * cannot honour, which the specification requires to be reported as a failure.
 */
export type RuleSet = {
  readonly id: string;
  readonly rules: readonly string[];
  readonly includes: readonly string[];
  readonly problem?: string;
};

/** A constraint as data. The `component` field is what the report names. */
export type Constraint = ConstraintCore & ConstraintAnnotations;

/**
 * A shape: a node shape when `path` is absent, a property shape when it is present.
 *
 * `id` is the canonical term key of the shape node, so two reports over the same graph cite a shape
 * the same way whether it was written inline or referenced by name.
 */
export type Shape = {
  readonly id: string;
  readonly path?: PropertyPath;
  readonly targets: readonly ShapeTarget[];
  readonly severity?: ShapeSeverity;
  readonly deactivated?: boolean;
  readonly constraints: readonly Constraint[];
  /**
   * `sh:condition` shape ids: the shape applies only to a focus node that conforms to every one.
   * A condition that is also a class also names the node shapes of its `rdfs:subClassOf` ancestors,
   * which the reader resolves against the shapes graph.
   */
  readonly conditions?: readonly string[];
  /** `sh:defaultValue` on a property shape: the value node used when the path selects none. */
  readonly defaultValue?: Term;
  /**
   * `sh:values` on a property shape: node expressions whose output nodes join the value nodes
   * selected by the path. SHACL 1.2 Core reads constants; the node-expression library of §4 of the
   * node-expression specification extends this to every expression kind, evaluated with the focus
   * node as the evaluation context.
   */
  readonly values?: readonly NodeExpr[];
  /** `sh:message`, carried onto every result this shape produces. */
  readonly message?: string;
  /** `sh:order` on the shape: rule execution order; 0 when absent. */
  readonly order?: number;
  /** `sh:rule` nodes, read for the shapes graph's `sh:Rules` entailment regime. */
  readonly rules?: readonly ShaclRule[];
  /** `sh:property` nodes. Each is itself a shape, so the recursion is uniform. */
  readonly properties: readonly Shape[];
};

/**
 * A shapes graph, and the list of things the reader had to skip to produce it.
 *
 * `shapes` holds every shape node in the graph, including ones reachable only by reference: a shape
 * named by `sh:node` is validated against but never starts a validation, and a graph that dropped it
 * would make `sh:node` a constraint that always passes. `validateShapes` iterates only the shapes
 * that declare a target, which is what keeps `focusCensus` about checks that actually run.
 */
export type ShapesGraph = {
  readonly shapes: readonly Shape[];
  readonly ignored: readonly string[];
  /**
   * `sh:closed sh:ByTypes` allow-list index: for every type node key in the shapes graph, the sorted
   * IRI properties `collectProperties` reaches. Present only when the shapes graph asks for the
   * mode, so a graph that never uses it carries no extra field.
   */
  readonly closedTypes?: Readonly<Record<string, readonly string[]>>;
  /**
   * `sh:entailment` regime IRIs declared by the shapes graph, sorted. Present only when the graph
   * declares at least one regime.
   */
  readonly entailments?: readonly string[];
  /**
   * Global rules: `sh:SPARQLRule` / `sh:TripleRule` nodes of the shapes graph that no `sh:rule`
   * triple links to a shape. A global rule executes once with no focus nodes (SHACL 1.2 inference
   * rules §2.2); absent when the shapes graph declares none.
   */
  readonly rules?: readonly ShaclRule[];
  /** `sh:RuleSet` definitions of the shapes graph, in term-key order. */
  readonly ruleSets?: readonly RuleSet[];
  /**
   * The JavaScript functions (`sh:JSFunction`, SHACL-JS §8) the shapes graph declares, in IRI
   * order. Absent when the shapes graph declares none.
   */
  readonly jsFunctions?: readonly JsFunction[];
  /**
   * The SPARQL-based functions (`sh:SPARQLFunction`, SHACL-AF §5.4) the shapes graph declares, in
   * IRI order. Absent when the shapes graph declares none.
   */
  readonly sparqlFunctions?: readonly SparqlFunction[];
};

export type ValidationResult = {
  readonly focusNode: Term;
  /** Absent for a node shape: the specification puts no `sh:resultPath` on one. */
  readonly resultPath?: string;
  readonly sourceConstraintComponent: ConstraintComponent;
  readonly sourceShape: string;
  readonly severity: ShapeSeverity;
  readonly value?: Term;
  /**
   * The shape's `sh:message`, when it declares one.
   *
   * Not part of the report the normaliser projects, because the suite's comparison rule for messages
   * is asymmetric — an actual message is kept only when the expected graph contains that same
   * message. `compareReports` applies that rule; the public projection stays message-free so two
   * reports that differ only in wording still project to the same rows.
   */
  readonly message?: string;
  /**
   * Annotation properties the result carries from `sh:resultAnnotation` (SHACL-AF §4).
   *
   * Written into the report graph by `reportQuads` and shown on the portal's result rows; the
   * suite's comparison projection ignores them, because the W3C suites carry no result annotation.
   */
  readonly annotations?: readonly ResultAnnotationValue[];
};

export type ValidationReport = {
  /**
   * True only when the report has no results at all.
   *
   * Not "no violations": `core/misc/severity-001` expects `sh:conforms false` for a single
   * `sh:Warning`, and a severity filter would pass it. The distinction matters because the suite
   * defines the boolean as "the data conforms", and a warning is a finding.
   */
  readonly conforms: boolean;
  readonly results: readonly ValidationResult[];
  /** `sh:conformanceDisallows` as declared by the caller, when it narrowed conformance. */
  readonly conformanceDisallows?: readonly ShapeSeverity[];
  /** Focus nodes selected per shape id. A report over zero focus nodes is not a pass. */
  readonly focusCensus: Readonly<Record<string, number>>;
  /**
   * Statements the run could not honour: an unsupported `sh:entailment` regime, a `sh:sparql`
   * query refused by the bound port (or no port bound), a `sh:rule` that failed. Present only when
   * non-empty; any failure makes `conforms` false, because a validation that could not run one of
   * the shapes' checks has not answered the question it was asked.
   */
  readonly failures?: readonly string[];
};

const DEFAULT_SEVERITY: ShapeSeverity = 'Violation';
const RDF_TYPE = iri(`${RDF}type`);

/** Depth cap for nested shape references (`sh:node`, `sh:and`, ...). */
const MAX_SHAPE_DEPTH = 64;

function localName(term: Term | undefined, namespace: string): string | undefined {
  if (term === undefined || term.kind !== 'iri' || !term.value.startsWith(namespace))
    return undefined;
  return term.value.slice(namespace.length);
}

/** The local part of a literal's datatype IRI, or `undefined` for a term that is not a literal. */
function datatypeLocal(term: Term): string | undefined {
  if (term.kind !== 'literal' || !term.datatype.startsWith(XSD)) return undefined;
  return term.datatype.slice(XSD.length);
}

/**
 * The severity a `sh:severity` IRI denotes.
 *
 * The three well-known ones by local name, every other IRI verbatim. Exported because reading a
 * report is the inverse of producing one: a suite that states an expected `sh:resultSeverity` must
 * be read by the same rule, or a custom severity compares two spellings of one value and the case
 * fails for a reason that is about the reader rather than the validator.
 */
export function readSeverity(term: Term | undefined): ShapeSeverity | undefined {
  if (term === undefined || term.kind !== 'iri') return undefined;
  const local = localName(term, SHACL);
  if (local !== undefined && (WELL_KNOWN_SEVERITIES as readonly string[]).includes(local))
    return local;
  return term.value;
}

const severityOf = readSeverity;

/**
 * The component a `sh:sourceConstraintComponent` IRI names, or `undefined` when this build does not
 * implement it.
 *
 * `undefined` rather than the IRI: a report that says `sh:ExpressionConstraintComponent` describes a
 * check this build cannot perform, and comparing against it would produce a diff whose cause is a
 * missing capability — a failure dressed as a wrong answer.
 */
export function readComponent(term: Term | undefined): ConstraintComponent | undefined {
  if (term === undefined || term.kind !== 'iri') return undefined;
  const local = localName(term, SHACL);
  if (local === undefined) return term.value;
  const prefixed = `sh:${local}`;
  return (IMPLEMENTED_COMPONENTS as readonly string[]).includes(prefixed)
    ? (prefixed as ConstraintComponent)
    : undefined;
}

/**
 * The values of one `sh:` property on one shape, recording that the property was read.
 *
 * Every read in `fill` goes through this, which is what makes the census at the end of `fill` a
 * fact rather than a second list: "which predicates does this reader interpret" is answered by the
 * reads themselves, so a constraint cannot be implemented without the census noticing, and cannot
 * be in the census without something reading it.
 */
type Reader = (property: string) => readonly Term[];

/**
 * The `sh:` predicates a validation report cannot depend on.
 *
 * The specification marks these informative: a shape's `sh:name` is a label, not a check, and a
 * validator that ignores it answers exactly the question it was asked. Reporting them would make
 * `ignored` non-empty for most real shapes graphs -- every DASH-generated file carries `sh:name` and
 * `sh:order` -- and a channel that always fires is a channel a caller learns to ignore, which costs
 * the cases that do matter.
 */
const INFORMATIVE_PREDICATES: ReadonlySet<string> = new Set([
  'name',
  'description',
  'order',
  'group',
  // SHACL 1.2 Core §8.5: `sh:unit` describes how a user interface renders the value nodes; no
  // validation result depends on it, so a shape carrying one is fully interpreted.
  'unit',
]);

/**
 * The `sh:` families whose reading would change a report, with what reading them requires.
 *
 * Data rather than a `switch`, for one reason: a caller deciding whether a shapes graph is in scope
 * for this layer needs the list *before* validating, and `ignored` only says it per shape afterwards.
 * Publishing the table means the message and the published list cannot disagree, because the message
 * is formatted from it.
 *
 * The table is empty since round 254: `sh:js` was the last family, and SHACL-JS constraints are now
 * read over the injected `JsPort`. It stays exported and read by the census because an empty table
 * is itself the claim — "no named family is unread" — that a caller can check before handing a
 * shapes graph in. Any other `sh:` predicate a shape states is still reported per shape as
 * `sh:<predicate> (not interpreted) on <shape>`.
 */
export const UNREAD_FAMILIES: ReadonlyMap<string, string> = new Map<string, string>();

/**
 * One unread predicate, named with what reading it would have required.
 *
 * Naming the family is the difference between a caller who knows their file was read partially and
 * one who reads "not interpreted" and goes looking for a typo.
 */
function unreadPredicate(property: string): string {
  const requirement = UNREAD_FAMILIES.get(property);
  return requirement === undefined
    ? `sh:${property} (not interpreted)`
    : `sh:${property} (${requirement})`;
}

function single(read: Reader, property: string): Term | undefined {
  const found = read(property);
  return found.length === 1 ? found[0] : undefined;
}

function numberAt(read: Reader, property: string, ignored: Set<string>): number | undefined {
  const term = single(read, property);
  if (term === undefined) return undefined;
  const parsed = term.kind === 'literal' ? Number(term.value) : Number.NaN;
  if (!Number.isFinite(parsed)) {
    // A count that is not a number is a constraint that would compare false against everything and
    // pass: `sh:minCount "lots"` reads as "at least lots", which is not a check. Reported, so the
    // shape is known to be smaller than the file says.
    ignored.add(`sh:${property} (value is not a number)`);
    return undefined;
  }
  return parsed;
}

function stringAt(read: Reader, property: string): string | undefined {
  const term = single(read, property);
  if (term === undefined) return undefined;
  return term.kind === 'blank' || term.kind === 'triple' ? undefined : term.value;
}

function iriObjects(read: Reader, property: string): readonly string[] {
  return read(property)
    .filter((term): term is Extract<Term, { kind: 'iri' }> => term.kind === 'iri')
    .map((term) => term.value);
}

/**
 * Whether a boolean parameter is `true`.
 *
 * Only the lexical form `true`, because the specification's conditions are term comparisons against
 * `"true"^^xsd:boolean` and `"1"^^xsd:boolean` is a different term. `core/property/uniqueLang-002`
 * is written for exactly this: a `sh:uniqueLang "1"^^xsd:boolean` must leave the constraint
 * *inactive*, and a validator that accepted `1` reports a violation the suite says does not exist.
 */
function isTrue(term: Term | undefined): boolean {
  return (
    term !== undefined &&
    term.kind === 'literal' &&
    term.value === 'true' &&
    term.datatype === `${XSD}boolean`
  );
}

function isFalse(term: Term | undefined): boolean {
  return (
    term !== undefined &&
    term.kind === 'literal' &&
    term.value === 'false' &&
    term.datatype === `${XSD}boolean`
  );
}

/** A shape under construction: the mutable form a cycle needs before it can be frozen. */
type Draft = {
  readonly id: string;
  path?: PropertyPath;
  readonly targets: ShapeTarget[];
  severity?: ShapeSeverity;
  deactivated?: boolean;
  defaultValue?: Term;
  values?: readonly NodeExpr[];
  message?: string;
  order?: number;
  rules?: readonly ShaclRule[];
  readonly constraints: Constraint[];
  readonly conditions: string[];
  readonly properties: Shape[];
};

const RESERVED_PARAMETER_NAMES: ReadonlySet<string> = new Set([
  'this',
  'shapesGraph',
  'currentShape',
  'path',
  'PATH',
  'value',
]);

/** The parameter name of a parameter path IRI: the local name after the last `#`, `/` or `:`. */
function parameterName(path: string): string | undefined {
  const cut = Math.max(path.lastIndexOf('#'), path.lastIndexOf('/'), path.lastIndexOf(':'));
  const name = path.slice(cut + 1);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return undefined;
  if (RESERVED_PARAMETER_NAMES.has(name)) return undefined;
  return name;
}

function firstSortedTerm(terms: readonly Term[]): Term | undefined {
  return [...terms].sort((left, right) => codePointCompare(termKey(left), termKey(right)))[0];
}

/** A SPARQL variable name: what `sh:annotationVarName` and an annotation property's local name hold. */
const ANNOTATION_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** What one node's `sh:resultAnnotation` reading found, and the first reason it is malformed. */
type ResultAnnotationRead = {
  readonly annotations: readonly ResultAnnotation[];
  readonly problem?: string;
};

/**
 * Read the `sh:resultAnnotation` declarations of one SPARQL constraint or validator node.
 *
 * The rules are the SHACL-AF §4 syntax rules restated by the SHACL 1.2 SPARQL draft: each annotation
 * has exactly one IRI `sh:annotationProperty`, at most one `sh:annotationVarName` as an `xsd:string`
 * literal, and the variable defaults to the annotation property's local name when no name is given.
 * `sh:annotationValue` holds the constant defaults. Every violation is a named problem, so a
 * malformed annotation fails the check rather than silently dropping the annotation.
 */
function readResultAnnotations(index: QuadIndex, node: Term, label: string): ResultAnnotationRead {
  const declared = [...index.objectsOf(node, iri(`${SHACL}resultAnnotation`))].sort((left, right) =>
    codePointCompare(termKey(left), termKey(right)),
  );
  const annotations: ResultAnnotation[] = [];
  let problem: string | undefined;
  for (const value of declared) {
    if (value.kind === 'literal' || value.kind === 'triple') {
      problem ??= `${label} has a sh:resultAnnotation that is not a node`;
      continue;
    }
    const properties = index.objectsOf(value, iri(`${SHACL}annotationProperty`));
    const property = properties[0];
    if (properties.length !== 1 || property === undefined || property.kind !== 'iri') {
      problem ??= `a result annotation of ${label} needs exactly one IRI sh:annotationProperty`;
      continue;
    }
    const names = index.objectsOf(value, iri(`${SHACL}annotationVarName`));
    const nameTerm = names[0];
    let variable: string;
    if (names.length > 1) {
      problem ??= `a result annotation of ${label} has more than one sh:annotationVarName`;
      continue;
    }
    if (nameTerm !== undefined) {
      if (nameTerm.kind !== 'literal' || nameTerm.datatype !== `${XSD}string`) {
        problem ??= `sh:annotationVarName on ${label} is not an xsd:string literal`;
        continue;
      }
      if (!ANNOTATION_VARIABLE.test(nameTerm.value)) {
        problem ??= `sh:annotationVarName ${nameTerm.value} on ${label} is not a valid variable name`;
        continue;
      }
      variable = nameTerm.value;
    } else {
      const cut = Math.max(property.value.lastIndexOf('#'), property.value.lastIndexOf('/'));
      const local = property.value.slice(cut + 1);
      if (!ANNOTATION_VARIABLE.test(local)) {
        problem ??= `the annotation property ${property.value} on ${label} has no variable name`;
        continue;
      }
      variable = local;
    }
    const values = [...index.objectsOf(value, iri(`${SHACL}annotationValue`))].sort((left, right) =>
      codePointCompare(termKey(left), termKey(right)),
    );
    annotations.push({ property: property.value, variable, values });
  }
  annotations.sort(
    (left, right) =>
      codePointCompare(left.property, right.property) ||
      codePointCompare(left.variable, right.variable),
  );
  return problem === undefined ? { annotations } : { annotations, problem };
}

/**
 * Read one validator slot of a custom constraint component.
 *
 * The node's declared class selects the engine: a SPARQL validator (`sh:SPARQLAskValidator` at
 * `sh:validator`, `sh:SPARQLSelectValidator` at `sh:nodeValidator` / `sh:propertyValidator`) keeps
 * its `sh:ask` / `sh:select` reading, a SHACL-JS `sh:JSValidator` (SHACL-JS §7.2) is read as a
 * JavaScript executable, and a node that is neither keeps the named SPARQL problem. A node that
 * declares both classes stays SPARQL, so an existing graph's reading is never re-routed. Every
 * malformed form keeps the node as a validator with a named `problem`, so a shape using it reports
 * a failure rather than silently losing the check.
 */
function readCustomValidator(
  index: QuadIndex,
  term: Term,
  form: 'ask' | 'select',
): CustomValidator {
  const blank: CustomValidator = { form, query: '' };
  if (term.kind === 'literal' || term.kind === 'triple') {
    return { ...blank, problem: 'the validator is not a node' };
  }
  const expectedClass =
    form === 'ask' ? `${SHACL}SPARQLAskValidator` : `${SHACL}SPARQLSelectValidator`;
  if (!isInstance(index, term, expectedClass)) {
    if (isInstance(index, term, `${SHACL}JSValidator`)) return readJsValidator(index, term);
    return {
      ...blank,
      problem: `the validator is not a SPARQL ${form === 'ask' ? 'ASK' : 'SELECT'} validator`,
    };
  }
  const property = form === 'ask' ? 'ask' : 'select';
  const queries = index.objectsOf(term, iri(`${SHACL}${property}`));
  if (queries.length !== 1) {
    return { ...blank, problem: `the validator needs exactly one sh:${property}` };
  }
  const queryTerm = queries[0] as Term;
  if (queryTerm.kind !== 'literal') {
    return { ...blank, problem: `sh:${property} is not a literal` };
  }
  const prefixes = prefixDeclarations(index, term);
  if (!prefixes.ok) return { ...blank, query: queryTerm.value, problem: prefixes.problem };
  const query =
    prefixes.lines.length === 0
      ? queryTerm.value
      : `${prefixes.lines.join('\n')}\n${queryTerm.value}`;
  const read = readResultAnnotations(index, term, 'a validator');
  const violation = sparqlProblem(query) ?? read.problem;
  const messageTerm = index.objectsOf(term, iri(`${SHACL}message`))[0];
  const message =
    messageTerm !== undefined && messageTerm.kind === 'literal' ? messageTerm.value : undefined;
  return {
    form,
    query,
    ...(message === undefined ? {} : { message }),
    ...(read.annotations.length === 0 ? {} : { annotations: read.annotations }),
    ...(violation === undefined ? {} : { problem: violation }),
  };
}

/**
 * Read one `sh:JSValidator` (SHACL-JS §7.2): a JavaScript executable in a component's validator
 * slot, read with the same grammar `sh:js`, `sh:JSTarget` and `sh:JSRule` use.
 *
 * The slot (`sh:validator`, `sh:nodeValidator`, `sh:propertyValidator`) is not recorded here: the
 * §7.3 path mapping is chosen when the component is bound to a shape, which is the only place that
 * knows whether the shape is a property shape and whether the property validator was selected, so
 * the same validator node can serve a value-node slot and a path slot without being read twice
 * with different meanings. `sh:message` is carried as the template its placeholders are filled
 * from at each call.
 */
function readJsValidator(index: QuadIndex, term: Term): CustomValidator {
  const executable = readJsExecutable(index, term, 'sh:JSValidator', 'the JavaScript validator');
  const messageTerm = index.objectsOf(term, iri(`${SHACL}message`))[0];
  const message =
    messageTerm !== undefined && messageTerm.kind === 'literal' ? messageTerm.value : undefined;
  return {
    form: 'js',
    functionName: executable.functionName,
    libraries: executable.libraries,
    ...(message === undefined ? {} : { message }),
    ...(executable.problem === undefined ? {} : { problem: executable.problem }),
  };
}

/**
 * Discover the SPARQL-based custom constraint components declared in a shapes graph
 * (SHACL-SPARQL section 6).
 *
 * A component is a SHACL instance of `sh:ConstraintComponent`; its parameters are `sh:parameter`
 * nodes with an IRI `sh:path` (optional when `sh:optional true`), and its validators are `sh:validator`
 * (ASK for both shape kinds), `sh:nodeValidator` (SELECT, node shapes) and `sh:propertyValidator`
 * (SELECT, property shapes). Parameter declaration nodes are returned so the shape walk does not
 * mistake them for property shapes just because they carry `sh:path`.
 */
function discoverCustomComponents(index: QuadIndex): {
  readonly components: readonly CustomComponent[];
  readonly parameterNodes: ReadonlySet<string>;
} {
  const componentNodes = new Map<string, Term>();
  for (const quadruple of index.match({ p: RDF_TYPE })) {
    const term = quadruple.o;
    if (term.kind !== 'iri') continue;
    if (isInstance(index, quadruple.s, `${SHACL}ConstraintComponent`))
      componentNodes.set(termKey(quadruple.s), quadruple.s);
  }
  const parameterNodes = new Set<string>();
  const components: CustomComponent[] = [];
  for (const [key, node] of [...componentNodes.entries()].sort((left, right) =>
    codePointCompare(left[0], right[0]),
  )) {
    const parameters: CustomParameterDecl[] = [];
    const names = new Set<string>();
    let problem: string | undefined;
    for (const parameter of index.objectsOf(node, iri(`${SHACL}parameter`))) {
      parameterNodes.add(termKey(parameter));
      const pathTerm = index.objectsOf(parameter, iri(`${SHACL}path`))[0];
      if (pathTerm === undefined || pathTerm.kind !== 'iri') {
        problem ??= 'a parameter declaration has no IRI sh:path';
        continue;
      }
      const name = parameterName(pathTerm.value);
      if (name === undefined) {
        problem ??= `parameter ${pathTerm.value} is not a valid variable name`;
        continue;
      }
      if (names.has(name)) {
        problem ??= `two parameters of ${node.kind === 'iri' ? node.value : key} use the name ${name}`;
        continue;
      }
      names.add(name);
      const optional = isTrue(index.objectsOf(parameter, iri(`${SHACL}optional`))[0]);
      parameters.push({ name, path: pathTerm.value, optional });
    }
    if (parameters.length === 0) problem ??= 'a constraint component needs at least one parameter';
    else if (parameters.every((parameter) => parameter.optional)) {
      problem ??= 'a constraint component needs at least one non-optional parameter';
    }
    const validatorTerm = firstSortedTerm(index.objectsOf(node, iri(`${SHACL}validator`)));
    const nodeValidatorTerm = firstSortedTerm(index.objectsOf(node, iri(`${SHACL}nodeValidator`)));
    const propertyValidatorTerm = firstSortedTerm(
      index.objectsOf(node, iri(`${SHACL}propertyValidator`)),
    );
    const validator =
      validatorTerm === undefined ? undefined : readCustomValidator(index, validatorTerm, 'ask');
    const nodeValidator =
      nodeValidatorTerm === undefined
        ? undefined
        : readCustomValidator(index, nodeValidatorTerm, 'select');
    const propertyValidator =
      propertyValidatorTerm === undefined
        ? undefined
        : readCustomValidator(index, propertyValidatorTerm, 'select');
    const iriValue = node.kind === 'iri' ? node.value : key;
    components.push({
      iri: iriValue,
      parameters,
      ...(validator === undefined ? {} : { validator }),
      ...(nodeValidator === undefined ? {} : { nodeValidator }),
      ...(propertyValidator === undefined ? {} : { propertyValidator }),
      ...(problem === undefined ? {} : { problem }),
    });
  }
  return { components, parameterNodes };
}

/**
 * The IRIs of the SHACL functions a shapes graph declares, from both declaration families
 * (`sh:SPARQLFunction` and `sh:JSFunction`).
 *
 * `readNodeExpression` takes this set as its fourth argument: a single-triple blank node whose
 * predicate is one of these IRIs is a function expression (SHACL-AF §6.4) rather than an unknown
 * node-expression function. The evaluation side looks the same declarations up again in the
 * validation context, so knowing the IRI here does not grant a call the host cannot make.
 */
function declaredFunctionIds(
  sparqlFunctions: readonly SparqlFunction[] | undefined,
  jsFunctions: readonly JsFunction[] | undefined,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const fn of sparqlFunctions ?? []) ids.add(fn.id);
  for (const fn of jsFunctions ?? []) ids.add(fn.id);
  return ids;
}

/**
 * Reads a shapes graph out of RDF.
 *
 * The walk starts from every node that could be a shape and follows references, because a shape can
 * be reachable only through another shape's constraint (`sh:node`, `sh:and`, ...) and never appear as
 * a subject of `sh:targetClass`. A reader that started from targets would miss exactly the shapes
 * that are written inline, which is how most real shapes graphs are written.
 */
export function readShapesGraph(quads: readonly Quad[]): ShapesGraph {
  const index = indexQuads(quads);
  const ignored = new Set<string>();
  const drafts = new Map<string, Draft>();
  const notes = reifierNotes(index);
  const { components, parameterNodes } = discoverCustomComponents(index);
  const functions = readNodeExprFunctions(index);
  const { parameterNodes: templateParameters, ruleClasses } = discoverRuleTemplates(index);
  const { types: targetTypes, parameterNodes: targetParameters } = discoverTargetTypes(index);
  const {
    functions: jsFunctions,
    parameterNodes: jsFunctionParameters,
    blankNodes: jsFunctionBlankNodes,
  } = readJsFunctions(index);
  if (jsFunctionBlankNodes > 0) {
    ignored.add('sh:JSFunction (a blank node declares no function)');
  }
  const {
    functions: sparqlFunctions,
    parameterNodes: sparqlFunctionParameters,
    blankNodes: sparqlFunctionBlankNodes,
  } = readSparqlFunctions(index);
  if (sparqlFunctionBlankNodes > 0) {
    ignored.add('sh:SPARQLFunction (a blank node declares no function)');
  }
  // The function IRIs a node expression may call (SHACL-AF §6.4): both declaration families.
  const declaredFunctions = declaredFunctionIds(sparqlFunctions, jsFunctions);

  const parse = (node: Term): Draft => {
    const key = termKey(node);
    const existing = drafts.get(key);
    if (existing !== undefined) return existing;
    // Registered before it is filled, so a shape that references itself finds the draft rather than
    // recursing. A cycle through `sh:property` is pathological, but a cycle through `sh:node` is an
    // ordinary recursive shape and must terminate.
    const draft: Draft = { id: key, targets: [], constraints: [], conditions: [], properties: [] };
    drafts.set(key, draft);
    fill(
      index,
      node,
      draft,
      ignored,
      parse,
      notes,
      components,
      functions,
      declaredFunctions,
      ruleClasses,
      targetTypes,
    );
    return draft;
  };

  const roots = new Set<string>();
  for (const property of [
    'targetNode',
    'targetClass',
    'targetSubjectsOf',
    'targetObjectsOf',
    'property',
    'path',
    'severity',
    'condition',
    'targetWhere',
    'target',
  ]) {
    for (const quadruple of index.match({ p: iri(`${SHACL}${property}`) }))
      roots.add(termKey(quadruple.s));
  }
  for (const quadruple of index.match({ p: RDF_TYPE })) {
    const local = localName(quadruple.o, SHACL);
    if (local === 'NodeShape' || local === 'PropertyShape' || local === 'ShapeClass')
      roots.add(termKey(quadruple.s));
  }
  // A subject of a custom component parameter is a shape by the specification's syntax rule, even
  // when it declares no target; it may be referenced by `sh:node` or another constraint.
  for (const component of components) {
    for (const parameter of component.parameters) {
      for (const quadruple of index.match({ p: iri(parameter.path) }))
        roots.add(termKey(quadruple.s));
    }
  }
  for (const key of parameterNodes) roots.delete(key);
  // Parameter declarations of a rule template carry `sh:path` like a property shape but are not
  // shapes; the template class and its rule instances are rules (or rule types), never shapes.
  for (const key of templateParameters) roots.delete(key);
  // Target type parameters carry `sh:path` like property shapes, and a `sh:target` value is a
  // target declaration rather than a shape; neither may enter the shape list through that scan.
  for (const key of targetParameters) roots.delete(key);
  // A `sh:JSFunction` parameter declaration carries `sh:path` like a property shape and is not a
  // shape; reading it as one would make a function's argument list a stray property shape.
  for (const key of jsFunctionParameters) roots.delete(key);
  // A `sh:SPARQLFunction` parameter declaration is read the same way.
  for (const key of sparqlFunctionParameters) roots.delete(key);
  for (const quadruple of index.match({ p: iri(`${SHACL}target`) }))
    roots.delete(termKey(quadruple.o));
  for (const quadruple of index.match({ p: iri(`${SHACL}rule`) }))
    roots.delete(termKey(quadruple.o));
  for (const quadruple of index.match({ p: RDF_TYPE })) {
    if (quadruple.o.kind !== 'iri') continue;
    if (
      quadruple.o.value === `${SHACL}SPARQLRule` ||
      quadruple.o.value === `${SHACL}TripleRule` ||
      quadruple.o.value === `${SHACL}JSRule` ||
      quadruple.o.value === `${SHACL}SPARQLRuleTemplate` ||
      ruleClasses.has(quadruple.o.value)
    ) {
      roots.delete(termKey(quadruple.s));
    }
  }
  // A shape referenced only from a node expression (filterShape, findFirst, matchAll,
  // nodesMatching) is not the subject of any SHACL predicate, so the shape census above never
  // reaches it. Without this the shape is absent from the graph, and every such expression would
  // conform every node against a shape that silently permits everything.
  for (const property of ['filterShape', 'findFirst', 'matchAll', 'nodesMatching']) {
    for (const quadruple of index.match({ p: iri(`${SHNEX}${property}`) })) {
      if (quadruple.o.kind !== 'literal') roots.add(termKey(quadruple.o));
    }
  }
  const termOf = new Map<string, Term>();
  for (const quadruple of index.quads) {
    termOf.set(termKey(quadruple.s), quadruple.s);
    termOf.set(termKey(quadruple.o), quadruple.o);
  }
  for (const key of [...roots].sort(codePointCompare)) {
    // No `undefined` arm: every root is a key of `termOf` by construction, since both are built from
    // the subjects of the same quads. A branch no graph can reach is a branch no test can cover.
    parse(termOf.get(key) as Term);
  }

  // Global rules (SHACL 1.2 inference rules §2.2): rule nodes of the shapes graph that no `sh:rule`
  // triple links to a shape. They execute with no focus nodes, so they are not shapes and the root
  // scan above never reaches them. Read before the shape list is built, because a global rule's
  // `sh:condition` pulls that condition shape into the graph.
  const linkedRules = new Set<string>();
  for (const quadruple of index.match({ p: iri(`${SHACL}rule`) })) {
    linkedRules.add(termKey(quadruple.o));
  }
  const globalRules: ShaclRule[] = [];
  const seenGlobal = new Set<string>();
  for (const quadruple of index.match({ p: RDF_TYPE })) {
    if (quadruple.o.kind !== 'iri') continue;
    if (
      quadruple.o.value !== `${SHACL}SPARQLRule` &&
      quadruple.o.value !== `${SHACL}TripleRule` &&
      quadruple.o.value !== `${SHACL}JSRule` &&
      !ruleClasses.has(quadruple.o.value)
    ) {
      continue;
    }
    const key = termKey(quadruple.s);
    if (linkedRules.has(key) || seenGlobal.has(key)) continue;
    seenGlobal.add(key);
    const rule = readRule(index, quadruple.s, parse, functions, declaredFunctions, ruleClasses);
    if (rule !== null) globalRules.push(rule);
  }
  const ruleSets: RuleSet[] = [];
  for (const quadruple of index.match({ p: RDF_TYPE })) {
    if (quadruple.o.kind !== 'iri' || quadruple.o.value !== `${SHACL}RuleSet`) continue;
    const id = termKey(quadruple.s);
    const processors = index.objectsOf(quadruple.s, iri(`${SHACL}ruleProcessor`));
    ruleSets.push({
      id,
      rules: index.objectsOf(quadruple.s, iri(`${SHACL}hasRule`)).map((rule) => termKey(rule)),
      includes: index
        .objectsOf(quadruple.s, iri(`${SHACL}includesRuleSet`))
        .map((set) => termKey(set)),
      ...(processors.length === 0
        ? {}
        : {
            problem: `the rule set ${id} asks for a sh:ruleProcessor this engine does not support (${processors
              .map((processor) => termKey(processor))
              .join(', ')})`,
          }),
    });
  }

  const shapes = [...drafts.values()]
    .sort((a, b) => codePointCompare(a.id, b.id))
    .map((draft): Shape => ({
      id: draft.id,
      ...(draft.path === undefined ? {} : { path: draft.path }),
      targets: [...draft.targets],
      ...(draft.severity === undefined ? {} : { severity: draft.severity }),
      ...(draft.deactivated === true ? { deactivated: true } : {}),
      ...(draft.defaultValue === undefined ? {} : { defaultValue: draft.defaultValue }),
      ...(draft.values === undefined ? {} : { values: [...draft.values] }),
      ...(draft.message === undefined ? {} : { message: draft.message }),
      ...(draft.order === undefined ? {} : { order: draft.order }),
      ...(draft.rules === undefined ? {} : { rules: [...draft.rules] }),
      constraints: [...draft.constraints],
      ...(draft.conditions.length === 0 ? {} : { conditions: [...draft.conditions] }),
      properties: [...draft.properties],
    }));
  const entailments: string[] = [];
  for (const quadruple of index.match({ p: iri(`${SHACL}entailment`) })) {
    if (quadruple.o.kind === 'iri') {
      if (!entailments.includes(quadruple.o.value)) entailments.push(quadruple.o.value);
    } else {
      ignored.add(`sh:entailment (value ${termKey(quadruple.o)} is not an IRI)`);
    }
  }
  const usesByTypes = index
    .match({ p: iri(`${SHACL}closed`) })
    .some((quadruple) => quadruple.o.kind === 'iri' && quadruple.o.value === `${SHACL}ByTypes`);
  return {
    shapes,
    ignored: [...ignored].sort(codePointCompare),
    ...(usesByTypes ? { closedTypes: closedTypesIndex(index) } : {}),
    ...(entailments.length === 0 ? {} : { entailments: entailments.sort(codePointCompare) }),
    ...(globalRules.length === 0
      ? {}
      : { rules: globalRules.sort((a, b) => codePointCompare(a.id, b.id)) }),
    ...(ruleSets.length === 0
      ? {}
      : { ruleSets: ruleSets.sort((a, b) => codePointCompare(a.id, b.id)) }),
    ...(jsFunctions.length === 0 ? {} : { jsFunctions }),
    ...(sparqlFunctions.length === 0 ? {} : { sparqlFunctions }),
  };
}

/**
 * The `sh:closed sh:ByTypes` allow-list index over one shapes graph (SHACL 1.2 Core §6.10.9.1).
 *
 * `collectProperties(S)` is the specification's own recursive function: direct `sh:property/sh:path`
 * predicates, then — when S is a class — its superclasses and the shapes that target it, and — when
 * S is a node shape — the shapes it reaches through `sh:node`. The result depends only on the shapes
 * graph, so it is computed once at read time for every node the graph mentions and looked up by a
 * value node's `rdf:type` during validation.
 */
function closedTypesIndex(index: QuadIndex): Readonly<Record<string, readonly string[]>> {
  const memo = new Map<string, ReadonlySet<string>>();
  const visiting = new Set<string>();
  const isInstanceOf = (node: Term, target: string): boolean => {
    const seen = new Set<string>();
    const queue: string[] = [];
    for (const type of index.objectsOf(node, RDF_TYPE)) {
      if (type.kind === 'iri') queue.push(type.value);
    }
    while (queue.length > 0) {
      const current = queue.shift() as string;
      if (current === target) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const quadruple of index.match({
        s: iri(current),
        p: iri(`${RDFS}subClassOf`),
      })) {
        if (quadruple.o.kind === 'iri') queue.push(quadruple.o.value);
      }
    }
    return false;
  };
  const collect = (node: Term): ReadonlySet<string> => {
    const key = termKey(node);
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return new Set<string>();
    visiting.add(key);
    const properties = new Set<string>();
    for (const member of index.objectsOf(node, iri(`${SHACL}property`))) {
      for (const path of index.objectsOf(member, iri(`${SHACL}path`))) {
        if (path.kind === 'iri') properties.add(path.value);
      }
    }
    if (isInstanceOf(node, `${RDFS}Class`)) {
      for (const quadruple of index.match({ s: node, p: iri(`${RDFS}subClassOf`) })) {
        for (const property of collect(quadruple.o)) properties.add(property);
      }
      for (const quadruple of index.match({ p: iri(`${SHACL}targetClass`), o: node })) {
        for (const property of collect(quadruple.s)) properties.add(property);
      }
    }
    if (isInstanceOf(node, `${SHACL}NodeShape`)) {
      for (const target of index.objectsOf(node, iri(`${SHACL}node`))) {
        for (const property of collect(target)) properties.add(property);
      }
    }
    visiting.delete(key);
    const result: ReadonlySet<string> = properties;
    memo.set(key, result);
    return result;
  };
  const nodes = new Map<string, Term>();
  for (const quadruple of index.quads) {
    nodes.set(termKey(quadruple.s), quadruple.s);
    nodes.set(termKey(quadruple.o), quadruple.o);
  }
  const record: Record<string, readonly string[]> = {};
  for (const [key, node] of [...nodes.entries()].sort((a, b) => codePointCompare(a[0], b[0]))) {
    const collected = collect(node);
    if (collected.size > 0) record[key] = [...collected].sort(codePointCompare);
  }
  return record;
}

/** The key of one statement, so a reifier of `(s p o)` can be found from the triple alone. */
function tripleKey(subject: Term, predicate: Term, object: Term): string {
  return `${termKey(subject)}\u0000${termKey(predicate)}\u0000${termKey(object)}`;
}

type ReifierNote = {
  readonly message?: string;
  readonly severity?: ShapeSeverity;
  readonly deactivated?: boolean;
};

type ReifierNotes = ReadonlyMap<string, readonly ReifierNote[]>;

/**
 * Index the reifiers of every triple in one graph (SHACL 1.2).
 *
 * RDF 1.2 annotation syntax `S P O {| sh:message ... |}` adds a node `r` with
 * `r rdf:reifies <<( S P O )>>` and the annotation triples. `sh:message` and `sh:severity` on such
 * a reifier take precedence over the shape's own declarations for that parameter, and
 * `sh:deactivated true` removes that one parameter (constraint or property link) without turning
 * off the whole shape.
 */
function reifierNotes(index: QuadIndex): ReifierNotes {
  const out = new Map<string, ReifierNote[]>();
  for (const quadruple of index.match({ p: iri(`${RDF}reifies`) })) {
    if (quadruple.o.kind !== 'triple') continue;
    const reifier = quadruple.s;
    const messageTerm = index.objectsOf(reifier, iri(`${SHACL}message`))[0];
    const message =
      messageTerm !== undefined && messageTerm.kind === 'literal' ? messageTerm.value : undefined;
    const severity = severityOf(index.objectsOf(reifier, iri(`${SHACL}severity`))[0]);
    const deactivated = isTrue(index.objectsOf(reifier, iri(`${SHACL}deactivated`))[0]);
    if (message === undefined && severity === undefined && !deactivated) continue;
    const key = tripleKey(quadruple.o.subject, quadruple.o.predicate, quadruple.o.object);
    const note: ReifierNote = {
      ...(message === undefined ? {} : { message }),
      ...(severity === undefined ? {} : { severity }),
      ...(deactivated ? { deactivated: true } : {}),
    };
    const existing = out.get(key);
    if (existing === undefined) out.set(key, [note]);
    else existing.push(note);
  }
  return out;
}

const ENT_SIMPLE = 'http://www.w3.org/ns/entailment/Simple';
const ENT_RULES = `${SHACL}Rules`;
/** SHACL 1.2's rules entailment regime: execute every rule of the shapes graph before validating. */
const ENT_RULES_ENTAILMENT = `${SHACL}RulesEntailment`;
const OWL_IMPORTS = `${OWL}imports`;
const SHACL_SPARQL_MAX_ROWS = 50_000;

/**
 * Prefix name syntax: a SPARQL `PN_PREFIX` (no trailing dot, no leading digit) or the empty default
 * prefix. Checked before a declaration is turned into `PREFIX` text, because a malformed prefix
 * would make the query unparseable at the engine rather than at the reader.
 */
const PREFIX_NAME = /^(?:[A-Za-z_][A-Za-z0-9_.-]*)?$/;

type PrefixRead =
  | { readonly ok: true; readonly lines: readonly string[] }
  | { readonly ok: false; readonly problem: string };

/**
 * Collect the prefix declarations of one SPARQL-based constraint or rule along
 * `sh:prefixes` then `owl:imports*` then `sh:declare` and render them as `PREFIX` lines.
 *
 * Two declarations of one prefix with different namespaces make the shapes graph ill-formed, so
 * that is a named problem rather than a last-one-wins map. The lines are sorted by prefix so the
 * query text is a function of the declarations and not of their storage order.
 */
function prefixDeclarations(index: QuadIndex, node: Term): PrefixRead {
  const queue = [...index.objectsOf(node, iri(`${SHACL}prefixes`))];
  // SHACL 1.2 SPARQL: the prefixes a shapes graph declares on itself (`sh:declare` on a
  // `sh:ShapesGraph` or `sh:RulesGraph`) are visible to every query and rule of that graph, so a
  // rule written without `sh:prefixes` still resolves `ex:`.
  const queued = new Set(queue.map(termKey));
  for (const quadruple of index.match({ p: iri(`${SHACL}declare`) })) {
    const key = termKey(quadruple.s);
    if (queued.has(key)) continue;
    const typed = index
      .objectsOf(quadruple.s, RDF_TYPE)
      .some(
        (type) =>
          type.kind === 'iri' &&
          (type.value === `${SHACL}ShapesGraph` || type.value === `${SHACL}RulesGraph`),
      );
    if (!typed) continue;
    queued.add(key);
    queue.push(quadruple.s);
  }
  const visited = new Set<string>();
  const declarations = new Map<string, string>();
  while (queue.length > 0) {
    const holder = queue.shift() as Term;
    const key = termKey(holder);
    if (visited.has(key)) continue;
    visited.add(key);
    for (const imported of index.objectsOf(holder, iri(OWL_IMPORTS))) {
      if (imported.kind !== 'literal') queue.push(imported);
    }
    for (const declaration of index.objectsOf(holder, iri(`${SHACL}declare`))) {
      const prefixTerm = index.objectsOf(declaration, iri(`${SHACL}prefix`))[0];
      const namespaceTerm = index.objectsOf(declaration, iri(`${SHACL}namespace`))[0];
      if (prefixTerm === undefined || prefixTerm.kind !== 'literal') {
        return { ok: false, problem: 'a prefix declaration has no literal sh:prefix' };
      }
      if (
        namespaceTerm === undefined ||
        (namespaceTerm.kind !== 'literal' && namespaceTerm.kind !== 'iri')
      ) {
        return { ok: false, problem: 'a prefix declaration has no sh:namespace' };
      }
      const prefix = prefixTerm.value;
      const namespace = namespaceTerm.value;
      if (!PREFIX_NAME.test(prefix)) {
        return { ok: false, problem: `prefix ${JSON.stringify(prefix)} is not a valid prefix` };
      }
      if (namespace === '' || /[<>\s]/.test(namespace)) {
        return {
          ok: false,
          problem: `namespace ${JSON.stringify(namespace)} is not an IRI`,
        };
      }
      const existing = declarations.get(prefix);
      if (existing !== undefined && existing !== namespace) {
        return {
          ok: false,
          problem: `prefix ${prefix} is declared with two namespaces`,
        };
      }
      declarations.set(prefix, namespace);
    }
  }
  const lines = [...declarations.entries()]
    .sort((a, b) => codePointCompare(a[0], b[0]))
    .map(([prefix, namespace]) => `PREFIX ${prefix}: <${namespace}>`);
  return { ok: true, lines };
}

/**
 * Replace string literals, IRI refs and comments with spaces, preserving length so keyword checks
 * cannot be fooled by a `VALUES` inside a literal and cannot be skipped by a comment.
 */
function scrubSparql(query: string): string {
  let out = '';
  let i = 0;
  while (i < query.length) {
    const rest = query.slice(i);
    if (query[i] === '#') {
      const end = query.indexOf('\n', i);
      const stop = end === -1 ? query.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    const long = /^(?:"{3}|'{3})/.exec(rest);
    if (long !== null) {
      const quote = long[0];
      const end = query.indexOf(quote, i + 3);
      const stop = end === -1 ? query.length : end + 3;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    if (query[i] === '"' || query[i] === "'") {
      const quote = query[i] as string;
      let j = i + 1;
      while (j < query.length && query[j] !== quote) {
        if (query[j] === '\\') j += 1;
        j += 1;
      }
      const stop = Math.min(query.length, j + 1);
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    if (query[i] === '<') {
      const match = /^<[^<>\s"{}|^`\\]*>/.exec(rest);
      if (match !== null) {
        out += ' '.repeat(match[0].length);
        i += match[0].length;
        continue;
      }
    }
    out += query[i];
    i += 1;
  }
  return out;
}

/**
 * Every subquery of a SPARQL query must return the pre-bound variables.
 *
 * Appendix A of the SHACL-SPARQL specification replaces each basic graph pattern, property path
 * and `GRAPH` pattern with a join against the pre-binding, which reaches into subqueries: a
 * subquery that does not project `$this` would evaluate without the binding and silently return
 * the wrong rows. `SELECT *` is refused for the same reason -- it states no projection to check.
 * The scan runs on the scrubbed text, so a `SELECT` inside a string or an IRI is not a subquery.
 * The first `SELECT` is the query itself; every later one is a subquery.
 */
function subqueryProblem(scrubbed: string): string | undefined {
  const select = /\bSELECT\b/gi;
  let match: RegExpExecArray | null;
  let first = true;
  while ((match = select.exec(scrubbed)) !== null) {
    if (first) {
      first = false;
      continue;
    }
    const rest = scrubbed.slice(match.index + match[0].length);
    const where = rest.search(/\bWHERE\b/i);
    const brace = rest.indexOf('{');
    const ends = [where, brace].filter((at) => at >= 0);
    const projection = ends.length === 0 ? rest : rest.slice(0, Math.min(...ends));
    const tokens = projection
      .replace(/\b(?:DISTINCT|REDUCED)\b/gi, ' ')
      .split(/[\s,]+/)
      .filter((token) => token !== '');
    if (!tokens.some((token) => /^[$?]this$/.test(token))) {
      return 'a subquery does not return the pre-bound variable this';
    }
  }
  return undefined;
}

/**
 * The SHACL-SPARQL syntax restrictions a query would violate, or `undefined`.
 *
 * Pre-binding is only defined for queries without `MINUS`, `SERVICE` or `VALUES`, without an `AS`
 * binding of a pre-bound variable, without a subquery that drops the pre-bound variable, and
 * without the optional `$shapesGraph`/`$currentShape` variables this processor does not support. A
 * query that breaks one of them must produce a failure, so the reader records the reason and
 * validation reports it.
 */
function sparqlProblem(query: string): string | undefined {
  const scrubbed = scrubSparql(query);
  const forbidden: readonly (readonly [RegExp, string])[] = [
    [/\bMINUS\b/i, 'the query contains a MINUS clause'],
    [/\bSERVICE\b/i, 'the query contains a federated SERVICE clause'],
    [/\bVALUES\b/i, 'the query contains a VALUES clause'],
    [/\bAS\s+[$?](?:this|value)\b/i, 'the query binds a pre-bound variable with AS'],
  ];
  for (const [pattern, reason] of forbidden) if (pattern.test(scrubbed)) return reason;
  if (/[$?](?:shapesGraph|currentShape)\b/.test(scrubbed)) {
    return 'the query references $shapesGraph or $currentShape, which this processor does not support';
  }
  return subqueryProblem(scrubbed);
}

function stringRepresentation(term: Term): string {
  if (term.kind === 'iri') return term.value;
  if (term.kind === 'blank') return `_:${term.label}`;
  if (term.kind === 'literal') return term.value;
  return `${stringRepresentation(term.subject)} ${stringRepresentation(term.predicate)} ${stringRepresentation(term.object)}`;
}

/** Replace `{?var}` and `{$var}` in a message template with the row's string representations. */
function formatMessage(template: string, row: QueryRow): string {
  return template.replace(/\{[$?]([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => {
    const term = row[name];
    return term === undefined ? whole : stringRepresentation(term);
  });
}

/** Read one `sh:sparql` value into a constraint, or `null` when it is deactivated. */
function readSparqlConstraint(index: QuadIndex, node: Term): SparqlConstraint | null {
  if (isTrue(index.objectsOf(node, iri(`${SHACL}deactivated`))[0])) return null;
  const messageTerm = index.objectsOf(node, iri(`${SHACL}message`))[0];
  const message =
    messageTerm !== undefined && messageTerm.kind === 'literal' ? messageTerm.value : undefined;
  const selects = index.objectsOf(node, iri(`${SHACL}select`));
  const read = readResultAnnotations(index, node, 'a SPARQL-based constraint');
  const carried = read.annotations.length === 0 ? {} : { annotations: read.annotations };
  const withMessage = { ...(message === undefined ? {} : { message }), ...carried };
  if (selects.length === 0) {
    return { select: '', ...withMessage, problem: 'the SPARQL-based constraint has no sh:select' };
  }
  if (selects.length > 1) {
    return { select: '', ...withMessage, problem: 'sh:sparql has more than one sh:select' };
  }
  const select = selects[0] as Term;
  if (select.kind !== 'literal') {
    return { select: '', ...withMessage, problem: 'sh:select is not a literal' };
  }
  const prefixes = prefixDeclarations(index, node);
  if (!prefixes.ok) return { select: '', ...withMessage, problem: prefixes.problem };
  const query =
    prefixes.lines.length === 0 ? select.value : `${prefixes.lines.join('\n')}\n${select.value}`;
  const violation = sparqlProblem(query) ?? read.problem;
  if (violation !== undefined) return { select: query, ...withMessage, problem: violation };
  return { select: query, ...withMessage };
}

/** One JavaScript executable read from its `sh:jsFunctionName` and `sh:jsLibrary` closure. */
type JsExecutable = {
  readonly functionName: string;
  readonly libraries: readonly string[];
  readonly problem?: string;
};

/**
 * Read the executable half of a SHACL-JS node (SHACL-JS §5): exactly one `sh:jsFunctionName` as a
 * non-empty `xsd:string` literal and at least one `sh:jsLibrary`, with the library closure
 * flattened here, dependency-first and deduplicated, and a dependency cycle refused with a named
 * problem because the note requires it to be reported as a failure. `sh:jsLibraryURL` accepts
 * `xsd:string` beside `xsd:anyURI`: the note's syntax rule names the latter, but its own §6.1
 * example writes the URL as a plain literal.
 *
 * `subject` and `label` name the construct in the problem sentences (`sh:js` / "the JavaScript
 * constraint", `sh:JSTarget` / "the JavaScript target", ...), so each caller reports the node it
 * actually read rather than a generic one.
 */
function readJsExecutable(
  index: QuadIndex,
  node: Term,
  subject: string,
  label: string,
): JsExecutable {
  const failed = (problem: string): JsExecutable => ({
    functionName: '',
    libraries: [],
    problem,
  });
  const names = index.objectsOf(node, iri(`${SHACL}jsFunctionName`));
  if (names.length === 0) return failed(`${label} has no sh:jsFunctionName`);
  if (names.length > 1) return failed(`${subject} has more than one sh:jsFunctionName`);
  const name = names[0] as Term;
  if (name.kind !== 'literal' || name.datatype !== `${XSD}string`) {
    return failed('sh:jsFunctionName is not an xsd:string literal');
  }
  if (name.value.trim().length === 0) return failed('sh:jsFunctionName is empty');
  const declared = index.objectsOf(node, iri(`${SHACL}jsLibrary`));
  if (declared.length === 0) return failed(`${label} has no sh:jsLibrary`);
  const urls: string[] = [];
  const seen = new Set<string>();
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const walk = (library: Term): string | undefined => {
    if (library.kind === 'literal' || library.kind === 'triple') {
      return 'a sh:jsLibrary value is not a node';
    }
    const key = termKey(library);
    if (visited.has(key)) return undefined;
    if (visiting.has(key)) return 'the sh:jsLibrary closure has a cycle';
    visiting.add(key);
    for (const nested of index.objectsOf(library, iri(`${SHACL}jsLibrary`))) {
      const problem = walk(nested);
      if (problem !== undefined) return problem;
    }
    for (const url of index.objectsOf(library, iri(`${SHACL}jsLibraryURL`))) {
      if (url.kind !== 'literal') return 'a sh:jsLibraryURL is not a literal';
      if (url.datatype !== `${XSD}anyURI` && url.datatype !== `${XSD}string`) {
        return `sh:jsLibraryURL ${url.value} is not an xsd:anyURI literal`;
      }
      if (seen.has(url.value)) continue;
      seen.add(url.value);
      urls.push(url.value);
    }
    visiting.delete(key);
    visited.add(key);
    return undefined;
  };
  for (const library of declared) {
    const problem = walk(library);
    if (problem !== undefined) return failed(problem);
  }
  return { functionName: name.value, libraries: urls };
}

/** Read one `sh:js` value into a JavaScript constraint, or `null` when it is deactivated. */
function readJsConstraint(index: QuadIndex, node: Term): JsConstraint | null {
  if (isTrue(index.objectsOf(node, iri(`${SHACL}deactivated`))[0])) return null;
  const messageTerm = index.objectsOf(node, iri(`${SHACL}message`))[0];
  const message =
    messageTerm !== undefined && messageTerm.kind === 'literal' ? messageTerm.value : undefined;
  const executable = readJsExecutable(index, node, 'sh:js', 'the JavaScript constraint');
  return {
    functionName: executable.functionName,
    libraries: executable.libraries,
    ...(message === undefined ? {} : { message }),
    ...(executable.problem === undefined ? {} : { problem: executable.problem }),
  };
}

/** Read one `sh:rule` value. `parse` pulls referenced condition shapes into the graph. */
/** Whether a node is typed as a shape: `sh:NodeShape`, `sh:PropertyShape` or `sh:ShapeClass`. */
function isShapeTyped(index: QuadIndex, candidate: Term): boolean {
  return index.objectsOf(candidate, RDF_TYPE).some((type) => {
    const local = localName(type, SHACL);
    return local === 'NodeShape' || local === 'PropertyShape' || local === 'ShapeClass';
  });
}

/** Whether a node is a class: `rdfs:Class`, `owl:Class` or the SHACL 1.2 `sh:ShapeClass`. */
function isClassTyped(index: QuadIndex, candidate: Term): boolean {
  return index
    .objectsOf(candidate, RDF_TYPE)
    .some(
      (type) =>
        type.kind === 'iri' &&
        (type.value === `${RDFS}Class` ||
          type.value === `${OWL}Class` ||
          type.value === `${SHACL}ShapeClass`),
    );
}

/**
 * The `sh:condition` shape ids of one shape or rule: each condition itself plus — when the
 * condition is also a class — the node shapes of its `rdfs:subClassOf` ancestors (SHACL 1.2), so a
 * subclass shape cannot weaken a superclass constraint. `parse` registers each condition as a shape
 * so both validation and rule execution can evaluate it by id.
 */
function conditionIdsOf(
  index: QuadIndex,
  conditions: readonly Term[],
  parse: (target: Term) => Draft,
): string[] {
  const ids: string[] = [];
  const add = (condition: Term): void => {
    const key = termKey(condition);
    if (ids.includes(key)) return;
    parse(condition);
    ids.push(key);
  };
  for (const condition of conditions) {
    add(condition);
    if (condition.kind !== 'iri' || !isClassTyped(index, condition)) continue;
    const seen = new Set<string>([condition.value]);
    const queue: string[] = [condition.value];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      for (const quadruple of index.match({
        s: iri(current),
        p: iri(`${RDFS}subClassOf`),
      })) {
        if (quadruple.o.kind !== 'iri' || seen.has(quadruple.o.value)) continue;
        seen.add(quadruple.o.value);
        queue.push(quadruple.o.value);
        if (!isShapeTyped(index, quadruple.o)) continue;
        const superKey = termKey(quadruple.o);
        if (ids.includes(superKey)) continue;
        parse(quadruple.o);
        ids.push(superKey);
      }
    }
  }
  return ids;
}

/** One `sh:parameter` of a `sh:SPARQLRuleTemplate`: variable name, property path and optionality. */
type RuleParameter = {
  readonly name: string;
  readonly path: string;
  readonly optional: boolean;
};

/**
 * One `sh:SPARQLRuleTemplate` (SHACL 1.2 inference rules §12): a class whose instances are rules.
 *
 * `construct` is the template query with the template's own `sh:prefixes` declarations prepended;
 * `parameters` are the declared parameters in declaration order. `problem` records a malformed
 * declaration (no construct, a bad query, an illegal parameter name); every instance of the
 * template then fails with that problem rather than running a partial rule.
 */
type RuleTemplate = {
  readonly construct: string;
  readonly parameters: readonly RuleParameter[];
  readonly problem?: string;
};

/**
 * Discover the `sh:SPARQLRuleTemplate` declarations of a shapes graph.
 *
 * Returns the templates by class IRI, the parameter declaration nodes (which must not be read as
 * property shapes just because they carry `sh:path`), and every class that denotes a rule through
 * the template hierarchy: a template and its `rdfs:subClassOf` descendants. A rule is a SHACL
 * instance of one of these classes.
 */
function discoverRuleTemplates(index: QuadIndex): {
  readonly templates: ReadonlyMap<string, RuleTemplate>;
  readonly parameterNodes: ReadonlySet<string>;
  readonly ruleClasses: ReadonlyMap<string, RuleTemplate>;
} {
  const declarations = new Map<string, Term>();
  for (const quadruple of index.match({ p: RDF_TYPE })) {
    if (quadruple.o.kind !== 'iri' || quadruple.o.value !== `${SHACL}SPARQLRuleTemplate`) continue;
    if (quadruple.s.kind !== 'iri') continue;
    declarations.set(quadruple.s.value, quadruple.s);
  }
  const parameterNodes = new Set<string>();
  const templates = new Map<string, RuleTemplate>();
  for (const [iriValue, node] of [...declarations.entries()].sort((left, right) =>
    codePointCompare(left[0], right[0]),
  )) {
    const parameters: RuleParameter[] = [];
    const names = new Set<string>();
    let problem: string | undefined;
    for (const parameter of index.objectsOf(node, iri(`${SHACL}parameter`))) {
      parameterNodes.add(termKey(parameter));
      const pathTerm = index.objectsOf(parameter, iri(`${SHACL}path`))[0];
      if (pathTerm === undefined || pathTerm.kind !== 'iri') {
        problem ??= `a parameter of ${iriValue} has no IRI sh:path`;
        continue;
      }
      const name = parameterName(pathTerm.value);
      if (name === undefined) {
        problem ??= `the parameter ${pathTerm.value} of ${iriValue} is not a valid variable name`;
        continue;
      }
      if (names.has(name)) {
        problem ??= `two parameters of ${iriValue} use the name ${name}`;
        continue;
      }
      names.add(name);
      parameters.push({
        name,
        path: pathTerm.value,
        optional: isTrue(index.objectsOf(parameter, iri(`${SHACL}optional`))[0]),
      });
    }
    const constructs = index.objectsOf(node, iri(`${SHACL}construct`));
    let construct = '';
    if (constructs.length !== 1 || constructs[0]?.kind !== 'literal') {
      problem ??= `the template ${iriValue} needs exactly one literal sh:construct`;
    } else {
      const prefixes = prefixDeclarations(index, node);
      if (!prefixes.ok) {
        construct = constructs[0].value;
        problem ??= prefixes.problem;
      } else {
        construct =
          prefixes.lines.length === 0
            ? constructs[0].value
            : `${prefixes.lines.join('\n')}\n${constructs[0].value}`;
        const violation = sparqlProblem(construct);
        if (violation !== undefined) problem ??= violation;
      }
    }
    templates.set(iriValue, {
      construct,
      parameters,
      ...(problem === undefined ? {} : { problem }),
    });
  }
  // A class that is a subclass of a template is a template too (its instances are rules).
  const ruleClasses = new Map<string, RuleTemplate>(templates);
  let grew = true;
  while (grew) {
    grew = false;
    for (const quadruple of index.match({ p: iri(`${RDFS}subClassOf`) })) {
      if (quadruple.s.kind !== 'iri' || quadruple.o.kind !== 'iri') continue;
      const inherited = ruleClasses.get(quadruple.o.value);
      if (inherited === undefined || ruleClasses.has(quadruple.s.value)) continue;
      ruleClasses.set(quadruple.s.value, inherited);
      grew = true;
    }
  }
  return { templates, parameterNodes, ruleClasses };
}

/**
 * One `sh:parameter` of a custom target type (`sh:SPARQLTargetType` or `sh:JSTargetType`):
 * argument name, property path and optionality.
 */
type TargetParameter = {
  readonly name: string;
  readonly path: string;
  readonly optional: boolean;
};

/**
 * One custom target type declaration: either a `sh:SPARQLTargetType` (SHACL Advanced Features
 * §3.2), whose SELECT query produces the focus nodes with the target's parameter values
 * pre-bound, or a `sh:JSTargetType` (SHACL-JS §10.2), whose JavaScript function returns them.
 * `problem` records a malformed declaration; every instance then fails with that problem rather
 * than running a partial target.
 */
type TargetType =
  | {
      readonly kind: 'sparql';
      readonly query: string;
      readonly parameters: readonly TargetParameter[];
      readonly problem?: string;
    }
  | {
      readonly kind: 'js';
      readonly functionName: string;
      readonly libraries: readonly string[];
      readonly parameters: readonly TargetParameter[];
      readonly problem?: string;
    };

/**
 * Read one target SELECT query and its prefix declarations, folded into `PREFIX` lines the same
 * way a `sh:sparql` constraint or a rule query is. A missing or repeated `sh:select`, a non-literal
 * query, an ill-formed prefix declaration and a query this processor must decline all return a
 * named `problem` instead of an empty target.
 */
function readTargetQuery(
  index: QuadIndex,
  node: Term,
  label: string,
): { readonly query: string; readonly problem?: string } {
  const selects = index.objectsOf(node, iri(`${SHACL}select`));
  if (selects.length !== 1 || selects[0]?.kind !== 'literal') {
    return { query: '', problem: `${label} needs exactly one literal sh:select` };
  }
  const prefixes = prefixDeclarations(index, node);
  if (!prefixes.ok) return { query: selects[0].value, problem: prefixes.problem };
  const query =
    prefixes.lines.length === 0
      ? selects[0].value
      : `${prefixes.lines.join('\n')}\n${selects[0].value}`;
  const violation = sparqlProblem(query);
  return { query, ...(violation === undefined ? {} : { problem: violation }) };
}

/**
 * Read the `sh:parameter` declarations of a custom target type node.
 *
 * Each parameter carries one IRI `sh:path` whose local name is the argument name, and an optional
 * `sh:optional true`. A malformed declaration is a named problem rather than a silently dropped
 * parameter, and every parameter node is reported so the reader keeps it out of the shape list
 * (it is a declaration, not a property shape).
 */
function readTargetParameters(
  index: QuadIndex,
  node: Term,
  iriValue: string,
  parameterNodes: Set<string>,
): { readonly parameters: readonly TargetParameter[]; readonly problem?: string } {
  const parameters: TargetParameter[] = [];
  const names = new Set<string>();
  let problem: string | undefined;
  for (const parameter of index.objectsOf(node, iri(`${SHACL}parameter`))) {
    parameterNodes.add(termKey(parameter));
    const pathTerm = index.objectsOf(parameter, iri(`${SHACL}path`))[0];
    if (pathTerm === undefined || pathTerm.kind !== 'iri') {
      problem ??= `a parameter of ${iriValue} has no IRI sh:path`;
      continue;
    }
    const name = parameterName(pathTerm.value);
    if (name === undefined) {
      problem ??= `the parameter ${pathTerm.value} of ${iriValue} is not a valid variable name`;
      continue;
    }
    if (names.has(name)) {
      problem ??= `two parameters of ${iriValue} use the name ${name}`;
      continue;
    }
    names.add(name);
    parameters.push({
      name,
      path: pathTerm.value,
      optional: isTrue(index.objectsOf(parameter, iri(`${SHACL}optional`))[0]),
    });
  }
  return { parameters, ...(problem === undefined ? {} : { problem }) };
}

/**
 * Discover the custom target type declarations of a shapes graph: `sh:SPARQLTargetType` (SHACL
 * Advanced Features §3.2) and `sh:JSTargetType` (SHACL-JS §10.2).
 *
 * Returns the target types by class IRI — including subclasses through `rdfs:subClassOf` — and the
 * parameter declaration nodes, which carry `sh:path` and must not be read as property shapes. A
 * malformed declaration stays in the map with its `problem`, so an instance names the reason it
 * could not run instead of being dropped as an unknown target.
 */
function discoverTargetTypes(index: QuadIndex): {
  readonly types: ReadonlyMap<string, TargetType>;
  readonly parameterNodes: ReadonlySet<string>;
} {
  const parameterNodes = new Set<string>();
  const declarations = new Map<string, Term>();
  const jsDeclarations = new Map<string, Term>();
  for (const quadruple of index.match({ p: RDF_TYPE })) {
    if (quadruple.o.kind !== 'iri' || quadruple.s.kind !== 'iri') continue;
    if (quadruple.o.value === `${SHACL}SPARQLTargetType`) {
      declarations.set(quadruple.s.value, quadruple.s);
    } else if (quadruple.o.value === `${SHACL}JSTargetType`) {
      jsDeclarations.set(quadruple.s.value, quadruple.s);
    }
  }
  const types = new Map<string, TargetType>();
  for (const [iriValue, node] of [...declarations.entries()].sort((left, right) =>
    codePointCompare(left[0], right[0]),
  )) {
    const parameters = readTargetParameters(index, node, iriValue, parameterNodes);
    const query = readTargetQuery(index, node, `the target type ${iriValue}`);
    const problem = parameters.problem ?? query.problem;
    types.set(iriValue, {
      kind: 'sparql',
      query: query.query,
      parameters: parameters.parameters,
      ...(problem === undefined ? {} : { problem }),
    });
  }
  for (const [iriValue, node] of [...jsDeclarations.entries()].sort((left, right) =>
    codePointCompare(left[0], right[0]),
  )) {
    const parameters = readTargetParameters(index, node, iriValue, parameterNodes);
    const executable = readJsExecutable(
      index,
      node,
      'sh:JSTargetType',
      `the JavaScript target type ${iriValue}`,
    );
    const problem = parameters.problem ?? executable.problem;
    types.set(iriValue, {
      kind: 'js',
      functionName: executable.functionName,
      libraries: executable.libraries,
      parameters: parameters.parameters,
      ...(problem === undefined ? {} : { problem }),
    });
  }
  // A subclass of a target type is a target type too: its instances are targets of the same query.
  let grew = true;
  while (grew) {
    grew = false;
    for (const quadruple of index.match({ p: iri(`${RDFS}subClassOf`) })) {
      if (quadruple.s.kind !== 'iri' || quadruple.o.kind !== 'iri') continue;
      const inherited = types.get(quadruple.o.value);
      if (inherited === undefined || types.has(quadruple.s.value)) continue;
      types.set(quadruple.s.value, inherited);
      grew = true;
    }
  }
  return { types, parameterNodes };
}

/**
 * Discover the IRI declarations of a SHACL function class — `sh:JSFunction` (SHACL-JS §8) or
 * `sh:SPARQLFunction` (SHACL-AF §5.4) — in IRI order.
 *
 * Both documents restrict a declaration to IRI instances: "Each SHACL instance of `sh:JSFunction`
 * … that is an IRI declares one function" (§8.2) and "SHACL instances of `sh:SPARQLFunction` that
 * are IRIs in a shapes graph are called SPARQL-based functions" (§5.4). A blank node instance
 * therefore declares no function; it is counted so the reader can name it in `ignored`. Every
 * `sh:parameter` declaration node — of a blank node instance too — is reported so the reader keeps
 * it out of the shape list: it carries `sh:path` like a property shape, and reading it as one
 * would turn a function's argument list into a stray property shape.
 */
function discoverFunctionDeclarations(
  index: QuadIndex,
  classIri: string,
): {
  readonly nodes: ReadonlyMap<string, Term>;
  readonly parameterNodes: ReadonlySet<string>;
  readonly blankNodes: number;
} {
  const parameterNodes = new Set<string>();
  const declarations = new Map<string, Term>();
  const blankNodes = new Set<string>();
  const classes = classClosure(index, classIri);
  for (const quadruple of index.match({ p: RDF_TYPE })) {
    if (quadruple.o.kind !== 'iri' || !classes.has(quadruple.o.value)) continue;
    if (quadruple.s.kind !== 'iri') blankNodes.add(termKey(quadruple.s));
    else declarations.set(quadruple.s.value, quadruple.s);
    for (const parameter of index.objectsOf(quadruple.s, iri(`${SHACL}parameter`))) {
      parameterNodes.add(termKey(parameter));
    }
  }
  return { nodes: declarations, parameterNodes, blankNodes: blankNodes.size };
}

/** Read the JavaScript function declarations of a shapes graph (`sh:JSFunction`, SHACL-JS §8). */
function readJsFunctions(index: QuadIndex): {
  readonly functions: readonly JsFunction[];
  readonly parameterNodes: ReadonlySet<string>;
  readonly blankNodes: number;
} {
  const { nodes, parameterNodes, blankNodes } = discoverFunctionDeclarations(
    index,
    `${SHACL}JSFunction`,
  );
  const functions: JsFunction[] = [];
  for (const [id, node] of [...nodes.entries()].sort((left, right) =>
    codePointCompare(left[0], right[0]),
  )) {
    functions.push(readJsFunction(index, node, id));
  }
  return { functions, parameterNodes, blankNodes };
}

/** Read the SPARQL-based function declarations of a shapes graph (`sh:SPARQLFunction`). */
function readSparqlFunctions(index: QuadIndex): {
  readonly functions: readonly SparqlFunction[];
  readonly parameterNodes: ReadonlySet<string>;
  readonly blankNodes: number;
} {
  const { nodes, parameterNodes, blankNodes } = discoverFunctionDeclarations(
    index,
    `${SHACL}SPARQLFunction`,
  );
  const functions: SparqlFunction[] = [];
  for (const [id, node] of [...nodes.entries()].sort((left, right) =>
    codePointCompare(left[0], right[0]),
  )) {
    functions.push(readSparqlFunction(index, node, id));
  }
  return { functions, parameterNodes, blankNodes };
}

/** A `sh:parameter` declaration read for a SHACL function: the binding and its ordering key. */
type FunctionParameterRead = {
  readonly parameters: readonly (JsFunctionParameter & { readonly order?: number })[];
  readonly problem?: string;
};

/**
 * Read and order the `sh:parameter` declarations of one SHACL function (`sh:JSFunction`,
 * `sh:SPARQLFunction`), in call order.
 *
 * SHACL-AF §5.2 applies "closely" to both function kinds and orders them the same way: ascending
 * `sh:order` with 0 for an unspecified value when any parameter states one, otherwise ascending by
 * the local names of the `sh:path` values, with a tie on `sh:order` broken by that same local name
 * so the order is total. A malformed piece (a parameter that is not a node, one without a single
 * IRI `sh:path`, a path that is no variable name, a repeated name, a repeated or non-numeric
 * `sh:order`) is the first such reason in `problem`; the readable parameters are still ordered
 * and kept.
 */
function readFunctionParameters(
  index: QuadIndex,
  node: Term,
  label: string,
): FunctionParameterRead {
  let problem: string | undefined;
  const parameters: (JsFunctionParameter & { readonly order?: number })[] = [];
  const names = new Set<string>();
  for (const parameter of index.objectsOf(node, iri(`${SHACL}parameter`))) {
    if (parameter.kind === 'literal' || parameter.kind === 'triple') {
      problem ??= `a parameter of ${label} is not a node`;
      continue;
    }
    const paths = index.objectsOf(parameter, iri(`${SHACL}path`));
    const path = paths[0];
    if (paths.length !== 1 || path === undefined || path.kind !== 'iri') {
      problem ??= `a parameter of ${label} has no single IRI sh:path`;
      continue;
    }
    const name = parameterName(path.value);
    if (name === undefined) {
      problem ??= `the parameter ${path.value} of ${label} is not a valid variable name`;
      continue;
    }
    if (names.has(name)) {
      problem ??= `two parameters of ${label} use the name ${name}`;
      continue;
    }
    names.add(name);
    const orders = index.objectsOf(parameter, iri(`${SHACL}order`));
    let order: number | undefined;
    if (orders.length > 1) {
      problem ??= `a parameter of ${label} has more than one sh:order`;
    } else if (orders.length === 1) {
      const declared = orders[0] as Term;
      const parsed = declared.kind === 'literal' ? Number(declared.value) : Number.NaN;
      if (Number.isFinite(parsed)) order = parsed;
      else problem ??= `sh:order of a parameter of ${label} is not a number`;
    }
    parameters.push({
      name,
      path: path.value,
      optional: isTrue(index.objectsOf(parameter, iri(`${SHACL}optional`))[0]),
      ...(order === undefined ? {} : { order }),
    });
  }
  const named = [...parameters].sort((left, right) => codePointCompare(left.name, right.name));
  const ordered = parameters.some((parameter) => parameter.order !== undefined)
    ? [...parameters].sort((left, right) => {
        const difference = (left.order ?? 0) - (right.order ?? 0);
        return difference !== 0 ? difference : codePointCompare(left.name, right.name);
      })
    : named;
  return {
    parameters: ordered,
    ...(problem === undefined ? {} : { problem }),
  };
}

/**
 * Read the optional single IRI `sh:returnType` of a SHACL function (SHACL-AF §5.3: "A function has
 * at most one value for `sh:returnType`. The values of `sh:returnType` are IRIs.").
 */
function readFunctionReturnType(
  index: QuadIndex,
  node: Term,
  label: string,
): { readonly returnType?: string; readonly problem?: string } {
  const returnTypes = index.objectsOf(node, iri(`${SHACL}returnType`));
  if (returnTypes.length > 1) return { problem: `${label} has more than one sh:returnType` };
  if (returnTypes.length === 0) return {};
  const declared = returnTypes[0] as Term;
  if (declared.kind !== 'iri') return { problem: `the sh:returnType of ${label} is not an IRI` };
  return { returnType: declared.value };
}

/**
 * Read one `sh:JSFunction` declaration: its parameter list in call order, its `sh:returnType` and
 * the §5 executable half the other four JavaScript mechanisms share.
 *
 * The first malformed piece — a §5 executable problem, a parameter problem or a `sh:returnType`
 * problem, in that order — is the function's `problem`; the function stays in the table with it.
 */
function readJsFunction(index: QuadIndex, node: Term, id: string): JsFunction {
  const label = `the JavaScript function ${id}`;
  const executable = readJsExecutable(index, node, 'sh:JSFunction', label);
  const read = readFunctionParameters(index, node, label);
  const typed = readFunctionReturnType(index, node, label);
  const problem = executable.problem ?? read.problem ?? typed.problem;
  return {
    id,
    functionName: executable.functionName,
    libraries: executable.libraries,
    parameters: read.parameters.map((parameter) => ({
      name: parameter.name,
      path: parameter.path,
      optional: parameter.optional,
    })),
    ...(typed.returnType === undefined ? {} : { returnType: typed.returnType }),
    ...(problem === undefined ? {} : { problem }),
  };
}

/**
 * Read one `sh:SPARQLFunction` declaration (SHACL-AF §5.4): its query, its parameter list in call
 * order and its optional `sh:returnType`.
 *
 * §5.4: the node "has exactly one value for either `sh:ask` or `sh:select`"; the value is a string
 * parsed as an ASK query or a SELECT query "using the SHACL-SPARQL prefix declaration mechanism",
 * and a SELECT query "returns exactly one result variable and does not use the `SELECT *` syntax".
 * Prefix declarations are read through the same `prefixDeclarations` path every SHACL query uses,
 * and the query text passes the same `sparqlProblem` gate; a `SELECT *` projection is refused by
 * name, because §5.4 forbids it. A malformed piece is the first such reason in `problem`, and the
 * function stays in the table with it.
 */
function readSparqlFunction(index: QuadIndex, node: Term, id: string): SparqlFunction {
  const label = `the SPARQL function ${id}`;
  const asks = index.objectsOf(node, iri(`${SHACL}ask`));
  const selects = index.objectsOf(node, iri(`${SHACL}select`));
  const count = asks.length + selects.length;
  const form: 'ask' | 'select' = asks.length > 0 ? 'ask' : 'select';
  let query = '';
  let problem: string | undefined;
  if (count !== 1) {
    problem =
      count === 0
        ? `${label} has no sh:ask or sh:select`
        : `${label} has more than one sh:ask or sh:select`;
  } else {
    const declared = (asks[0] ?? selects[0]) as Term;
    if (declared.kind !== 'literal') {
      problem = `the sh:${form} of ${label} is not a literal`;
    } else {
      const prefixes = prefixDeclarations(index, node);
      if (!prefixes.ok) {
        query = declared.value;
        problem = prefixes.problem;
      } else {
        query =
          prefixes.lines.length === 0
            ? declared.value
            : `${prefixes.lines.join('\n')}\n${declared.value}`;
        problem = sparqlProblem(query);
        if (
          problem === undefined &&
          form === 'select' &&
          /\bSELECT\s+(?:DISTINCT\s+|REDUCED\s+)?\*/i.test(scrubSparql(query))
        ) {
          problem = `the sh:select of ${label} uses SELECT *`;
        }
      }
    }
  }
  const read = readFunctionParameters(index, node, label);
  const typed = readFunctionReturnType(index, node, label);
  const first = problem ?? read.problem ?? typed.problem;
  return {
    id,
    form,
    query,
    parameters: read.parameters.map((parameter) => ({
      name: parameter.name,
      path: parameter.path,
      optional: parameter.optional,
    })),
    ...(typed.returnType === undefined ? {} : { returnType: typed.returnType }),
    ...(first === undefined ? {} : { problem: first }),
  };
}

type CustomTargetRead =
  | {
      readonly kind: 'target';
      readonly target: Extract<ShapeTarget, { readonly kind: 'sparql' | 'js' }>;
    }
  | { readonly kind: 'skipped' }
  | { readonly kind: 'ignored'; readonly detail: string };

/**
 * Read one `sh:target` value into a SPARQL or JavaScript custom target, or say why it stayed
 * unread.
 *
 * A `sh:SPARQLTarget` runs its own `sh:select`; a `sh:JSTarget` runs its JavaScript executable
 * (SHACL-JS §10.1); an instance of a `sh:SPARQLTargetType` or `sh:JSTargetType` runs the type's
 * query or function with its parameter values bound. A missing required parameter makes the target
 * contribute no focus nodes (the SHACL-AF rule for target types is to ignore it, not to fail
 * validation); a repeated parameter value, a blank parameter value on a SPARQL target and a
 * malformed type or executable make it a target with a `problem`, which validation reports as a
 * failure. An untyped target or one of an unsupported type is returned with a named detail for the
 * reader's `ignored` census.
 */
function readCustomTarget(
  index: QuadIndex,
  node: Term,
  targetTypes: ReadonlyMap<string, TargetType>,
): CustomTargetRead {
  if (node.kind === 'literal' || node.kind === 'triple') {
    return { kind: 'ignored', detail: 'value is not a node' };
  }
  const types = index
    .objectsOf(node, RDF_TYPE)
    .filter((type): type is Extract<Term, { readonly kind: 'iri' }> => type.kind === 'iri')
    .map((type) => type.value)
    .sort(codePointCompare);
  if (types.includes(`${SHACL}SPARQLTarget`)) {
    const query = readTargetQuery(index, node, 'a SPARQL target');
    return { kind: 'target', target: { kind: 'sparql', ...query } };
  }
  if (types.includes(`${SHACL}JSTarget`)) {
    const executable = readJsExecutable(index, node, 'sh:JSTarget', 'the JavaScript target');
    return { kind: 'target', target: { kind: 'js', ...executable } };
  }
  const typeIri = types.find((type) => targetTypes.has(type));
  if (typeIri === undefined) {
    return {
      kind: 'ignored',
      detail:
        types.length === 0
          ? 'custom target has no rdf:type'
          : `custom target type ${types.join(', ')} is not SPARQL-based or JavaScript-based`,
    };
  }
  const declaration = targetTypes.get(typeIri) as TargetType;
  if (declaration.problem !== undefined) {
    return {
      kind: 'target',
      target:
        declaration.kind === 'sparql'
          ? { kind: 'sparql', query: declaration.query, problem: declaration.problem }
          : {
              kind: 'js',
              functionName: declaration.functionName,
              libraries: declaration.libraries,
              problem: declaration.problem,
            },
    };
  }
  const bindings: Record<string, Term> = {};
  let problem: string | undefined;
  let missing = false;
  for (const parameter of declaration.parameters) {
    const values = index.objectsOf(node, iri(parameter.path));
    if (values.length === 0) {
      if (!parameter.optional) missing = true;
      continue;
    }
    if (values.length > 1) {
      problem ??= `the target sets more than one value for ${parameter.name}`;
      continue;
    }
    const value = values[0] as Term;
    if (value.kind === 'blank' && declaration.kind === 'sparql') {
      problem ??= `the target binds ${parameter.name} to a blank node`;
      continue;
    }
    bindings[parameter.name] = value;
  }
  const keys = Object.keys(bindings).sort(codePointCompare);
  const sorted = Object.fromEntries(keys.map((key) => [key, bindings[key] as Term]));
  if (problem !== undefined) {
    return {
      kind: 'target',
      target:
        declaration.kind === 'sparql'
          ? { kind: 'sparql', query: declaration.query, problem }
          : {
              kind: 'js',
              functionName: declaration.functionName,
              libraries: declaration.libraries,
              problem,
            },
    };
  }
  if (missing) return { kind: 'skipped' };
  return {
    kind: 'target',
    target:
      declaration.kind === 'sparql'
        ? {
            kind: 'sparql',
            query: declaration.query,
            ...(keys.length === 0 ? {} : { bindings: sorted }),
          }
        : {
            kind: 'js',
            functionName: declaration.functionName,
            libraries: declaration.libraries,
            ...(keys.length === 0 ? {} : { bindings: sorted }),
          },
  };
}

/** The numeric value of a rule's `sh:order` or `sh:layer`, or `undefined` when absent or not numeric. */
function ruleNumber(index: QuadIndex, node: Term, property: string): number | undefined {
  const term = index.objectsOf(node, iri(`${SHACL}${property}`))[0];
  if (term === undefined || term.kind !== 'literal') return undefined;
  const parsed = Number(term.value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Read one `sh:rule` value. `parse` pulls referenced condition shapes into the graph.
 *
 * The rule's identity is its term key; `sh:order` and `sh:layer` are the rule's own (SHACL 1.2
 * inference rules §3), defaulting to 0. A `sh:ruleProcessor` is named rather than ignored: the
 * specification requires an engine that cannot honour a processor to fail, not to execute the rule
 * with default scheduling. A `sh:TripleRule` carries up to one node expression per triple position;
 * an absent position defaults to the focus node list, which the executor applies.
 */
function readRule(
  index: QuadIndex,
  node: Term,
  parse: (target: Term) => Draft,
  functions: NodeExprFunctions,
  shaclFunctions: ReadonlySet<string>,
  ruleClasses: ReadonlyMap<string, RuleTemplate>,
): ShaclRule | null {
  if (isTrue(index.objectsOf(node, iri(`${SHACL}deactivated`))[0])) return null;
  const id = termKey(node);
  const order = ruleNumber(index, node, 'order') ?? 0;
  const layer = ruleNumber(index, node, 'layer') ?? 0;
  const runOnce = isTrue(index.objectsOf(node, iri(`${SHACL}runOnce`))[0]);
  const conditions = conditionIdsOf(index, index.objectsOf(node, iri(`${SHACL}condition`)), parse);
  const expectedPredicates = index
    .objectsOf(node, iri(`${SHACL}expectedPredicate`))
    .filter((term): term is Extract<Term, { kind: 'iri' }> => term.kind === 'iri')
    .map((term) => term.value);
  const base = {
    id,
    order,
    layer,
    ...(runOnce ? { runOnce: true } : {}),
    ...(conditions.length === 0 ? {} : { conditions }),
    ...(expectedPredicates.length === 0 ? {} : { expectedPredicates }),
  };
  const types = index
    .objectsOf(node, RDF_TYPE)
    .filter((type): type is Extract<Term, { kind: 'iri' }> => type.kind === 'iri')
    .map((type) => type.value);
  const processors = index.objectsOf(node, iri(`${SHACL}ruleProcessor`));
  if (processors.length > 0) {
    return {
      ...base,
      kind: types.includes(`${SHACL}SPARQLRule`) ? 'sparql' : 'triple',
      construct: '',
      problem: `the rule asks for a sh:ruleProcessor this engine does not support (${processors
        .map((processor) => termKey(processor))
        .join(', ')})`,
    };
  }
  // A rule instantiated from a `sh:SPARQLRuleTemplate`: the template's construct query with every
  // declared parameter bound to the instance's value of the parameter path. A missing non-optional
  // parameter fails the rule (specification §12); an absent optional one stays unbound.
  const template = types
    .map((type) => ruleClasses.get(type))
    .find((found): found is RuleTemplate => found !== undefined);
  if (template !== undefined) {
    const bindings: Record<string, Term> = {};
    const missing: string[] = [];
    for (const parameter of template.parameters) {
      const values = index.objectsOf(node, iri(parameter.path));
      if (values.length === 0) {
        if (!parameter.optional) missing.push(parameter.name);
        continue;
      }
      bindings[parameter.name] = firstSortedTerm(values) as Term;
    }
    const withBindings =
      Object.keys(bindings).length === 0
        ? {}
        : {
            bindings: Object.fromEntries(
              Object.entries(bindings).sort((a, b) => codePointCompare(a[0], b[0])),
            ),
          };
    if (template.problem !== undefined) {
      return {
        ...base,
        ...withBindings,
        kind: 'sparql',
        construct: template.construct,
        problem: template.problem,
      };
    }
    if (missing.length > 0) {
      return {
        ...base,
        ...withBindings,
        kind: 'sparql',
        construct: template.construct,
        problem: `the rule is missing the required parameter${missing.length === 1 ? '' : 's'} ${missing.sort(codePointCompare).join(', ')}`,
      };
    }
    return { ...base, ...withBindings, kind: 'sparql', construct: template.construct };
  }
  // A JavaScript rule (SHACL-JS §9): the same executable grammar as `sh:js` and `sh:JSTarget`
  // (one non-empty `sh:jsFunctionName`, a `sh:jsLibrary` closure, cycles refused). A node carrying
  // another supported rule type beside `sh:JSRule` is refused by name rather than silently
  // scheduled as one of them (pySHACL raises for the same conflict).
  if (types.includes(`${SHACL}JSRule`)) {
    if (types.includes(`${SHACL}SPARQLRule`) || types.includes(`${SHACL}TripleRule`)) {
      return {
        ...base,
        kind: 'js',
        construct: '',
        functionName: '',
        libraries: [],
        problem: 'the rule has more than one rule type',
      };
    }
    const executable = readJsExecutable(index, node, 'sh:JSRule', 'the JavaScript rule');
    return {
      ...base,
      kind: 'js',
      construct: '',
      functionName: executable.functionName,
      libraries: executable.libraries,
      ...(executable.problem === undefined ? {} : { problem: executable.problem }),
    };
  }
  if (types.includes(`${SHACL}SPARQLRule`)) {
    const constructs = index.objectsOf(node, iri(`${SHACL}construct`));
    if (constructs.length !== 1 || constructs[0]?.kind !== 'literal') {
      return {
        ...base,
        kind: 'sparql',
        construct: '',
        problem: 'a SPARQL rule needs exactly one literal sh:construct',
      };
    }
    const prefixes = prefixDeclarations(index, node);
    if (!prefixes.ok) {
      return { ...base, kind: 'sparql', construct: '', problem: prefixes.problem };
    }
    const query =
      prefixes.lines.length === 0
        ? constructs[0].value
        : `${prefixes.lines.join('\n')}\n${constructs[0].value}`;
    const violation = sparqlProblem(query);
    if (violation !== undefined) {
      return { ...base, kind: 'sparql', construct: query, problem: violation };
    }
    return { ...base, kind: 'sparql', construct: query };
  }
  if (types.includes(`${SHACL}TripleRule`)) {
    const parts: { subject?: NodeExpr; predicate?: NodeExpr; object?: NodeExpr } = {};
    for (const property of ['subject', 'predicate', 'object'] as const) {
      const terms = index.objectsOf(node, iri(`${SHACL}${property}`));
      if (terms.length > 1) {
        return {
          ...base,
          ...parts,
          kind: 'triple',
          construct: '',
          problem: `the triple rule states more than one sh:${property}`,
        };
      }
      const term = terms[0];
      if (term === undefined) continue;
      parts[property] = readNodeExpression(index, term, functions, shaclFunctions);
    }
    return { ...base, ...parts, kind: 'triple', construct: '' };
  }
  const named = types.length === 0 ? 'no rdf:type' : types.join(', ');
  return {
    ...base,
    kind: 'triple',
    construct: '',
    problem: `the rule has no supported rule type (${named})`,
  };
}

function fill(
  index: QuadIndex,
  node: Term,
  draft: Draft,
  ignored: Set<string>,
  parse: (node: Term) => Draft,
  notes: ReifierNotes,
  components: readonly CustomComponent[],
  functions: NodeExprFunctions,
  shaclFunctions: ReadonlySet<string>,
  ruleClasses: ReadonlyMap<string, RuleTemplate>,
  targetTypes: ReadonlyMap<string, TargetType>,
): void {
  const consumed = new Set<string>();
  const read: Reader = (property) => {
    consumed.add(property);
    return index.objectsOf(node, iri(`${SHACL}${property}`));
  };

  const pathValues = read('path');
  const pathTerm = pathValues[0];
  if (pathTerm !== undefined) {
    const read = readPath(index, pathTerm);
    if ('issue' in read) {
      const detail = read.issue.kind === 'unsupported' ? `: ${read.issue.detail}` : '';
      ignored.add(`sh:path (${read.issue.kind}${detail})`);
    } else {
      draft.path = read.path;
    }
  }

  for (const target of read('targetNode')) {
    draft.targets.push({ kind: 'node', node: target });
  }
  for (const classIri of iriObjects(read, 'targetClass')) {
    draft.targets.push({ kind: 'class', classIri });
  }
  for (const predicate of iriObjects(read, 'targetSubjectsOf')) {
    draft.targets.push({ kind: 'subjectsOf', predicate });
  }
  for (const predicate of iriObjects(read, 'targetObjectsOf')) {
    draft.targets.push({ kind: 'objectsOf', predicate });
  }
  for (const where of read('targetWhere')) {
    draft.targets.push({ kind: 'where', shape: parse(where).id });
  }
  for (const custom of read('target')) {
    const parsed = readCustomTarget(index, custom, targetTypes);
    if (parsed.kind === 'ignored') ignored.add(`sh:target (${parsed.detail}) on ${draft.id}`);
    else if (parsed.kind === 'target') draft.targets.push(parsed.target);
  }
  if (draft.path === undefined && node.kind === 'iri') {
    // An implicit class target: a node shape that is also a class targets its own instances. This is
    // how `core/targets/targetClassImplicit-001` is written; a reader that only looked at
    // `sh:targetClass` would run zero checks and report conformance over an empty focus set.
    const declared = index
      .objectsOf(node, RDF_TYPE)
      .some(
        (type) =>
          type.kind === 'iri' &&
          (type.value === `${RDFS}Class` ||
            type.value === `${OWL}Class` ||
            type.value === `${SHACL}ShapeClass`),
      );
    if (declared) draft.targets.push({ kind: 'class', classIri: node.value });
  }

  const severity = severityOf(single(read, 'severity'));
  if (severity !== undefined) draft.severity = severity;
  const message = stringAt(read, 'message');
  if (message !== undefined) draft.message = message;
  const defaultValue = single(read, 'defaultValue');
  if (defaultValue !== undefined) draft.defaultValue = defaultValue;
  const valuesTerms = read('values');
  if (valuesTerms.length > 0) {
    draft.values = valuesTerms.map((term) =>
      readNodeExpression(index, term, functions, shaclFunctions),
    );
  }
  if (isTrue(single(read, 'deactivated'))) draft.deactivated = true;
  const order = numberAt(read, 'order', ignored);
  if (order !== undefined) draft.order = order;
  for (const sparqlNode of read('sparql')) {
    if (sparqlNode.kind === 'literal' || sparqlNode.kind === 'triple') {
      ignored.add('sh:sparql (value is not a node)');
      continue;
    }
    const constraint = readSparqlConstraint(index, sparqlNode);
    if (constraint !== null)
      draft.constraints.push({ component: 'sh:SPARQLConstraintComponent', sparql: constraint });
    // A constraint node may be the shape itself (`sh:sparql <this shape>`, which the official suite
    // writes in `node/sparql-002`). `readSparqlConstraint` reads the node's `sh:select` and
    // `sh:prefixes` directly rather than through this shape's `read`, so without this the census
    // would report an interpreted constraint as unread and block the case.
    if (termKey(sparqlNode) === termKey(node)) {
      consumed.add('select');
      consumed.add('prefixes');
      consumed.add('resultAnnotation');
    }
  }
  for (const jsNode of read('js')) {
    if (jsNode.kind === 'literal' || jsNode.kind === 'triple') {
      ignored.add('sh:js (value is not a node)');
      continue;
    }
    const constraint = readJsConstraint(index, jsNode);
    if (constraint !== null) {
      draft.constraints.push({ component: 'sh:JSConstraintComponent', js: constraint });
    }
  }
  for (const expression of read('expression')) {
    draft.constraints.push({
      component: 'sh:ExpressionConstraintComponent',
      expression: readNodeExpression(index, expression, functions, shaclFunctions),
    });
  }
  for (const expression of read('nodeByExpression')) {
    draft.constraints.push({
      component: 'sh:NodeByExpressionConstraintComponent',
      expression: readNodeExpression(index, expression, functions, shaclFunctions),
    });
  }
  const rules: ShaclRule[] = [];
  for (const ruleNode of read('rule')) {
    if (ruleNode.kind === 'literal' || ruleNode.kind === 'triple') {
      ignored.add('sh:rule (value is not a node)');
      continue;
    }
    const rule = readRule(index, ruleNode, parse, functions, shaclFunctions, ruleClasses);
    if (rule !== null) rules.push(rule);
  }
  if (rules.length > 0) draft.rules = rules;
  // `sh:entailment` is read graph-wide by `readShapesGraph`; the per-shape read records that this
  // predicate is interpreted so a shape carrying one is not reported as unread.
  void read('entailment');

  const take = (property: string): Term | undefined => {
    const values = read(property);
    if (values.length > 1) ignored.add(`sh:${property} (repeated: only the first value is read)`);
    return values[0];
  };

  const minCount = numberAt(read, 'minCount', ignored);
  if (minCount !== undefined)
    draft.constraints.push({ component: 'sh:MinCountConstraintComponent', minCount });
  const maxCount = numberAt(read, 'maxCount', ignored);
  if (maxCount !== undefined)
    draft.constraints.push({ component: 'sh:MaxCountConstraintComponent', maxCount });

  const datatype = take('datatype');
  if (datatype !== undefined) {
    if (datatype.kind === 'iri') {
      draft.constraints.push({
        component: 'sh:DatatypeConstraintComponent',
        datatypes: [datatype.value],
      });
    } else {
      const members = readList(index, datatype);
      if (members === null) {
        ignored.add('sh:datatype (value is not an IRI)');
      } else if (members.some((member) => member.kind !== 'iri')) {
        ignored.add('sh:datatype (a list member is not an IRI)');
      } else {
        // SHACL 1.2 allows a list of datatypes: a value conforms when its datatype is any member.
        draft.constraints.push({
          component: 'sh:DatatypeConstraintComponent',
          datatypes: members.map((member) => (member as Extract<Term, { kind: 'iri' }>).value),
        });
      }
    }
  }

  const nodeKind = take('nodeKind');
  if (nodeKind !== undefined) {
    const kindsFrom = (term: Term): readonly NodeKind[] | undefined => {
      if (term.kind === 'iri') return NODE_KINDS.get(term.value);
      return undefined;
    };
    let kinds: readonly NodeKind[] | undefined;
    if (nodeKind.kind === 'iri' || nodeKind.kind === 'literal') {
      kinds = kindsFrom(nodeKind);
    } else {
      const members = readList(index, nodeKind);
      if (members !== null) {
        const collected = new Set<NodeKind>();
        let valid = true;
        for (const member of members) {
          const mapped = kindsFrom(member);
          if (mapped === undefined) {
            valid = false;
            break;
          }
          for (const kind of mapped) collected.add(kind);
        }
        if (valid) kinds = [...collected].sort(codePointCompare);
      }
    }
    if (kinds === undefined) ignored.add('sh:nodeKind (value is not one of the seven node kinds)');
    else draft.constraints.push({ component: 'sh:NodeKindConstraintComponent', nodeKinds: kinds });
  }

  for (const classValue of read('class')) {
    if (classValue.kind === 'iri') {
      draft.constraints.push({
        component: 'sh:ClassConstraintComponent',
        classIris: [classValue.value],
      });
      continue;
    }
    const members = readList(index, classValue);
    if (members === null) {
      ignored.add('sh:class (value is neither an IRI nor a list)');
      continue;
    }
    if (members.some((member) => member.kind !== 'iri')) {
      ignored.add('sh:class (a list member is not an IRI)');
      continue;
    }
    draft.constraints.push({
      component: 'sh:ClassConstraintComponent',
      classIris: members.map((member) => (member as Extract<Term, { kind: 'iri' }>).value),
    });
  }

  const inList = take('in');
  if (inList !== undefined) {
    const members = readList(index, inList);
    if (members === null) ignored.add('sh:in (value is not a list)');
    else draft.constraints.push({ component: 'sh:InConstraintComponent', values: members });
  }

  const hasValue = take('hasValue');
  if (hasValue !== undefined) {
    draft.constraints.push({ component: 'sh:HasValueConstraintComponent', value: hasValue });
  }

  const minLength = numberAt(read, 'minLength', ignored);
  if (minLength !== undefined) {
    draft.constraints.push({ component: 'sh:MinLengthConstraintComponent', minLength });
  }
  const maxLength = numberAt(read, 'maxLength', ignored);
  if (maxLength !== undefined) {
    draft.constraints.push({ component: 'sh:MaxLengthConstraintComponent', maxLength });
  }

  const pattern = take('pattern');
  if (pattern !== undefined) {
    if (pattern.kind !== 'literal') {
      ignored.add('sh:pattern (value is not a literal)');
    } else {
      const flags = stringAt(read, 'flags');
      if (flags !== undefined && !/^[ismqu]*$/.test(flags)) {
        ignored.add(`sh:pattern flags ${JSON.stringify(flags)} are not supported`);
      } else if (compilePattern(pattern.value, flags) === null) {
        // A pattern this build cannot compile is a constraint that never fires: the validator would
        // skip it and the graph would conform to a shape it does not satisfy. Reported at read time,
        // which makes the case blocked instead of quietly passing.
        ignored.add(
          `sh:pattern ${JSON.stringify(pattern.value)} is not a valid regular expression`,
        );
      } else if (flags === undefined) {
        draft.constraints.push({
          component: 'sh:PatternConstraintComponent',
          pattern: pattern.value,
        });
      } else {
        draft.constraints.push({
          component: 'sh:PatternConstraintComponent',
          pattern: pattern.value,
          flags,
        });
      }
    }
  }

  const ranges = [
    ['minInclusive', 'sh:MinInclusiveConstraintComponent'],
    ['maxInclusive', 'sh:MaxInclusiveConstraintComponent'],
    ['minExclusive', 'sh:MinExclusiveConstraintComponent'],
    ['maxExclusive', 'sh:MaxExclusiveConstraintComponent'],
  ] as const;
  for (const [property, component] of ranges) {
    const bound = take(property);
    if (bound === undefined) continue;
    draft.constraints.push({ component, bound });
  }

  const comparisons = [
    ['equals', 'sh:EqualsConstraintComponent'],
    ['disjoint', 'sh:DisjointConstraintComponent'],
    ['lessThan', 'sh:LessThanConstraintComponent'],
    ['lessThanOrEquals', 'sh:LessThanOrEqualsConstraintComponent'],
  ] as const;
  for (const [property, component] of comparisons) {
    const value = take(property);
    if (value === undefined) continue;
    const read = readPath(index, value);
    if ('issue' in read) {
      ignored.add(`sh:${property} (path not readable: ${read.issue.kind})`);
      continue;
    }
    if (component === 'sh:EqualsConstraintComponent') {
      draft.constraints.push({ component, equals: read.path });
    } else if (component === 'sh:DisjointConstraintComponent') {
      draft.constraints.push({ component, disjoint: read.path });
    } else if (component === 'sh:LessThanConstraintComponent') {
      draft.constraints.push({ component, lessThan: read.path });
    } else {
      draft.constraints.push({ component, lessThanOrEquals: read.path });
    }
  }

  const languageIn = take('languageIn');
  if (languageIn !== undefined) {
    const members = readList(index, languageIn);
    if (members === null) {
      ignored.add('sh:languageIn (value is not a list)');
    } else {
      const tags = members.filter(
        (member): member is Extract<Term, { kind: 'literal' }> => member.kind === 'literal',
      );
      if (tags.length !== members.length) {
        ignored.add('sh:languageIn (a member is not a literal)');
      } else {
        draft.constraints.push({
          component: 'sh:LanguageInConstraintComponent',
          languages: tags.map((tag) => tag.value.toLowerCase()),
        });
      }
    }
  }

  const uniqueLang = single(read, 'uniqueLang');
  if (isTrue(uniqueLang)) draft.constraints.push({ component: 'sh:UniqueLangConstraintComponent' });
  else if (
    uniqueLang !== undefined &&
    uniqueLang.kind === 'literal' &&
    uniqueLang.datatype !== `${XSD}boolean`
  ) {
    ignored.add('sh:uniqueLang (value is not an xsd:boolean)');
  }

  const closed = single(read, 'closed');
  const closedByTypes =
    closed !== undefined && closed.kind === 'iri' && closed.value === `${SHACL}ByTypes`;
  if (isTrue(closed) || closedByTypes) {
    const ignoredTerm = single(read, 'ignoredProperties');
    const members = ignoredTerm === undefined ? [] : readList(index, ignoredTerm);
    if (members === null) {
      ignored.add('sh:ignoredProperties (value is not a list)');
    } else {
      const constraint = {
        component: 'sh:ClosedConstraintComponent' as const,
        ignoredProperties: members
          .filter((member): member is Extract<Term, { kind: 'iri' }> => member.kind === 'iri')
          .map((member) => member.value),
        ...(closedByTypes ? { byTypes: true as const } : {}),
      };
      draft.constraints.push(constraint);
    }
  } else if (closed !== undefined && !isFalse(closed)) {
    ignored.add('sh:closed (value is not a boolean)');
  }

  const minListLength = numberAt(read, 'minListLength', ignored);
  if (minListLength !== undefined) {
    draft.constraints.push({ component: 'sh:MinListLengthConstraintComponent', minListLength });
  }
  const maxListLength = numberAt(read, 'maxListLength', ignored);
  if (maxListLength !== undefined) {
    draft.constraints.push({ component: 'sh:MaxListLengthConstraintComponent', maxListLength });
  }
  const memberShape = take('memberShape');
  if (memberShape !== undefined) {
    parse(memberShape);
    draft.constraints.push({
      component: 'sh:MemberShapeConstraintComponent',
      shape: termKey(memberShape),
    });
  }
  const uniqueMembers = single(read, 'uniqueMembers');
  if (isTrue(uniqueMembers) || isFalse(uniqueMembers)) {
    draft.constraints.push({
      component: 'sh:UniqueMembersConstraintComponent',
      uniqueMembers: isTrue(uniqueMembers),
    });
  } else if (uniqueMembers !== undefined) {
    ignored.add('sh:uniqueMembers (value is not an xsd:boolean)');
  }
  const someValue = take('someValue');
  if (someValue !== undefined) {
    parse(someValue);
    draft.constraints.push({
      component: 'sh:SomeValueConstraintComponent',
      shape: termKey(someValue),
    });
  }
  const singleLine = single(read, 'singleLine');
  if (isTrue(singleLine) || isFalse(singleLine)) {
    draft.constraints.push({
      component: 'sh:SingleLineConstraintComponent',
      singleLine: isTrue(singleLine),
    });
  } else if (singleLine !== undefined) {
    ignored.add('sh:singleLine (value is not an xsd:boolean)');
  }
  const subsetOf = take('subsetOf');
  if (subsetOf !== undefined) {
    const readSubset = readPath(index, subsetOf);
    if ('issue' in readSubset) {
      ignored.add(`sh:subsetOf (path not readable: ${readSubset.issue.kind})`);
    } else {
      draft.constraints.push({
        component: 'sh:SubsetOfConstraintComponent',
        path: readSubset.path,
      });
    }
  }
  const rootClass = take('rootClass');
  if (rootClass !== undefined) {
    if (rootClass.kind === 'iri') {
      draft.constraints.push({
        component: 'sh:RootClassConstraintComponent',
        classIris: [rootClass.value],
      });
    } else {
      const members = readList(index, rootClass);
      if (members === null || members.some((member) => member.kind !== 'iri')) {
        ignored.add('sh:rootClass (value is neither an IRI nor a list of IRIs)');
      } else {
        draft.constraints.push({
          component: 'sh:RootClassConstraintComponent',
          classIris: members.map((member) => (member as Extract<Term, { kind: 'iri' }>).value),
        });
      }
    }
  }
  const uniqueValuesFor = take('uniqueValuesFor');
  if (uniqueValuesFor !== undefined) {
    if (uniqueValuesFor.kind === 'iri') {
      draft.constraints.push({
        component: 'sh:UniqueValuesForConstraintComponent',
        properties: [uniqueValuesFor.value],
      });
    } else {
      const members = readList(index, uniqueValuesFor);
      if (members === null || members.some((member) => member.kind !== 'iri')) {
        ignored.add('sh:uniqueValuesFor (value is neither an IRI nor a list of IRIs)');
      } else {
        draft.constraints.push({
          component: 'sh:UniqueValuesForConstraintComponent',
          properties: members.map((member) => (member as Extract<Term, { kind: 'iri' }>).value),
        });
      }
    }
  }

  const conditionIds = conditionIdsOf(index, read('condition'), parse);
  for (const key of conditionIds) {
    if (!draft.conditions.includes(key)) draft.conditions.push(key);
  }

  const logic = [
    ['and', 'sh:AndConstraintComponent'],
    ['or', 'sh:OrConstraintComponent'],
    ['xone', 'sh:XoneConstraintComponent'],
  ] as const;
  for (const [property, component] of logic) {
    const list = take(property);
    if (list === undefined) continue;
    const members = readList(index, list);
    if (members === null) {
      ignored.add(`sh:${property} (value is not a list)`);
      continue;
    }
    for (const member of members) parse(member);
    draft.constraints.push({ component, shapes: members.map(termKey) });
  }

  const notShape = take('not');
  if (notShape !== undefined) {
    parse(notShape);
    draft.constraints.push({ component: 'sh:NotConstraintComponent', shape: termKey(notShape) });
  }
  const nodeShape = take('node');
  if (nodeShape !== undefined) {
    parse(nodeShape);
    draft.constraints.push({ component: 'sh:NodeConstraintComponent', shape: termKey(nodeShape) });
  }

  // The three qualified counts are read whether or not a value shape is present, because reading is
  // what the census records. `node/qualified-001` is why they are read and then *not* applied: the
  // suite's own title is "qualified parameters allowed in node shapes", its expected report contains
  // only the `sh:class` violation, and the specification therefore says these counts are inert when
  // `sh:qualifiedValueShape` is absent. Reporting them would fail a case that exists to prove a
  // validator leaves them alone.
  const qualifiedShape = take('qualifiedValueShape');
  const disjoint = isTrue(single(read, 'qualifiedValueShapesDisjoint'));
  const qualifiedMin = numberAt(read, 'qualifiedMinCount', ignored);
  const qualifiedMax = numberAt(read, 'qualifiedMaxCount', ignored);
  if (qualifiedShape !== undefined) {
    parse(qualifiedShape);
    const key = termKey(qualifiedShape);
    if (qualifiedMin !== undefined) {
      draft.constraints.push({
        component: 'sh:QualifiedMinCountConstraintComponent',
        shape: key,
        count: qualifiedMin,
        disjoint,
      });
    }
    if (qualifiedMax !== undefined) {
      draft.constraints.push({
        component: 'sh:QualifiedMaxCountConstraintComponent',
        shape: key,
        count: qualifiedMax,
        disjoint,
      });
    }
  }

  const reifierShape = take('reifierShape');
  const reificationRequired = isTrue(single(read, 'reificationRequired'));
  if (reifierShape !== undefined) {
    parse(reifierShape);
    draft.constraints.push({
      component: 'sh:ReifierShapeConstraintComponent',
      shape: termKey(reifierShape),
      required: reificationRequired,
    });
  }

  // A shape uses a custom constraint component when it supplies every mandatory parameter. The
  // selected validator follows section 6.2.3: node shapes prefer `sh:nodeValidator`, property
  // shapes prefer `sh:propertyValidator`, and both fall back to `sh:validator`. A component with no
  // suitable validator is ignored, as the specification requires.
  for (const component of components) {
    const bindings: CustomBinding[] = [];
    let applicable = component.parameters.length > 0;
    for (const parameter of component.parameters) {
      const values = index.objectsOf(node, iri(parameter.path));
      if (values.length === 0) {
        if (parameter.optional) continue;
        applicable = false;
        break;
      }
      bindings.push({ name: parameter.name, value: values[0] as Term });
    }
    if (!applicable) continue;
    const chosen =
      draft.path === undefined
        ? (component.nodeValidator ?? component.validator)
        : (component.propertyValidator ?? component.validator);
    if (chosen === undefined) continue;
    const problem = component.problem ?? chosen.problem;
    // SHACL-JS §7.3: the path mapping applies only when a property shape runs the component's
    // `sh:propertyValidator`; every other selection runs per value node with `this` and `value`.
    const customPath = chosen === component.propertyValidator ? pathTerm : undefined;
    draft.constraints.push({
      component: 'sh:CustomConstraintComponent',
      componentIri: component.iri,
      customBindings: bindings.sort((left, right) => codePointCompare(left.name, right.name)),
      customValidator: problem === undefined ? chosen : { ...chosen, problem },
      ...(customPath === undefined ? {} : { customPath }),
    });
  }

  for (const child of read('property')) {
    const propertyKey = tripleKey(node, iri(`${SHACL}property`), child);
    if (notes.get(propertyKey)?.some((note) => note.deactivated === true) === true) continue;
    const parsed = parse(child);
    draft.properties.push({
      id: parsed.id,
      ...(parsed.path === undefined ? {} : { path: parsed.path }),
      targets: [],
      ...(parsed.severity === undefined ? {} : { severity: parsed.severity }),
      ...(parsed.deactivated === true ? { deactivated: true } : {}),
      ...(parsed.defaultValue === undefined ? {} : { defaultValue: parsed.defaultValue }),
      ...(parsed.values === undefined ? {} : { values: [...parsed.values] }),
      ...(parsed.message === undefined ? {} : { message: parsed.message }),
      ...(parsed.order === undefined ? {} : { order: parsed.order }),
      ...(parsed.rules === undefined ? {} : { rules: [...parsed.rules] }),
      constraints: [...parsed.constraints],
      ...(parsed.conditions.length === 0 ? {} : { conditions: [...parsed.conditions] }),
      properties: [...parsed.properties],
    });
  }

  // Apply constraint-level reifier annotations (SHACL 1.2): a reifier on the parameter triple can
  // deactivate that constraint or override its message and severity while the shape stays active.
  const annotated: Constraint[] = [];
  for (const constraint of draft.constraints) {
    const parameter: string | undefined = COMPONENT_PARAMETER[constraint.component];
    if (parameter === undefined) {
      annotated.push(constraint);
      continue;
    }
    const value = index.objectsOf(node, iri(`${SHACL}${parameter}`))[0];
    const note =
      value === undefined
        ? undefined
        : notes.get(tripleKey(node, iri(`${SHACL}${parameter}`), value))?.[0];
    if (note?.deactivated === true) continue;
    annotated.push({
      ...constraint,
      ...(note?.message === undefined ? {} : { message: note.message }),
      ...(note?.severity === undefined ? {} : { severity: note.severity }),
    });
  }
  draft.constraints.splice(0, draft.constraints.length, ...annotated);

  // What this shape states in the SHACL namespace and nothing above read.
  //
  // This is the difference between a narrower answer and a wrong one. `sh:sparql` on a shape is a
  // constraint; a validator that does not implement it and says nothing has reported conformance
  // over the constraints it happens to support, which is not the question the caller asked. The
  // census is computed from the predicates the reads above performed, so a constraint cannot be
  // implemented without leaving this set, and this set cannot drift from the implementation.
  //
  // Over shape nodes only, not over the graph: a file that serves as both data and shapes graph
  // contains data triples in the `sh:` namespace (a W3C fixture writes `ex:Observation1 sh:nodeShape
  // ...` on an instance), and those are not statements about a shape.
  for (const quadruple of index.match({ s: node })) {
    if (quadruple.p.kind !== 'iri' || !quadruple.p.value.startsWith(SHACL)) continue;
    const property = quadruple.p.value.slice(SHACL.length);
    if (consumed.has(property) || INFORMATIVE_PREDICATES.has(property)) continue;
    ignored.add(`${unreadPredicate(property)} on ${draft.id}`);
  }
}

/**
 * The seven node kinds: four atomic and three disjunctive.
 *
 * The disjunctions are not a convenience — `core/node/nodeKind-001` uses them, and a reader that
 * only knew the three atomic values would decline the whole case. SHACL 1.2 adds the atomic
 * `sh:TripleTerm`.
 */
const NODE_KINDS: ReadonlyMap<string, readonly NodeKind[]> = new Map<string, readonly NodeKind[]>([
  [`${SHACL}IRI`, ['iri']],
  [`${SHACL}Literal`, ['literal']],
  [`${SHACL}BlankNode`, ['blank']],
  [`${SHACL}TripleTerm`, ['triple']],
  [`${SHACL}BlankNodeOrIRI`, ['blank', 'iri']],
  [`${SHACL}BlankNodeOrLiteral`, ['blank', 'literal']],
  [`${SHACL}IRIOrLiteral`, ['iri', 'literal']],
]);

/**
 * The primary SHACL parameter each constraint is read from, so a reifier on that parameter triple
 * can carry `sh:message` / `sh:severity` / `sh:deactivated` for that constraint alone.
 */
const COMPONENT_PARAMETER: Readonly<Record<string, string>> = {
  'sh:MinCountConstraintComponent': 'minCount',
  'sh:MaxCountConstraintComponent': 'maxCount',
  'sh:DatatypeConstraintComponent': 'datatype',
  'sh:NodeKindConstraintComponent': 'nodeKind',
  'sh:ClassConstraintComponent': 'class',
  'sh:InConstraintComponent': 'in',
  'sh:HasValueConstraintComponent': 'hasValue',
  'sh:MinLengthConstraintComponent': 'minLength',
  'sh:MaxLengthConstraintComponent': 'maxLength',
  'sh:PatternConstraintComponent': 'pattern',
  'sh:MinInclusiveConstraintComponent': 'minInclusive',
  'sh:MaxInclusiveConstraintComponent': 'maxInclusive',
  'sh:MinExclusiveConstraintComponent': 'minExclusive',
  'sh:MaxExclusiveConstraintComponent': 'maxExclusive',
  'sh:EqualsConstraintComponent': 'equals',
  'sh:DisjointConstraintComponent': 'disjoint',
  'sh:LessThanConstraintComponent': 'lessThan',
  'sh:LessThanOrEqualsConstraintComponent': 'lessThanOrEquals',
  'sh:LanguageInConstraintComponent': 'languageIn',
  'sh:UniqueLangConstraintComponent': 'uniqueLang',
  'sh:ClosedConstraintComponent': 'closed',
  'sh:AndConstraintComponent': 'and',
  'sh:OrConstraintComponent': 'or',
  'sh:XoneConstraintComponent': 'xone',
  'sh:NotConstraintComponent': 'not',
  'sh:NodeConstraintComponent': 'node',
  'sh:QualifiedMinCountConstraintComponent': 'qualifiedMinCount',
  'sh:QualifiedMaxCountConstraintComponent': 'qualifiedMaxCount',
  'sh:MinListLengthConstraintComponent': 'minListLength',
  'sh:MaxListLengthConstraintComponent': 'maxListLength',
  'sh:MemberShapeConstraintComponent': 'memberShape',
  'sh:UniqueMembersConstraintComponent': 'uniqueMembers',
  'sh:SomeValueConstraintComponent': 'someValue',
  'sh:SingleLineConstraintComponent': 'singleLine',
  'sh:SubsetOfConstraintComponent': 'subsetOf',
  'sh:RootClassConstraintComponent': 'rootClass',
  'sh:UniqueValuesForConstraintComponent': 'uniqueValuesFor',
  'sh:ReifierShapeConstraintComponent': 'reifierShape',
  'sh:SPARQLConstraintComponent': 'sparql',
  'sh:JSConstraintComponent': 'js',
};

/**
 * The numeric value of a literal, or `null` when the literal is not a number.
 *
 * `xsd:integer` and its derived types are integers; `xsd:decimal`, `xsd:float` and `xsd:double` are
 * reals. Anything else is not comparable with a number, and returning `null` rather than `NaN` keeps
 * `sh:minInclusive` from silently accepting a string that happened to parse.
 */
function numeric(term: Term): number | null {
  if (term.kind !== 'literal') return null;
  const local = datatypeLocal(term);
  if (local === undefined || !NUMERIC_DATATYPES.has(local)) return null;
  if (INTEGER_DATATYPES.has(local) && !INTEGER_LEXICAL.test(term.value)) return null;
  const parsed = Number(term.value);
  return Number.isFinite(parsed) ? parsed : null;
}

const INTEGER_LEXICAL = /^[+-]?[0-9]+$/;
/** Whether an `xsd:date`/`xsd:dateTime` lexical form carries a timezone. */
const HAS_ZONE = /(Z|[+-][0-9]{2}:[0-9]{2})$/;
const INTEGER_DATATYPES = new Set([
  'integer',
  'int',
  'long',
  'short',
  'byte',
  'nonNegativeInteger',
  'nonPositiveInteger',
  'negativeInteger',
  'positiveInteger',
  'unsignedLong',
  'unsignedInt',
  'unsignedShort',
  'unsignedByte',
]);
const NUMERIC_DATATYPES = new Set([...INTEGER_DATATYPES, 'decimal', 'float', 'double']);

/**
 * A comparison for the range family and for `sh:lessThan`, or `null` when the terms are not
 * comparable.
 *
 * The specification's range constraints say "must be greater than or equal to", so a pair that
 * cannot be ordered is a violation rather than a pass, and `sh:lessThan` has the same shape of rule.
 * Returning `null` and letting the caller decide keeps that policy in one place rather than split
 * between a comparator and four call sites.
 */
function compareTerms(left: Term, right: Term): number | null {
  const leftNumber = numeric(left);
  const rightNumber = numeric(right);
  if (leftNumber !== null && rightNumber !== null) {
    return leftNumber === rightNumber ? 0 : leftNumber < rightNumber ? -1 : 1;
  }
  if (left.kind === 'literal' && right.kind === 'literal' && left.datatype === right.datatype) {
    if (left.datatype === `${XSD}string` || left.datatype === `${XSD}boolean`) {
      return codePointCompare(left.value, right.value);
    }
    if (left.datatype === `${XSD}date` || left.datatype === `${XSD}dateTime`) {
      // XSD's ordering over dates is partial: a value with a timezone and one without are
      // incomparable, not equal and not ordered. `core/node/minInclusive-003` is written for exactly
      // that pair, and a comparator that assumed UTC would call it conforming.
      const leftZone = HAS_ZONE.test(left.value);
      const rightZone = HAS_ZONE.test(right.value);
      if (leftZone !== rightZone) return null;
      // A value with no zone is read as UTC: `Date.parse` would read it as local time, which makes
      // the answer depend on the machine's clock settings.
      const a = Date.parse(leftZone ? left.value : `${left.value}Z`);
      const b = Date.parse(rightZone ? right.value : `${right.value}Z`);
      if (Number.isNaN(a) || Number.isNaN(b)) return null;
      return a === b ? 0 : a < b ? -1 : 1;
    }
  }
  return null;
}

/**
 * The string a length or pattern constraint measures, or `null` for a term with none.
 *
 * The specification is explicit that a blank node is a *violation*, not a skip: "For each value node
 * v where the length ... is less than $minLength, **or where v is a blank node**, there is a
 * validation result with v as sh:value". The first version of this function returned `null` and the
 * callers skipped, which turned three components into no-ops for every blank node — visible only in
 * `core/node/minLength-001`, `maxLength-001` and `pattern-001`, all of which expect a result whose
 * value is a blank node.
 */
/** Whether a string contains one of the four line-break code points SHACL 1.2 names. */
function hasLineBreak(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x0a || code === 0x0b || code === 0x0c || code === 0x0d) return true;
  }
  return false;
}

function stringForm(term: Term): string | null {
  return term.kind === 'blank' || term.kind === 'triple' ? null : term.value;
}

/**
 * The lexical check for `sh:datatype`.
 *
 * `core/property/datatype-ill-formed` expects a violation for `"aldi"^^xsd:integer`, so datatype
 * equality alone is not the constraint: the literal must also be well-formed for its datatype. The
 * table covers the datatypes the suite uses plus the numeric family they derive from. A datatype
 * outside it is **accepted**, and `DATATYPE_LEXICAL_DECLINED` is exported so a caller can see that
 * the decision was made by absence rather than by check — the same honesty `rl.ts` applies to
 * `xsd:hexBinary`.
 */
const DATATYPE_LEXICAL: ReadonlyMap<string, (value: string) => boolean> = new Map<
  string,
  (value: string) => boolean
>([
  [`${XSD}string`, () => true],
  [`${RDF}langString`, () => true],
  [`${RDF}HTML`, () => true],
  [
    `${XSD}boolean`,
    (value) => value === 'true' || value === 'false' || value === '1' || value === '0',
  ],
  [`${XSD}decimal`, (value) => /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)$/.test(value)],
  [
    `${XSD}float`,
    (value) =>
      /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$/.test(value) ||
      value === 'INF' ||
      value === '-INF' ||
      value === 'NaN',
  ],
  [
    `${XSD}double`,
    (value) =>
      /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$/.test(value) ||
      value === 'INF' ||
      value === '-INF' ||
      value === 'NaN',
  ],
  [
    `${XSD}date`,
    (value) => /^-?[0-9]{4,}-[0-9]{2}-[0-9]{2}(Z|[+-][0-9]{2}:[0-9]{2})?$/.test(value),
  ],
  [
    `${XSD}dateTime`,
    (value) =>
      /^-?[0-9]{4,}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})?$/.test(
        value,
      ),
  ],
  [
    `${XSD}time`,
    (value) => /^[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})?$/.test(value),
  ],
]);

const DATATYPE_BOUNDS: ReadonlyMap<string, readonly [number, number]> = new Map<
  string,
  readonly [number, number]
>([
  [`${XSD}byte`, [-128, 127]],
  [`${XSD}short`, [-32768, 32767]],
  [`${XSD}int`, [-2147483648, 2147483647]],
  [`${XSD}unsignedByte`, [0, 255]],
  [`${XSD}unsignedShort`, [0, 65535]],
  [`${XSD}unsignedInt`, [0, 4294967295]],
  [`${XSD}nonNegativeInteger`, [0, Number.POSITIVE_INFINITY]],
  [`${XSD}nonPositiveInteger`, [Number.NEGATIVE_INFINITY, 0]],
  [`${XSD}positiveInteger`, [1, Number.POSITIVE_INFINITY]],
  [`${XSD}negativeInteger`, [Number.NEGATIVE_INFINITY, -1]],
]);

/** The datatypes whose lexical form this build does not check. Exported, not hidden. */
export const DATATYPE_LEXICAL_DECLINED: readonly string[] = Object.freeze([
  `${XSD}hexBinary`,
  `${XSD}base64Binary`,
  `${XSD}anyURI`,
  `${XSD}duration`,
  `${XSD}gYear`,
  `${XSD}gYearMonth`,
  `${XSD}gMonth`,
  `${XSD}gMonthDay`,
  `${XSD}gDay`,
  `${XSD}normalizedString`,
  `${XSD}token`,
  `${XSD}language`,
  `${XSD}Name`,
  `${XSD}NCName`,
  `${XSD}NMTOKEN`,
]);

function wellFormed(term: Term): boolean {
  if (term.kind !== 'literal') return false;
  const check = DATATYPE_LEXICAL.get(term.datatype);
  if (check === undefined) {
    // The integer family shares one lexical rule; without this arm `xsd:integer` would fall through
    // to "declined" and `"aldi"^^xsd:integer` would pass, which is exactly the case the suite has.
    const local = datatypeLocal(term);
    if (local === undefined || !INTEGER_DATATYPES.has(local)) return true;
    if (!INTEGER_LEXICAL.test(term.value)) return false;
  } else if (!check(term.value)) {
    return false;
  }
  // The bounds live on the datatype, not on the lexical rule: `"300"^^xsd:byte` is a well-formed
  // numeral and an out-of-range byte, and `core/property/datatype-ill-formed` expects the second.
  //
  // Applied once, after either arm, rather than twice — the first version had a copy inside the
  // integer branch and another after it, and the second copy could not run because every bounded
  // datatype is an integer. One reachable copy is worth more than two where one is decoration.
  const bounds = DATATYPE_BOUNDS.get(term.datatype);
  if (bounds === undefined) return true;
  const value = Number(term.value);
  if (!Number.isFinite(value)) return false;
  return value >= bounds[0] && value <= bounds[1];
}

type Context = {
  readonly index: QuadIndex;
  readonly shapes: ReadonlyMap<string, Shape>;
  readonly reifiers: ReadonlyMap<string, readonly Term[]>;
  readonly closedTypes?: Readonly<Record<string, readonly string[]>>;
  readonly queryPort?: QueryPort;
  /** The JavaScript runtime that executes `sh:js` constraints, bound at the host's edge. */
  readonly jsPort?: JsPort;
  /**
   * The shapes graph quads the validation was handed, for the SHACL-JS §3.3.2 `$shapes` variable.
   * Present only when the caller passed them: a `ShapesGraph` value has no source quads, so a
   * validation that read the shape AST alone cannot bind `$shapes`.
   */
  readonly shapesQuads?: readonly Quad[];
  /**
   * Reentrancy counter for `SHACL.nodeConformsToShape` (§3.4). One object per validation run,
   * shared by every context view (`nodeExprHost` spreads the context), so nested validations
   * started from a script are bounded rather than recursing without end.
   */
  readonly conformance: { depth: number };
  /** The `sh:SPARQLFunction` declarations a function expression (SHACL-AF §6.4) may call. */
  readonly sparqlFunctions?: readonly SparqlFunction[];
  /** The `sh:JSFunction` declarations a function expression (SHACL-AF §6.4) may call. */
  readonly jsFunctions?: readonly JsFunction[];
  /** Failures collected while evaluating: unsupported entailment, refused queries, bad rules. */
  readonly failures: readonly string[];
  /** The non-deterministic source one validation shares across its expressions and rules. */
  readonly source: SparqlSource;
  uniqueValueIndex?: Map<string, ReadonlyMap<string, readonly Term[]>>;
};

function addFailure(context: Context, message: string): void {
  const failures = context.failures as string[];
  if (!failures.includes(message)) failures.push(message);
}

/** Every class that `classIri` is a subclass of, including itself. */
function classClosure(index: QuadIndex, classIri: string): ReadonlySet<string> {
  const classes = new Set([classIri]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const quadruple of index.match({ p: iri(`${RDFS}subClassOf`) })) {
      if (quadruple.o.kind !== 'iri' || !classes.has(quadruple.o.value)) continue;
      if (quadruple.s.kind !== 'iri' || classes.has(quadruple.s.value)) continue;
      classes.add(quadruple.s.value);
      grew = true;
    }
  }
  return classes;
}

function isInstance(index: QuadIndex, node: Term, classIri: string): boolean {
  const classes = classClosure(index, classIri);
  return index
    .objectsOf(node, RDF_TYPE)
    .some((type) => type.kind === 'iri' && classes.has(type.value));
}

function targetNodes(context: Context, shape: Shape): readonly Term[] {
  const { index } = context;
  const selected = new Map<string, Term>();
  for (const target of shape.targets) {
    if (target.kind === 'node') {
      selected.set(termKey(target.node), target.node);
      continue;
    }
    if (target.kind === 'class') {
      // SHACL instance = `rdf:type` plus `rdfs:subClassOf` closure. Without the closure,
      // `core/property/class-001` reports a subclass instance as a violation.
      const classes = classClosure(index, target.classIri);
      for (const quadruple of index.match({ p: RDF_TYPE })) {
        if (quadruple.o.kind !== 'iri' || !classes.has(quadruple.o.value)) continue;
        selected.set(termKey(quadruple.s), quadruple.s);
      }
      continue;
    }
    if (target.kind === 'where') {
      // Every node of the data graph that conforms to the where-shape. Subjects, predicates and
      // objects are all nodes; the conformance check filters literals and unrelated IRIs anyway.
      const candidates = new Map<string, Term>();
      for (const quadruple of index.quads) {
        candidates.set(termKey(quadruple.s), quadruple.s);
        candidates.set(termKey(quadruple.p), quadruple.p);
        candidates.set(termKey(quadruple.o), quadruple.o);
      }
      for (const [key, candidate] of [...candidates.entries()].sort((a, b) =>
        codePointCompare(a[0], b[0]),
      )) {
        if (evidenceConforms(context, target.shape, candidate)) selected.set(key, candidate);
      }
      continue;
    }
    if (target.kind === 'sparql') {
      if (target.problem !== undefined) {
        addFailure(context, `sh:target on ${shape.id}: ${target.problem}`);
        continue;
      }
      const port = context.queryPort;
      if (port === undefined) {
        addFailure(context, `sh:target on ${shape.id} was not evaluated: no query port is bound`);
        continue;
      }
      const outcome = port({
        query: target.query,
        data: context.index.quads,
        maxRows: SHACL_SPARQL_MAX_ROWS,
        ...(target.bindings === undefined ? {} : { bindings: target.bindings }),
      });
      if (!outcome.ok) {
        addFailure(
          context,
          `sh:target on ${shape.id} was refused (${outcome.code}): ${outcome.detail}`,
        );
        continue;
      }
      if (outcome.kind !== 'select') {
        addFailure(context, `sh:target on ${shape.id} returned ${outcome.kind} rather than SELECT`);
        continue;
      }
      for (const row of outcome.rows) {
        const node = row['this'];
        if (node === undefined) {
          addFailure(context, `sh:target on ${shape.id} returned a row without ?this`);
          continue;
        }
        selected.set(termKey(node), node);
      }
      continue;
    }
    if (target.kind === 'js') {
      if (target.problem !== undefined) {
        addFailure(context, `sh:target on ${shape.id}: ${target.problem}`);
        continue;
      }
      const port = context.jsPort;
      if (port === undefined) {
        addFailure(
          context,
          `sh:target on ${shape.id} was not evaluated: no JavaScript port is bound`,
        );
        continue;
      }
      const outcome = port({
        purpose: 'target',
        functionName: target.functionName,
        libraries: target.libraries,
        bindings: target.bindings ?? {},
        data: context.index.quads,
        ...(context.shapesQuads === undefined ? {} : { shapes: context.shapesQuads }),
        conformsToShape: conformanceOf(context),
      });
      if (!outcome.ok) {
        addFailure(
          context,
          `sh:target on ${shape.id} was refused (${outcome.code}): ${outcome.detail}`,
        );
        continue;
      }
      if (outcome.value.kind !== 'nodes') {
        addFailure(
          context,
          `sh:target on ${shape.id} returned a ${outcome.value.kind} JavaScript result rather than a node list`,
        );
        continue;
      }
      for (const node of outcome.value.nodes) selected.set(termKey(node), node);
      continue;
    }
    for (const quadruple of index.match({ p: iri(target.predicate) })) {
      const node = target.kind === 'subjectsOf' ? quadruple.s : quadruple.o;
      selected.set(termKey(node), node);
    }
  }
  return [...selected.entries()]
    .sort((a, b) => codePointCompare(a[0], b[0]))
    .map(([, term]) => term);
}

/** Whether `node` conforms to a shape referenced by a target; absent shapes permit every node. */
function evidenceConforms(context: Context, shapeId: string, node: Term): boolean {
  const shape = context.shapes.get(shapeId);
  if (shape === undefined) return true;
  return evaluateShape(context, shape, node, 0).length === 0;
}

function conformsTo(context: Context, shapeId: string, node: Term, depth: number): boolean {
  const shape = context.shapes.get(shapeId);
  if (shape === undefined) return true;
  return evaluateShape(context, shape, node, depth + 1).length === 0;
}

/**
 * How often `SHACL.nodeConformsToShape` may nest inside one validation before the call is refused.
 *
 * The note asks a processor to provide `nodeConformsToShape(node, shape)` (§3.4) so a script can
 * spawn a validation of its own. A script that validates a node against a shape whose `sh:js`
 * constraint validates the same pair again would recurse until the stack runs out. Counting the
 * nesting on the context turns that into a named failure: past the bound the callback throws, the
 * runtime answers `code: 'exception'`, and the report names the shape that could not be evaluated.
 */
const MAX_CONFORMS_TO_SHAPE_DEPTH = 32;

/**
 * The §3.4 `SHACL.nodeConformsToShape(node, shape)` entry point for one validation context.
 *
 * The callback runs a nested validation of `node` against the named shape over the same shapes
 * graph and data graph, and reports conforms as "no results". A shape the graph does not contain
 * throws rather than answering `false`: "this is not a shape" and "this node violates it" are
 * different answers, and a port that reported `false` for the first would invent a violation.
 * Failures the nested validation records join the outer report through the shared failures list,
 * so a check that could not run stays visible after the boolean answer.
 */
function conformanceOf(context: Context): (node: Term, shape: Term) => boolean {
  const gate = context.conformance;
  return (node: Term, shape: Term): boolean => {
    const shapeId = termKey(shape);
    if (!context.shapes.has(shapeId)) {
      throw new Error(`SHACL.nodeConformsToShape: ${shapeId} is not a shape in this shapes graph`);
    }
    if (gate.depth >= MAX_CONFORMS_TO_SHAPE_DEPTH) {
      throw new Error(
        `SHACL.nodeConformsToShape was nested more than ${MAX_CONFORMS_TO_SHAPE_DEPTH} deep`,
      );
    }
    gate.depth += 1;
    try {
      return conformsTo(context, shapeId, node, 0);
    } finally {
      gate.depth -= 1;
    }
  };
}

function compilePattern(pattern: string, flags: string | undefined): RegExp | null {
  let source = pattern;
  let modifiers = '';
  for (const flag of flags ?? '') {
    if (flag === 'q') source = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    else if (flag === 'i' || flag === 's' || flag === 'm' || flag === 'u') modifiers += flag;
  }
  try {
    return new RegExp(source, modifiers);
  } catch {
    return null;
  }
}

function valueKey(result: ValidationResult): string {
  return result.value === undefined ? '' : termKey(result.value);
}

/**
 * Validates one focus node against one shape, and returns the results.
 *
 * A shape's own `properties` are evaluated as separate shapes, so a nested property shape reports
 * its own `sourceShape` and the report stays a flat list — the shape the suite's expected graphs
 * describe, and the shape a caller wants when it asks "which constraint failed".
 */
/**
 * The exact value tuple a node has for a set of properties, or `null` when it has no value at all.
 *
 * Literals compare by RDF term identity, not by numeric value: `"04"^^xsd:byte` and
 * `"4"^^xsd:integer` are different values for `sh:uniqueValuesFor`, as the specification notes.
 */
function uniqueValuesKey(
  index: QuadIndex,
  node: Term,
  properties: readonly string[],
): string | null {
  let any = false;
  const tuple = properties.map((property) => {
    const keys = index.objectsOf(node, iri(property)).map(termKey).sort(codePointCompare);
    if (keys.length > 0) any = true;
    return [property, keys] as const;
  });
  return any ? JSON.stringify(tuple) : null;
}

/** The qualified value shapes a property shape declares, when they ask to be mutually exclusive. */
function qualifiedDisjointShapes(shape: Shape): readonly string[] {
  const out: string[] = [];
  for (const constraint of shape.constraints) {
    if (
      constraint.component !== 'sh:QualifiedMinCountConstraintComponent' &&
      constraint.component !== 'sh:QualifiedMaxCountConstraintComponent'
    ) {
      continue;
    }
    if (constraint.disjoint === true) out.push(constraint.shape);
  }
  return out;
}

/**
 * The validator side of node-expression evaluation: conformance checks and the `sh:values` closure a
 * path values expression reaches. `depth` keeps a shape that conforms nodes through an expression
 * that conforms against the same shape from recursing forever.
 */
function nodeExprHost(context: Context, depth: number): NodeExprHost {
  const host: NodeExprHost = {
    index: context.index,
    source: context.source,
    callFunction(functionIri, args) {
      return callFunctionExpression(context, functionIri, args);
    },
    conforms(shapeId, node) {
      const shape = context.shapes.get(shapeId);
      if (shape === undefined) return { ok: true, value: true };
      // The evaluation records its failures in a fresh list and merges them afterwards: the shared
      // list deduplicates messages, so comparing its length before and after could not tell a
      // repeated failure from no failure, and a node violating a shape that failed once already
      // would read as conforming.
      const local: string[] = [];
      const results = evaluateShape({ ...context, failures: local }, shape, node, depth + 1);
      if (local.length > 0) {
        for (const message of local) addFailure(context, message);
        return { ok: false, failure: local[local.length - 1] as string };
      }
      return { ok: true, value: results.length === 0 };
    },
    valuesForPath(pathIri, focus) {
      const out: Term[] = [];
      for (const shape of context.shapes.values()) {
        const path = shape.path;
        if (path === undefined || path.kind !== 'predicate' || path.iri !== pathIri) continue;
        const expressions = shape.values ?? [];
        if (expressions.length === 0) continue;
        if (!isFocusOf(context, shape, focus)) continue;
        for (const expression of expressions) {
          const outcome = evaluateNodeExpression(expression, focus, {}, host);
          if (!outcome.ok) {
            return {
              ok: false,
              failure: 'failure' in outcome ? outcome.failure : outcome.blocked,
            };
          }
          out.push(...outcome.nodes);
        }
      }
      return { ok: true, nodes: out };
    },
  };
  return host;
}

/**
 * Evaluate one declared SHACL function for a function expression (SHACL-AF §6.4).
 *
 * `args` is positional with one entry per argument expression; an `undefined` entry is an
 * argument expression that produced no node, which `callSparqlFunction` and `callJsFunction` read
 * as an absent optional parameter or, for a mandatory one, the §5.2 "no result node" answer. A
 * function IRI is looked up in both declaration families: declared as both a `sh:SPARQLFunction`
 * and a `sh:JSFunction` it is ambiguous and fails by name rather than choosing one body, and an
 * IRI declared in neither fails by name too (the reader only builds a call for a declared one, so
 * this arm answers a hand-built expression or a context whose shapes graph lacks the declaration).
 */
function callFunctionExpression(
  context: Context,
  functionIri: string,
  args: readonly (Term | undefined)[],
): NodeExprOutcome {
  const sparql = (context.sparqlFunctions ?? []).find((fn) => fn.id === functionIri);
  const js = (context.jsFunctions ?? []).find((fn) => fn.id === functionIri);
  if (sparql !== undefined && js !== undefined) {
    return {
      ok: false,
      failure: `the function ${functionIri} is declared both as a SPARQL function and as a JavaScript function`,
    };
  }
  if (sparql === undefined && js === undefined) {
    return {
      ok: false,
      failure: `the SHACL function ${functionIri} is not declared in the shapes graph`,
    };
  }
  const outcome =
    sparql !== undefined
      ? callSparqlFunction([sparql], functionIri, args, {
          ...(context.queryPort === undefined ? {} : { queryPort: context.queryPort }),
          data: context.index.quads,
        })
      : callJsFunction([js as JsFunction], functionIri, args, {
          ...(context.jsPort === undefined ? {} : { jsPort: context.jsPort }),
          data: context.index.quads,
          conformsToShape: conformanceOf(context),
        });
  if (!outcome.ok) return { ok: false, failure: outcome.detail };
  return outcome.kind === 'none' ? { ok: true, nodes: [] } : { ok: true, nodes: [outcome.term] };
}

/** Whether `focus` is a focus node of `shape`: one of its targets, or of a shape that owns it. */
function isFocusOf(context: Context, shape: Shape, focus: Term): boolean {
  const key = termKey(focus);
  if (targetNodes(context, shape).some((node) => termKey(node) === key)) return true;
  for (const parent of context.shapes.values()) {
    if (!parent.properties.some((property) => property.id === shape.id)) continue;
    if (targetNodes(context, parent).some((node) => termKey(node) === key)) return true;
  }
  return false;
}

/**
 * The annotations one result carries for one solution row.
 *
 * Each declaration copies the row's binding for its variable into the annotation property, or every
 * `sh:annotationValue` default when that variable is unbound. The result is deduplicated and
 * ordered by property then term so two reports agree regardless of declaration order.
 */
function annotationsOf(
  annotations: readonly ResultAnnotation[] | undefined,
  row: Record<string, Term>,
): readonly ResultAnnotationValue[] | undefined {
  if (annotations === undefined || annotations.length === 0) return undefined;
  const seen = new Map<string, ResultAnnotationValue>();
  for (const annotation of annotations) {
    const bound = row[annotation.variable];
    const values = bound === undefined ? annotation.values : [bound];
    for (const value of values) {
      seen.set(`${annotation.property}\u0000${termKey(value)}`, {
        property: annotation.property,
        value,
      });
    }
  }
  if (seen.size === 0) return undefined;
  return [...seen.entries()]
    .sort((left, right) => codePointCompare(left[0], right[0]))
    .map(([, annotation]) => annotation);
}

function evaluateSparql(
  context: Context,
  shape: Shape,
  focus: Term,
  constraint: Extract<Constraint, { readonly component: 'sh:SPARQLConstraintComponent' }>,
  severity: ShapeSeverity,
  shapeMessage: string | undefined,
  resultPath: string | undefined,
): ValidationResult[] {
  const sparql = constraint.sparql;
  if (sparql.problem !== undefined) {
    addFailure(context, `sh:sparql on ${shape.id}: ${sparql.problem}`);
    return [];
  }
  let query = sparql.select;
  if (shape.path !== undefined) {
    const pathText = renderSparqlPath(shape.path);
    query = query.replace(
      /(^|[^A-Za-z0-9_$?])[$?]PATH\b/g,
      (_whole, lead: string) => `${lead}${pathText}`,
    );
  } else if (/[$?]PATH\b/.test(query)) {
    addFailure(context, `sh:sparql on ${shape.id}: the query uses $PATH but the shape has no path`);
    return [];
  }
  const port = context.queryPort;
  if (port === undefined) {
    addFailure(context, `sh:sparql on ${shape.id} was not evaluated: no query port is bound`);
    return [];
  }
  const outcome = port({
    query,
    data: context.index.quads,
    maxRows: SHACL_SPARQL_MAX_ROWS,
    bindings: { this: focus },
  });
  if (!outcome.ok) {
    addFailure(
      context,
      `sh:sparql on ${shape.id} was refused (${outcome.code}): ${outcome.detail}`,
    );
    return [];
  }
  if (outcome.kind !== 'select') {
    addFailure(context, `sh:sparql on ${shape.id} returned ${outcome.kind} rather than SELECT`);
    return [];
  }
  const results: ValidationResult[] = [];
  for (const row of outcome.rows) {
    const failureTerm = row['failure'];
    if (failureTerm !== undefined && isTrue(failureTerm)) {
      addFailure(context, `sh:sparql on ${shape.id} reported a failure for ${termKey(focus)}`);
      continue;
    }
    const focusNode = row['this'] ?? focus;
    const pathTerm = row['path'];
    const rowPath = pathTerm !== undefined && pathTerm.kind === 'iri' ? pathTerm.value : resultPath;
    // SHACL 1.0 says "the value node" when `?value` is unbound; for a property shape that is
    // ambiguous (the community issue #1529 reports four engines answering differently). This
    // validator follows pySHACL: a node shape's value node is its focus node, and a property
    // shape without a `?value` binding reports no value rather than guessing one of many.
    const value = row['value'] ?? (shape.path === undefined ? focus : undefined);
    const messageTerm = row['message'];
    const message =
      messageTerm !== undefined && messageTerm.kind === 'literal'
        ? messageTerm.value
        : sparql.message !== undefined
          ? formatMessage(sparql.message, row)
          : (constraint.message ?? shapeMessage);
    const annotations = annotationsOf(sparql.annotations, row);
    results.push({
      focusNode,
      ...(rowPath === undefined ? {} : { resultPath: rowPath }),
      sourceConstraintComponent: 'sh:SPARQLConstraintComponent',
      sourceShape: shape.id,
      severity: constraint.severity ?? severity,
      ...(value === undefined ? {} : { value }),
      ...(message === undefined ? {} : { message }),
      ...(annotations === undefined ? {} : { annotations }),
    });
  }
  return results;
}

/**
 * What one `sh:JSFunction` call answered: a term, the §8.2 "return no result", or a named
 * failure.
 *
 * "No result" is an outcome rather than an error because SHACL-JS §8.2 makes it one — both for a
 * result value the conversion does not cast and for a call that omits a mandatory parameter
 * (SHACL-AF §5.2). A caller binding a SPARQL engine turns it into that engine's error or unbound
 * value; a caller asking directly sees that the function answered nothing.
 */
export type JsFunctionOutcome =
  | { readonly ok: true; readonly kind: 'term'; readonly term: Term }
  | { readonly ok: true; readonly kind: 'none' }
  | { readonly ok: false; readonly detail: string };

/** The inputs one `sh:JSFunction` call needs besides the function and its arguments. */
export type JsFunctionCallOptions = {
  /** The JavaScript evaluator the function runs through; absent, the call is a named failure. */
  readonly jsPort?: JsPort;
  /** The data graph the function reads through `$data` (SHACL-JS §8.2). */
  readonly data: readonly Quad[];
  /**
   * The §3.4 `SHACL.nodeConformsToShape(node, shape)` entry point a validation context hands its
   * functions. Absent, the call still runs and a script that reaches for the global is refused by
   * the host rather than answered `false`.
   */
  readonly conformsToShape?: (node: Term, shape: Term) => boolean;
};

/**
 * The XSD lexical form of a JavaScript number, or `undefined` when no numeric datatype accepts it.
 *
 * SHACL-JS §8.2 rule 3 converts a Number only when it "can be converted to a well-formed literal
 * with datatype T", so the datatype has to be one whose lexical space this layer knows how to
 * judge: the integer family (bounds included), `xsd:decimal`, `xsd:float` and `xsd:double` —
 * exactly the datatypes `sh:datatype` checks through `wellFormed`. A non-finite value takes XSD's
 * own spelling (`INF`, `-INF`, `NaN`), which `wellFormed` accepts for `float`/`double` only and so
 * falls through for the other datatypes. A non-numeric datatype is not a conversion: the number
 * then falls to rule 4's `xsd:decimal`.
 */
function numberLiteral(value: number, datatype: string): Literal | undefined {
  if (!datatype.startsWith(XSD)) return undefined;
  if (!NUMERIC_DATATYPES.has(datatype.slice(XSD.length))) return undefined;
  const lexical = Number.isNaN(value)
    ? 'NaN'
    : value === Number.POSITIVE_INFINITY
      ? 'INF'
      : value === Number.NEGATIVE_INFINITY
        ? '-INF'
        : String(value);
  const candidate = literal(lexical, datatype);
  return wellFormed(candidate) ? candidate : undefined;
}

/**
 * Apply SHACL-JS §8.2's result conversion to one value a `sh:JSFunction` returned.
 *
 * The six rules in order: a String becomes an `xsd:string` literal; an Object representing an RDF
 * node is returned as it is (`term`); a Number is cast to `returnType` when that datatype accepts
 * its lexical form and otherwise to `xsd:decimal`; a Boolean becomes an `xsd:boolean` literal;
 * anything else — including an object that is not an RDF node, an array or a triple list —
 * returns no result. `undefined` is that "no result", which §8.2 makes an outcome rather than an
 * error.
 */
function jsFunctionTerm(value: JsResult, returnType: string | undefined): Term | undefined {
  if (value.kind === 'string') return literal(value.value);
  if (value.kind === 'term') return value.term;
  if (value.kind === 'boolean') return literal(value.value ? 'true' : 'false', `${XSD}boolean`);
  if (value.kind === 'number') {
    if (returnType !== undefined) {
      const cast = numberLiteral(value.value, returnType);
      if (cast !== undefined) return cast;
    }
    return numberLiteral(value.value, `${XSD}decimal`);
  }
  return undefined;
}

/**
 * Call one JavaScript function a shapes graph declares (`sh:JSFunction`, SHACL-JS §8).
 *
 * `args` are positional, in the order `readShapesGraph` put the function's parameters (SHACL-AF
 * §5.2: ascending `sh:order` when any parameter states one, otherwise the local names of the
 * `sh:path` values). An `undefined` entry is a position with no argument: a list shorter than the
 * declaration leaves its tail undefined, and a node expression whose argument produced no node
 * leaves a hole (SHACL-AF §6.4), so an optional parameter can be omitted between two given ones.
 * The function is called through `options.jsPort` with `purpose: 'function'`, `$data` bound to
 * `options.data` and each given argument bound to its parameter's local name; `$shapes` stays
 * unbound, as §8.2 says. A mandatory parameter missing at its position answers `none`
 * (SHACL-AF §5.2: "returns no result node"), and so does a value §8.2's conversion does not cast;
 * an undeclared function, a declaration with a `problem`, a missing port, a refused call and more
 * arguments than the declaration has are named failures.
 *
 * The layer keeps no SPARQL engine, so this is the contract a host for it binds:
 * `readShapesGraph` gives the declarations, this answers `ex:square(4)` for the host's function
 * registry, and the host's `JsPort` holds the runtime — the same three-way split
 * {@link validateShapes} and {@link executeRules} use for constraints and rules.
 */
export function callJsFunction(
  functions: readonly JsFunction[],
  id: string,
  args: readonly (Term | undefined)[],
  options: JsFunctionCallOptions,
): JsFunctionOutcome {
  const declared = functions.find((candidate) => candidate.id === id);
  if (declared === undefined) {
    return {
      ok: false,
      detail: `the JavaScript function ${id} is not declared in the shapes graph`,
    };
  }
  if (declared.problem !== undefined) {
    return {
      ok: false,
      detail: `the JavaScript function ${id} was not called: ${declared.problem}`,
    };
  }
  if (args.length > declared.parameters.length) {
    return {
      ok: false,
      detail: `the JavaScript function ${id} was called with ${args.length} arguments but declares ${declared.parameters.length}`,
    };
  }
  // A mandatory parameter with no argument at its own position — past the end of the list or an
  // explicit `undefined` from a node expression whose argument produced no node — is the §5.2
  // missing-parameter case: no result node, and no port call. Checking by position rather than by
  // length also catches an optional parameter stated before a mandatory one.
  const missing = declared.parameters.some(
    (parameter, index) => !parameter.optional && args[index] === undefined,
  );
  if (missing) return { ok: true, kind: 'none' };
  const port = options.jsPort;
  if (port === undefined) {
    return {
      ok: false,
      detail: `the JavaScript function ${id} was not called: no JavaScript port is bound`,
    };
  }
  const bindings: Record<string, Term> = {};
  declared.parameters.forEach((parameter, index) => {
    const argument = args[index];
    if (argument !== undefined) bindings[parameter.name] = argument;
  });
  const outcome = port({
    purpose: 'function',
    functionName: declared.functionName,
    libraries: declared.libraries,
    bindings,
    data: options.data,
    ...(options.conformsToShape === undefined ? {} : { conformsToShape: options.conformsToShape }),
  });
  if (!outcome.ok) {
    return {
      ok: false,
      detail: `the JavaScript function ${id} was refused (${outcome.code}): ${outcome.detail}`,
    };
  }
  const term = jsFunctionTerm(outcome.value, declared.returnType);
  return term === undefined ? { ok: true, kind: 'none' } : { ok: true, kind: 'term', term };
}

/**
 * What one `sh:SPARQLFunction` call answered: a term, the SHACL-AF §5.2 "return no result", or a
 * named failure.
 *
 * The term is the `xsd:boolean` literal for an ASK function and the binding of the single result
 * variable for a SELECT function (SHACL-AF §5.4). "No result" is the answer to a call that omits a
 * mandatory parameter, exactly as for a JavaScript function; a missing port, a refusal, a wrong
 * answer kind and a SELECT whose result variable is unbound are named failures, because §5.4 makes
 * an unbound result variable "a SPARQL error" rather than a no-result.
 */
export type SparqlFunctionOutcome =
  | { readonly ok: true; readonly kind: 'term'; readonly term: Term }
  | { readonly ok: true; readonly kind: 'none' }
  | { readonly ok: false; readonly detail: string };

/** The inputs one `sh:SPARQLFunction` call needs besides the function and its arguments. */
export type SparqlFunctionCallOptions = {
  /** The SPARQL engine the query runs through; absent, the call is a named failure. */
  readonly queryPort?: QueryPort;
  /** The data graph the query is evaluated against. */
  readonly data: readonly Quad[];
};

/**
 * Call one SPARQL-based function a shapes graph declares (`sh:SPARQLFunction`, SHACL-AF §5.4).
 *
 * `args` are positional, in the order `readShapesGraph` put the function's parameters (SHACL-AF
 * §5.2); each given argument is pre-bound to the `$name` variable of its parameter and the query
 * runs through `options.queryPort` over `options.data`. An `undefined` entry is a position with
 * no argument: a list shorter than the declaration leaves its tail undefined, and a node
 * expression whose argument produced no node leaves a hole (SHACL-AF §6.4), so an optional
 * parameter can be omitted between two given ones. An ASK function answers its boolean as an
 * `xsd:boolean` literal; a SELECT function answers the binding of its single result variable in
 * the first solution, and a result variable that one solution does not bind is the SPARQL error
 * §5.4 names rather than a `none`. A mandatory parameter missing at its position answers `none`
 * without calling the engine, as §5.2 says; an undeclared function, a declaration with a
 * `problem`, more arguments than the declaration has, a missing port, a refusal and an answer of
 * the wrong kind are named failures.
 */
export function callSparqlFunction(
  functions: readonly SparqlFunction[],
  id: string,
  args: readonly (Term | undefined)[],
  options: SparqlFunctionCallOptions,
): SparqlFunctionOutcome {
  const declared = functions.find((candidate) => candidate.id === id);
  if (declared === undefined) {
    return {
      ok: false,
      detail: `the SPARQL function ${id} is not declared in the shapes graph`,
    };
  }
  if (declared.problem !== undefined) {
    return {
      ok: false,
      detail: `the SPARQL function ${id} was not called: ${declared.problem}`,
    };
  }
  if (args.length > declared.parameters.length) {
    return {
      ok: false,
      detail: `the SPARQL function ${id} was called with ${args.length} arguments but declares ${declared.parameters.length}`,
    };
  }
  // A mandatory parameter with no argument at its own position — past the end of the list or an
  // explicit `undefined` from a node expression whose argument produced no node — is the §5.2
  // missing-parameter case: no result node, and no port call. Checking by position rather than by
  // length also catches an optional parameter stated before a mandatory one.
  const missing = declared.parameters.some(
    (parameter, index) => !parameter.optional && args[index] === undefined,
  );
  if (missing) return { ok: true, kind: 'none' };
  const port = options.queryPort;
  if (port === undefined) {
    return {
      ok: false,
      detail: `the SPARQL function ${id} was not called: no SPARQL query port is bound`,
    };
  }
  const bindings: Record<string, Term> = {};
  declared.parameters.forEach((parameter, index) => {
    const argument = args[index];
    if (argument !== undefined) bindings[parameter.name] = argument;
  });
  const answer = port({ query: declared.query, data: options.data, bindings });
  if (!answer.ok) {
    return {
      ok: false,
      detail: `the SPARQL function ${id} was refused (${answer.code}): ${answer.detail}`,
    };
  }
  if (declared.form === 'ask') {
    if (answer.kind !== 'ask') {
      return {
        ok: false,
        detail: `the SPARQL function ${id} was answered with a ${answer.kind} result rather than an ASK result`,
      };
    }
    return {
      ok: true,
      kind: 'term',
      term: literal(answer.boolean ? 'true' : 'false', `${XSD}boolean`),
    };
  }
  if (answer.kind !== 'select') {
    return {
      ok: false,
      detail: `the SPARQL function ${id} was answered with a ${answer.kind} result rather than a SELECT result`,
    };
  }
  const variable = answer.variables[0];
  if (answer.variables.length !== 1 || variable === undefined) {
    return {
      ok: false,
      detail: `the SPARQL function ${id} returned ${answer.variables.length} result variables rather than one`,
    };
  }
  const value = answer.rows[0]?.[variable];
  if (value === undefined) {
    return {
      ok: false,
      detail: `the SPARQL function ${id} did not bind its result variable ${variable}`,
    };
  }
  return { ok: true, kind: 'term', term: value };
}

/**
 * Flatten a SHACL-JS result tree into its leaves: an array contributes its members, recursively,
 * and every other kind is one result (or none, for `other`).
 */
function jsLeaves(result: JsResult): readonly JsResult[] {
  if (result.kind !== 'array') return [result];
  const out: JsResult[] = [];
  for (const item of result.items) out.push(...jsLeaves(item));
  return out;
}

/**
 * Map one JavaScript call's result tree into validation results (SHACL-JS §6.3).
 *
 * Shared by the `sh:js` constraint and a `sh:JSValidator` custom constraint: both read the same
 * closed tree, and the callers differ only in the component a result cites, the sentence a failure
 * uses and whether the call had a value node. An array contributes each member, recursively;
 * `false` and a string report on the call's value node; an object reports only the value it names,
 * and its path overrides the fallback only for a node shape and only when it is an IRI; `true` and
 * `other` report nothing. A value that belongs to another purpose — a node list, a triple list, a
 * bare node or a number returned to a constraint call — is a named failure rather than a silent
 * conformance.
 */
function mapJsResult(
  result: JsResult,
  shape: Shape,
  options: {
    readonly value: Term | undefined;
    readonly path: string | undefined;
    readonly message: string | undefined;
    readonly push: (
      value: Term | undefined,
      message: string | undefined,
      path: string | undefined,
    ) => void;
    readonly fail: (sentence: string) => void;
  },
): void {
  for (const leaf of jsLeaves(result)) {
    if (leaf.kind === 'nodes') {
      options.fail('returned a node list for a constraint call');
      continue;
    }
    if (leaf.kind === 'triples') {
      options.fail('returned a triple list for a constraint call');
      continue;
    }
    if (leaf.kind === 'term') {
      options.fail('returned a node for a constraint call');
      continue;
    }
    if (leaf.kind === 'number') {
      options.fail('returned a number for a constraint call');
      continue;
    }
    if (leaf.kind === 'boolean') {
      if (!leaf.value) options.push(options.value, options.message, options.path);
      continue;
    }
    if (leaf.kind === 'string') {
      options.push(options.value, leaf.value, options.path);
      continue;
    }
    if (leaf.kind === 'object') {
      // SHACL-JS §6.3: an object's path overrides the result path only for a node shape, and only
      // when it is a named node; for a property shape the shape's own path stands.
      const path =
        shape.path === undefined && leaf.path !== undefined && leaf.path.kind === 'iri'
          ? leaf.path.value
          : options.path;
      options.push(leaf.value, leaf.message ?? options.message, path);
    }
  }
}

/**
 * Evaluate one JavaScript-based constraint (`sh:js`, SHACL-JS §6) over the value nodes.
 *
 * The function is called once per (focus node, value node) pair with `{ this, value }` pre-bound,
 * as the note's §6.2 process requires. Every returned value is mapped by §6.3: a string is a
 * message, `false` is a violation on the value node, an object may carry `value`/`message`/`path`
 * (the path only for a node shape), an array contributes each member, and anything else conforms.
 * A missing port, a port refusal and a malformed declaration are named failures: a check that was
 * declared and could not run must not read as conformance.
 */
function evaluateJs(
  context: Context,
  shape: Shape,
  focus: Term,
  values: readonly Term[],
  constraint: Extract<Constraint, { readonly component: 'sh:JSConstraintComponent' }>,
  severity: ShapeSeverity,
  shapeMessage: string | undefined,
  resultPath: string | undefined,
): ValidationResult[] {
  const js = constraint.js;
  const label = `sh:js on ${shape.id}`;
  if (js.problem !== undefined) {
    addFailure(context, `${label}: ${js.problem}`);
    return [];
  }
  const port = context.jsPort;
  if (port === undefined) {
    addFailure(context, `${label} was not evaluated: no JavaScript port is bound`);
    return [];
  }
  const defaultMessage = js.message ?? constraint.message ?? shapeMessage;
  const results: ValidationResult[] = [];
  const push = (
    value: Term | undefined,
    message: string | undefined,
    path: string | undefined,
  ): void => {
    results.push({
      focusNode: focus,
      ...(path === undefined ? {} : { resultPath: path }),
      sourceConstraintComponent: 'sh:JSConstraintComponent',
      sourceShape: shape.id,
      severity: constraint.severity ?? severity,
      ...(value === undefined ? {} : { value }),
      ...(message === undefined ? {} : { message }),
    });
  };
  for (const value of values) {
    const outcome = port({
      purpose: 'constraint',
      functionName: js.functionName,
      libraries: js.libraries,
      bindings: { this: focus, value },
      data: context.index.quads,
      ...(context.shapesQuads === undefined ? {} : { shapes: context.shapesQuads }),
      conformsToShape: conformanceOf(context),
    });
    if (!outcome.ok) {
      addFailure(context, `${label} was refused (${outcome.code}): ${outcome.detail}`);
      continue;
    }
    mapJsResult(outcome.value, shape, {
      value,
      path: resultPath,
      message: defaultMessage,
      push,
      fail: (sentence) => addFailure(context, `${label} ${sentence}`),
    });
  }
  return results;
}

/**
 * Evaluate one JavaScript custom constraint component (SHACL-JS §7.3).
 *
 * The function is called with the component's parameter bindings and `this`, plus `value` for
 * every value node — or, when the chosen validator is the component's `sh:propertyValidator` on a
 * property shape (the constraint carries the shape's `sh:path` term as `customPath`), `path` once
 * per focus node and no value node at all. The answer is the §6.3 result tree the `sh:js`
 * constraint reads, so the same mapping produces results under the component's own IRI; the
 * validator's `sh:message` is the default message with its `{$name}` placeholders filled from the
 * call's bindings before the shape's own `sh:message` is considered.
 */
function evaluateCustomJs(
  context: Context,
  shape: Shape,
  focus: Term,
  values: readonly Term[],
  constraint: Extract<Constraint, { readonly component: 'sh:CustomConstraintComponent' }>,
  validator: Extract<CustomValidator, { readonly form: 'js' }>,
  severity: ShapeSeverity,
  shapeMessage: string | undefined,
  resultPath: string | undefined,
): ValidationResult[] {
  const label = `sh:custom constraint ${constraint.componentIri} on ${shape.id}`;
  const port = context.jsPort;
  if (port === undefined) {
    addFailure(context, `${label} was not evaluated: no JavaScript port is bound`);
    return [];
  }
  const shared: Record<string, Term> = { this: focus };
  for (const binding of constraint.customBindings) shared[binding.name] = binding.value;
  const results: ValidationResult[] = [];
  const push = (
    value: Term | undefined,
    message: string | undefined,
    path: string | undefined,
  ): void => {
    results.push({
      focusNode: focus,
      ...(path === undefined ? {} : { resultPath: path }),
      sourceConstraintComponent: constraint.componentIri,
      sourceShape: shape.id,
      severity,
      ...(value === undefined ? {} : { value }),
      ...(message === undefined ? {} : { message }),
    });
  };
  const calls: readonly { bindings: Record<string, Term>; value: Term | undefined }[] =
    constraint.customPath === undefined
      ? values.map((value) => ({ bindings: { ...shared, value }, value }))
      : [{ bindings: { ...shared, path: constraint.customPath }, value: undefined }];
  for (const call of calls) {
    const outcome = port({
      purpose: 'constraint',
      functionName: validator.functionName,
      libraries: validator.libraries,
      bindings: call.bindings,
      data: context.index.quads,
      ...(context.shapesQuads === undefined ? {} : { shapes: context.shapesQuads }),
      conformsToShape: conformanceOf(context),
    });
    if (!outcome.ok) {
      addFailure(context, `${label} was refused (${outcome.code}): ${outcome.detail}`);
      continue;
    }
    const message =
      validator.message === undefined
        ? shapeMessage
        : formatMessage(validator.message, call.bindings);
    mapJsResult(outcome.value, shape, {
      value: call.value,
      path: resultPath,
      message,
      push,
      fail: (sentence) => addFailure(context, `${label} ${sentence}`),
    });
  }
  return results;
}

/**
 * Evaluate one custom constraint component: a `sh:JSValidator` by SHACL-JS §7.3, otherwise a
 * SHACL-SPARQL validator (section 6).
 *
 * ASK validators pre-bind `?value` for each value node and fail when the query returns false;
 * SELECT validators pre-bind `?this` (and every parameter) once and fail for each returned row.
 * Both share the `sh:sparql` result mapping: `?value` falls back to the focus node for node shapes
 * and stays absent for property shapes, `?path` overrides the shape's path, and every refused or
 * mistyped query enters `failures` rather than disappearing.
 */
function evaluateCustom(
  context: Context,
  shape: Shape,
  focus: Term,
  values: readonly Term[],
  constraint: Extract<Constraint, { readonly component: 'sh:CustomConstraintComponent' }>,
  severity: ShapeSeverity,
  shapeMessage: string | undefined,
  resultPath: string | undefined,
): ValidationResult[] {
  const validator = constraint.customValidator;
  if (validator.problem !== undefined) {
    addFailure(
      context,
      `sh:custom constraint ${constraint.componentIri} on ${shape.id}: ${validator.problem}`,
    );
    return [];
  }
  if (validator.form === 'js') {
    return evaluateCustomJs(
      context,
      shape,
      focus,
      values,
      constraint,
      validator,
      severity,
      shapeMessage,
      resultPath,
    );
  }
  const port = context.queryPort;
  if (port === undefined) {
    addFailure(
      context,
      `sh:custom constraint ${constraint.componentIri} on ${shape.id} was not evaluated: no query port is bound`,
    );
    return [];
  }
  const shared: Record<string, Term> = { this: focus };
  for (const binding of constraint.customBindings) shared[binding.name] = binding.value;
  const results: ValidationResult[] = [];
  const rowMessage = (
    template: string | undefined,
    row: Record<string, Term>,
  ): string | undefined => {
    if (template !== undefined) return formatMessage(template, row);
    return shapeMessage;
  };
  if (validator.form === 'ask') {
    for (const value of values) {
      const outcome = port({
        query: validator.query,
        data: context.index.quads,
        maxRows: SHACL_SPARQL_MAX_ROWS,
        bindings: { ...shared, value },
      });
      if (!outcome.ok) {
        addFailure(
          context,
          `sh:custom constraint ${constraint.componentIri} on ${shape.id} was refused (${outcome.code}): ${outcome.detail}`,
        );
        continue;
      }
      if (outcome.kind !== 'ask') {
        addFailure(
          context,
          `sh:custom constraint ${constraint.componentIri} on ${shape.id} returned ${outcome.kind} rather than ASK`,
        );
        continue;
      }
      if (outcome.boolean) continue;
      const row: Record<string, Term> = { ...shared, value };
      const message = rowMessage(validator.message, row);
      const annotations = annotationsOf(validator.annotations, row);
      results.push({
        focusNode: focus,
        ...(resultPath === undefined ? {} : { resultPath }),
        sourceConstraintComponent: constraint.componentIri,
        sourceShape: shape.id,
        severity,
        value,
        ...(message === undefined ? {} : { message }),
        ...(annotations === undefined ? {} : { annotations }),
      });
    }
    return results;
  }
  let query = validator.query;
  if (shape.path !== undefined) {
    const pathText = renderSparqlPath(shape.path);
    query = query.replace(
      /(^|[^A-Za-z0-9_$?])[$?]PATH\b/g,
      (_whole, lead: string) => `${lead}${pathText}`,
    );
  } else if (/[$?]PATH\b/.test(query)) {
    addFailure(
      context,
      `sh:custom constraint ${constraint.componentIri} on ${shape.id}: the query uses $PATH but the shape has no path`,
    );
    return [];
  }
  const outcome = port({
    query,
    data: context.index.quads,
    maxRows: SHACL_SPARQL_MAX_ROWS,
    bindings: shared,
  });
  if (!outcome.ok) {
    addFailure(
      context,
      `sh:custom constraint ${constraint.componentIri} on ${shape.id} was refused (${outcome.code}): ${outcome.detail}`,
    );
    return [];
  }
  if (outcome.kind !== 'select') {
    addFailure(
      context,
      `sh:custom constraint ${constraint.componentIri} on ${shape.id} returned ${outcome.kind} rather than SELECT`,
    );
    return [];
  }
  for (const row of outcome.rows) {
    const focusNode = row['this'] ?? focus;
    const pathTerm = row['path'];
    const rowPath = pathTerm !== undefined && pathTerm.kind === 'iri' ? pathTerm.value : resultPath;
    const value = row['value'] ?? (shape.path === undefined ? focus : undefined);
    const messageTerm = row['message'];
    const combined: Record<string, Term> = { ...shared, ...row };
    const message =
      messageTerm !== undefined && messageTerm.kind === 'literal'
        ? messageTerm.value
        : rowMessage(validator.message, combined);
    const annotations = annotationsOf(validator.annotations, combined);
    results.push({
      focusNode,
      ...(rowPath === undefined ? {} : { resultPath: rowPath }),
      sourceConstraintComponent: constraint.componentIri,
      sourceShape: shape.id,
      severity,
      ...(value === undefined ? {} : { value }),
      ...(message === undefined ? {} : { message }),
      ...(annotations === undefined ? {} : { annotations }),
    });
  }
  return results;
}

function evaluateShape(
  context: Context,
  shape: Shape,
  focus: Term,
  depth: number,
  inherited: ShapeSeverity = DEFAULT_SEVERITY,
  siblings: readonly string[] = [],
): ValidationResult[] {
  if (depth > MAX_SHAPE_DEPTH) return [];
  if (shape.deactivated === true) return [];
  // `sh:condition`: the shape applies only to a focus node that conforms to every condition.
  const conditions = shape.conditions ?? [];
  if (conditions.length > 0 && !conditions.every((id) => conformsTo(context, id, focus, depth))) {
    return [];
  }
  const out: ValidationResult[] = [];
  // A property shape that declares no severity takes the one of the shape that owns it. Without
  // this, a node shape marked `sh:Info` reports its own constraints as Info and its properties' as
  // Violation -- two answers for one document.
  const severity = shape.severity ?? inherited;
  const path = shape.path;
  const selected = path === undefined ? [focus] : evaluatePath(context.index, focus, path);
  // `sh:values` contributes the output nodes of its node expressions to the value nodes, and
  // `sh:defaultValue` applies only when the combined set is still empty — both SHACL 1.2 Core
  // value-node rules. A node expression that fails is a named failure, never a silently missing
  // value: the shape's constraints would then judge a smaller value set than the graph declares.
  const extra: Term[] = [];
  for (const expression of shape.values ?? []) {
    const outcome = evaluateNodeExpression(expression, focus, {}, nodeExprHost(context, depth));
    if (!outcome.ok) {
      addFailure(
        context,
        `sh:values on ${shape.id} was not evaluated: ${'failure' in outcome ? outcome.failure : outcome.blocked}`,
      );
      continue;
    }
    extra.push(...outcome.nodes);
  }
  let values: readonly Term[] = selected;
  if (extra.length > 0) {
    const merged = new Map<string, Term>();
    for (const term of [...selected, ...extra]) merged.set(termKey(term), term);
    values = [...merged.entries()]
      .sort((a, b) => codePointCompare(a[0], b[0]))
      .map(([, term]) => term);
  }
  if (path !== undefined && values.length === 0 && shape.defaultValue !== undefined) {
    values = [shape.defaultValue];
  }
  const resultPath = path === undefined ? undefined : renderPath(path);
  const message = shape.message;
  let active: Constraint | undefined;
  const base = (component: ConstraintComponent, value?: Term): ValidationResult => {
    const resultSeverity = active?.severity ?? severity;
    const resultMessage = active?.message ?? message;
    return {
      focusNode: focus,
      ...(resultPath === undefined ? {} : { resultPath }),
      sourceConstraintComponent: component,
      sourceShape: shape.id,
      severity: resultSeverity,
      ...(value === undefined ? {} : { value }),
      ...(resultMessage === undefined ? {} : { message: resultMessage }),
    };
  };

  for (const constraint of shape.constraints) {
    active = constraint;
    switch (constraint.component) {
      case 'sh:MinCountConstraintComponent':
        if (values.length < constraint.minCount) out.push(base(constraint.component));
        break;
      case 'sh:MaxCountConstraintComponent':
        if (values.length > constraint.maxCount) out.push(base(constraint.component));
        break;
      case 'sh:DatatypeConstraintComponent':
        for (const value of values) {
          const ok =
            value.kind === 'literal' &&
            constraint.datatypes.includes(value.datatype) &&
            wellFormed(value);
          if (!ok) out.push(base(constraint.component, value));
        }
        break;
      case 'sh:NodeKindConstraintComponent':
        for (const value of values) {
          if (!constraint.nodeKinds.includes(value.kind))
            out.push(base(constraint.component, value));
        }
        break;
      case 'sh:ClassConstraintComponent':
        for (const value of values) {
          // A blank node can be a class instance, and `core/property/class-001` has exactly that
          // case; requiring an IRI here was a defect, not a simplification. A list of classes is a
          // disjunction: the value conforms when it is an instance of any one of them.
          const member = constraint.classIris.some((classIri) =>
            isInstance(context.index, value, classIri),
          );
          if (!member) out.push(base(constraint.component, value));
        }
        break;
      case 'sh:InConstraintComponent': {
        const allowed = new Set(constraint.values.map(termKey));
        for (const value of values) {
          if (!allowed.has(termKey(value))) out.push(base(constraint.component, value));
        }
        break;
      }
      case 'sh:HasValueConstraintComponent':
        if (!values.some((value) => termKey(value) === termKey(constraint.value))) {
          out.push(base(constraint.component));
        }
        break;
      case 'sh:MinLengthConstraintComponent':
      case 'sh:MaxLengthConstraintComponent':
        for (const value of values) {
          const text = stringForm(value);
          if (text === null) {
            out.push(base(constraint.component, value));
            continue;
          }
          const length = Array.from(text).length;
          const bad =
            constraint.component === 'sh:MinLengthConstraintComponent'
              ? length < constraint.minLength
              : length > constraint.maxLength;
          if (bad) out.push(base(constraint.component, value));
        }
        break;
      case 'sh:PatternConstraintComponent': {
        const expression = compilePattern(constraint.pattern, constraint.flags);
        if (expression === null) break;
        for (const value of values) {
          const text = stringForm(value);
          if (text === null || !expression.test(text)) out.push(base(constraint.component, value));
        }
        break;
      }
      case 'sh:MinInclusiveConstraintComponent':
      case 'sh:MaxInclusiveConstraintComponent':
      case 'sh:MinExclusiveConstraintComponent':
      case 'sh:MaxExclusiveConstraintComponent':
        for (const value of values) {
          const order = compareTerms(value, constraint.bound);
          const bad =
            order === null ||
            (constraint.component === 'sh:MinInclusiveConstraintComponent' && order < 0) ||
            (constraint.component === 'sh:MaxInclusiveConstraintComponent' && order > 0) ||
            (constraint.component === 'sh:MinExclusiveConstraintComponent' && order <= 0) ||
            (constraint.component === 'sh:MaxExclusiveConstraintComponent' && order >= 0);
          if (bad) out.push(base(constraint.component, value));
        }
        break;
      case 'sh:EqualsConstraintComponent': {
        // The specification's rule is a set equality, and the result is one row per node in the
        // symmetric difference — not one row for the shape. `core/property/equals-001` has a case
        // where the shape's own path is empty and the result names a node only the other path has.
        const other = evaluatePath(context.index, focus, constraint.equals);
        const ownKeys = new Set(values.map(termKey));
        const otherKeys = new Set(other.map(termKey));
        const differing = new Map<string, Term>();
        for (const value of [...values, ...other]) {
          const key = termKey(value);
          if (ownKeys.has(key) && otherKeys.has(key)) continue;
          differing.set(key, value);
        }
        for (const [, value] of [...differing.entries()].sort((a, b) =>
          codePointCompare(a[0], b[0]),
        )) {
          out.push(base(constraint.component, value));
        }
        break;
      }
      case 'sh:DisjointConstraintComponent': {
        const otherKeys = new Set(
          evaluatePath(context.index, focus, constraint.disjoint).map(termKey),
        );
        for (const value of values) {
          if (otherKeys.has(termKey(value))) out.push(base(constraint.component, value));
        }
        break;
      }
      case 'sh:LessThanConstraintComponent':
      case 'sh:LessThanOrEqualsConstraintComponent': {
        const others =
          constraint.component === 'sh:LessThanConstraintComponent'
            ? evaluatePath(context.index, focus, constraint.lessThan)
            : evaluatePath(context.index, focus, constraint.lessThanOrEquals);
        for (const value of values) {
          const bad = others.some((other) => {
            const order = compareTerms(value, other);
            if (order === null) return true;
            return constraint.component === 'sh:LessThanConstraintComponent'
              ? order >= 0
              : order > 0;
          });
          if (bad) out.push(base(constraint.component, value));
        }
        break;
      }
      case 'sh:LanguageInConstraintComponent':
        for (const value of values) {
          if (value.kind !== 'literal' || value.language === undefined) {
            out.push(base(constraint.component, value));
            continue;
          }
          const tag = value.language;
          const matched = constraint.languages.some(
            (language) => tag === language || tag.startsWith(`${language}-`),
          );
          if (!matched) out.push(base(constraint.component, value));
        }
        break;
      case 'sh:UniqueLangConstraintComponent': {
        const seen = new Set<string>();
        const duplicate = new Set<string>();
        for (const value of values) {
          if (value.kind !== 'literal' || value.language === undefined) continue;
          // A directional language tag is part of the tag identity: `ar--ltr` and `ar--rtl` are two
          // languages, while two `ar--ltr` values collide.
          const tag =
            value.direction === undefined
              ? value.language
              : `${value.language}--${value.direction}`;
          if (seen.has(tag)) duplicate.add(tag);
          seen.add(tag);
        }
        for (const tag of [...duplicate].sort(codePointCompare)) {
          void tag;
          out.push(base(constraint.component));
        }
        break;
      }
      case 'sh:ClosedConstraintComponent': {
        const allowed = new Set<string>(constraint.ignoredProperties);
        if (constraint.byTypes === true) {
          // `sh:closed sh:ByTypes`: rdf:type plus the properties `collectProperties` reaches from
          // every type of the value node, looked up from the shapes-graph index computed at read.
          allowed.add(`${RDF}type`);
          const index = context.closedTypes ?? {};
          for (const node of values) {
            for (const type of context.index.objectsOf(node, RDF_TYPE)) {
              for (const property of index[termKey(type)] ?? []) allowed.add(property);
            }
          }
        } else {
          for (const property of shape.properties) {
            if (property.path?.kind === 'predicate') allowed.add(property.path.iri);
          }
        }
        // On a property shape the value nodes are constrained, not the focus node
        // (`core12/property/closed-001`); on a node shape it is the focus node itself.
        const closedSeverity = constraint.severity ?? severity;
        const closedMessage = constraint.message ?? message;
        for (const node of values) {
          for (const quadruple of context.index.match({ s: node })) {
            if (quadruple.p.kind !== 'iri' || allowed.has(quadruple.p.value)) continue;
            out.push({
              focusNode: focus,
              resultPath: quadruple.p.value,
              sourceConstraintComponent: constraint.component,
              sourceShape: shape.id,
              severity: closedSeverity,
              value: quadruple.o,
              ...(closedMessage === undefined ? {} : { message: closedMessage }),
            });
          }
        }
        break;
      }
      case 'sh:AndConstraintComponent':
      case 'sh:OrConstraintComponent':
      case 'sh:XoneConstraintComponent':
        for (const value of values) {
          const conforming = constraint.shapes.filter((id) =>
            conformsTo(context, id, value, depth),
          ).length;
          const bad =
            constraint.component === 'sh:AndConstraintComponent'
              ? conforming !== constraint.shapes.length
              : constraint.component === 'sh:OrConstraintComponent'
                ? conforming === 0
                : conforming !== 1;
          if (bad) out.push(base(constraint.component, value));
        }
        break;
      case 'sh:NotConstraintComponent':
        for (const value of values) {
          if (conformsTo(context, constraint.shape, value, depth))
            out.push(base(constraint.component, value));
        }
        break;
      case 'sh:NodeConstraintComponent':
        for (const value of values) {
          if (!conformsTo(context, constraint.shape, value, depth))
            out.push(base(constraint.component, value));
        }
        break;
      case 'sh:QualifiedMinCountConstraintComponent':
      case 'sh:QualifiedMaxCountConstraintComponent': {
        // With `sh:qualifiedValueShapesDisjoint`, a value counts for this shape only if it does not
        // also conform to a sibling's qualified value shape. Ignoring the flag — the first version —
        // over-counts on any hand whose digits satisfy two of the shapes, which is precisely
        // `core/property/qualifiedMinCountDisjoint-001`.
        const conforming = values.filter(
          (value) =>
            conformsTo(context, constraint.shape, value, depth) &&
            (constraint.disjoint !== true ||
              !siblings.some((id) => conformsTo(context, id, value, depth))),
        ).length;
        const bad =
          constraint.component === 'sh:QualifiedMinCountConstraintComponent'
            ? conforming < constraint.count
            : conforming > constraint.count;
        if (bad) out.push(base(constraint.component));
        break;
      }
      case 'sh:MinListLengthConstraintComponent':
      case 'sh:MaxListLengthConstraintComponent':
      case 'sh:UniqueMembersConstraintComponent':
      case 'sh:MemberShapeConstraintComponent':
        for (const value of values) {
          const members = readList(context.index, value);
          if (members === null) {
            out.push(base(constraint.component, value));
            continue;
          }
          if (constraint.component === 'sh:MinListLengthConstraintComponent') {
            if (members.length < constraint.minListLength)
              out.push(base(constraint.component, value));
          } else if (constraint.component === 'sh:MaxListLengthConstraintComponent') {
            if (members.length > constraint.maxListLength)
              out.push(base(constraint.component, value));
          } else if (constraint.component === 'sh:UniqueMembersConstraintComponent') {
            if (constraint.uniqueMembers && new Set(members.map(termKey)).size !== members.length) {
              out.push(base(constraint.component, value));
            }
          } else if (
            members.some((member) => !conformsTo(context, constraint.shape, member, depth))
          ) {
            out.push(base(constraint.component, value));
          }
        }
        break;
      case 'sh:SomeValueConstraintComponent':
        if (!values.some((value) => conformsTo(context, constraint.shape, value, depth))) {
          out.push(base(constraint.component));
        }
        break;
      case 'sh:SingleLineConstraintComponent':
        if (constraint.singleLine) {
          for (const value of values) {
            if (value.kind === 'literal' && hasLineBreak(value.value)) {
              out.push(base(constraint.component, value));
            }
          }
        }
        break;
      case 'sh:SubsetOfConstraintComponent': {
        const others = new Set(evaluatePath(context.index, focus, constraint.path).map(termKey));
        for (const value of values) {
          if (!others.has(termKey(value))) out.push(base(constraint.component, value));
        }
        break;
      }
      case 'sh:RootClassConstraintComponent':
        for (const value of values) {
          const ok =
            value.kind === 'iri' &&
            constraint.classIris.some((classIri) =>
              classClosure(context.index, classIri).has(value.value),
            );
          if (!ok) out.push(base(constraint.component, value));
        }
        break;
      case 'sh:ReifierShapeConstraintComponent': {
        // SHACL 1.2: for each value node, every reifier of `(focus, path, value)` must conform to
        // the named shape; a required reification that is absent is itself a failure.
        if (shape.path?.kind !== 'predicate') break;
        const predicate = iri(shape.path.iri);
        for (const value of values) {
          const reifierNodes = context.reifiers.get(tripleKey(focus, predicate, value)) ?? [];
          if (reifierNodes.length === 0) {
            if (constraint.required) out.push(base(constraint.component, value));
            continue;
          }
          for (const reifierNode of reifierNodes) {
            if (!conformsTo(context, constraint.shape, reifierNode, depth)) {
              out.push(base(constraint.component, value));
            }
          }
        }
        break;
      }
      case 'sh:UniqueValuesForConstraintComponent': {
        const properties = [...constraint.properties].sort(codePointCompare);
        const cacheKey = `${shape.id}\u0000${properties.join('\u0000')}`;
        const cache: Map<string, ReadonlyMap<string, readonly Term[]>> = context.uniqueValueIndex ??
        new Map();
        context.uniqueValueIndex = cache;
        let byKey = cache.get(cacheKey);
        if (byKey === undefined) {
          const built = new Map<string, Term[]>();
          for (const target of targetNodes(context, shape)) {
            const key = uniqueValuesKey(context.index, target, properties);
            if (key === null) continue;
            const bucket = built.get(key);
            if (bucket === undefined) built.set(key, [target]);
            else bucket.push(target);
          }
          byKey = built;
          cache.set(cacheKey, built);
        }
        for (const value of values) {
          const key = uniqueValuesKey(context.index, value, properties);
          if (key === null) continue;
          const bucket: readonly Term[] = byKey.get(key) ?? [];
          if (bucket.some((target) => termKey(target) !== termKey(value))) {
            out.push(base(constraint.component));
          }
        }
        break;
      }
      case 'sh:SPARQLConstraintComponent':
        out.push(
          ...evaluateSparql(
            context,
            shape,
            focus,
            constraint,
            active?.severity ?? severity,
            message,
            resultPath,
          ),
        );
        break;
      case 'sh:JSConstraintComponent':
        out.push(
          ...evaluateJs(
            context,
            shape,
            focus,
            values,
            constraint,
            active?.severity ?? severity,
            message,
            resultPath,
          ),
        );
        break;
      case 'sh:CustomConstraintComponent':
        out.push(
          ...evaluateCustom(
            context,
            shape,
            focus,
            values,
            constraint,
            active?.severity ?? severity,
            message,
            resultPath,
          ),
        );
        break;
      case 'sh:ExpressionConstraintComponent': {
        const host = nodeExprHost(context, depth);
        for (const value of values) {
          const outcome = evaluateNodeExpression(constraint.expression, focus, { value }, host);
          if (!outcome.ok) {
            addFailure(
              context,
              `sh:expression on ${shape.id} was not evaluated: ${'failure' in outcome ? outcome.failure : outcome.blocked}`,
            );
            continue;
          }
          const passes =
            outcome.nodes.length === 1 &&
            outcome.nodes[0] !== undefined &&
            outcome.nodes[0].kind === 'literal' &&
            outcome.nodes[0].datatype === `${XSD}boolean` &&
            outcome.nodes[0].value === 'true';
          if (!passes) out.push(base(constraint.component, value));
        }
        break;
      }
      case 'sh:NodeByExpressionConstraintComponent': {
        const host = nodeExprHost(context, depth);
        for (const value of values) {
          const outcome = evaluateNodeExpression(constraint.expression, value, {}, host);
          if (!outcome.ok) {
            addFailure(
              context,
              `sh:nodeByExpression on ${shape.id} was not evaluated: ${'failure' in outcome ? outcome.failure : outcome.blocked}`,
            );
            continue;
          }
          for (const node of outcome.nodes) {
            if (node.kind !== 'iri' || !context.shapes.has(termKey(node))) {
              addFailure(
                context,
                `sh:nodeByExpression on ${shape.id} produced ${termKey(node)}, which is not a well-formed shape`,
              );
              continue;
            }
            const conform = host.conforms(termKey(node), value);
            if (!conform.ok) {
              addFailure(
                context,
                `sh:nodeByExpression on ${shape.id} was not evaluated: ${conform.failure}`,
              );
              continue;
            }
            if (!conform.value) out.push(base(constraint.component, value));
          }
        }
        break;
      }
    }
  }

  // `sh:property` is a value-node constraint: on a node shape the value node is the focus node, and
  // on a property shape it is each value. Recursing with `focus` in both cases is the defect that
  // `core/property/property-001` catches: a `city` constraint nested under an `address` property
  // shape was checked against the person rather than against the address.
  for (const property of shape.properties) {
    const siblings = shape.properties
      .filter((other) => other !== property)
      .flatMap((other) => qualifiedDisjointShapes(other));
    for (const value of values) {
      out.push(...evaluateShape(context, property, value, depth, severity, siblings));
    }
  }
  return out;
}

function compareResults(a: ValidationResult, b: ValidationResult): number {
  return (
    codePointCompare(termKey(a.focusNode), termKey(b.focusNode)) ||
    codePointCompare(a.resultPath ?? '', b.resultPath ?? '') ||
    codePointCompare(a.sourceConstraintComponent, b.sourceConstraintComponent) ||
    codePointCompare(a.sourceShape, b.sourceShape) ||
    codePointCompare(a.severity, b.severity) ||
    codePointCompare(valueKey(a), valueKey(b)) ||
    codePointCompare(a.message ?? '', b.message ?? '')
  );
}

function reifiersOf(index: QuadIndex): ReadonlyMap<string, readonly Term[]> {
  const reifiers = new Map<string, Term[]>();
  for (const quadruple of index.match({ p: iri(`${RDF}reifies`) })) {
    if (quadruple.o.kind !== 'triple') continue;
    const key = tripleKey(quadruple.o.subject, quadruple.o.predicate, quadruple.o.object);
    const existing = reifiers.get(key);
    if (existing === undefined) reifiers.set(key, [quadruple.s]);
    else existing.push(quadruple.s);
  }
  return reifiers;
}

function dedupeQuads(quads: readonly Quad[]): readonly Quad[] {
  const seen = new Set<string>();
  const out: Quad[] = [];
  for (const quad of quads) {
    const key = tripleKey(quad.s, quad.p, quad.o);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(quad);
  }
  return out;
}

function buildContext(
  index: QuadIndex,
  shapes: ReadonlyMap<string, Shape>,
  closedTypes: Readonly<Record<string, readonly string[]>> | undefined,
  queryPort: QueryPort | undefined,
  jsPort: JsPort | undefined,
  failures: readonly string[],
  source: SparqlSource,
  sparqlFunctions: readonly SparqlFunction[] | undefined,
  jsFunctions: readonly JsFunction[] | undefined,
  shapesQuads?: readonly Quad[],
): Context {
  return {
    index,
    shapes,
    reifiers: reifiersOf(index),
    ...(closedTypes === undefined ? {} : { closedTypes }),
    ...(queryPort === undefined ? {} : { queryPort }),
    ...(jsPort === undefined ? {} : { jsPort }),
    ...(shapesQuads === undefined ? {} : { shapesQuads }),
    conformance: { depth: 0 },
    ...(sparqlFunctions === undefined ? {} : { sparqlFunctions }),
    ...(jsFunctions === undefined ? {} : { jsFunctions }),
    failures,
    source,
  };
}

/**
 * The temporary triples of an inference graph (SHACL 1.2 inference rules §7).
 *
 * A triple is temporary when the graph has a reifier `r` carrying both `r rdf:reifies <<( s p o )>>`
 * and `r sh:tempTriple true`. Returns the triple keys to delete and the reifier nodes whose
 * annotations are deleted with them.
 */
function temporaryTriples(quads: readonly Quad[]): {
  readonly triples: ReadonlySet<string>;
  readonly reifiers: ReadonlySet<string>;
} {
  const marked = new Set<string>();
  for (const quad of quads) {
    if (quad.p.kind !== 'iri' || quad.p.value !== `${SHACL}tempTriple`) continue;
    if (isTrue(quad.o)) marked.add(termKey(quad.s));
  }
  const triples = new Set<string>();
  const reifiers = new Set<string>();
  for (const quad of quads) {
    if (quad.p.kind !== 'iri' || quad.p.value !== `${RDF}reifies`) continue;
    if (!marked.has(termKey(quad.s)) || quad.o.kind !== 'triple') continue;
    triples.add(tripleKey(quad.o.subject, quad.o.predicate, quad.o.object));
    reifiers.add(termKey(quad.s));
  }
  return { triples, reifiers };
}

const MAX_RULE_PASSES = 32;

/** One rule selected for execution, with the shapes that link to it (`owners` empty: global rule). */
type RuleApplication = {
  readonly rule: ShaclRule;
  readonly owners: readonly string[];
};

export type RuleExecutionOptions = {
  /** The query engine SPARQL rules execute through. */
  readonly queryPort?: QueryPort;
  /** The JavaScript evaluator `sh:JSRule` rules execute through (SHACL-JS §9). */
  readonly jsPort?: JsPort;
  /**
   * The shapes graph quads the run was read from, for the SHACL-JS §3.3.2 `$shapes` variable a
   * `sh:JSRule` reads. Omitted, `request.shapes` is absent and a host binds no `$shapes`.
   */
  readonly shapesQuads?: readonly Quad[];
  /** The non-deterministic inputs of the SPARQL node-expression functions. */
  readonly source?: SparqlSource;
  /** Rule set ids to execute; omitted executes the default rule set (every rule of the graph). */
  readonly ruleSet?: readonly string[];
  /** Ask for the derivation trace on the result: every rule application and the derived triples. */
  readonly trace?: boolean;
};

/**
 * One rule application a traced execution recorded.
 *
 * The application is one rule run for one focus node (or once for a global rule) in one pass of one
 * layer; `added` holds only the triples that application was the first to contribute to the
 * inference graph, so it never repeats a triple the base graph stated or an earlier application
 * inferred.
 */
export type RuleTraceEntry = {
  /** The term key of the rule node. */
  readonly rule: string;
  readonly kind: 'sparql' | 'triple' | 'js';
  readonly layer: number;
  readonly order: number;
  /** The fixpoint iteration index (0-based), or `null` for a `sh:runOnce` rule. */
  readonly pass: number | null;
  readonly once: boolean;
  /** The focus node the rule ran for, or `null` for a global rule. */
  readonly focus: Term | null;
  readonly added: readonly Quad[];
};

/**
 * The derivation trace of an inference-rules execution, present only when `trace` is requested.
 *
 * `derived` lists the triples the `sh:expectedPredicate` shapes derived per layer (whether they
 * survived the end-of-layer deletion or not) and `temporary` the triples the `sh:tempTriple`
 * reifiers removed at the end, so a reader can tell a triple that was inferred and kept from one
 * that a rule derived and the layer later dropped.
 */
export type RuleTrace = {
  /** The layers executed, in ascending order. */
  readonly layers: readonly number[];
  /** Every rule application in execution order. */
  readonly applications: readonly RuleTraceEntry[];
  /** Triples derived for `sh:expectedPredicate` shapes, in derivation order. */
  readonly derived: readonly Quad[];
  /** Triples deleted at the end because a reifier marked them `sh:tempTriple true`. */
  readonly temporary: readonly Quad[];
};

export type RuleExecution = {
  /** Triples the rules derived that the base graph did not already state, in derivation order. */
  readonly inferred: readonly Quad[];
  /** Rule failures: an unknown rule type, a refused query, a failed node expression, a fixpoint overrun. */
  readonly failures: readonly string[];
  /** The derivation trace, present only when {@link RuleExecutionOptions.trace} is `true`. */
  readonly trace?: RuleTrace;
};

/**
 * Execute the SHACL 1.2 inference rules of a shapes graph against a data graph.
 *
 * The schedule is the specification's (§3, §5):
 *
 * 1. Rules are grouped by `sh:layer` and layers run in ascending numeric order.
 * 2. Inside a layer the run-once rules (`sh:runOnce true`) execute once, before the first iteration
 *    of the iterating rules -- that is what keeps a rule that mints blank nodes from never reaching
 *    a fixpoint.
 * 3. One iteration walks the layer's `sh:order` groups in ascending order. All rules of one order
 *    read the same evaluation graph, and the triples they infer are merged only after the whole
 *    group ran, so siblings of one order do not see each other's inferences while a higher order
 *    in the same iteration does. Iterations repeat until one produces no new triple, bounded by
 *    {@link MAX_RULE_PASSES}; a rule set still growing at the bound is reported as a failure.
 *
 * A shape rule's focus nodes are the target nodes of the non-deactivated shapes that link it,
 * filtered by its `sh:condition` shapes; a rule linked by several shapes processes each focus node
 * once. A global rule has no focus nodes and executes once with `$this` unbound. A `sh:TripleRule`
 * evaluates its `sh:subject`/`sh:predicate`/`sh:object` node expressions for each focus node and
 * infers every well-formed cross-product combination; an evaluation failure fails the rule set.
 *
 * A rule's inferred triples are those the base graph did not state; the base graph is never
 * modified. A failure in any rule is a failure of the execution as a whole (the specification's
 * `sht:Failure`), and is returned rather than thrown so a validation report can carry it.
 */
export function executeRules(
  data: readonly Quad[],
  shapes: ShapesGraph,
  options: RuleExecutionOptions = {},
): RuleExecution {
  const byId = new Map<string, Shape>();
  const register = (shape: Shape): void => {
    if (byId.has(shape.id)) return;
    byId.set(shape.id, shape);
    for (const property of shape.properties) register(property);
  };
  for (const shape of shapes.shapes) register(shape);

  const failures: string[] = [];
  const report = (message: string): void => {
    if (!failures.includes(message)) failures.push(message);
  };
  const source = options.source ?? deterministicSparqlSource();
  const trace = options.trace === true;
  const traceApplications: RuleTraceEntry[] = [];
  const traceDerived: Quad[] = [];
  const traceTemporary: Quad[] = [];

  // A sh:ruleProcessor this engine cannot honour fails the execution -- including one declared on a
  // rule set, whether or not the set is the one being executed, and one inherited from an included
  // set (the processors of included rule sets apply to their includer).
  for (const set of shapes.ruleSets ?? []) {
    if (set.problem !== undefined) report(set.problem);
  }

  // Selection: the default rule set is every rule of the graph; rule set ids select their rules plus
  // the rules of every rule set they transitively include.
  let selected: ReadonlySet<string> | null = null;
  if (options.ruleSet !== undefined && options.ruleSet.length > 0) {
    const chosen = new Set<string>();
    const sets = new Map((shapes.ruleSets ?? []).map((set) => [set.id, set]));
    const visit = (id: string): void => {
      const set = sets.get(id);
      if (set === undefined) return;
      for (const rule of set.rules) chosen.add(rule);
      for (const included of set.includes) visit(included);
    };
    for (const id of options.ruleSet) visit(id);
    selected = chosen;
  }

  const applications = new Map<string, { rule: ShaclRule; owners: string[] }>();
  const consider = (rule: ShaclRule, owner: string | undefined): void => {
    if (selected !== null && !selected.has(rule.id)) return;
    const existing = applications.get(rule.id);
    if (existing === undefined) {
      applications.set(rule.id, { rule, owners: owner === undefined ? [] : [owner] });
    } else if (owner !== undefined && !existing.owners.includes(owner)) {
      existing.owners.push(owner);
    }
  };
  for (const shape of shapes.shapes) {
    for (const rule of shape.rules ?? []) consider(rule, shape.id);
  }
  for (const rule of shapes.rules ?? []) consider(rule, undefined);

  const runnable: RuleApplication[] = [];
  for (const application of applications.values()) {
    const label = application.owners[0] ?? application.rule.id;
    if (application.rule.problem !== undefined) {
      report(`sh:rule on ${label}: ${application.rule.problem}`);
      continue;
    }
    runnable.push(application);
  }
  if (runnable.length === 0) {
    return {
      inferred: [],
      failures: [...failures].sort(codePointCompare),
      ...(trace ? { trace: { layers: [], applications: [], derived: [], temporary: [] } } : {}),
    };
  }

  let current = dedupeQuads(data);
  const present = new Set(current.map((quad) => tripleKey(quad.s, quad.p, quad.o)));
  const inferredMap = new Map<string, Quad>();
  // The triples the rules of the current layer produced; a derived triple they also inferred
  // survives the end-of-layer deletion (SHACL 1.2 inference rules §3.8).
  let layerRuleInferred = new Set<string>();
  const addQuads = (quads: readonly Quad[]): readonly Quad[] => {
    const fresh: Quad[] = [];
    for (const quad of quads) {
      const key = tripleKey(quad.s, quad.p, quad.o);
      if (present.has(key)) continue;
      present.add(key);
      fresh.push(quad);
    }
    if (fresh.length === 0) return fresh;
    for (const quad of fresh) {
      inferredMap.set(tripleKey(quad.s, quad.p, quad.o), quad);
    }
    current = [...current, ...fresh];
    return fresh;
  };

  const executeRule = (
    application: RuleApplication,
    context: Context,
    snapshot: readonly Quad[],
    focus: Term | undefined,
  ): readonly Quad[] => {
    const { rule } = application;
    const label = application.owners[0] ?? rule.id;
    if (rule.kind === 'js') {
      if (options.jsPort === undefined) {
        report(`sh:rule on ${label} was not executed: no JavaScript port is bound`);
        return [];
      }
      const outcome = options.jsPort({
        purpose: 'rule',
        functionName: rule.functionName as string,
        libraries: rule.libraries as readonly string[],
        bindings: focus === undefined ? {} : { this: focus },
        data: snapshot,
        ...(context.shapesQuads === undefined ? {} : { shapes: context.shapesQuads }),
        conformsToShape: conformanceOf(context),
      });
      if (!outcome.ok) {
        report(`sh:rule on ${label} was refused (${outcome.code}): ${outcome.detail}`);
        return [];
      }
      if (outcome.value.kind !== 'triples') {
        report(
          `sh:rule on ${label} returned a ${outcome.value.kind} JavaScript result rather than a triple list`,
        );
        return [];
      }
      // SHACL-JS §9.2 infers a triple per member; a member that is not a well-formed RDF triple
      // fails the rule application as a whole (no partial output, like a refused SPARQL rule).
      const quads: Quad[] = [];
      for (const [subject, predicate, object] of outcome.value.triples) {
        if (subject.kind !== 'iri' && subject.kind !== 'blank') {
          report(`sh:rule on ${label} returned a triple whose subject is not an IRI or blank node`);
          return [];
        }
        if (predicate.kind !== 'iri') {
          report(`sh:rule on ${label} returned a triple whose predicate is not an IRI`);
          return [];
        }
        quads.push({ s: subject, p: predicate, o: object });
      }
      return quads;
    }
    if (rule.kind === 'triple') {
      const host = nodeExprHost(context, 0);
      const lists: Term[][] = [];
      for (const expression of [rule.subject, rule.predicate, rule.object]) {
        if (expression === undefined) {
          lists.push(focus === undefined ? [] : [focus]);
          continue;
        }
        const outcome = evaluateNodeExpression(expression, focus, {}, host);
        if (!outcome.ok) {
          const reason =
            'failure' in outcome ? `failed: ${outcome.failure}` : `is blocked: ${outcome.blocked}`;
          report(`sh:rule on ${label}: a triple rule expression ${reason}`);
          return [];
        }
        lists.push([...outcome.nodes]);
      }
      const subjects = lists[0] as Term[];
      const predicates = lists[1] as Term[];
      const objects = lists[2] as Term[];
      const quads: Quad[] = [];
      for (const subject of subjects) {
        if (subject.kind !== 'iri' && subject.kind !== 'blank') continue;
        for (const predicate of predicates) {
          if (predicate.kind !== 'iri') continue;
          for (const object of objects) quads.push({ s: subject, p: predicate, o: object });
        }
      }
      return quads;
    }
    if (options.queryPort === undefined) {
      report(`sh:rule on ${label} was not executed: no query port is bound`);
      return [];
    }
    const outcome = options.queryPort({
      query: rule.construct,
      data: snapshot,
      base: data,
      maxRows: SHACL_SPARQL_MAX_ROWS,
      bindings: {
        ...rule.bindings,
        ...(focus === undefined ? {} : { this: focus }),
      },
    });
    if (!outcome.ok) {
      report(`sh:rule on ${label} was refused (${outcome.code}): ${outcome.detail}`);
      return [];
    }
    if (outcome.kind !== 'construct') {
      report(`sh:rule on ${label} returned ${outcome.kind} rather than CONSTRUCT`);
      return [];
    }
    return outcome.quads;
  };

  const runIteration = (
    rules: readonly RuleApplication[],
    once: Set<string>,
    layer: number,
    pass: number | null,
  ): boolean => {
    const orders = [...new Set(rules.map((application) => application.rule.order))].sort(
      (a, b) => a - b,
    );
    let grew = false;
    for (const order of orders) {
      const snapshot = current;
      const context = buildContext(
        indexQuads(snapshot),
        byId,
        shapes.closedTypes,
        options.queryPort,
        options.jsPort,
        failures,
        source,
        shapes.sparqlFunctions,
        shapes.jsFunctions,
        options.shapesQuads,
      );
      const produced: Quad[] = [];
      const pending: {
        rule: ShaclRule;
        focus: Term | null;
        quads: readonly Quad[];
      }[] = [];
      for (const application of rules) {
        const { rule } = application;
        if (rule.order !== order) continue;
        if (application.owners.length === 0) {
          const quads = executeRule(application, context, snapshot, undefined);
          produced.push(...quads);
          pending.push({ rule, focus: null, quads });
          continue;
        }
        const focusNodes = new Map<string, Term>();
        for (const owner of application.owners) {
          const shape = byId.get(owner);
          if (shape === undefined || shape.deactivated === true) continue;
          for (const node of targetNodes(context, shape)) focusNodes.set(termKey(node), node);
        }
        const conditions = rule.conditions ?? [];
        for (const node of focusNodes.values()) {
          if (
            conditions.length > 0 &&
            !conditions.every((id) => conformsTo(context, id, node, 0))
          ) {
            continue;
          }
          if (rule.runOnce === true) {
            const key = `${rule.id}\u0000${termKey(node)}`;
            if (once.has(key)) continue;
            once.add(key);
          }
          const quads = executeRule(application, context, snapshot, node);
          produced.push(...quads);
          pending.push({ rule, focus: node, quads });
        }
      }
      for (const quad of produced) layerRuleInferred.add(tripleKey(quad.s, quad.p, quad.o));
      const fresh = addQuads(produced);
      if (fresh.length > 0) grew = true;
      if (trace) {
        // Only the triples that reached the inference graph first belong to an application: the
        // other candidates of the order group were already stated or claimed by an earlier one.
        const freshKeys = new Set(fresh.map((quad) => tripleKey(quad.s, quad.p, quad.o)));
        const claimed = new Set<string>();
        for (const record of pending) {
          const added: Quad[] = [];
          for (const quad of record.quads) {
            const key = tripleKey(quad.s, quad.p, quad.o);
            if (!freshKeys.has(key) || claimed.has(key)) continue;
            claimed.add(key);
            added.push(quad);
          }
          traceApplications.push({
            rule: record.rule.id,
            kind: record.rule.kind,
            layer,
            order,
            pass,
            once: record.rule.runOnce === true,
            focus: record.focus,
            added,
          });
        }
      }
    }
    return grew;
  };

  // Expected derived triples (SHACL 1.2 inference rules §3.8): for every non-deactivated property
  // shape whose path is a simple predicate in the layer's `sh:expectedPredicate` values, the value
  // nodes its `sh:values` expressions and `sh:defaultValue` add for each focus node become triples
  // `(f, p, v)` in the inference graph. Computed once per layer from the evaluation graph; the
  // caller deletes the ones no rule of the layer also inferred.
  const deriveExpected = (predicates: ReadonlySet<string>): readonly Quad[] => {
    if (predicates.size === 0) return [];
    const snapshot = current;
    const context = buildContext(
      indexQuads(snapshot),
      byId,
      shapes.closedTypes,
      options.queryPort,
      options.jsPort,
      failures,
      source,
      shapes.sparqlFunctions,
      shapes.jsFunctions,
      options.shapesQuads,
    );
    const host = nodeExprHost(context, 0);
    const added: Quad[] = [];
    const derive = (shape: Shape, focus: Term): void => {
      const path = shape.path;
      if (
        shape.deactivated === true ||
        path === undefined ||
        path.kind !== 'predicate' ||
        !predicates.has(path.iri) ||
        (shape.values === undefined && shape.defaultValue === undefined)
      ) {
        return;
      }
      const selected = evaluatePath(context.index, focus, path);
      const extra: Term[] = [];
      for (const expression of shape.values ?? []) {
        const outcome = evaluateNodeExpression(expression, focus, {}, host);
        if (!outcome.ok) {
          report(
            `sh:values on ${shape.id} was not evaluated: ${'failure' in outcome ? outcome.failure : outcome.blocked}`,
          );
          return;
        }
        extra.push(...outcome.nodes);
      }
      const derived =
        selected.length === 0 && extra.length === 0 && shape.defaultValue !== undefined
          ? [shape.defaultValue]
          : extra;
      const quads: Quad[] = derived.map((value) => ({
        s: focus,
        p: iri(path.iri),
        o: value,
      }));
      for (const fresh of addQuads(quads)) added.push(fresh);
    };
    const walk = (shape: Shape, focus: Term): void => {
      if (shape.deactivated === true) return;
      derive(shape, focus);
      for (const property of shape.properties) walk(property, focus);
    };
    for (const shape of shapes.shapes) {
      if (shape.deactivated === true) continue;
      const focusNodes = new Map<string, Term>();
      for (const node of targetNodes(context, shape)) focusNodes.set(termKey(node), node);
      for (const node of focusNodes.values()) walk(shape, node);
    }
    return added;
  };

  const layers = [...new Set(runnable.map((application) => application.rule.layer))].sort(
    (a, b) => a - b,
  );
  const ranOnce = new Set<string>();
  for (const layer of layers) {
    const inLayer = runnable.filter((application) => application.rule.layer === layer);
    const onceRules = inLayer.filter((application) => application.rule.runOnce === true);
    const iterating = inLayer.filter((application) => application.rule.runOnce !== true);
    const expected = new Set<string>();
    for (const application of inLayer) {
      for (const predicate of application.rule.expectedPredicates ?? []) expected.add(predicate);
    }
    layerRuleInferred = new Set<string>();
    const derived = deriveExpected(expected);
    if (trace) traceDerived.push(...derived);
    if (onceRules.length > 0) runIteration(onceRules, ranOnce, layer, null);
    if (iterating.length > 0) {
      let converged = false;
      for (let pass = 0; pass < MAX_RULE_PASSES; pass += 1) {
        if (!runIteration(iterating, ranOnce, layer, pass)) {
          converged = true;
          break;
        }
      }
      if (!converged) {
        report(`SHACL rules did not reach a fixpoint within ${String(MAX_RULE_PASSES)} passes`);
      }
    }
    // Derived triples leave the inference graph at the end of their layer unless a rule of the
    // layer also inferred them.
    for (const quad of derived) {
      const key = tripleKey(quad.s, quad.p, quad.o);
      if (layerRuleInferred.has(key)) continue;
      present.delete(key);
      inferredMap.delete(key);
      current = current.filter((existing) => tripleKey(existing.s, existing.p, existing.o) !== key);
    }
  }
  // Temporary triples (SHACL 1.2 inference rules §7): a triple whose reifier carries
  // `sh:tempTriple true` is deleted at the end of the inference process, together with the
  // reifier's annotations, after every rule saw it. All temporary triples are identified before
  // any is deleted, since several may share one reifier.
  const temporary = temporaryTriples([...inferredMap.values()]);
  if (trace) {
    for (const key of temporary.triples) {
      const quad = inferredMap.get(key);
      if (quad !== undefined) traceTemporary.push(quad);
    }
  }
  for (const key of temporary.triples) {
    present.delete(key);
    inferredMap.delete(key);
    current = current.filter((quad) => tripleKey(quad.s, quad.p, quad.o) !== key);
  }
  for (const [key, quad] of [...inferredMap.entries()]) {
    if (temporary.reifiers.has(termKey(quad.s)) || temporary.reifiers.has(termKey(quad.o))) {
      if (trace) traceTemporary.push(quad);
      inferredMap.delete(key);
      present.delete(key);
    }
  }

  return {
    inferred: [...inferredMap.values()],
    failures: [...failures].sort(codePointCompare),
    ...(trace
      ? {
          trace: {
            layers,
            applications: traceApplications,
            derived: traceDerived,
            temporary: traceTemporary,
          },
        }
      : {}),
  };
}

/**
 * Validates `data` against `shapes`.
 *
 * Pure: the same two values produce the same report, byte for byte. No clock, no environment, no
 * I/O — which is what makes the no-database acceptance path possible at all. The two injected
 * capabilities are the query port (`sh:sparql` constraints and `sh:Rules` SPARQL rules) and the
 * JavaScript port (`sh:js` constraints); without either, the checks that need it produce named
 * failures instead of silently passing.
 */
type ValidationOptions = {
  readonly conformanceDisallows?: readonly ShapeSeverity[];
  /** The query engine that executes `sh:sparql` constraints and `sh:Rules` SPARQL rules. */
  readonly queryPort?: QueryPort;
  /** The JavaScript runtime that executes `sh:js` constraints; without one they fail by name. */
  readonly jsPort?: JsPort;
  /**
   * The shapes graph quads `shapes` was read from, for the SHACL-JS §3.3.2 `$shapes` variable.
   * A `ShapesGraph` value carries the compiled shapes, not the triples they were read from, so a
   * caller that wants JavaScript to see `$shapes` hands those quads in here. Omitted, requests
   * carry no `shapes` and a host binds no `$shapes`; `SHACL.nodeConformsToShape` still works.
   */
  readonly shapesQuads?: readonly Quad[];
  /**
   * The non-deterministic inputs of the SPARQL node-expression functions, shared by the run.
   * Omitted, one deterministic source is used, so the report is reproducible.
   */
  readonly source?: SparqlSource;
};

export function validateShapes(
  data: readonly Quad[],
  shapes: ShapesGraph,
  options: ValidationOptions = {},
): ValidationReport {
  const byId = new Map<string, Shape>();
  const register = (shape: Shape): void => {
    if (byId.has(shape.id)) return;
    byId.set(shape.id, shape);
    for (const property of shape.properties) register(property);
  };
  for (const shape of shapes.shapes) register(shape);

  const failures: string[] = [];
  const fail = (message: string): void => {
    if (!failures.includes(message)) failures.push(message);
  };
  const entailments = shapes.entailments ?? [];
  const ruleSetKeys = new Set((shapes.ruleSets ?? []).map((set) => set.id));
  const supportedRegimes = new Set([ENT_SIMPLE, RDFS_ENTAILMENT, ENT_RULES, ENT_RULES_ENTAILMENT]);
  for (const regime of entailments) {
    if (supportedRegimes.has(regime) || ruleSetKeys.has(termKey(iri(regime)))) continue;
    fail(`sh:entailment regime ${regime} is not supported`);
  }
  const source = options.source ?? deterministicSparqlSource();
  let working: readonly Quad[] = data;
  if (entailments.includes(RDFS_ENTAILMENT)) {
    const closure = materializeRdfs(working);
    if (!closure.reachedFixpoint) fail('the RDFS closure did not reach a fixpoint');
    working = closure.quads;
  }
  // SHACL 1.2 inference rules under sh:entailment: `sh:Rules` (SHACL 1.0) and `sh:RulesEntailment`
  // execute every rule; a `sh:RuleSet` IRI executes that set's rules (and the sets it includes).
  // Naming both kinds at once means all rules, per §7.
  const everyRule = entailments.includes(ENT_RULES) || entailments.includes(ENT_RULES_ENTAILMENT);
  const namedSets = everyRule
    ? []
    : entailments.map((regime) => termKey(iri(regime))).filter((key) => ruleSetKeys.has(key));
  if (everyRule || namedSets.length > 0) {
    const execution = executeRules(working, shapes, {
      ...(options.queryPort === undefined ? {} : { queryPort: options.queryPort }),
      ...(options.jsPort === undefined ? {} : { jsPort: options.jsPort }),
      ...(options.shapesQuads === undefined ? {} : { shapesQuads: options.shapesQuads }),
      source,
      ...(namedSets.length === 0 ? {} : { ruleSet: namedSets }),
    });
    for (const message of execution.failures) fail(message);
    working = dedupeQuads([...working, ...execution.inferred]);
  }

  const index = indexQuads(working);
  const context = buildContext(
    index,
    byId,
    shapes.closedTypes,
    options.queryPort,
    options.jsPort,
    failures,
    source,
    shapes.sparqlFunctions,
    shapes.jsFunctions,
    options.shapesQuads,
  );

  // `sh:shape` in the data graph names the shape a node is validated against (SHACL 1.2).
  const shapeLinks = new Map<string, Term[]>();
  for (const quadruple of index.match({ p: iri(`${SHACL}shape`) })) {
    const key = termKey(quadruple.o);
    const existing = shapeLinks.get(key);
    if (existing === undefined) shapeLinks.set(key, [quadruple.s]);
    else existing.push(quadruple.s);
  }

  const results: ValidationResult[] = [];
  const focusCensus: Record<string, number> = {};
  for (const shape of shapes.shapes) {
    const linked = shapeLinks.get(shape.id) ?? [];
    // A shape with no target never starts a validation: it exists to be referenced by `sh:node` or
    // `sh:and`. Counting it in the census would report checks that do not run.
    if (shape.targets.length === 0 && linked.length === 0) continue;
    const selected = new Map<string, Term>();
    for (const node of targetNodes(context, shape)) selected.set(termKey(node), node);
    for (const node of linked) selected.set(termKey(node), node);
    const focus = [...selected.entries()]
      .sort((a, b) => codePointCompare(a[0], b[0]))
      .map(([, term]) => term);
    focusCensus[shape.id] = focus.length;
    for (const node of focus) results.push(...evaluateShape(context, shape, node, 0));
  }
  const ordered = [...results].sort(compareResults);
  const allowed = options.conformanceDisallows;
  const violates = (result: ValidationResult): boolean =>
    allowed !== undefined
      ? allowed.includes(result.severity)
      : result.severity !== 'Debug' && result.severity !== 'Trace';
  const conforms = failures.length === 0 && ordered.every((result) => !violates(result));
  return {
    conforms,
    results: ordered,
    ...(allowed === undefined ? {} : { conformanceDisallows: allowed }),
    focusCensus,
    ...(failures.length === 0 ? {} : { failures: [...failures].sort(codePointCompare) }),
  };
}

/** One standalone node-expression evaluation: the expression and the two graphs it reads. */
export type NodeExpressionRequest = {
  readonly expression: Term;
  readonly data: readonly Quad[];
  readonly shapes: readonly Quad[];
  readonly focusNode?: Term;
  readonly scope?: Readonly<Record<string, Term>>;
  readonly queryPort?: QueryPort;
  /** The JavaScript port a `sh:JSFunction` call from a function expression runs through. */
  readonly jsPort?: JsPort;
  /**
   * The non-deterministic inputs of the SPARQL functions. Omitted, one deterministic source is
   * used, so the same graphs answer the same result on every run.
   */
  readonly source?: SparqlSource;
};

/**
 * Evaluates a node expression written in `shapes`, with `data` as the focus graph.
 *
 * This is the entry a suite driver and a product surface share: the expression is read from the
 * shapes graph by `readNodeExpression`, the shapes graph is read by `readShapesGraph` so a
 * `filterShape` can refer to a shape declared anywhere in the file, and the evaluation runs
 * through the same `nodeExprHost` validation uses.
 */
export function evaluateStandaloneNodeExpression(request: NodeExpressionRequest): NodeExprOutcome {
  const shapesGraph = readShapesGraph(request.shapes);
  const byId = new Map<string, Shape>();
  const register = (shape: Shape): void => {
    if (byId.has(shape.id)) return;
    byId.set(shape.id, shape);
    for (const property of shape.properties) register(property);
  };
  for (const shape of shapesGraph.shapes) register(shape);
  const failures: string[] = [];
  const context = buildContext(
    indexQuads(request.data),
    byId,
    shapesGraph.closedTypes,
    request.queryPort,
    request.jsPort,
    failures,
    request.source ?? deterministicSparqlSource(),
    shapesGraph.sparqlFunctions,
    shapesGraph.jsFunctions,
    request.shapes,
  );
  const shapesIndex = indexQuads(request.shapes);
  const expression = readNodeExpression(
    shapesIndex,
    request.expression,
    readNodeExprFunctions(shapesIndex),
    declaredFunctionIds(shapesGraph.sparqlFunctions, shapesGraph.jsFunctions),
  );
  return evaluateNodeExpression(
    expression,
    request.focusNode,
    request.scope ?? {},
    nodeExprHost(context, 0),
  );
}

/**
 * The W3C comparison projection.
 *
 * A row is `focus|path|component|shape|severity|value`, with `path` empty when the result carries
 * none and `value` empty when it carries none. The suite's whitelist keeps `sh:resultSeverity` and
 * `sh:sourceShape`; an earlier version of this function dropped the shape, which made two reports
 * that disagreed about which shape failed compare equal — a false pass in exactly the mode the suite
 * exists to detect.
 *
 * A blank source shape is written as `_`. The suite compares graphs up to isomorphism and this layer
 * has no isomorphism engine, so naming a blank node's label would compare two labels that are only
 * equal when one engine produced both sides. The row therefore cannot distinguish one blank shape
 * from another, and that is stated rather than papered over.
 */
export type NormalizedReport = {
  readonly conforms: boolean;
  readonly rows: readonly string[];
};

export function shapeKeyForRow(id: string): string {
  return id.startsWith('B_:') ? '_' : id;
}

export function normalizeReportForFullCompliance(report: ValidationReport): NormalizedReport {
  const rows = report.results
    .map((result) =>
      [
        termKey(result.focusNode),
        result.resultPath ?? '',
        result.sourceConstraintComponent,
        shapeKeyForRow(result.sourceShape),
        result.severity,
        valueKey(result),
      ].join('|'),
    )
    .sort(codePointCompare);
  return { conforms: report.conforms, rows };
}

/**
 * Partial and full compliance, computed the way the W3C test suite defines them.
 *
 * `partial` compares the boolean. `full` compares the normalised rows as sets: an extra row in the
 * actual report is a failure and so is a missing one, which is the difference between "this
 * validator agrees" and "this validator found the same things".
 */
export type ComplianceVerdict = {
  readonly partial: boolean;
  readonly full: boolean;
  readonly missing: readonly string[];
  readonly unexpected: readonly string[];
};

/**
 * The suite's comparison rule for `sh:resultMessage`, which is asymmetric by design.
 *
 * > all triples with `sh:resultMessage` as subject need to be removed from the actual graph, except
 * > those with object `?object` for which the expected graph contains a triple
 * > `?any sh:resultMessage ?object`
 *
 * So a message on the actual side is kept only when the expected side contains that same message
 * anywhere; a message on the expected side is always kept. Applying the rule symmetrically would
 * fail `core/misc/message-001`, and dropping messages entirely — the first version — made that case
 * impossible rather than failing, which is why it appears here as a rule and not as an exclusion.
 */
function rowOf(result: ValidationResult, keepMessage: boolean): string {
  const base = [
    termKey(result.focusNode),
    result.resultPath ?? '',
    result.sourceConstraintComponent,
    shapeKeyForRow(result.sourceShape),
    result.severity,
    valueKey(result),
  ].join('|');
  if (!keepMessage || result.message === undefined) return base;
  return `${base}|${result.message}`;
}

export function compareReports(
  actual: ValidationReport,
  expected: ValidationReport,
): ComplianceVerdict {
  const expectedMessages = new Set(
    expected.results
      .map((result) => result.message)
      .filter((message): message is string => message !== undefined),
  );
  const actualRows = new Set(
    actual.results.map((result) => rowOf(result, expectedMessages.has(result.message ?? '\u0000'))),
  );
  const expectedRows = new Set(expected.results.map((result) => rowOf(result, true)));
  // A validation that could not run one of its checks is not the same report as one that ran all
  // of them with the same rows; failures enter the comparison as their own distinguishable rows.
  for (const failure of actual.failures ?? []) actualRows.add(`!failure|${failure}`);
  for (const failure of expected.failures ?? []) expectedRows.add(`!failure|${failure}`);
  const left = {
    conforms: actual.conforms,
    disallows: (actual.conformanceDisallows ?? []).join(','),
  };
  const right = {
    conforms: expected.conforms,
    disallows: (expected.conformanceDisallows ?? []).join(','),
  };
  const missing = [...expectedRows].filter((row) => !actualRows.has(row)).sort(codePointCompare);
  const unexpected = [...actualRows].filter((row) => !expectedRows.has(row)).sort(codePointCompare);
  return {
    partial: left.conforms === right.conforms && left.disallows === right.disallows,
    full: missing.length === 0 && unexpected.length === 0,
    missing,
    unexpected,
  };
}
