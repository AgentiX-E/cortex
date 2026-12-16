/**
 * N-Triples in, N-Triples out.
 *
 * ## Why this is here rather than in a dependency
 *
 * The conformance suite arrives as RDF. A validator that can only be handed a JavaScript object
 * literal cannot be certified against a suite, and a validator certified against nothing is a
 * claim. The alternative was a Turtle parser or a dependency on one; both are larger than the rest
 * of this layer put together. So the boundary is drawn at **N-Triples**: a line-oriented grammar
 * with no prefixes, no lists and no blank-node property syntax, small enough to implement exactly,
 * and expressive enough to carry every graph a suite needs once it has been converted.
 *
 * The conversion from the suite's Turtle happens once, in `tools/shacl-core-snapshot.py`, and the
 * result is committed with a hash per file. That keeps the conversion reproducible and outside the
 * trust boundary of the moment: re-running the snapshot tool re-derives the bytes, and
 * `tools/shacl-conformance.mjs` refuses a fixture whose hash disagrees with its manifest.
 *
 * ## Strictness is the point
 *
 * A parser that skips a line it cannot read turns a malformed fixture into a *smaller* graph, and a
 * smaller graph produces fewer validation results, which is indistinguishable from a validator that
 * agrees. Every failure here is thrown with its line number, because the useful question about a
 * broken fixture is "which line", not "did it work".
 *
 * The one leniency is deliberate: `\u` and `\U` escapes are decoded, so a literal's `value` is the
 * text a reader would see rather than the bytes the file happens to use. Comparison, `sh:pattern`
 * and `sh:minLength` all need the decoded form; a parser that kept the escape would make `"a\u0062"`
 * and `"ab"` two different strings.
 */

import {
  XSD,
  blankNode,
  canonicalQuads,
  dirLangLiteral,
  iri,
  langLiteral,
  literal,
  tripleTerm,
  type Quad,
  type Term,
} from './terms.js';

export type NTriplesOptions = {
  /**
   * A prefix for blank-node labels, so two documents can be parsed into one graph.
   *
   * N-Triples blank labels are document-scoped: `_:b0` in a data file and `_:b0` in a shapes file
   * are different nodes. Merging them under one label is the defect the SHACL suite's normalisation
   * procedure warns about for property paths, one level down. A caller that parses two files and
   * keeps them apart does not need a scope; a caller that concatenates them does.
   */
  readonly scope?: string;
};

/** Characters N-Triples forbids raw inside an IRI. */
const IRI_FORBIDDEN = new Set(['<', '>', '"', '{', '}', '|', '^', '`', '\\', ' ']);

const BLANK_LABEL = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const LANGUAGE_TAG = /^[A-Za-z]+(?:-[A-Za-z0-9]+)*$/;

class NTriplesError extends Error {
  constructor(line: number, reason: string) {
    super(`line ${line}: ${reason}`);
    this.name = 'NTriplesError';
  }
}

type Cursor = {
  readonly text: string;
  readonly scope: string;
  at: number;
  line: number;
};

function peek(cursor: Cursor): string | undefined {
  return cursor.at < cursor.text.length ? cursor.text[cursor.at] : undefined;
}

function advance(cursor: Cursor): string {
  const ch = peek(cursor);
  if (ch === undefined) throw new NTriplesError(cursor.line, 'unexpected end of input');
  cursor.at += 1;
  if (ch === '\n') cursor.line += 1;
  return ch;
}

function skipSpace(cursor: Cursor): void {
  for (;;) {
    const ch = peek(cursor);
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance(cursor);
      continue;
    }
    if (ch === '#') {
      while (peek(cursor) !== undefined && peek(cursor) !== '\n') advance(cursor);
      continue;
    }
    return;
  }
}

function hex(cursor: Cursor, digits: number): string {
  let out = '';
  for (let index = 0; index < digits; index += 1) out += advance(cursor);
  if (!/^[0-9A-Fa-f]+$/.test(out)) {
    throw new NTriplesError(cursor.line, `\\u escape needs ${digits} hex digits, found ${out}`);
  }
  const code = Number.parseInt(out, 16);
  if (code > 0x10ffff) throw new NTriplesError(cursor.line, `\\U escape out of range: ${out}`);
  return String.fromCodePoint(code);
}

/** `\uXXXX`, `\UXXXXXXXX` and — inside a literal only — the single-character escapes. */
function escape(cursor: Cursor, allowSingle: boolean): string {
  // The caller has already seen the backslash; this function starts after it. The check that used to
  // be here could not fail, and a branch no input can reach is a branch that cannot be tested.
  advance(cursor);
  const kind = advance(cursor);
  if (kind === 'u') return hex(cursor, 4);
  if (kind === 'U') return hex(cursor, 8);
  if (!allowSingle) throw new NTriplesError(cursor.line, `\\${kind} is not allowed in an IRI`);
  switch (kind) {
    case 't':
      return '\t';
    case 'b':
      return '\b';
    case 'n':
      return '\n';
    case 'r':
      return '\r';
    case 'f':
      return '\f';
    case '"':
      return '"';
    case "'":
      return "'";
    case '\\':
      return '\\';
    default:
      throw new NTriplesError(cursor.line, `unknown escape \\${kind}`);
  }
}

function parseIri(cursor: Cursor): string {
  const open = advance(cursor);
  if (open !== '<') throw new NTriplesError(cursor.line, `expected <, found ${open}`);
  let out = '';
  for (;;) {
    const ch = peek(cursor);
    if (ch === undefined) throw new NTriplesError(cursor.line, 'unterminated IRI');
    if (ch === '>') {
      advance(cursor);
      return out;
    }
    if (ch === '\\') {
      out += escape(cursor, false);
      continue;
    }
    if (IRI_FORBIDDEN.has(ch)) throw new NTriplesError(cursor.line, `raw ${ch} in IRI`);
    if (ch.charCodeAt(0) < 0x20) throw new NTriplesError(cursor.line, 'control character in IRI');
    out += advance(cursor);
  }
}

function parseBlank(cursor: Cursor): Term {
  // Called only when `peek` returned `_`, so the first two characters are already known. The colon is
  // not: `__b` looks like a blank node and is not one.
  advance(cursor);
  const colon = advance(cursor);
  if (colon !== ':') throw new NTriplesError(cursor.line, 'expected : after _');
  let label = '';
  for (;;) {
    const ch = peek(cursor);
    if (ch === undefined || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') break;
    if (ch === '.') {
      // A label may contain a dot, but not end with one: `<s> <p> _:b .` ends the statement.
      const next = cursor.text[cursor.at + 1];
      if (next === undefined || next === ' ' || next === '\t' || next === '\r' || next === '\n')
        break;
    }
    label += advance(cursor);
  }
  if (!BLANK_LABEL.test(label)) throw new NTriplesError(cursor.line, `bad blank label _:${label}`);
  return blankNode(cursor.scope === '' ? label : `${scopePrefix(cursor.scope)}${label}`);
}

/**
 * A scope as a valid blank-label prefix.
 *
 * The scope is a file name, and file names contain characters a label cannot. Rewriting them here
 * rather than asking callers to pass a legal label means the label stays serialisable: a parsed
 * graph can be written back out, which is what makes the round-trip test possible.
 */
function scopePrefix(scope: string): string {
  return `${scope.replace(/[^A-Za-z0-9_-]/g, '-')}_`;
}

function parseLiteral(cursor: Cursor): Term {
  advance(cursor);
  let text = '';
  for (;;) {
    const ch = peek(cursor);
    if (ch === undefined) throw new NTriplesError(cursor.line, 'unterminated literal');
    if (ch === '"') {
      advance(cursor);
      break;
    }
    if (ch === '\n' || ch === '\r') throw new NTriplesError(cursor.line, 'raw newline in literal');
    if (ch === '\\') {
      text += escape(cursor, true);
      continue;
    }
    text += advance(cursor);
  }
  const marker = peek(cursor);
  if (marker === '@') {
    advance(cursor);
    let tag = '';
    for (;;) {
      const ch = peek(cursor);
      if (ch === undefined) break;
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '.') break;
      tag += advance(cursor);
    }
    const direction = tag.endsWith('--ltr') || tag.endsWith('--rtl');
    if (direction) {
      const base = tag.slice(0, -5);
      const dir = tag.slice(-3) as 'ltr' | 'rtl';
      if (!LANGUAGE_TAG.test(base))
        throw new NTriplesError(cursor.line, `bad language tag @${tag}`);
      return dirLangLiteral(text, base, dir);
    }
    if (!LANGUAGE_TAG.test(tag)) throw new NTriplesError(cursor.line, `bad language tag @${tag}`);
    return langLiteral(text, tag);
  }
  if (marker === '^') {
    advance(cursor);
    const caret = advance(cursor);
    if (caret !== '^') throw new NTriplesError(cursor.line, 'expected ^^ before a datatype');
    return literal(text, parseIri(cursor));
  }
  return literal(text, `${XSD}string`);
}

/** `<<( subject predicate object )>>` — an RDF 1.2 triple term. */
function parseTripleTerm(cursor: Cursor): Term {
  for (const expected of '<<(') {
    const ch = advance(cursor);
    if (ch !== expected)
      throw new NTriplesError(cursor.line, `expected ${expected} in a triple term`);
  }
  skipSpace(cursor);
  const subject = parseTerm(cursor);
  skipSpace(cursor);
  const predicate = parseTerm(cursor);
  skipSpace(cursor);
  const object = parseTerm(cursor);
  skipSpace(cursor);
  for (const expected of ')>>') {
    const ch = advance(cursor);
    if (ch !== expected)
      throw new NTriplesError(cursor.line, `expected ${expected} in a triple term`);
  }
  if (subject.kind === 'literal')
    throw new NTriplesError(cursor.line, 'literal in triple term subject position');
  if (predicate.kind !== 'iri')
    throw new NTriplesError(cursor.line, 'predicate in a triple term must be an IRI');
  return tripleTerm(subject, predicate, object);
}

function parseTerm(cursor: Cursor): Term {
  const ch = peek(cursor);
  if (ch === '<') {
    if (cursor.text.startsWith('<<(', cursor.at)) return parseTripleTerm(cursor);
    return iri(parseIri(cursor));
  }
  if (ch === '_') return parseBlank(cursor);
  if (ch === '"') return parseLiteral(cursor);
  throw new NTriplesError(cursor.line, `expected a term, found ${ch ?? 'end of input'}`);
}

/**
 * Parses a whole document.
 *
 * Empty lines and comments are skipped rather than rejected: the suite's converted files carry a
 * provenance comment in their first line, and a parser that refused comments would need the
 * conversion step to strip it, which is one more thing that could differ between two runs.
 */
export function parseNTriples(text: string, options: NTriplesOptions = {}): readonly Quad[] {
  const cursor: Cursor = { text, scope: options.scope ?? '', at: 0, line: 1 };
  const quads: Quad[] = [];
  for (;;) {
    skipSpace(cursor);
    if (peek(cursor) === undefined) break;
    const startLine = cursor.line;
    const subject = parseTerm(cursor);
    skipSpace(cursor);
    const predicate = parseTerm(cursor);
    skipSpace(cursor);
    const object = parseTerm(cursor);
    skipSpace(cursor);
    if (subject.kind === 'literal')
      throw new NTriplesError(startLine, 'literal in subject position');
    if (predicate.kind !== 'iri') throw new NTriplesError(startLine, 'predicate must be an IRI');
    const dot = peek(cursor);
    if (dot !== '.')
      throw new NTriplesError(
        cursor.line,
        `expected . to end the statement, found ${dot ?? 'end'}`,
      );
    advance(cursor);
    quads.push({ s: subject, p: predicate, o: object });
  }
  // Canonical order and no duplicates: two files that state the same graph in a different order
  // must produce the same value, or every downstream fingerprint becomes a function of layout.
  return canonicalQuads(quads);
}

function escapeIri(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    if (IRI_FORBIDDEN.has(ch) || code < 0x20) {
      out +=
        code <= 0xffff
          ? `\\u${code.toString(16).padStart(4, '0').toUpperCase()}`
          : `\\U${code.toString(16).padStart(8, '0').toUpperCase()}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function escapeLiteral(value: string): string {
  let out = '';
  for (const ch of value) {
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else out += ch;
  }
  return out;
}

function termToNTriples(term: Term): string {
  if (term.kind === 'iri') return `<${escapeIri(term.value)}>`;
  if (term.kind === 'triple') {
    return `<<( ${termToNTriples(term.subject)} ${termToNTriples(term.predicate)} ${termToNTriples(term.object)} )>>`;
  }
  if (term.kind === 'blank') {
    if (!BLANK_LABEL.test(term.label)) {
      // Thrown rather than escaped: N-Triples has no escape for a blank label, so the only honest
      // outcomes are a label the grammar accepts or an error naming the label it refused.
      throw new NTriplesError(0, `blank label ${JSON.stringify(term.label)} is not serialisable`);
    }
    return `_:${term.label}`;
  }
  const body = `"${escapeLiteral(term.value)}"`;
  if (term.language !== undefined) {
    const suffix = term.direction === undefined ? '' : `--${term.direction}`;
    return `${body}@${term.language}${suffix}`;
  }
  // `xsd:string` is left implicit: `"a"` and `"a"^^<xsd:string>` are the same term in RDF 1.1, and
  // writing the datatype every time makes every fixture twice as wide for no information.
  if (term.datatype === `${XSD}string`) return body;
  return `${body}^^<${escapeIri(term.datatype)}>`;
}

/** One statement per line, in the order given, with a trailing newline. */
export function serializeNTriples(quads: readonly Quad[]): string {
  const lines = quads.map(
    (quad) => `${termToNTriples(quad.s)} ${termToNTriples(quad.p)} ${termToNTriples(quad.o)} .`,
  );
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}
