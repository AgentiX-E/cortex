/**
 * The JavaScript execution port: the contract between the pure validation layer and a JavaScript
 * runtime (SHACL-JS constraints, `sh:js`).
 *
 * `cortex-core` reads a shapes graph as values and never executes JavaScript. A caller that wants
 * `sh:js` constraints to run binds a {@link JsPort} implementation at its own edge — a browser page
 * with a sandboxed evaluator, a Node process with `vm`, or a test harness — and the core decides
 * what the shapes graph says and what the returned value means to a report. That split is the same
 * one {@link QueryPort} draws for SPARQL: the layer that owns the specification semantics keeps no
 * runtime dependency on any engine.
 *
 * ## What crosses the port
 *
 * A {@link JsRequest} names the function (`sh:jsFunctionName`), the script URLs to evaluate first
 * (the `sh:jsLibrary` closure, dependencies before their dependants, each URL once, cycles already
 * refused by the reader), and the SHACL-JS parameter mapping without the `$` sigil (`this`, `value`).
 * The host maps those terms into its own SHACL-JS term objects and calls the function; the
 * specification's own signature is `function validate($this, $value)`.
 *
 * ## What comes back
 *
 * A {@link JsResult} is the closed tree the specification's result mapping (§6.3) actually reads:
 * a boolean, a string, an object with the three fields the note defines (`message`, `value`,
 * `path`), an array of results, or `other`. Nothing else has a meaning in a validation report, so
 * the tree says so rather than leaving the caller to guess which JavaScript values matter. An
 * exception, a missing function, an unloadable library or an unsupported runtime is a
 * {@link JsRefusal} with a closed code and a detail sentence, never a thrown error: the validator
 * turns it into a named failure so the report cannot silently pass a check that did not run.
 */

import type { Term } from './terms.js';

/** Why a JavaScript call could not answer, closed. */
type JsRefusalCode = 'library' | 'function' | 'exception' | 'unsupported';

/** One call request: the function, its libraries in execution order and the `$`-less bindings. */
export type JsRequest = {
  /** The value of `sh:jsFunctionName`, without a `$` sigil. */
  readonly functionName: string;
  /**
   * Script URLs of the `sh:jsLibrary` closure in execution order: a library's dependencies come
   * before the library itself, and a URL appears once even when two library nodes name it. An
   * empty array is a shape whose libraries declare no `sh:jsLibraryURL`.
   */
  readonly libraries: readonly string[];
  /**
   * The SHACL-JS parameter mapping, keyed without the `$` sigil: `this` is the focus node, `value`
   * the current value node. A host passes each term as its SHACL-JS term object (`$this`, `$value`).
   */
  readonly bindings: Readonly<Record<string, Term>>;
};

/**
 * The return value of a SHACL-JS validator function, as the closed tree §6.3 maps to results.
 *
 * `object.value` and `object.path` are already RDF terms: the host converts its SHACL-JS term
 * objects into the core's `Term`. `path` is only read for a node shape, as the note requires.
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
  | { readonly kind: 'other' };

/** What a call returns: a result tree or a refusal. */
export type JsOutcome =
  | { readonly ok: true; readonly value: JsResult }
  | { readonly ok: false; readonly code: JsRefusalCode; readonly detail: string };

/** Evaluates one SHACL-JS function call. */
export type JsPort = (request: JsRequest) => JsOutcome;
