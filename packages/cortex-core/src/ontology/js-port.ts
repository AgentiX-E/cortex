/**
 * The JavaScript execution port: the contract between the pure validation layer and a JavaScript
 * runtime (SHACL-JS constraints, `sh:js`, JavaScript-based custom constraint components,
 * `sh:JSValidator`, JavaScript-based custom targets, `sh:JSTarget` / `sh:JSTargetType`, and
 * JavaScript rules, `sh:JSRule`).
 *
 * `cortex-core` reads a shapes graph as values and never executes JavaScript. A caller that wants
 * `sh:js` constraints, `sh:JSValidator` validators or JavaScript targets to run binds a
 * {@link JsPort} implementation at its own
 * edge — a browser page with a sandboxed evaluator, a Node process with `vm`, or a test harness —
 * and the core decides what the shapes graph says and what the returned value means to a report or
 * a focus set. That split is the same one {@link QueryPort} draws for SPARQL: the layer that owns
 * the specification semantics keeps no runtime dependency on any engine.
 *
 * ## What crosses the port
 *
 * A {@link JsRequest} names the function (`sh:jsFunctionName`), the script URLs to evaluate first
 * (the `sh:jsLibrary` closure, dependencies before their dependants, each URL once, cycles already
 * refused by the reader), the SHACL-JS parameter mapping without the `$` sigil, and the data graph
 * the specification's functions read through `$data`. The host maps those terms into its own
 * SHACL-JS term objects and calls the function; §5 matches each variable name in the mapping to
 * the parameter `$name`, so a signature declares what it reads (`function validate($this,
 * $value)`, `function hasMaxLength($value, $maxLength)`, `function target($country)`). `purpose`
 * says which mechanism makes the call: a `constraint` call answers with the §6.3 result tree, a
 * `target` call with the node array §10 defines, a `rule` call with the §9.2 triple list.
 *
 * ## What comes back
 *
 * A {@link JsResult} is the closed tree the specification actually reads. For a `constraint` call
 * it is the §6.3 result mapping: a boolean, a string, an object with the three fields the note
 * defines (`message`, `value`, `path`), an array of results, or `other`. For a `target` call it is
 * `nodes`: the RDF terms of the array the function returned. For a `rule` call it is `triples`:
 * the §9.2 members — either a three-element array or an object with the fields `subject`,
 * `predicate` and `object` — already normalised by the host into `[subject, predicate, object]`
 * tuples. Nothing else has a meaning, so the tree says so rather than leaving the caller to guess
 * which JavaScript values matter. A value of one purpose handed to another (a node list to a
 * constraint, a boolean to a target, a result tree to a rule) is refused by name. An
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
   * (answer with `triples`).
   */
  readonly purpose: 'constraint' | 'target' | 'rule';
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
   * `this` the focus node for a rule (`{}` for a global rule, which has no focus node). A
   * `sh:JSValidator` call adds the component's parameter values by local name, and the §7.3 path
   * mapping replaces `value` with `path`, the shape's `sh:path` term. A host passes each term as
   * its SHACL-JS term object (`$this`, `$value`, `$maxLength`, `$country`).
   */
  readonly bindings: Readonly<Record<string, Term>>;
  /** The data graph a function reads through `$data`, as the note's §6.1 example does. */
  readonly data: readonly Quad[];
};

/**
 * The return value of a SHACL-JS function, as the closed tree the specification reads.
 *
 * `object.value` and `object.path` are already RDF terms: the host converts its SHACL-JS term
 * objects into the core's `Term`. `path` is only read for a node shape, as the note requires.
 * `nodes` is the array of RDF terms a `sh:JSTarget`/`sh:JSTargetType` function returns (§10) and
 * `triples` the list a `sh:JSRule` function returns (§9); each is meaningful only for its own
 * purpose, and a call of another purpose that returns it is a named failure. The kernel still
 * checks every returned triple for RDF well-formedness (an IRI or blank node subject, an IRI
 * predicate) because the port carries terms, not promises.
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
  | { readonly kind: 'other' };

/** What a call returns: a result tree or a refusal. */
export type JsOutcome =
  | { readonly ok: true; readonly value: JsResult }
  | { readonly ok: false; readonly code: JsRefusalCode; readonly detail: string };

/** Evaluates one SHACL-JS function call. */
export type JsPort = (request: JsRequest) => JsOutcome;
