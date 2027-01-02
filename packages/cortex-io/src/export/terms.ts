/**
 * Term rendering shared by the RDF-family exporters.
 *
 * The rules here are the parts every syntax needs spelled out once: which characters a literal and
 * an IRI may not carry raw, when a literal can be written as a bare number or boolean instead of a
 * quoted `^^` form, which IRIs can be shortened to a prefixed name, and how quads group by subject
 * and predicate so that Turtle, TriG and the OWL structural syntaxes print a readable document
 * instead of one line per triple.
 *
 * Three limits are deliberate and named rather than silently approximated:
 *
 * - RDF 1.2 triple terms and directional language tags have no RDF 1.1 spelling. The Turtle, TriG,
 *   N-Triples and N-Quads writers switch to RDF 1.2 spelling when a graph carries them (see
 *   `rdf12VersionOf`), while the RDF 1.1-only writers (RDF/XML, JSON-LD, SPARQL results, OWL) keep
 *   raising `unsupported-term` through `flatTerm` instead of flattening a term into something that
 *   means less.
 * - A blank-node label must be legal where it is written; a label with a space is refused.
 * - Numeric shorthand is only applied when the lexical form matches the production for its
 *   datatype, so `"01"^^xsd:integer` is written as a typed literal rather than a bare `01`.
 */

import {
  canonicalQuads,
  termKey,
  type BlankNode,
  type Iri,
  type Literal,
  type Quad,
  type Term,
} from '@agentix-e/cortex-core/ontology';

type TripleTerm = Extract<Term, { kind: 'triple' }>;
import { ExportError } from './model.js';

export const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const XSD_INTEGER = 'http://www.w3.org/2001/XMLSchema#integer';
const XSD_DECIMAL = 'http://www.w3.org/2001/XMLSchema#decimal';
const XSD_DOUBLE = 'http://www.w3.org/2001/XMLSchema#double';
const XSD_BOOLEAN = 'http://www.w3.org/2001/XMLSchema#boolean';
const RDF_DIR_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString';

/** The RDF version a document must announce when it carries RDF 1.2 terms. */
export type Rdf12Version = '1.2' | '1.2-basic';

const INTEGER_LEXICAL = /^[+-]?[0-9]+$/;
const DECIMAL_LEXICAL = /^[+-]?[0-9]*\.[0-9]+$/;
const DOUBLE_LEXICAL = /^[+-]?(?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)[eE][+-]?[0-9]+$/;
const SAFE_LABEL = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const SAFE_QNAME_LOCAL = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/** Refuse the two RDF 1.2 term shapes an RDF 1.1 syntax cannot carry. */
export function flatTerm(term: Term, exporter: string): Iri | Literal | BlankNode {
  if (term.kind === 'triple') {
    throw new ExportError(
      'unsupported-term',
      `triple terms are not written by the ${exporter} exporter`,
    );
  }
  if (term.kind === 'literal' && term.direction !== undefined) {
    throw new ExportError(
      'unsupported-term',
      `directional language literals (RDF 1.2) are not written by the ${exporter} exporter`,
    );
  }
  return term;
}

/**
 * The version a document of these quads has to announce, or `undefined` for RDF 1.1.
 *
 * A triple term needs full RDF 1.2 (`1.2`); a directional language-tagged string is part of
 * RDF 1.2 syntax without triple terms (`1.2-basic`). Refusing nothing here matters: the caller
 * chooses the header from this, and a graph without RDF 1.2 terms keeps its byte-identical RDF 1.1
 * output.
 */
export function rdf12VersionOf(quads: readonly Quad[]): Rdf12Version | undefined {
  let directional = false;
  for (const quad of quads) {
    for (const term of [quad.s, quad.p, quad.o]) {
      if (term.kind === 'triple') return '1.2';
      if (term.kind === 'literal' && term.direction !== undefined) directional = true;
    }
  }
  return directional ? '1.2-basic' : undefined;
}

/** A named graph's label: `_:label` is a blank-node graph name, anything else an IRI. */
export function graphLabelTerm(name: string): Iri | BlankNode {
  return name.startsWith('_:')
    ? { kind: 'blank', label: name.slice(2) }
    : { kind: 'iri', value: name };
}

/** Backslash, quote, newline, carriage return, tab and the two control escapes databases emit. */
export function escapeString(value: string): string {
  let out = '';
  for (const ch of value) {
    switch (ch) {
      case '\\':
        out += '\\\\';
        break;
      case '"':
        out += '\\"';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\r':
        out += '\\r';
        break;
      case '\t':
        out += '\\t';
        break;
      case '\b':
        out += '\\b';
        break;
      case '\f':
        out += '\\f';
        break;
      default: {
        const code = ch.codePointAt(0) as number;
        out +=
          code < 0x20 || (code >= 0x7f && code <= 0x9f)
            ? `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`
            : ch;
      }
    }
  }
  return out;
}

/**
 * Escape one literal lexical form in the canonical N-Triples/N-Quads spelling.
 *
 * W3C RDF 1.2 N-Triples §3 fixes the choice per code point: `BS HT LF FF CR " \` use the short
 * `ECHAR` escapes, `U+0000`–`U+0007`, `VT`, `U+000E`–`U+001F`, `DEL` and code points outside the
 * XML 1.1 `Char` production (including `U+FFFE`, `U+FFFF` and lone surrogates) use `\u` with four
 * uppercase hex digits, and every other character is written as itself. The `HEX` rule is why the
 * hex digits are uppercased here rather than left as `toString(16)` yields them.
 */
function escapeCanonicalLiteral(value: string): string {
  let out = '';
  for (const ch of value) {
    switch (ch) {
      case '\b':
        out += '\\b';
        continue;
      case '\t':
        out += '\\t';
        continue;
      case '\n':
        out += '\\n';
        continue;
      case '\f':
        out += '\\f';
        continue;
      case '\r':
        out += '\\r';
        continue;
      case '"':
        out += '\\"';
        continue;
      case '\\':
        out += '\\\\';
        continue;
      default:
        break;
    }
    const code = ch.codePointAt(0) as number;
    const escaped =
      code <= 0x07 ||
      code === 0x0b ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f ||
      code === 0xfffe ||
      code === 0xffff ||
      (code >= 0xd800 && code <= 0xdfff);
    out += escaped ? `\\u${code.toString(16).toUpperCase().padStart(4, '0')}` : ch;
  }
  return out;
}

/** `<iri>` in the canonical spelling: every character an IRIREF forbids becomes an uppercase-hex `\u`. */
function canonicalIriRef(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    const forbidden =
      code <= 0x20 ||
      ch === '<' ||
      ch === '>' ||
      ch === '"' ||
      ch === '{' ||
      ch === '}' ||
      ch === '|' ||
      ch === '^' ||
      ch === '`' ||
      ch === '\\';
    out += forbidden ? `\\u${code.toString(16).toUpperCase().padStart(4, '0')}` : ch;
  }
  return `<${out}>`;
}

/** `<iri>` with the characters an IRIREF forbids written as `\u` escapes. */
export function iriRef(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    const forbidden =
      code <= 0x20 ||
      ch === '<' ||
      ch === '>' ||
      ch === '"' ||
      ch === '{' ||
      ch === '}' ||
      ch === '|' ||
      ch === '^' ||
      ch === '`' ||
      ch === '\\';
    out += forbidden ? `\\u${code.toString(16).toUpperCase().padStart(4, '0')}` : ch;
  }
  return `<${out}>`;
}

/** Blank node label legality where Turtle, N-Triples and SPARQL results print it. */
export function blankTerm(term: BlankNode): string {
  if (!SAFE_LABEL.test(term.label) || term.label.endsWith('.')) {
    throw new ExportError(
      'unsupported-term',
      `blank node label "${term.label}" is not a legal label`,
    );
  }
  return `_:${term.label}`;
}

/**
 * The IRI shortened to `prefix:local` when a prefix matches at a boundary and the local part is
 * legal where it will be written, otherwise the full `<iri>`.
 *
 * `localPattern` differs between Turtle (`PN_LOCAL`, digits may lead) and RDF/XML (`NCName`, they
 * may not), so each exporter passes its own. Longest namespace wins so `obo:` and `oboInOwl:` do
 * not shadow one another.
 */
export function shortenIri(
  value: string,
  prefixes: Readonly<Record<string, string>>,
  localPattern: RegExp,
): string {
  let bestName: string | undefined;
  let bestNamespace = '';
  for (const [name, namespace] of Object.entries(prefixes)) {
    if (!value.startsWith(namespace) || namespace.length <= bestNamespace.length) continue;
    const local = value.slice(namespace.length);
    if (!localPattern.test(local)) continue;
    bestName = name;
    bestNamespace = namespace;
  }
  return bestName === undefined
    ? iriRef(value)
    : `${bestName}:${value.slice(bestNamespace.length)}`;
}

const TURTLE_LOCAL = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** Turtle prefixed name or full IRI; rejects a trailing dot in the local part. */
export function turtlePrefixed(value: string, prefixes: Readonly<Record<string, string>>): string {
  const local = value.slice(value.lastIndexOf('#') + 1);
  if (local.endsWith('.')) return iriRef(value);
  return shortenIri(value, prefixes, TURTLE_LOCAL);
}

/** XML qualified name local part check used by RDF/XML. */
export function qnameLocal(local: string): boolean {
  return SAFE_QNAME_LOCAL.test(local) && !local.endsWith('.');
}

/** The numeric or boolean shorthand for a literal's lexical form, when one exists. */
export function shorthand(literal: Literal): string | undefined {
  switch (literal.datatype) {
    case XSD_INTEGER:
      return INTEGER_LEXICAL.test(literal.value) ? literal.value : undefined;
    case XSD_DECIMAL:
      return DECIMAL_LEXICAL.test(literal.value) ? literal.value : undefined;
    case XSD_DOUBLE:
      return DOUBLE_LEXICAL.test(literal.value) ? literal.value : undefined;
    case XSD_BOOLEAN:
      return literal.value === 'true' || literal.value === 'false' ? literal.value : undefined;
    default:
      return undefined;
  }
}

export type TermRender = {
  readonly iri: (value: string) => string;
  readonly compactLiterals: boolean;
  /** When true the RDF 1.2 term shapes are written instead of refused. */
  readonly rdf12?: boolean;
};

/** `"value"@lang--dir` with the checks a directional literal must satisfy. */
function directionalLiteral(literal: Literal, exporter: string): string {
  if (literal.language === undefined) {
    throw new ExportError(
      'unsupported-term',
      `a directional literal without a language tag is not written by the ${exporter} exporter`,
    );
  }
  if (literal.datatype !== RDF_DIR_LANG_STRING) {
    throw new ExportError(
      'unsupported-term',
      `a directional literal must carry the rdf:dirLangString datatype in the ${exporter} exporter`,
    );
  }
  return `"${escapeString(literal.value)}"@${literal.language}--${literal.direction}`;
}

/** `<<( s p o )>>`; the subject of a triple term is an IRI or a blank node, never a literal. */
function tripleTermText(
  term: TripleTerm,
  render: (term: Term) => string,
  exporter: string,
): string {
  if (term.subject.kind !== 'iri' && term.subject.kind !== 'blank') {
    throw new ExportError(
      'unsupported-term',
      `a triple term subject must be an IRI or a blank node in the ${exporter} exporter`,
    );
  }
  return `<<( ${render(term.subject)} ${render(term.predicate)} ${render(term.object)} )>>`;
}

/** A term that can appear as a subject in an RDF 1.2 syntax, or a named refusal. */
export function checkSubjectTerm(term: Term, exporter: string): void {
  if (term.kind === 'triple') {
    throw new ExportError(
      'unsupported-term',
      `a triple term is not written as a subject by the ${exporter} exporter`,
    );
  }
}

/** Render a term in Turtle (or TriG, which shares Turtle's term grammar). */
export function turtleTerm(term: Term, options: TermRender, exporter: string): string {
  if (options.rdf12 === true) {
    if (term.kind === 'triple') {
      return tripleTermText(term, (part) => turtleTerm(part, options, exporter), exporter);
    }
    if (term.kind === 'literal' && term.direction !== undefined) {
      return directionalLiteral(term, exporter);
    }
    if (term.kind === 'literal' && term.datatype === RDF_DIR_LANG_STRING) {
      throw new ExportError(
        'unsupported-term',
        `an rdf:dirLangString literal needs a direction in the ${exporter} exporter`,
      );
    }
  }
  const flat = flatTerm(term, exporter);
  switch (flat.kind) {
    case 'iri':
      return options.iri(flat.value);
    case 'blank':
      return blankTerm(flat);
    case 'literal': {
      const quoted = `"${escapeString(flat.value)}"`;
      if (flat.language !== undefined) return `${quoted}@${flat.language}`;
      if (flat.datatype === XSD_STRING) return quoted;
      if (options.compactLiterals) {
        const short = shorthand(flat);
        if (short !== undefined) return short;
      }
      return `${quoted}^^${options.iri(flat.datatype)}`;
    }
  }
}

/** Render a term in N-Triples / N-Quads syntax: full IRIs, explicit datatypes. */
export function ntTerm(term: Term, exporter: string, rdf12 = false): string {
  if (rdf12) {
    if (term.kind === 'triple') {
      return tripleTermText(term, (part) => ntTerm(part, exporter, true), exporter);
    }
    if (term.kind === 'literal' && term.direction !== undefined) {
      return directionalLiteral(term, exporter);
    }
    if (term.kind === 'literal' && term.datatype === RDF_DIR_LANG_STRING) {
      throw new ExportError(
        'unsupported-term',
        `an rdf:dirLangString literal needs a direction in the ${exporter} exporter`,
      );
    }
  }
  const flat = flatTerm(term, exporter);
  switch (flat.kind) {
    case 'iri':
      return iriRef(flat.value);
    case 'blank':
      return blankTerm(flat);
    case 'literal': {
      const quoted = `"${escapeString(flat.value)}"`;
      if (flat.language !== undefined) return `${quoted}@${flat.language}`;
      if (flat.datatype === XSD_STRING) return quoted;
      return `${quoted}^^${iriRef(flat.datatype)}`;
    }
  }
}

/**
 * Canonical N-Triples/N-Quads spelling of one term.
 *
 * The differences from `ntTerm` are the ones RDF 1.2 §3 requires and nothing else: the literal
 * escapes are canonical, an `xsd:string` literal drops its datatype, a language tag and a
 * direction are lower-cased, and a triple term keeps the `<<( s p o )>>` spacing. The caller has
 * already checked the subject position; a triple term nested as an object is spelled recursively.
 */
export function canonicalTerm(term: Term, exporter: string): string {
  if (term.kind === 'triple') {
    if (term.subject.kind !== 'iri' && term.subject.kind !== 'blank') {
      throw new ExportError(
        'unsupported-term',
        `a triple term subject must be an IRI or a blank node in the ${exporter} exporter`,
      );
    }
    return `<<( ${canonicalTerm(term.subject, exporter)} ${canonicalTerm(term.predicate, exporter)} ${canonicalTerm(term.object, exporter)} )>>`;
  }
  if (term.kind === 'iri') return canonicalIriRef(term.value);
  if (term.kind === 'blank') return blankTerm(term);
  if (term.direction !== undefined) {
    if (term.language === undefined) {
      throw new ExportError(
        'unsupported-term',
        `a directional literal without a language tag is not written by the ${exporter} exporter`,
      );
    }
    if (term.datatype !== RDF_DIR_LANG_STRING) {
      throw new ExportError(
        'unsupported-term',
        `a directional literal must carry the rdf:dirLangString datatype in the ${exporter} exporter`,
      );
    }
    const language = term.language.toLowerCase();
    const direction = term.direction.toLowerCase();
    return `"${escapeCanonicalLiteral(term.value)}"@${language}--${direction}`;
  }
  if (term.datatype === RDF_DIR_LANG_STRING) {
    throw new ExportError(
      'unsupported-term',
      `an rdf:dirLangString literal needs a direction in the ${exporter} exporter`,
    );
  }
  const quoted = `"${escapeCanonicalLiteral(term.value)}"`;
  if (term.language !== undefined) return `${quoted}@${term.language.toLowerCase()}`;
  if (term.datatype === XSD_STRING) return quoted;
  return `${quoted}^^${canonicalIriRef(term.datatype)}`;
}

/** Render a term in SPARQL results TSV syntax: Turtle terms, no long strings, numeric shorthand. */
export function tsvTerm(term: Term): string {
  const flat = flatTerm(term, 'sparql-tsv');
  switch (flat.kind) {
    case 'iri':
      return iriRef(flat.value);
    case 'blank':
      return blankTerm(flat);
    case 'literal': {
      const quoted = `"${escapeString(flat.value)}"`;
      if (flat.language !== undefined) return `${quoted}@${flat.language}`;
      if (flat.datatype === XSD_STRING) return quoted;
      const short = shorthand(flat);
      return short !== undefined ? short : `${quoted}^^${iriRef(flat.datatype)}`;
    }
  }
}

/** SPARQL CSV prints the string form of a term with no syntax marking its kind (lossy by design). */
export function sparqlCsvTerm(term: Term): string {
  const flat = flatTerm(term, 'sparql-csv');
  if (flat.kind === 'iri') return flat.value;
  if (flat.kind === 'blank') return blankTerm(flat);
  return flat.value;
}

/** One predicate with every object it had for one subject, in canonical order. */
export type PredicateGroup = {
  readonly predicate: Term;
  readonly objects: readonly Term[];
};

/** One subject with its predicate groups, in canonical order. */
export type SubjectGroup = {
  readonly subject: Term;
  readonly predicates: readonly PredicateGroup[];
};

/**
 * Canonicalise then group quads by subject and predicate.
 *
 * Grouping happens after `canonicalQuads`, so two inputs that differ only in triple order produce
 * the same document: the grouping preserves the canonical order instead of insertion order.
 */
export function groupQuads(quads: readonly Quad[]): readonly SubjectGroup[] {
  const ordered = canonicalQuads(quads);
  type PredicateBucket = { readonly predicate: Term; readonly objects: Term[] };
  type SubjectBucket = {
    readonly subject: Term;
    readonly predicates: Map<string, PredicateBucket>;
  };
  const subjects: SubjectBucket[] = [];
  const bySubject = new Map<string, SubjectBucket>();
  for (const quad of ordered) {
    const key = termKey(quad.s);
    let subject = bySubject.get(key);
    if (subject === undefined) {
      subject = { subject: quad.s, predicates: new Map<string, PredicateBucket>() };
      bySubject.set(key, subject);
      subjects.push(subject);
    }
    const predicateKey = termKey(quad.p);
    let group = subject.predicates.get(predicateKey);
    if (group === undefined) {
      group = { predicate: quad.p, objects: [] };
      subject.predicates.set(predicateKey, group);
    }
    group.objects.push(quad.o);
  }
  return subjects.map((entry) => ({
    subject: entry.subject,
    predicates: [...entry.predicates.values()],
  }));
}
