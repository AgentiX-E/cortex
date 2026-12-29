/**
 * The ontology query port: the contract between the pure value layer and a SPARQL engine.
 *
 * `cortex-core` validates and projects graphs as values and never embeds a query runtime. A caller
 * that needs query execution -- SHACL-SPARQL constraints, a portal workbench, an evaluation
 * differential -- binds a {@link QueryPort} implementation (an embedded engine, a remote endpoint,
 * or a subprocess oracle) at its own edge. The contract lives here so the same request and refusal
 * shapes travel across every binding without the core taking a dependency on any of them.
 *
 * ## Refusals are values, not exceptions
 *
 * An engine that throws on a malformed query makes every caller wrap every call in try/catch and
 * invent its own error taxonomy. The port returns a {@link QueryRefusal} with a closed code and a
 * detail sentence instead: `syntax` for a query the engine cannot parse, `unsupported` for a result
 * kind or feature this binding does not implement, `limit` for a result over the caller's cap, and
 * `bindings` for pre-bound variables a binding cannot inject. A caller can then map a refusal to an
 * HTTP status or a report row without parsing an engine message.
 *
 * ## Bindings are not in the contract yet
 *
 * SHACL-SPARQL pre-binds `?this`, `?path` and `?value`. This revision carries plain queries only:
 * a binding that cannot inject an initial solution mapping would answer `bindings`, and no caller
 * needs one until SHACL-SPARQL validation is wired, so the contract stays smaller than a promise
 * it cannot keep.
 */

import type { Quad, Term } from './terms.js';

/** Why a query could not be answered, closed. */
type QueryRefusalCode = 'syntax' | 'unsupported' | 'limit';

/** One query request: the query text, the graph it runs over and the caller's row cap. */
export type QueryRequest = {
  readonly query: string;
  readonly data: readonly Quad[];
  /** Maximum rows/statements a caller accepts before the engine refuses with `limit`. */
  readonly maxRows?: number;
};

/** One SELECT row: variable name to term, absent keys for variables unbound in that row. */
export type QueryRow = Readonly<Record<string, Term>>;

/** A query answer: SELECT rows, an ASK boolean or CONSTRUCT quads. */
export type QueryAnswer =
  | {
      readonly ok: true;
      readonly kind: 'select';
      readonly variables: readonly string[];
      readonly rows: readonly QueryRow[];
    }
  | { readonly ok: true; readonly kind: 'ask'; readonly boolean: boolean }
  | { readonly ok: true; readonly kind: 'construct'; readonly quads: readonly Quad[] };

/** A query the binding refused, with a closed code and a sentence. */
export type QueryRefusal = {
  readonly ok: false;
  readonly code: QueryRefusalCode;
  readonly detail: string;
};

/** What a query call returns: an answer or a refusal. */
export type QueryOutcome = QueryAnswer | QueryRefusal;

/** The port: one synchronous call over a value graph. */
export type QueryPort = (request: QueryRequest) => QueryOutcome;
