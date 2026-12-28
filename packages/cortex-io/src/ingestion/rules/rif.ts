/**
 * RIF reader: reads a RIF Core document written in the RIF Presentation Syntax or in the RIF/XML
 * serialisation into one canonical formula tree per sentence, with the code-point span that
 * stated it and the safeness refusals the Core Dialect requires.
 *
 * ## What a RIF document carries as knowledge
 *
 * A RIF document is a group of sentences: facts (an atom, a frame or a member assertion) and
 * rules (`head :- body`), optionally quantified with `Forall`/`Exists`, against a set of
 * `Prefix`/`Base` abbreviations and `Import` directives that name the documents and entailment
 * profiles it is read against. The two concrete syntaxes describe the same abstract syntax: the
 * Presentation Syntax abbreviates IRIs with prefixes (`ex:p`) and writes implication with `:-`,
 * the XML Syntax spells every IRI out and wraps sentences in `<Document><payload><Group>`.
 *
 * ## Why the two front-ends share one tree
 *
 * The projection a caller inspects — the formula of a sentence, its quantifier and its variables —
 * must not depend on which syntax the document arrived in. Both front-ends therefore build the
 * same canonical JSON value (`RifTerm` and `RifFormula` below) with a fixed key order: a constant
 * is `{t:"c", v, d}` where `v` is its lexical value and `d` its datatype IRI (`rif:iri` for an IRI
 * constant, `rif:local` for a local name, `xs:string` for an untagged string, `rdf:PlainLiteral`
 * with the `value@lang` lexical form for a language-tagged string), so `"42"^^xs:integer` in the
 * Presentation Syntax and `<Const type="&xs;integer">42</Const>` in XML project to one value.
 *
 * ## Safeness
 *
 * RIF Core only accepts rules that can be evaluated by forward chaining (Core Dialect, Safeness):
 * a variable is bound in an atom or frame it occurs in, becomes bound through an equality to a
 * bound term and through the valid binding patterns of external predicates (every built-in
 * function and predicate binds from all of its arguments, except `pred:iri-string` with `(b,u)` /
 * `(u,b)` and `pred:list-contains` with `(b,u)`), a disjunction binds a variable only when every
 * disjunct that mentions it binds it, and a rule is safe when every variable of its conclusion is
 * bound in its condition and every variable of the condition is bound there. A variable that an
 * enclosing `Forall`/`Exists` does not quantify is a free variable. Both are reported with the
 * sentence they occur in and the sentence is skipped; the other sentences still decode.
 *
 * ## Refusals
 *
 * A malformed presentation (`(` without `)`, an unterminated string or comment, an undeclared
 * prefix, an unexpected word) fails the whole document because no later offset can be trusted;
 * an XML well-formedness error does the same. The reader does not execute rules, resolve imports
 * or compare datatype lexical forms — those belong to the caller.
 */

import type { Span } from '../spi/contracts.js';
import { resolveIriReference } from '../text/iri.js';
import { isXmlText, parseXml, type XmlElement } from '../text/xml.js';

export const RIF_NS = 'http://www.w3.org/2007/rif#';
const XSD_NS = 'http://www.w3.org/2001/XMLSchema#';
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RIF_IRI = `${RIF_NS}iri`;
const RIF_LOCAL = `${RIF_NS}local`;
const XSD_STRING = `${XSD_NS}string`;
const XSD_INTEGER = `${XSD_NS}integer`;
const XSD_DECIMAL = `${XSD_NS}decimal`;
const XSD_DOUBLE = `${XSD_NS}double`;
const RDF_PLAIN = `${RDF_NS}PlainLiteral`;
const FUNC_NS = 'http://www.w3.org/2007/rif-builtin-function#';
const PRED_NS = 'http://www.w3.org/2007/rif-builtin-predicate#';
const PRED_IRI_STRING = `${PRED_NS}iri-string`;
const PRED_LIST_CONTAINS = `${PRED_NS}list-contains`;
/** The prefixes RIF-DTB assumes are specified in every document and that a `Prefix` directive may repeat. */
const IMPLICIT_PREFIXES: Readonly<Record<string, string>> = {
  xs: XSD_NS,
  rdf: RDF_NS,
  rif: RIF_NS,
  func: FUNC_NS,
  pred: PRED_NS,
};

/** A term of the canonical formula tree. */
export type RifTerm =
  | { readonly t: 'v'; readonly n: string }
  | { readonly t: 'c'; readonly v: string; readonly d: string }
  | { readonly t: 'l'; readonly i: readonly RifTerm[] }
  | { readonly t: 'call'; readonly op: RifTerm; readonly a: readonly RifTerm[] };

/** One key/value pair of a frame formula. */
export type RifPair = readonly [RifTerm, RifTerm];

/** A formula of the canonical tree. */
export type RifFormula =
  | { readonly k: 'atom'; readonly op: RifTerm; readonly a: readonly RifTerm[] }
  | { readonly k: 'ext'; readonly op: RifTerm; readonly a: readonly RifTerm[] }
  | { readonly k: 'frame'; readonly o: RifTerm; readonly s: readonly RifPair[] }
  | { readonly k: 'eq'; readonly l: RifTerm; readonly r: RifTerm }
  | { readonly k: 'member'; readonly o: RifTerm; readonly c: RifTerm }
  | { readonly k: 'and'; readonly p: readonly RifFormula[] }
  | { readonly k: 'or'; readonly p: readonly RifFormula[] }
  | { readonly k: 'implies'; readonly h: RifFormula; readonly b: RifFormula }
  | { readonly k: 'forall'; readonly v: readonly string[]; readonly f: RifFormula }
  | { readonly k: 'exists'; readonly v: readonly string[]; readonly f: RifFormula };

/** A prefix directive of a Presentation Syntax document. */
export type RifPrefix = { readonly name: string; readonly iri: string };

/** An import directive. */
export type RifImport = { readonly location: string; readonly profile?: string };

/** One accepted sentence: a rule (`head`/`body`) or a fact (`formula`), with its span. */
export type RifSentence = {
  readonly ordinal: number;
  readonly span: Span;
  readonly element: 'rule' | 'fact';
  readonly quantifier: 'none' | 'forall' | 'exists';
  readonly variables: readonly string[];
  readonly head?: RifFormula;
  readonly body?: RifFormula;
  readonly formula?: RifFormula;
};

/** The reading of one RIF document. */
export type RifRead = {
  readonly syntax: 'presentation' | 'xml';
  readonly prefixes: readonly RifPrefix[];
  readonly base: string | undefined;
  readonly imports: readonly RifImport[];
  readonly sentences: readonly RifSentence[];
  readonly failures: readonly string[];
  readonly directiveSpan: Span | undefined;
  readonly empty: boolean;
  readonly failure: string | undefined;
};

class RifFailure extends Error {}

function fail(message: string): never {
  throw new RifFailure(message);
}

/* ------------------------------------------------------------------ presentation syntax tokens */

type Token =
  | { readonly kind: 'punct'; readonly text: string; readonly start: number; readonly end: number }
  | { readonly kind: 'iri'; readonly value: string; readonly start: number; readonly end: number }
  | { readonly kind: 'word'; readonly value: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'prefixed';
      readonly prefix: string;
      readonly local: string;
      readonly start: number;
      readonly end: number;
    }
  | { readonly kind: 'local'; readonly value: string; readonly start: number; readonly end: number }
  | { readonly kind: 'var'; readonly name: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'string';
      readonly value: string;
      readonly language: string | undefined;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'number';
      readonly text: string;
      readonly datatype: string;
      readonly start: number;
      readonly end: number;
    };

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function isWordStart(ch: string | undefined): boolean {
  return ch !== undefined && ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'));
}

function isWordChar(ch: string | undefined): boolean {
  return isWordStart(ch) || isDigit(ch) || ch === '_' || ch === '-';
}

/** Scan a run of word characters starting at `at`; returns the end offset.
 *  A hyphen belongs to the run only before another word character, so `ex:a->1` stops at `a`. */
function scanWord(chars: readonly string[], at: number): number {
  let end = at;
  while (end < chars.length) {
    const ch = chars[end];
    const next = chars[end + 1];
    if (isWordStart(ch) || isDigit(ch) || ch === '_') end += 1;
    else if (ch === '-' && (isWordStart(next) || isDigit(next) || next === '_')) end += 1;
    else break;
  }
  return end;
}

/** Skip whitespace and `(* … *)` comments from `at`; returns the offset of the next token. */
function skipTrivia(chars: readonly string[], at: number): number {
  let index = at;
  for (;;) {
    while (index < chars.length && (chars[index] === '\uFEFF' || isSpace(chars[index]))) index += 1;
    if (chars[index] === '(' && chars[index + 1] === '*') {
      let end = -1;
      for (let probe = index + 2; probe + 1 < chars.length; probe += 1) {
        if (chars[probe] === '*' && chars[probe + 1] === ')') {
          end = probe + 2;
          break;
        }
      }
      if (end === -1) fail(`unterminated comment at code point ${index}`);
      index = end;
      continue;
    }
    return index;
  }
}

/** Scan a string literal starting at the opening quote; returns the value and the offset after it. */
function scanString(
  chars: readonly string[],
  at: number,
): { value: string; language: string | undefined; end: number } {
  let end = at + 1;
  let value = '';
  while (end < chars.length && chars[end] !== '"') {
    const ch = chars[end] as string;
    if (ch === '\\') {
      const next = chars[end + 1];
      if (next === '"' || next === '\\') value += next;
      else if (next === 'n') value += '\n';
      else if (next === 't') value += '\t';
      else if (next === 'r') value += '\r';
      else fail(`invalid escape "\\${next ?? ''}" in string at code point ${end}`);
      end += 2;
      continue;
    }
    value += ch;
    end += 1;
  }
  if (end >= chars.length) fail(`unterminated string at code point ${at}`);
  end += 1;
  let language: string | undefined;
  if (chars[end] === '@') {
    const tagStart = end + 1;
    let tagEnd = tagStart;
    while (tagEnd < chars.length && (isWordChar(chars[tagEnd]) || chars[tagEnd] === '.')) {
      tagEnd += 1;
    }
    language = chars.slice(tagStart, tagEnd).join('');
    end = tagEnd;
  }
  return { value, language, end };
}

/** Split a document into tokens carrying code-point offsets. Comments are skipped. */
function tokenizeRif(chars: readonly string[]): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < chars.length) {
    at = skipTrivia(chars, at);
    if (at >= chars.length) break;
    const ch = chars[at] as string;
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '=' || ch === '#') {
      tokens.push({ kind: 'punct', text: ch, start: at, end: at + 1 });
      at += 1;
      continue;
    }
    if (ch === ':' && chars[at + 1] === '-') {
      tokens.push({ kind: 'punct', text: ':-', start: at, end: at + 2 });
      at += 2;
      continue;
    }
    if (ch === '-' && chars[at + 1] === '>') {
      tokens.push({ kind: 'punct', text: '->', start: at, end: at + 2 });
      at += 2;
      continue;
    }
    if (ch === '^' && chars[at + 1] === '^') {
      tokens.push({ kind: 'punct', text: '^^', start: at, end: at + 2 });
      at += 2;
      continue;
    }
    if (ch === '<') {
      const close = chars.indexOf('>', at + 1);
      if (close === -1) fail(`unterminated IRI at code point ${at}`);
      const value = chars.slice(at + 1, close).join('');
      if (value === '') fail(`empty IRI at code point ${at}`);
      tokens.push({ kind: 'iri', value, start: at, end: close + 1 });
      at = close + 1;
      continue;
    }
    if (ch === '"') {
      const scanned = scanString(chars, at);
      tokens.push({
        kind: 'string',
        value: scanned.value,
        language: scanned.language,
        start: at,
        end: scanned.end,
      });
      at = scanned.end;
      continue;
    }
    if (ch === '?') {
      const end = scanWord(chars, at + 1);
      if (end === at + 1) fail(`expected a variable name after "?" at code point ${at}`);
      tokens.push({ kind: 'var', name: chars.slice(at + 1, end).join(''), start: at, end });
      at = end;
      continue;
    }
    if (ch === '_') {
      const end = scanWord(chars, at + 1);
      if (end === at + 1) fail(`expected a local name after "_" at code point ${at}`);
      tokens.push({ kind: 'local', value: chars.slice(at + 1, end).join(''), start: at, end });
      at = end;
      continue;
    }
    if (isWordStart(ch)) {
      const end = scanWord(chars, at);
      if (chars[end] === ':') {
        const localEnd = scanWord(chars, end + 1);
        if (localEnd === end + 1) fail(`expected a local name after ":" at code point ${end}`);
        tokens.push({
          kind: 'prefixed',
          prefix: chars.slice(at, end).join(''),
          local: chars.slice(end + 1, localEnd).join(''),
          start: at,
          end: localEnd,
        });
        at = localEnd;
        continue;
      }
      tokens.push({ kind: 'word', value: chars.slice(at, end).join(''), start: at, end });
      at = end;
      continue;
    }
    if (isDigit(ch) || (ch === '-' && isDigit(chars[at + 1]))) {
      let end = at;
      if (chars[end] === '-') end += 1;
      while (isDigit(chars[end])) end += 1;
      let datatype = XSD_INTEGER;
      if (chars[end] === '.' && isDigit(chars[end + 1])) {
        end += 1;
        while (isDigit(chars[end])) end += 1;
        datatype = XSD_DECIMAL;
      }
      const exponentMark = chars[end];
      if (exponentMark === 'e' || exponentMark === 'E') {
        let exponentEnd = end + 1;
        if (chars[exponentEnd] === '+' || chars[exponentEnd] === '-') exponentEnd += 1;
        if (isDigit(chars[exponentEnd])) {
          while (isDigit(chars[exponentEnd])) exponentEnd += 1;
          end = exponentEnd;
          datatype = XSD_DOUBLE;
        }
      }
      tokens.push({
        kind: 'number',
        text: chars.slice(at, end).join(''),
        datatype,
        start: at,
        end,
      });
      at = end;
      continue;
    }
    fail(`unexpected character "${ch}" at code point ${at}`);
  }
  return tokens;
}

/* ------------------------------------------------------------------ presentation syntax parser */

type Parser = {
  readonly tokens: readonly Token[];
  at: number;
  readonly prefixes: Map<string, string>;
  readonly declared: Set<string>;
  base: string | undefined;
  directiveStart: number | undefined;
  directiveEnd: number | undefined;
  readonly imports: RifImport[];
  readonly prefixList: RifPrefix[];
};

function peek(p: Parser): Token | undefined {
  return p.tokens[p.at];
}

function previousEnd(p: Parser): number {
  return (p.tokens[p.at - 1] as Token).end;
}

function isPunct(token: Token | undefined, text: string): boolean {
  return token !== undefined && token.kind === 'punct' && token.text === text;
}

function isWord(token: Token | undefined, value: string): boolean {
  return token !== undefined && token.kind === 'word' && token.value === value;
}

function expectPunct(p: Parser, text: string): Token {
  const token = peek(p);
  if (!isPunct(token, text)) fail(`expected "${text}" at code point ${token?.start ?? -1}`);
  p.at += 1;
  return token as Token;
}

function expectIriToken(p: Parser): string {
  const token = peek(p);
  if (token === undefined || token.kind !== 'iri') {
    fail(`expected an IRI at code point ${token?.start ?? -1}`);
  }
  p.at += 1;
  return token.value;
}

function resolveIri(p: Parser, iri: string): string {
  return p.base === undefined ? iri : resolveIriReference(p.base, iri);
}

function resolvePrefixed(p: Parser, prefix: string, local: string): string {
  const base = p.prefixes.get(prefix);
  if (base === undefined) fail(`undeclared prefix "${prefix}"`);
  return `${base}${local}`;
}

/** Collect the `?variable` tokens at the cursor; returns their names. */
function takeVariables(p: Parser): string[] {
  const variables: string[] = [];
  for (;;) {
    const token = peek(p);
    if (token === undefined || token.kind !== 'var') return variables;
    variables.push(token.name);
    p.at += 1;
  }
}

function parsePrefixDirective(p: Parser): void {
  p.at += 1;
  expectPunct(p, '(');
  const nameToken = peek(p);
  if (nameToken === undefined || nameToken.kind !== 'word') {
    fail(`Prefix needs a prefix name at code point ${nameToken?.start ?? -1}`);
  }
  p.at += 1;
  const iri = expectIriToken(p);
  expectPunct(p, ')');
  if (p.declared.has(nameToken.value)) fail(`prefix "${nameToken.value}" is declared twice`);
  const implicit = IMPLICIT_PREFIXES[nameToken.value];
  if (implicit !== undefined && implicit !== iri) {
    fail(`reserved prefix "${nameToken.value}" cannot be rebound to <${iri}>`);
  }
  p.declared.add(nameToken.value);
  p.prefixes.set(nameToken.value, iri);
  p.prefixList.push({ name: nameToken.value, iri });
}

function parseBaseDirective(p: Parser): void {
  p.at += 1;
  expectPunct(p, '(');
  p.base = expectIriToken(p);
  expectPunct(p, ')');
}

function parseImportDirective(p: Parser): void {
  p.at += 1;
  expectPunct(p, '(');
  const location = expectIriToken(p);
  const token = peek(p);
  if (token !== undefined && token.kind === 'iri') {
    p.at += 1;
    expectPunct(p, ')');
    p.imports.push({ location, profile: token.value });
    return;
  }
  expectPunct(p, ')');
  p.imports.push({ location });
}

function parseDirective(p: Parser, keyword: string): void {
  const start = (peek(p) as Token).start;
  if (keyword === 'Prefix') parsePrefixDirective(p);
  else if (keyword === 'Base') parseBaseDirective(p);
  else parseImportDirective(p);
  if (p.directiveStart === undefined) p.directiveStart = start;
  p.directiveEnd = previousEnd(p);
}

function datatypeFromToken(p: Parser, token: Token | undefined): string {
  if (token !== undefined && token.kind === 'iri') {
    p.at += 1;
    return resolveIri(p, token.value);
  }
  if (token !== undefined && token.kind === 'prefixed') {
    p.at += 1;
    return resolvePrefixed(p, token.prefix, token.local);
  }
  fail(`expected a datatype after "^^" at code point ${token?.start ?? -1}`);
}

/** Parse terms up to and including the closing `)`. */
function parseTerms(p: Parser): RifTerm[] {
  const terms: RifTerm[] = [];
  while (!isPunct(peek(p), ')')) {
    if (peek(p) === undefined) fail('unterminated argument list');
    terms.push(parseTerm(p));
  }
  expectPunct(p, ')');
  return terms;
}

/** Parse the content of `External(…)`: an operator term followed by its `(arguments)`. */
function parseCallContent(p: Parser): { op: RifTerm; args: RifTerm[] } {
  const op = parseTerm(p);
  expectPunct(p, '(');
  const args = parseTerms(p);
  return { op, args };
}

function parseSlots(p: Parser): RifPair[] {
  const slots: RifPair[] = [];
  while (!isPunct(peek(p), ']')) {
    if (peek(p) === undefined) fail('unterminated frame');
    const key = parseTerm(p);
    expectPunct(p, '->');
    const value = parseTerm(p);
    slots.push([key, value]);
  }
  expectPunct(p, ']');
  return slots;
}

function parseTerm(p: Parser): RifTerm {
  const token = peek(p);
  if (token === undefined) fail('expected a term at the end of the document');
  p.at += 1;
  if (token.kind === 'var') return { t: 'v', n: token.name };
  if (token.kind === 'string') {
    if (token.language !== undefined) {
      return { t: 'c', v: `${token.value}@${token.language}`, d: RDF_PLAIN };
    }
    if (isPunct(peek(p), '^^')) {
      p.at += 1;
      const datatype = datatypeFromToken(p, peek(p));
      return { t: 'c', v: token.value, d: datatype };
    }
    return { t: 'c', v: token.value, d: XSD_STRING };
  }
  if (token.kind === 'number') return { t: 'c', v: token.text, d: token.datatype };
  if (token.kind === 'iri') return { t: 'c', v: resolveIri(p, token.value), d: RIF_IRI };
  if (token.kind === 'prefixed') {
    return { t: 'c', v: resolvePrefixed(p, token.prefix, token.local), d: RIF_IRI };
  }
  if (token.kind === 'local') return { t: 'c', v: token.value, d: RIF_LOCAL };
  if (token.kind === 'word' && token.value === 'List' && isPunct(peek(p), '(')) {
    expectPunct(p, '(');
    return { t: 'l', i: parseTerms(p) };
  }
  if (token.kind === 'word' && token.value === 'External' && isPunct(peek(p), '(')) {
    expectPunct(p, '(');
    const call = parseCallContent(p);
    expectPunct(p, ')');
    return { t: 'call', op: call.op, a: call.args };
  }
  fail(`expected a term, found "${token.kind}" at code point ${token.start}`);
}

function parseQuantified(p: Parser, keyword: 'Forall' | 'Exists'): RifFormula {
  p.at += 1;
  const variables = takeVariables(p);
  if (variables.length === 0) fail(`${keyword} needs at least one variable`);
  expectPunct(p, '(');
  const inner = parseFormula(p, true);
  expectPunct(p, ')');
  return { k: keyword === 'Forall' ? 'forall' : 'exists', v: variables, f: inner };
}

function parseFormula(p: Parser, allowImplication: boolean): RifFormula {
  const token = peek(p);
  if (token === undefined) fail('expected a formula at the end of the document');
  if (token.kind === 'word') {
    if (token.value === 'Forall' || token.value === 'Exists') {
      return parseQuantified(p, token.value);
    }
    if (token.value === 'And' || token.value === 'Or') {
      p.at += 1;
      expectPunct(p, '(');
      const parts: RifFormula[] = [];
      while (!isPunct(peek(p), ')')) {
        if (peek(p) === undefined) fail(`unterminated ${token.value} formula`);
        parts.push(parseFormula(p, false));
      }
      expectPunct(p, ')');
      return { k: token.value === 'And' ? 'and' : 'or', p: parts };
    }
  }
  const subject = parseTerm(p);
  const next = peek(p);
  let formula: RifFormula;
  if (isPunct(next, '(')) {
    p.at += 1;
    formula = { k: 'atom', op: subject, a: parseTerms(p) };
  } else if (isPunct(next, '[')) {
    p.at += 1;
    formula = { k: 'frame', o: subject, s: parseSlots(p) };
  } else if (isPunct(next, '=')) {
    p.at += 1;
    formula = { k: 'eq', l: subject, r: parseTerm(p) };
  } else if (isPunct(next, '#')) {
    p.at += 1;
    formula = { k: 'member', o: subject, c: parseTerm(p) };
  } else if (subject.t === 'call') {
    formula = { k: 'ext', op: subject.op, a: subject.a };
  } else {
    fail(`expected a formula after a term at code point ${next?.start ?? -1}`);
  }
  if (allowImplication && isPunct(peek(p), ':-')) {
    p.at += 1;
    const body = parseFormula(p, false);
    return { k: 'implies', h: formula, b: body };
  }
  return formula;
}

function parseSentence(p: Parser): RifSentence {
  const start = (peek(p) as Token).start;
  let quantifier: 'none' | 'forall' | 'exists' = 'none';
  let variables: string[] = [];
  let formula: RifFormula;
  const token = peek(p);
  if (isWord(token, 'Forall') || isWord(token, 'Exists')) {
    const keyword = (token as Token & { value: 'Forall' | 'Exists' }).value;
    quantifier = keyword === 'Forall' ? 'forall' : 'exists';
    p.at += 1;
    variables = takeVariables(p);
    if (variables.length === 0) fail(`${keyword} needs at least one variable`);
    expectPunct(p, '(');
    formula = parseFormula(p, true);
    expectPunct(p, ')');
  } else {
    formula = parseFormula(p, true);
  }
  const span: Span = { start, end: previousEnd(p) };
  if (formula.k === 'implies') {
    return {
      ordinal: 0,
      span,
      element: 'rule',
      quantifier,
      variables,
      head: formula.h,
      body: formula.b,
    };
  }
  return { ordinal: 0, span, element: 'fact', quantifier, variables, formula };
}

function parseGroup(p: Parser, sentences: RifSentence[]): void {
  p.at += 1;
  expectPunct(p, '(');
  while (!isPunct(peek(p), ')')) {
    if (peek(p) === undefined) fail('unterminated Group');
    sentences.push(parseSentence(p));
  }
  expectPunct(p, ')');
}

function parsePresentation(p: Parser): RifSentence[] {
  const sentences: RifSentence[] = [];
  if (isWord(peek(p), 'Document')) {
    p.at += 1;
    expectPunct(p, '(');
    let groupParsed = false;
    while (!isPunct(peek(p), ')')) {
      const token = peek(p);
      if (token === undefined) fail('unterminated Document');
      if (token.kind !== 'word') fail(`unexpected token in Document at code point ${token.start}`);
      if (token.value === 'Prefix' || token.value === 'Base' || token.value === 'Import') {
        if (groupParsed) fail(`a directive cannot follow the group at code point ${token.start}`);
        parseDirective(p, token.value);
        continue;
      }
      if (token.value === 'Group') {
        if (groupParsed) fail(`a document declares one group at code point ${token.start}`);
        parseGroup(p, sentences);
        groupParsed = true;
        continue;
      }
      fail(`unexpected "${token.value}" in Document at code point ${token.start}`);
    }
    expectPunct(p, ')');
    if (peek(p) !== undefined) fail('unexpected content after the Document');
    return sentences;
  }
  sentences.push(parseSentence(p));
  if (peek(p) !== undefined) fail('unexpected content after the sentence');
  return sentences;
}

/* ------------------------------------------------------------------ XML syntax front-end */

const DTD_ENTITY = /<!ENTITY\s+([A-Za-z_][A-Za-z0-9_.-]*)\s+(?:"([^"]*)"|'([^']*)')\s*>/g;

/** The general entities an internal DTD subset declares, as a plain name-to-value map. */
function dtdEntities(text: string): Record<string, string> {
  const entities: Record<string, string> = {};
  for (const match of text.matchAll(DTD_ENTITY)) {
    entities[match[1] as string] = (match[2] ?? match[3]) as string;
  }
  return entities;
}

function localName(element: XmlElement): string {
  const colon = element.name.indexOf(':');
  return colon === -1 ? element.name : element.name.slice(colon + 1);
}

function childElements(element: XmlElement): XmlElement[] {
  return element.children.filter((child): child is XmlElement => !isXmlText(child));
}

function childNamed(element: XmlElement, name: string): XmlElement | undefined {
  return childElements(element).find((child) => localName(child) === name);
}

function requiredChild(element: XmlElement, name: string, owner: string): XmlElement {
  const child = childNamed(element, name);
  if (child === undefined) fail(`<${owner}> needs a <${name}> child`);
  return child;
}

/** The single element child of the `<name>` wrapper of `element`. */
function wrappedChild(element: XmlElement, name: string, owner: string): XmlElement {
  const wrapper = requiredChild(element, name, owner);
  const inner = childElements(wrapper)[0];
  if (inner === undefined) fail(`<${name}> of <${owner}> needs a child`);
  return inner;
}

function textContent(element: XmlElement): string {
  return element.children.map((child) => (isXmlText(child) ? child.value : '')).join('');
}

/** Map UTF-16 offsets to code-point offsets once per document. */
function codePointMap(text: string): number[] {
  const map = new Array<number>(text.length + 1).fill(0);
  let cp = 0;
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index) as number;
    const width = code > 0xffff ? 2 : 1;
    for (let sub = 0; sub < width; sub += 1) map[index + sub] = cp;
    index += width;
    cp += 1;
  }
  map[text.length] = cp;
  return map;
}

function mapXmlTerm(element: XmlElement): RifTerm {
  const name = localName(element);
  if (name === 'Var') return { t: 'v', n: textContent(element).trim() };
  if (name === 'Const') {
    const type = element.attrs.find((attr) => attr.name === 'type')?.value;
    if (type === undefined) fail('<Const> needs a type attribute');
    return { t: 'c', v: textContent(element), d: type };
  }
  if (name === 'List') {
    return { t: 'l', i: childElements(requiredChild(element, 'items', 'List')).map(mapXmlTerm) };
  }
  if (name === 'External') {
    const call = mapXmlCall(wrappedChild(element, 'content', 'External'));
    return { t: 'call', op: call.op, a: call.args };
  }
  fail(`unsupported RIF term element <${name}>`);
}

function mapXmlCall(element: XmlElement): { op: RifTerm; args: RifTerm[] } {
  const op = mapXmlTerm(wrappedChild(element, 'op', localName(element)));
  const argsElement = childNamed(element, 'args');
  const args = argsElement === undefined ? [] : childElements(argsElement).map(mapXmlTerm);
  return { op, args };
}

function mapXmlFormula(element: XmlElement): RifFormula {
  let node = element;
  while (localName(node) === 'formula') {
    const inner = childElements(node)[0];
    if (inner === undefined) fail('<formula> needs a formula child');
    node = inner;
  }
  const name = localName(node);
  if (name === 'Atom' || name === 'External') {
    const content = name === 'External' ? wrappedChild(node, 'content', 'External') : node;
    const call = mapXmlCall(content);
    return name === 'Atom'
      ? { k: 'atom', op: call.op, a: call.args }
      : { k: 'ext', op: call.op, a: call.args };
  }
  if (name === 'Frame') {
    const object = mapXmlTerm(wrappedChild(node, 'object', 'Frame'));
    const slots: RifPair[] = [];
    for (const slot of childElements(node)) {
      if (localName(slot) !== 'slot') continue;
      const pair = childElements(slot);
      if (pair.length !== 2) fail('<slot> needs a key and a value');
      slots.push([mapXmlTerm(pair[0] as XmlElement), mapXmlTerm(pair[1] as XmlElement)]);
    }
    return { k: 'frame', o: object, s: slots };
  }
  if (name === 'Equal') {
    return {
      k: 'eq',
      l: mapXmlTerm(wrappedChild(node, 'left', 'Equal')),
      r: mapXmlTerm(wrappedChild(node, 'right', 'Equal')),
    };
  }
  if (name === 'Member') {
    return {
      k: 'member',
      o: mapXmlTerm(wrappedChild(node, 'instance', 'Member')),
      c: mapXmlTerm(wrappedChild(node, 'class', 'Member')),
    };
  }
  if (name === 'And' || name === 'Or') {
    const parts = childElements(node)
      .filter((child) => localName(child) !== 'meta')
      .map(mapXmlFormula);
    return { k: name === 'And' ? 'and' : 'or', p: parts };
  }
  if (name === 'Implies') {
    return {
      k: 'implies',
      h: mapXmlFormula(wrappedChild(node, 'then', 'Implies')),
      b: mapXmlFormula(wrappedChild(node, 'if', 'Implies')),
    };
  }
  if (name === 'Forall' || name === 'Exists') {
    const variables: string[] = [];
    for (const child of childElements(node)) {
      if (localName(child) !== 'declare') continue;
      const variable = childNamed(child, 'Var');
      if (variable !== undefined) variables.push(textContent(variable).trim());
    }
    const inner = mapXmlFormula(wrappedChild(node, 'formula', name));
    return { k: name === 'Forall' ? 'forall' : 'exists', v: variables, f: inner };
  }
  fail(`unsupported RIF formula element <${name}>`);
}

function quantifiedXmlSentence(
  element: XmlElement,
  span: Span,
  name: 'Forall' | 'Exists',
): RifSentence {
  const variables: string[] = [];
  for (const child of childElements(element)) {
    if (localName(child) !== 'declare') continue;
    const variable = childNamed(child, 'Var');
    if (variable !== undefined) variables.push(textContent(variable).trim());
  }
  const inner = mapXmlFormula(wrappedChild(element, 'formula', name));
  if (inner.k === 'implies') {
    return {
      ordinal: 0,
      span,
      element: 'rule',
      quantifier: name === 'Forall' ? 'forall' : 'exists',
      variables,
      head: inner.h,
      body: inner.b,
    };
  }
  return {
    ordinal: 0,
    span,
    element: 'fact',
    quantifier: name === 'Forall' ? 'forall' : 'exists',
    variables,
    formula: inner,
  };
}

function xmlSentence(element: XmlElement, index: readonly number[]): RifSentence {
  const span: Span = { start: index[element.start] as number, end: index[element.end] as number };
  const name = localName(element);
  if (name === 'Forall' || name === 'Exists') return quantifiedXmlSentence(element, span, name);
  const formula = mapXmlFormula(element);
  if (formula.k === 'implies') {
    return {
      ordinal: 0,
      span,
      element: 'rule',
      quantifier: 'none',
      variables: [],
      head: formula.h,
      body: formula.b,
    };
  }
  return { ordinal: 0, span, element: 'fact', quantifier: 'none', variables: [], formula };
}

function readRifXml(text: string): RifRead {
  let root: XmlElement;
  try {
    root = parseXml(text, dtdEntities(text));
  } catch (error) {
    return failureRead('xml', (error as Error).message);
  }
  const index = codePointMap(text);
  const sentences: RifSentence[] = [];
  const imports: RifImport[] = [];
  let directiveStart: number | undefined;
  let directiveEnd: number | undefined;
  try {
    if (localName(root) === 'Document') {
      for (const child of childElements(root)) {
        const childName = localName(child);
        if (childName === 'directive') {
          if (directiveStart === undefined) directiveStart = index[child.start] as number;
          directiveEnd = index[child.end] as number;
          for (const part of childElements(child)) {
            if (localName(part) !== 'Import') continue;
            const location = childNamed(part, 'location');
            if (location === undefined) fail('<Import> needs a <location>');
            const profile = childNamed(part, 'profile');
            const record: RifImport =
              profile === undefined
                ? { location: textContent(location).trim() }
                : { location: textContent(location).trim(), profile: textContent(profile).trim() };
            imports.push(record);
          }
          continue;
        }
        if (childName !== 'payload') continue;
        const group = childNamed(child, 'Group');
        if (group === undefined) continue;
        for (const sentence of childElements(group)) {
          if (localName(sentence) !== 'sentence') continue;
          const inner = childElements(sentence)[0];
          if (inner === undefined) fail('<sentence> needs a formula');
          sentences.push(xmlSentence(inner, index));
        }
      }
    } else {
      sentences.push(xmlSentence(root, index));
    }
  } catch (error) {
    return failureRead('xml', (error as Error).message);
  }
  return buildRead({
    syntax: 'xml',
    prefixes: [],
    base: undefined,
    imports,
    sentences,
    directiveSpan:
      directiveStart === undefined
        ? undefined
        : { start: directiveStart, end: directiveEnd as number },
  });
}

/* ------------------------------------------------------------------ safeness and boundedness */

function collectTerm(term: RifTerm, out: string[]): void {
  if (term.t === 'v') out.push(term.n);
  else if (term.t === 'l') for (const item of term.i) collectTerm(item, out);
  else if (term.t === 'call') {
    collectTerm(term.op, out);
    for (const arg of term.a) collectTerm(arg, out);
  }
}

function collectFormula(formula: RifFormula, out: string[]): void {
  switch (formula.k) {
    case 'atom':
    case 'ext':
      collectTerm(formula.op, out);
      for (const arg of formula.a) collectTerm(arg, out);
      return;
    case 'frame':
      collectTerm(formula.o, out);
      for (const [key, value] of formula.s) {
        collectTerm(key, out);
        collectTerm(value, out);
      }
      return;
    case 'eq':
      collectTerm(formula.l, out);
      collectTerm(formula.r, out);
      return;
    case 'member':
      collectTerm(formula.o, out);
      collectTerm(formula.c, out);
      return;
    case 'and':
    case 'or':
      for (const part of formula.p) collectFormula(part, out);
      return;
    case 'implies':
      collectFormula(formula.h, out);
      collectFormula(formula.b, out);
      return;
    case 'forall':
    case 'exists':
      collectFormula(formula.f, out);
      return;
  }
}

/** The distinct variables of a formula in first-occurrence order. */
function formulaVariables(formula: RifFormula): string[] {
  const all: string[] = [];
  collectFormula(formula, all);
  return [...new Set(all)];
}

function termVariables(term: RifTerm): string[] {
  const all: string[] = [];
  collectTerm(term, all);
  return [...new Set(all)];
}

function allBound(variables: readonly string[], bound: ReadonlySet<string>): boolean {
  return variables.every((name) => bound.has(name));
}

/** The valid binding patterns of an external term as one `bound` flag per argument. */
function bindingPatterns(op: RifTerm, arity: number): boolean[][] {
  const iri = op.t === 'c' && op.d === RIF_IRI ? op.v : undefined;
  if (arity === 2 && iri === PRED_IRI_STRING) {
    return [
      [true, false],
      [false, true],
    ];
  }
  if (arity === 2 && iri === PRED_LIST_CONTAINS) return [[true, false]];
  return [Array.from({ length: arity }, () => true)];
}

function boundInConjunction(parts: readonly RifFormula[]): Set<string> {
  const bound = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const part of parts) {
      const added: string[] = [];
      if (part.k === 'atom' || part.k === 'frame' || part.k === 'member') {
        added.push(...formulaVariables(part));
      } else if (part.k === 'eq') {
        if (allBound(termVariables(part.r), bound)) added.push(...termVariables(part.l));
        if (allBound(termVariables(part.l), bound)) added.push(...termVariables(part.r));
      } else if (part.k === 'ext') {
        for (const pattern of bindingPatterns(part.op, part.a.length)) {
          const ready = part.a.every(
            (arg, position) => !pattern[position] || allBound(termVariables(arg), bound),
          );
          if (!ready) continue;
          part.a.forEach((arg, position) => {
            if (!pattern[position]) added.push(...termVariables(arg));
          });
        }
      } else {
        added.push(...boundOf(part));
      }
      for (const name of added) {
        if (!bound.has(name)) {
          bound.add(name);
          changed = true;
        }
      }
    }
  }
  return bound;
}

function boundInDisjunction(disjuncts: readonly RifFormula[]): Set<string> {
  const bounds = disjuncts.map((disjunct) => boundOf(disjunct));
  const result = new Set<string>();
  for (const disjunct of disjuncts) {
    for (const name of formulaVariables(disjunct)) {
      const everywhere = disjuncts.every(
        (other, position) =>
          !formulaVariables(other).includes(name) ||
          (bounds[position] as ReadonlySet<string>).has(name),
      );
      if (everywhere) result.add(name);
    }
  }
  return result;
}

/** The variables a formula surely binds (RIF Core Dialect, Boundedness). */
function boundOf(formula: RifFormula): Set<string> {
  switch (formula.k) {
    case 'atom':
    case 'frame':
    case 'member':
      return new Set(formulaVariables(formula));
    case 'ext':
    case 'eq':
      return new Set();
    case 'and':
      return boundInConjunction(formula.p);
    case 'or':
      return boundInDisjunction(formula.p);
    case 'forall':
    case 'exists':
      return boundOf(formula.f);
    case 'implies':
      return boundOf(formula.b);
  }
}

function collectFree(formula: RifFormula, scope: ReadonlySet<string>, out: string[]): void {
  switch (formula.k) {
    case 'atom':
    case 'ext':
    case 'frame':
    case 'eq':
    case 'member':
      for (const name of formulaVariables(formula)) {
        if (!scope.has(name) && !out.includes(name)) out.push(name);
      }
      return;
    case 'and':
    case 'or':
      for (const part of formula.p) collectFree(part, scope, out);
      return;
    case 'implies':
      collectFree(formula.h, scope, out);
      collectFree(formula.b, scope, out);
      return;
    case 'forall':
    case 'exists': {
      const inner = new Set(scope);
      for (const name of formula.v) inner.add(name);
      collectFree(formula.f, inner, out);
      return;
    }
  }
}

function sentenceFreeVariables(sentence: RifSentence): string[] {
  const scope = new Set(sentence.variables);
  const out: string[] = [];
  if (sentence.element === 'rule') {
    collectFree(sentence.head as RifFormula, scope, out);
    collectFree(sentence.body as RifFormula, scope, out);
  } else {
    collectFree(sentence.formula as RifFormula, scope, out);
  }
  return out;
}

function freeVariableFailure(sentence: RifSentence, free: readonly string[]): string {
  const noun = sentence.element === 'rule' ? 'rule' : 'fact';
  const names = free.map((name) => `?${name}`).join(', ');
  return `${noun} ${String(sentence.ordinal)} has a free variable ${names}`;
}

function safenessFailure(sentence: RifSentence): string | undefined {
  if (sentence.element !== 'rule') return undefined;
  const body = sentence.body as RifFormula;
  const head = sentence.head as RifFormula;
  const bound = boundOf(body);
  for (const name of formulaVariables(body)) {
    if (!bound.has(name)) {
      return `rule ${String(sentence.ordinal)} is not safe: variable ?${name} is not bound in the condition`;
    }
  }
  for (const name of formulaVariables(head)) {
    if (!bound.has(name)) {
      return `rule ${String(sentence.ordinal)} is not safe: variable ?${name} occurs in the conclusion but is not bound in the condition`;
    }
  }
  return undefined;
}

type ReadInput = Omit<RifRead, 'failures' | 'empty' | 'failure'>;

/** Number the sentences, drop the unsafe ones and record why each dropped one failed. */
function buildRead(input: ReadInput): RifRead {
  const sentences: RifSentence[] = [];
  const failures: string[] = [];
  input.sentences.forEach((sentence, position) => {
    const numbered: RifSentence = { ...sentence, ordinal: position + 1 };
    const free = sentenceFreeVariables(numbered);
    if (free.length > 0) {
      failures.push(freeVariableFailure(numbered, free));
      return;
    }
    const unsafe = safenessFailure(numbered);
    if (unsafe !== undefined) {
      failures.push(unsafe);
      return;
    }
    sentences.push(numbered);
  });
  return {
    ...input,
    sentences,
    failures,
    empty: input.sentences.length === 0 && input.directiveSpan === undefined,
    failure: undefined,
  };
}

function failureRead(syntax: 'presentation' | 'xml', message: string): RifRead {
  return {
    syntax,
    prefixes: [],
    base: undefined,
    imports: [],
    sentences: [],
    failures: [],
    directiveSpan: undefined,
    empty: false,
    failure: message,
  };
}

/** True when the text opens like a RIF/XML document rather than a Presentation Syntax term. */
export function startsRifXml(text: string): boolean {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('<?xml') || trimmed.startsWith('<!DOCTYPE')) return true;
  return /^<[A-Za-z_][A-Za-z0-9_.-]*[\s/>]/.test(trimmed);
}

/** True when the text looks like a Presentation Syntax document: `Document( … )` after trivia. */
export function startsRifPresentation(text: string): boolean {
  const chars = Array.from(text);
  let at = 0;
  for (;;) {
    while (at < chars.length && (chars[at] === '\uFEFF' || isSpace(chars[at]))) at += 1;
    if (chars[at] === '(' && chars[at + 1] === '*') {
      let end = -1;
      for (let probe = at + 2; probe + 1 < chars.length; probe += 1) {
        if (chars[probe] === '*' && chars[probe + 1] === ')') {
          end = probe + 2;
          break;
        }
      }
      if (end === -1) return false;
      at = end;
      continue;
    }
    break;
  }
  return /^Document\s*\(/.test(chars.slice(at).join(''));
}

/** Read a RIF document in either concrete syntax. */
export function readRif(text: string): RifRead {
  if (startsRifXml(text)) return readRifXml(text);
  const chars = Array.from(text);
  let tokens: Token[];
  try {
    tokens = tokenizeRif(chars);
  } catch (error) {
    return failureRead('presentation', (error as RifFailure).message);
  }
  if (tokens.length === 0) {
    return {
      syntax: 'presentation',
      prefixes: [],
      base: undefined,
      imports: [],
      sentences: [],
      failures: [],
      directiveSpan: undefined,
      empty: true,
      failure: undefined,
    };
  }
  const p: Parser = {
    tokens,
    at: 0,
    prefixes: new Map(Object.entries(IMPLICIT_PREFIXES)),
    declared: new Set(),
    base: undefined,
    directiveStart: undefined,
    directiveEnd: undefined,
    imports: [],
    prefixList: [],
  };
  try {
    const sentences = parsePresentation(p);
    return buildRead({
      syntax: 'presentation',
      prefixes: p.prefixList,
      base: p.base,
      imports: p.imports,
      sentences,
      directiveSpan:
        p.directiveStart === undefined
          ? undefined
          : { start: p.directiveStart, end: p.directiveEnd as number },
    });
  } catch (error) {
    return failureRead('presentation', (error as RifFailure).message);
  }
}
