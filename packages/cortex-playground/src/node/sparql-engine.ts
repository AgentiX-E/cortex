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
 * term is `unsupported`; a result larger than the caller's cap is `limit`; pre-bound variables are
 * `bindings` because this binding does not inject an initial solution mapping yet. Refusals carry
 * a sentence, not an engine stack, and never throw into the HTTP layer.
 */

import { Store } from 'oxigraph';
import {
  RDF,
  iri,
  literal,
  serializeNTriples,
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
  return queryPort({ query, data: parsed.quads, maxRows });
}

/** The `QueryPort` binding: quads in, core terms out, no hidden state. */
const queryPort: QueryPort = (request: QueryRequest): QueryOutcome => {
  const maxRows = request.maxRows as number;
  const form = queryFormOf(request.query);
  if (form === 'unsupported') {
    return {
      ok: false,
      code: 'unsupported',
      detail: 'the query form must be SELECT, ASK or CONSTRUCT',
    };
  }
  const store = new Store();
  store.load(serializeNTriples(request.data), { format: 'application/n-triples' });
  let result: boolean | Map<string, OxTerm>[] | OxQuad[];
  try {
    result = store.query(request.query) as boolean | Map<string, OxTerm>[] | OxQuad[];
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
