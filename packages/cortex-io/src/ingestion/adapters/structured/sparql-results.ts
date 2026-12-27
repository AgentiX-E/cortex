/**
 * SPARQL query results: one term model and one chunk shape for four W3C result syntaxes.
 *
 * ## Why four syntaxes share a module
 *
 * SPARQL Results XML (`srx`), JSON (`srj`), CSV (`sparql-csv`) and TSV (`sparql-tsv`) are four
 * serialisations of one value — a result set, either a table of variable bindings or a single
 * boolean. A downstream table consumer should not have to know which syntax it came from, so
 * every decoder projects into the same two chunk kinds: a `head` block naming the variables
 * (the header chunk the tabular decoders already emit) and one `row` chunk per solution whose
 * `cells` carry the variable names and whose `labels` carry the term kind and its datatype,
 * language and base direction.
 *
 * ## What a cell holds
 *
 * A cell is the plain value of its term — the IRI for a `uri`, the lexical form for a `literal`,
 * `_:label` for a blank node — because that is what a table viewer or a CSV export wants to
 * show. The kind and the metadata that make the term exact live in the row labels under keys
 * `<variable>.kind`, `<variable>.datatype`, `<variable>.language` and `<variable>.direction`;
 * an unbound variable has an empty cell and no label. A triple term (RDF 1.2, in the JSON and XML
 * syntaxes) has no flat value, so its cell carries the canonical triple-term text
 * `<<( subject predicate object )>>` built recursively with the term-token syntax below.
 */

import type { NormalisedChunk } from '../../spi/contracts.js';
import { sliceCodePoints } from '../../text/codepoints.js';

/** An RDF term as a SPARQL result document states it. */
export type SparqlTerm =
  | { readonly kind: 'uri'; readonly value: string }
  | { readonly kind: 'bnode'; readonly label: string }
  | {
      readonly kind: 'literal';
      readonly value: string;
      readonly language?: string;
      readonly datatype?: string;
      readonly direction?: string;
    }
  | {
      readonly kind: 'triple';
      readonly subject: SparqlTerm;
      readonly predicate: SparqlTerm;
      readonly object: SparqlTerm;
    };

/** A half-open range, already in code-point indices of the decoded text. */
export type SourceSpan = { readonly start: number; readonly end: number };

/** One decoded solution row before chunk ids are assigned. */
export type RowDraft = {
  readonly span: SourceSpan;
  readonly cells: Readonly<Record<string, string>>;
  readonly labels: Readonly<Record<string, string>>;
};

/** What one result document decoded to: the header span, the variable names and the rows. */
export type DecodedResults = {
  readonly head: SourceSpan;
  readonly vars: readonly string[];
  readonly rows: readonly RowDraft[];
};

function escapeToken(value: string): string {
  let out = '';
  for (const character of value) {
    if (character === '\\') out += '\\\\';
    else if (character === '"') out += '\\"';
    else if (character === '\n') out += '\\n';
    else if (character === '\r') out += '\\r';
    else if (character === '\t') out += '\\t';
    else if (character === '\b') out += '\\b';
    else if (character === '\f') out += '\\f';
    else out += character;
  }
  return out;
}

/**
 * The canonical token text of one term, in the SPARQL TSV / RDF 1.2 Turtle term syntax:
 * `<iri>`, `_:label`, `"lexical"` with optional `@lang`, `--direction` or `^^<datatype>`, and
 * `<<( … )>>` with recursively written components for a triple term.
 */
function termToken(term: SparqlTerm): string {
  switch (term.kind) {
    case 'uri':
      return `<${term.value}>`;
    case 'bnode':
      return `_:${term.label}`;
    case 'literal': {
      let text = `"${escapeToken(term.value)}"`;
      if (term.language !== undefined) {
        text += `@${term.language}`;
        if (term.direction !== undefined) text += `--${term.direction}`;
      } else if (term.datatype !== undefined) {
        text += `^^<${term.datatype}>`;
      }
      return text;
    }
    case 'triple':
      return `<<( ${termToken(term.subject)} ${termToken(term.predicate)} ${termToken(term.object)} )>>`;
  }
}

/** The plain cell value of a term: its IRI, lexical form, `_:label`, or canonical triple text. */
function cellOf(term: SparqlTerm): string {
  if (term.kind === 'uri') return term.value;
  if (term.kind === 'bnode') return `_:${term.label}`;
  if (term.kind === 'literal') return term.value;
  return termToken(term);
}

/** Project one solution binding into a row draft whose cells and labels follow the shared shape. */
export function rowFromTerms(
  span: SourceSpan,
  vars: readonly string[],
  terms: ReadonlyMap<string, SparqlTerm>,
): RowDraft {
  const names = [...vars];
  for (const name of terms.keys()) if (!names.includes(name)) names.push(name);
  const cells: Record<string, string> = {};
  const labels: Record<string, string> = {};
  for (const name of names) {
    const term = terms.get(name);
    if (term === undefined) {
      cells[name] = '';
      continue;
    }
    cells[name] = cellOf(term);
    labels[`${name}.kind`] = term.kind;
    if (term.kind === 'literal') {
      if (term.datatype !== undefined) labels[`${name}.datatype`] = term.datatype;
      if (term.language !== undefined) labels[`${name}.language`] = term.language;
      if (term.direction !== undefined) labels[`${name}.direction`] = term.direction;
    }
  }
  return { span, cells, labels };
}

/** The one-row table an ASK result projects to. */
export function booleanRow(span: SourceSpan, value: boolean): RowDraft {
  return {
    span,
    cells: { boolean: value ? 'true' : 'false' },
    labels: { 'boolean.kind': 'boolean' },
  };
}

/**
 * Turn a decoded result into the chunks the bundle carries: one header block, then one row per
 * solution. The header chunk uses the same `role: header` label the delimited decoders emit so
 * the portal's table conversion treats every table-shaped format alike.
 */
export function chunksOf(text: string, decoded: DecodedResults): NormalisedChunk[] {
  const textOf = (span: SourceSpan): string => sliceCodePoints(text, span.start, span.end);
  const chunks: NormalisedChunk[] = [
    {
      id: 'head',
      kind: 'block',
      span: decoded.head,
      text: textOf(decoded.head),
      labels: { role: 'header', variables: JSON.stringify(decoded.vars) },
    },
  ];
  decoded.rows.forEach((row, index) => {
    chunks.push({
      id: `row-${index + 1}`,
      kind: 'row',
      span: row.span,
      text: textOf(row.span),
      cells: row.cells,
      labels: row.labels,
    });
  });
  return chunks;
}
