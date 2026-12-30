/**
 * The embedded SPARQL engine adapter: Oxigraph behind the core `QueryPort` contract.
 *
 * ## Why an embedded engine instead of a host-supplied query service
 *
 * A portal that can only display graphs cannot answer a question over them. The playground is the
 * terminal host, so it carries the engine itself: `oxigraph` is one package with no transitive
 * dependencies and a WASM build, loaded only from the Node entry so the browser bundle stays
 * engine-free. `cortex-core` keeps the contract (`QueryPort`) and remains dependency-free; this
 * file is the binding that plugs the engine in.
 *
 * ## Result shapes are values
 *
 * Oxigraph returns an array of `Map` rows for SELECT, a boolean for ASK and an array of quads for
 * CONSTRUCT. The adapter projects each into the core term model with an explicit projection rather
 * than spreading an engine object through the HTTP surface: the response is plain JSON with core
 * term keys, so a test can pin it and a different engine can answer the same request identically.
 * Any term the projection does not know (a triple term from RDF 1.2) is refused as `unsupported`
 * rather than stringified into a lie.
 *
 * ## Limits and refusals
 *
 * A malformed query is a `syntax` refusal; an unknown query form (DESCRIBE) or an unprojectable
 * term is `unsupported`; a result larger than the caller's cap is `limit`; `bindings` refuses a
 * pre-binding this binding cannot inject. Refusals carry a sentence, not an engine stack, and never
 * throw into the HTTP layer.
 *
 * ## Pre-binding without an engine-side initial mapping
 *
 * Oxigraph's JavaScript API executes a query text with no initial solution mapping. Pre-bindings
 * are therefore injected as one marker triple per bound variable (`<urn:cortex:prebound:token>
 * <urn:cortex:prebound:this> <focus>`), joined into the query's WHERE group with a pattern that
 * names the bound variable. Because the triple is loaded in the same N-Triples document as the data
 * graph, a blank-node focus keeps its identity, and the join works for IRIs, blank nodes and
 * literals alike -- a `VALUES` clause cannot bind a blank node in Oxigraph (`expected UNDEF`), so
 * the marker is not a shortcut but the form that covers every node kind.
 */

import { Store } from 'oxigraph';
import {
  RDF,
  iri,
  literal,
  tripleTerm,
  type Iri,
  type Quad,
  type QueryAnswer,
  type QueryOutcome,
  type QueryPort,
  type QueryRefusal,
  type QueryRequest,
  type QueryRow,
  type Term,
} from '@agentix-e/cortex-core/ontology';

const RDF_LANG_STRING = `${RDF}langString`;
const PREBOUND_NS = 'urn:cortex:prebound:';
const PREBOUND_SUBJECT = `${PREBOUND_NS}token`;
const PREBOUND_VAR = '__cortex_prebound';
const RDF_DIR_LANG_STRING = `${RDF}dirLangString`;
const DEFAULT_MAX_ROWS = 500;

/** The RDF syntax names the workbench accepts for a data graph. */
export const SPARQL_DATA_FORMATS = ['turtle', 'ntriples', 'nquads', 'trig'] as const;

/** One accepted data-graph syntax. */
export type SparqlDataFormat = (typeof SPARQL_DATA_FORMATS)[number];

const ENGINE_FORMAT: Readonly<Record<SparqlDataFormat, string>> = {
  turtle: 'text/turtle',
  ntriples: 'application/n-triples',
  nquads: 'application/n-quads',
  trig: 'application/trig',
};

type OxTerm = {
  readonly termType: string;
  readonly value: string;
  readonly language?: string;
  readonly direction?: string;
  readonly datatype: { readonly value: string };
  readonly subject: OxTerm;
  readonly predicate: OxTerm;
  readonly object: OxTerm;
};

type OxQuad = { readonly subject: OxTerm; readonly predicate: OxTerm; readonly object: OxTerm };

/** A query form read from the statement text: the first keyword outside prefix declarations. */
type QueryForm = 'select' | 'ask' | 'construct' | 'unsupported';

function queryFormOf(query: string): QueryForm {
  const withoutComments = query.replace(/#[^\n]*/g, ' ');
  const match = /\b(SELECT|ASK|CONSTRUCT|DESCRIBE)\b/i.exec(withoutComments);
  if (match === null) return 'unsupported';
  const keyword = match[1]?.toUpperCase();
  if (keyword === 'SELECT') return 'select';
  if (keyword === 'ASK') return 'ask';
  if (keyword === 'CONSTRUCT') return 'construct';
  return 'unsupported';
}

/** Split the projection clause of a SELECT on top-level commas and spaces. */
function selectVariablesOf(query: string): readonly string[] | null {
  const withoutComments = query.replace(/#[^\n]*/g, ' ');
  // `queryFormOf` has already matched SELECT on the same comment-stripped text, so the match exists.
  const selectAt = /\bSELECT\b/i.exec(withoutComments) as RegExpExecArray;
  const rest = withoutComments.slice(selectAt.index + selectAt[0].length);
  const whereAt = /\bWHERE\b/i.exec(rest);
  const clause = whereAt === null ? rest.slice(0, rest.indexOf('{')) : rest.slice(0, whereAt.index);
  const trimmed = clause.replace(/^\s*(?:DISTINCT|REDUCED)\b/i, '').trim();
  if (trimmed.startsWith('*')) return null;
  const tokens: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of trimmed) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
      if (current !== '') tokens.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current !== '') tokens.push(current);
  // Every projection token is either a bare variable or `(expr AS ?name)`; the variable it binds
  // is the last sigil-prefixed name in the token. The query ran before this projection is read, so
  // the engine has already rejected a malformed projection clause.
  return tokens.map(
    (token) =>
      (/[$?]([A-Za-z_][A-Za-z0-9_]*)\s*\)?\s*$/.exec(token) as RegExpExecArray)[1] as string,
  );
}

function termOf(term: OxTerm): Term {
  if (term.termType === 'NamedNode') return iri(term.value);
  if (term.termType === 'BlankNode') return { kind: 'blank', label: term.value };
  if (term.termType === 'Quad') {
    return tripleTerm(termOf(term.subject), termOf(term.predicate) as Iri, termOf(term.object));
  }
  // The only remaining RDF/JS term kind Oxigraph binds in a solution is Literal.
  const direction = term.direction;
  if (term.language !== undefined && term.language !== '') {
    if (direction === 'ltr' || direction === 'rtl') {
      return {
        kind: 'literal',
        value: term.value,
        datatype: RDF_DIR_LANG_STRING,
        language: term.language.toLowerCase(),
        direction,
      };
    }
    return {
      kind: 'literal',
      value: term.value,
      datatype: RDF_LANG_STRING,
      language: term.language.toLowerCase(),
    };
  }
  return literal(term.value, term.datatype.value);
}

function coreQuadOf(raw: OxQuad): Quad {
  return Object.freeze({
    s: termOf(raw.subject),
    p: termOf(raw.predicate),
    o: termOf(raw.object),
  });
}

function freezeRow(raw: Map<string, OxTerm>): QueryRow {
  const row: Record<string, Term> = {};
  for (const [name, value] of raw) row[name] = termOf(value);
  return Object.freeze(row);
}

/**
 * Turn one engine result into a core answer, refusing a form this contract does not carry and a
 * result over the row cap.
 */
function projectAnswer(
  form: Exclude<QueryForm, 'unsupported'>,
  query: string,
  result: boolean | Map<string, OxTerm>[] | OxQuad[],
  maxRows: number,
): QueryOutcome {
  if (form === 'ask') {
    return { ok: true, kind: 'ask', boolean: result as boolean };
  }
  if (form === 'select') {
    const rawRows = result as Map<string, OxTerm>[];
    if (rawRows.length > maxRows) {
      return {
        ok: false,
        code: 'limit',
        detail: `query returned more than ${String(maxRows)} rows`,
      };
    }
    const rows = rawRows.map(freezeRow);
    const declared = selectVariablesOf(query);
    const variables =
      declared !== null
        ? declared
        : [...new Set(rows.flatMap((row) => Object.keys(row)))].sort(
            (a, b) => Number(a > b) - Number(a < b),
          );
    return { ok: true, kind: 'select', variables, rows };
  }
  const rawQuads = result as OxQuad[];
  if (rawQuads.length > maxRows) {
    return {
      ok: false,
      code: 'limit',
      detail: `construct returned more than ${String(maxRows)} statements`,
    };
  }
  return { ok: true, kind: 'construct', quads: rawQuads.map(coreQuadOf) };
}

/**
 * Parse RDF text into core quads through an embedded store. A load error is a data-graph refusal
 * rather than an exception; the store is discarded and the quads are values.
 */
function quadsOfRdfText(
  data: string,
  format: SparqlDataFormat,
): { readonly ok: true; readonly quads: readonly Quad[] } | QueryRefusal {
  if (data.trim() === '') return { ok: true, quads: [] };
  const store = new Store();
  try {
    store.load(data, { format: ENGINE_FORMAT[format] });
  } catch (error) {
    return { ok: false, code: 'syntax', detail: `data graph: ${(error as Error).message}` };
  }
  const quads = (store.match() as unknown as OxQuad[]).map(coreQuadOf);
  return { ok: true, quads };
}

/**
 * Run one SPARQL query over RDF text: parse the data graph, then answer through the `QueryPort`
 * binding so the workbench exercises the same contract a host would call.
 */
export function sparqlOverText(
  query: string,
  data: string,
  format: SparqlDataFormat,
  maxRows: number = DEFAULT_MAX_ROWS,
): QueryOutcome {
  const parsed = quadsOfRdfText(data, format);
  if (!parsed.ok) return parsed;
  return sparqlQueryPort({ query, data: parsed.quads, maxRows });
}

type Prepared = { readonly ok: true; readonly query: string; readonly quads: readonly Quad[] };

/**
 * Every group graph pattern's opening brace, in source order, skipping literals, comments and IRIs.
 *
 * Pre-binding reaches every basic graph pattern in the query, subqueries included (SHACL-SPARQL
 * appendix A replaces each pattern with a join against the pre-binding), so the join has to be
 * injected into every group rather than only into the outermost one. The braces of a subselect --
 * `{ SELECT ... }` -- are not a group that can hold a triple pattern (the SPARQL grammar allows a
 * subselect to be the only element of its braces), so they are skipped; the subselect's own WHERE
 * group carries the join. When the query writes `WHERE`, only braces after that keyword count, so
 * a `CONSTRUCT` template is never touched.
 */
function groupBracesOf(query: string): readonly number[] {
  const braces: number[] = [];
  let whereAt = -1;
  let i = 0;
  const word = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
  const tripleDouble = '"'.repeat(3);
  const tripleSingle = "'".repeat(3);
  while (i < query.length) {
    const ch = query[i] as string;
    if (ch === '#') {
      const newline = query.indexOf('\n', i);
      i = newline === -1 ? query.length : newline;
      continue;
    }
    if (query.startsWith(tripleDouble, i) || query.startsWith(tripleSingle, i)) {
      const quote = query.slice(i, i + 3);
      const end = query.indexOf(quote, i + 3);
      i = end === -1 ? query.length : end + 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i += 1;
      while (i < query.length && query[i] !== ch) {
        if (query[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '<') {
      const match = /^<[^<>\s"{}|^`\\]*>/.exec(query.slice(i));
      if (match !== null) {
        i += match[0].length;
        continue;
      }
    }
    if (
      query.slice(i, i + 5).toUpperCase() === 'WHERE' &&
      !word(query[i - 1]) &&
      !word(query[i + 5])
    ) {
      if (whereAt === -1) whereAt = i;
      i += 5;
      continue;
    }
    if (ch === '{') braces.push(i);
    i += 1;
  }
  const afterWhere = whereAt === -1 ? braces : braces.filter((at) => at > whereAt);
  return afterWhere.filter((at) => !/^\{\s*SELECT\b/i.test(query.slice(at)));
}

/**
 * Inject pre-bound variables as marker triples joined into the query's WHERE group.
 *
 * Refuses `bindings` when a binding name is not a valid SPARQL variable, when the query uses the
 * reserved marker variable, or when no group pattern exists to carry the join.
 */
export function injectBindings(
  query: string,
  bindings: Readonly<Record<string, Term>>,
  data: readonly Quad[],
): Prepared | QueryRefusal {
  const names = Object.keys(bindings).sort();
  if (names.length === 0) return { ok: true, query, quads: data };
  if (query.includes(PREBOUND_VAR)) {
    return {
      ok: false,
      code: 'bindings',
      detail: `the query uses the reserved variable name ${PREBOUND_VAR}`,
    };
  }
  const extra: Quad[] = [];
  const patterns: string[] = [];
  for (const name of names) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      return {
        ok: false,
        code: 'bindings',
        detail: `binding name ${JSON.stringify(name)} is not a SPARQL variable`,
      };
    }
    const term = bindings[name] as Term;
    extra.push({
      s: iri(PREBOUND_SUBJECT),
      p: iri(`${PREBOUND_NS}${name}`),
      o: term,
    });
    patterns.push(`?${PREBOUND_VAR} <${PREBOUND_NS}${name}> ?${name} .`);
  }
  const braces = groupBracesOf(query);
  if (braces.length === 0) {
    return {
      ok: false,
      code: 'bindings',
      detail: 'the query has no group pattern to carry pre-bindings',
    };
  }
  // Insert from the end so every earlier offset stays valid.
  let rewritten = query;
  for (const brace of [...braces].reverse()) {
    rewritten = `${rewritten.slice(0, brace + 1)} ${patterns.join(' ')} ${rewritten.slice(brace + 1)}`;
  }
  return { ok: true, query: rewritten, quads: [...data, ...extra] };
}

/** A core term as the RDF/JS-shaped value Oxigraph's `Store#add` accepts. */
function oxValueOf(term: Term): Record<string, unknown> {
  if (term.kind === 'iri') return { termType: 'NamedNode', value: term.value };
  if (term.kind === 'blank') return { termType: 'BlankNode', value: term.label };
  if (term.kind === 'triple') {
    return {
      termType: 'Quad',
      value: '',
      subject: oxValueOf(term.subject),
      predicate: { termType: 'NamedNode', value: term.predicate.value },
      object: oxValueOf(term.object),
      graph: { termType: 'DefaultGraph', value: '' },
    };
  }
  return {
    termType: 'Literal',
    value: term.value,
    language: term.language ?? '',
    direction: term.direction ?? '',
    datatype: { termType: 'NamedNode', value: term.datatype },
  };
}

const DEFAULT_GRAPH = { termType: 'DefaultGraph', value: '' } as const;
/** The named graph holding the base graph of a SHACL 1.2 SPARQL rule query. */
const BASE_GRAPH = { termType: 'NamedNode', value: 'urn:graph:base' } as const;

/**
 * Load quads into a store without a text round trip.
 *
 * `Store#load` parses N-Triples and scopes blank nodes to the load, minting fresh labels, so a
 * blank node written out and read back would lose its identity. Adding quads directly keeps every
 * blank node label exactly as the caller wrote it, which a rule engine that feeds derived triples
 * back into the next query depends on.
 */
function addQuads(
  store: Store,
  quads: readonly Quad[],
  graph: { readonly termType: string; readonly value: string } = DEFAULT_GRAPH,
): void {
  for (const quad of quads) {
    store.add({
      subject: oxValueOf(quad.s),
      predicate: oxValueOf(quad.p),
      object: oxValueOf(quad.o),
      graph,
    } as never);
  }
}

/** The `QueryPort` binding: quads in, core terms out, no hidden state. */
export const sparqlQueryPort: QueryPort = (request: QueryRequest): QueryOutcome => {
  const maxRows = request.maxRows ?? DEFAULT_MAX_ROWS;
  const form = queryFormOf(request.query);
  if (form === 'unsupported') {
    return {
      ok: false,
      code: 'unsupported',
      detail: 'the query form must be SELECT, ASK or CONSTRUCT',
    };
  }
  const prepared =
    request.bindings === undefined
      ? ({ ok: true, query: request.query, quads: request.data } as Prepared)
      : injectBindings(request.query, request.bindings, request.data);
  if (!prepared.ok) return prepared;
  const store = new Store();
  addQuads(store, prepared.quads);
  // A SHACL 1.2 SPARQL rule query sees the evaluation graph as the default graph and the base
  // graph as the named graph `urn:graph:base`; adding base quads to that graph is what makes
  // `GRAPH <urn:graph:base> { ... }` answer over the assertions alone.
  if (request.base !== undefined) addQuads(store, request.base, BASE_GRAPH);
  let result: boolean | Map<string, OxTerm>[] | OxQuad[];
  try {
    result = store.query(prepared.query) as boolean | Map<string, OxTerm>[] | OxQuad[];
  } catch (error) {
    return { ok: false, code: 'syntax', detail: (error as Error).message };
  }
  return projectAnswer(form as Exclude<QueryForm, 'unsupported'>, request.query, result, maxRows);
};

/** Project an answer into the JSON shape the HTTP route returns (terms as core term keys). */
export function answerJson(answer: QueryAnswer): Record<string, unknown> {
  if (answer.kind === 'ask') return { kind: 'ask', boolean: answer.boolean };
  if (answer.kind === 'construct') {
    return {
      kind: 'construct',
      count: answer.quads.length,
      quads: answer.quads.map((quad) => ({
        s: termJson(quad.s),
        p: termJson(quad.p),
        o: termJson(quad.o),
      })),
    };
  }
  return {
    kind: 'select',
    variables: answer.variables,
    rows: answer.rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([name, term]) => [name, termJson(term)])),
    ),
  };
}

function termJson(term: Term): Record<string, string> {
  if (term.kind === 'iri') return { kind: 'iri', value: term.value };
  if (term.kind === 'blank') return { kind: 'blank', label: term.label };
  if (term.kind === 'triple') {
    return {
      kind: 'triple',
      subject: JSON.stringify(termJson(term.subject)),
      predicate: term.predicate.value,
      object: JSON.stringify(termJson(term.object)),
    };
  }
  const out: Record<string, string> = { kind: 'literal', value: term.value };
  out['datatype'] = term.datatype;
  if (term.language !== undefined) out['language'] = term.language;
  if (term.direction !== undefined) out['direction'] = term.direction;
  return out;
}
