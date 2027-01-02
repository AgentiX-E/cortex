/**
 * The JavaScript execution port: the contract between the pure validation layer and a JavaScript
 * runtime (SHACL-JS constraints, `sh:js`, JavaScript-based custom constraint components,
 * `sh:JSValidator`, JavaScript-based custom targets, `sh:JSTarget` / `sh:JSTargetType`,
 * JavaScript rules, `sh:JSRule`, and JavaScript functions, `sh:JSFunction`).
 *
 * `cortex-core` reads a shapes graph as values and never executes JavaScript. A caller that wants
 * `sh:js` constraints, `sh:JSValidator` validators, JavaScript targets, JavaScript rules or
 * `sh:JSFunction` functions to run binds a {@link JsPort} implementation at its own
 * edge — a browser page with a sandboxed evaluator, a Node process with `vm`, or a test harness —
 * and the core decides what the shapes graph says and what the returned value means to a report,
 * a focus set, an inference or a function result. That split is the same one {@link QueryPort}
 * draws for SPARQL: the layer that owns the specification semantics keeps no runtime dependency on
 * any engine.
 *
 * ## What crosses the port
 *
 * A {@link JsRequest} names the function (`sh:jsFunctionName`), the script URLs to evaluate first
 * (the `sh:jsLibrary` closure, dependencies before their dependants, each URL once, cycles already
 * refused by the reader), the SHACL-JS parameter mapping without the `$` sigil, the data graph
 * the specification's functions read through `$data`, and — for a validation-time call where the
 * caller handed the shapes quads in — the shapes graph the validation reads through `$shapes`
 * (§3.3.2), plus the §3.4 `SHACL.nodeConformsToShape(node, shape)` entry point. The host maps
 * those terms into its own
 * SHACL-JS term objects and calls the function; §5 matches each variable name in the mapping to
 * the parameter `$name`, so a signature declares what it reads (`function validate($this,
 * $value)`, `function hasMaxLength($value, $maxLength)`, `function target($country)`,
 * `function square($number)`). `purpose` says which mechanism makes the call: a `constraint` call
 * answers with the §6.3 result tree, a `target` call with the node array §10 defines, a `rule`
 * call with the §9.2 triple list, a `function` call with the JavaScript value §8.2 converts.
 *
 * ## What comes back
 *
 * A {@link JsResult} is the closed tree the specification actually reads. For a `constraint` call
 * it is the §6.3 result mapping: a boolean, a string, an object with the three fields the note
 * defines (`message`, `value`, `path`), an array of results, or `other`. For a `target` call it is
 * `nodes`: the RDF terms of the array the function returned. For a `rule` call it is `triples`:
 * the §9.2 members — either a three-element array or an object with the fields `subject`,
 * `predicate` and `object` — already normalised by the host into `[subject, predicate, object]`
 * tuples. For a `function` call it is the value the note's §8.2 casts: `string` for a JavaScript
 * String, `term` for an Object representing an RDF node, `number` for a JavaScript Number,
 * `boolean` for a Boolean; anything else is the §8.2 "Otherwise: return no result". Nothing else
 * has a meaning, so the tree says so rather than leaving the caller to guess which JavaScript
 * values matter. A value of one purpose handed to another (a node list to a constraint, a boolean
 * to a target, a result tree to a rule, a bare term to a constraint) is refused by name. An
 * exception, a missing function, an unloadable library or an unsupported runtime is a refusal with
 * a closed code and a detail sentence, never a thrown error: the validator turns it into a named
 * failure so the report cannot silently pass a check that did not run.
 */

import type { Quad, Term } from './terms.js';

/** Why a JavaScript call could not answer, closed. */
type JsRefusalCode = 'library' | 'function' | 'exception' | 'unsupported';

/** One call request: the function, its libraries, its bindings and the data graph `$data`. */
export type JsRequest = {
  /**
   * Which SHACL-JS mechanism makes the call: `constraint` for a `sh:js` constraint or a
   * `sh:JSValidator` custom component's validator (answer with the §6.3 result tree), `target`
   * for a `sh:JSTarget` or `sh:JSTargetType` (answer with `nodes`), `rule` for a `sh:JSRule`
   * (answer with `triples`), `function` for a `sh:JSFunction` (answer with the §8.2 JavaScript
   * value: `string`, `term`, `number` or `boolean`).
   */
  readonly purpose: 'constraint' | 'target' | 'rule' | 'function';
  /** The value of `sh:jsFunctionName`, without a `$` sigil. */
  readonly functionName: string;
  /**
   * Script URLs of the `sh:jsLibrary` closure in execution order: a library's dependencies come
   * before the library itself, and a URL appears once even when two library nodes name it. An
   * empty array is a shape whose libraries declare no `sh:jsLibraryURL`.
   */
  readonly libraries: readonly string[];
  /**
   * The SHACL-JS parameter mapping, keyed without the `$` sigil: `this` is the focus node and
   * `value` the current value node for a constraint (`sh:js`, or a `sh:JSValidator` call), the
   * target type's parameter values by local name for a target (`{}` for a plain `sh:JSTarget`),
   * `this` the focus node for a rule (`{}` for a global rule, which has no focus node), the
   * function's parameter values by local name for a `sh:JSFunction` (`{}` for a parameterless
   * function). A `sh:JSValidator` call adds the component's parameter values by local name, and
   * the §7.3 path mapping replaces `value` with `path`, the shape's `sh:path` term. A host passes
   * each term as its SHACL-JS term object (`$this`, `$value`, `$maxLength`, `$country`,
   * `$number`).
   */
  readonly bindings: Readonly<Record<string, Term>>;
  /** The data graph a function reads through `$data`, as the note's §6.1 example does. */
  readonly data: readonly Quad[];
  /**
   * The shapes graph the validation is reading, as quads, for the §3.3.2 `$shapes` variable.
   *
   * Present for a validation-time call (`constraint`, `target`, `rule`) when the caller handed the
   * shapes quads to `validateShapes` or `executeRules`; absent for a `function` call, where §8.2
   * makes `$shapes` undefined, and absent when the caller validated against a `ShapesGraph` value
   * that kept no source quads. A host binds `$shapes` as a Graph object only when this field is
   * present and the purpose is not `function`; it must not invent an empty graph.
   */
  readonly shapes?: readonly Quad[];
  /**
   * The §3.4 `SHACL.nodeConformsToShape(node, shape)` entry point: whether `node` conforms to
   * `shape` under the same shapes graph and data graph this call is validating.
   *
   * Present for every call a validation makes — a constraint, a custom validator, a target, a
   * rule, and a `sh:JSFunction` invoked from a node expression inside a validation — because the
   * note makes the function mandatory on a processor and names `sh:NotConstraintComponent` as the
   * component that needs to spawn a nested validation. Absent for a standalone
   * {@link callJsFunction} call that has no validation behind it; a host must then answer that the
   * function is unavailable rather than return `false`. The callback throws when `shape` is not a
   * shape of the graph and when nesting exceeds the core's bound, so a script cannot silently
   * loop; the host surfaces the throw as its `exception` refusal.
   */
  readonly conformsToShape?: (node: Term, shape: Term) => boolean;
};

/**
 * The return value of a SHACL-JS function, as the closed tree the specification reads.
 *
 * `object.value` and `object.path` are already RDF terms: the host converts its SHACL-JS term
 * objects into the core's `Term`. `path` is only read for a node shape, as the note requires.
 * `nodes` is the array of RDF terms a `sh:JSTarget`/`sh:JSTargetType` function returns (§10) and
 * `triples` the list a `sh:JSRule` function returns (§9); each is meaningful only for its own
 * purpose, and a call of another purpose that returns it is a named failure. `term` is an Object
 * the `sh:JSFunction` returned that already is an RDF node (§8.2 "If R is an Object representing
 * an RDF node: return R") and `number` a JavaScript Number, which §8.2 casts to `sh:returnType`
 * or `xsd:decimal` — both are meaningful only for a `function` call, and a constraint call that
 * receives one is a named failure. The kernel still checks every returned triple for RDF
 * well-formedness (an IRI or blank node subject, an IRI predicate) because the port carries terms,
 * not promises.
 */
export type JsResult =
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'string'; readonly value: string }
  | {
      readonly kind: 'object';
      readonly message?: string;
      readonly value?: Term;
      readonly path?: Term;
    }
  | { readonly kind: 'array'; readonly items: readonly JsResult[] }
  | { readonly kind: 'nodes'; readonly nodes: readonly Term[] }
  | {
      readonly kind: 'triples';
      readonly triples: readonly (readonly [Term, Term, Term])[];
    }
  | { readonly kind: 'term'; readonly term: Term }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'other' };

/** What a call returns: a result tree or a refusal. */
export type JsOutcome =
  | { readonly ok: true; readonly value: JsResult }
  | { readonly ok: false; readonly code: JsRefusalCode; readonly detail: string };

/** Evaluates one SHACL-JS function call. */
export type JsPort = (request: JsRequest) => JsOutcome;
