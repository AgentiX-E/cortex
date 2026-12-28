/**
 * Common Logic reader: reads a Common Logic document written in the CLIF dialect
 * (ISO/IEC 24707 Common Logic Interchange Format) or in KIF (Knowledge Interchange Format)
 * into one canonical formula tree per sentence, with the code-point span that stated it.
 *
 * ## What a Common Logic document carries as knowledge
 *
 * Common Logic (ISO/IEC 24707:2018) is a family of first-order logic notations that share one
 * abstract syntax and semantics. Two of its dialects are textual S-expressions: CLIF wraps a
 * text in `(cl-text <name> ...)` and writes connectives as `and`, `or`, `not`, `if`, `iff`,
 * quantifiers as `forall` / `exists` with a variable list that may carry a class, and equality
 * as `=`; KIF writes the two conditionals as `=>` and `<=>` and marks variables with a leading
 * `?`. Both allow comments (`;` to end of line and slash-star block comments), quoted strings (single
 * or double), numerals, names, function applications and zero-arity applications (`(f)`).
 *
 * A text also carries metadata: `cl-imports` names a theory it is read against (not loaded),
 * `cl-module` groups sentences under a name inside the text, and `cl-comment` annotates a
 * sentence without asserting it. The projection a caller inspects is one canonical
 * `ClifFormula` per sentence; it must not depend on which dialect the document used, so both
 * front-ends build the same tree (`k` fixed per constructor, key order fixed).
 *
 * ## What the reader refuses
 *
 * A malformed S-expression (`(` without `)`, an unterminated string or comment, a stray `)`)
 * fails the whole document because no later offset can be trusted. A sentence that breaks the
 * dialect's grammar (a connective with the wrong arity, a quantifier without variables, a
 * variable bound twice in one quantifier, an operator of the other dialect, a sentence used as
 * a term, a form that is not parenthesised) is refused by name while the other sentences still
 * decode. `cl-imports` is recorded by href and never fetched, and arithmetic or datatype
 * evaluation is left to the caller.
 */

import type { Span } from '../spi/contracts.js';

/** The textual Common Logic dialect a document was written in. */
export type ClifSyntax = 'clif' | 'kif';

/** A term of the canonical formula tree. */
export type ClifTerm =
  | { readonly t: 'v'; readonly n: string }
  | { readonly t: 'n'; readonly v: string }
  | { readonly t: 's'; readonly v: string }
  | { readonly t: 'l'; readonly v: string }
  | { readonly t: 'a'; readonly f: ClifTerm; readonly a: readonly ClifTerm[] };

/** One bound variable of a quantifier, optionally restricted to a class. */
export type ClifBinding = { readonly n: string; readonly c?: ClifTerm };

/** A formula of the canonical tree. */
export type ClifFormula =
  | { readonly k: 'atom'; readonly p: ClifTerm; readonly a: readonly ClifTerm[] }
  | { readonly k: 'eq'; readonly l: ClifTerm; readonly r: ClifTerm }
  | { readonly k: 'not'; readonly f: ClifFormula }
  | { readonly k: 'and'; readonly f: readonly ClifFormula[] }
  | { readonly k: 'or'; readonly f: readonly ClifFormula[] }
  | { readonly k: 'implies'; readonly a: ClifFormula; readonly b: ClifFormula }
  | { readonly k: 'iff'; readonly a: ClifFormula; readonly b: ClifFormula }
  | { readonly k: 'forall'; readonly v: readonly ClifBinding[]; readonly f: ClifFormula }
  | { readonly k: 'exists'; readonly v: readonly ClifBinding[]; readonly f: ClifFormula };

/** An import directive: the document it names and the module it appeared in, if any. */
export type ClifImport = { readonly href: string; readonly module?: string };

/** A module declared inside a text. */
export type ClifModule = { readonly name: string; readonly span: Span };

/** One accepted sentence, with its span, formula, variables and enclosing module. */
export type ClifSentence = {
  readonly ordinal: number;
  readonly span: Span;
  readonly formula: ClifFormula;
  readonly variables: readonly string[];
  readonly module?: string;
};

/** The reading of one Common Logic document. */
export type ClifRead =
  | {
      readonly status: 'document';
      readonly syntax: ClifSyntax;
      readonly name?: string;
      readonly imports: readonly ClifImport[];
      readonly modules: readonly ClifModule[];
      readonly sentences: readonly ClifSentence[];
      readonly failures: readonly string[];
      readonly textSpan?: Span;
    }
  | { readonly status: 'empty' }
  | { readonly status: 'failure'; readonly failure: string };

class ClifFailure extends Error {
  readonly at: number | undefined;

  constructor(message: string, at?: number) {
    super(message);
    this.at = at;
  }
}

function fail(message: string, at?: number): never {
  throw new ClifFailure(message, at);
}

/* ------------------------------------------------------------------ tokens */

type Token =
  | { readonly kind: 'lparen'; readonly start: number; readonly end: number }
  | { readonly kind: 'rparen'; readonly start: number; readonly end: number }
  | { readonly kind: 'atom'; readonly value: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'string';
      readonly value: string;
      readonly start: number;
      readonly end: number;
    };

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\uFEFF';
}

/** Skip whitespace, `;` line comments and block comments; returns the next token offset. */
function skipTrivia(chars: readonly string[], at: number): number {
  let index = at;
  for (;;) {
    while (index < chars.length && isSpace(chars[index])) index += 1;
    if (chars[index] === ';') {
      while (index < chars.length && chars[index] !== '\n') index += 1;
      continue;
    }
    if (chars[index] === '/' && chars[index + 1] === '*') {
      let end = -1;
      for (let probe = index + 2; probe + 1 < chars.length; probe += 1) {
        if (chars[probe] === '*' && chars[probe + 1] === '/') {
          end = probe + 2;
          break;
        }
      }
      if (end === -1) fail(`unterminated block comment at code point ${index}`);
      index = end;
      continue;
    }
    return index;
  }
}

function scanString(
  chars: readonly string[],
  at: number,
  quote: string,
): { value: string; end: number } {
  let end = at + 1;
  let value = '';
  while (end < chars.length && chars[end] !== quote) {
    const ch = chars[end] as string;
    if (ch === '\\') {
      const next = chars[end + 1];
      if (next === quote || next === '\\') value += next;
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
  return { value, end: end + 1 };
}

function isSymbolChar(ch: string | undefined): boolean {
  return (
    ch !== undefined &&
    !isSpace(ch) &&
    ch !== '(' &&
    ch !== ')' &&
    ch !== '"' &&
    ch !== "'" &&
    ch !== ';'
  );
}

/** Split a document into tokens carrying code-point offsets. Comments are skipped. */
function tokenizeClif(chars: readonly string[]): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < chars.length) {
    at = skipTrivia(chars, at);
    if (at >= chars.length) break;
    const ch = chars[at] as string;
    if (ch === '(') {
      tokens.push({ kind: 'lparen', start: at, end: at + 1 });
      at += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', start: at, end: at + 1 });
      at += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const scanned = scanString(chars, at, ch);
      tokens.push({ kind: 'string', value: scanned.value, start: at, end: scanned.end });
      at = scanned.end;
      continue;
    }
    const start = at;
    while (at < chars.length && isSymbolChar(chars[at])) at += 1;
    tokens.push({ kind: 'atom', value: chars.slice(start, at).join(''), start, end: at });
  }
  return tokens;
}

/* ------------------------------------------------------------------ S-expressions */

type Sexp =
  | {
      readonly kind: 'atom';
      readonly value: string;
      readonly string: boolean;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'list';
      readonly items: readonly Sexp[];
      readonly start: number;
      readonly end: number;
    };

type ListSexp = Extract<Sexp, { readonly kind: 'list' }>;

function parseSexp(tokens: readonly Token[]): Sexp[] {
  const top: Sexp[] = [];
  const stack: { items: Sexp[]; start: number }[] = [];
  for (const token of tokens) {
    if (token.kind === 'lparen') {
      stack.push({ items: [], start: token.start });
    } else if (token.kind === 'rparen') {
      const open = stack.pop();
      if (open === undefined) fail(`unexpected ")" at code point ${token.start}`);
      const list: Sexp = {
        kind: 'list',
        items: open.items,
        start: open.start,
        end: token.end,
      };
      const parent = stack.at(-1);
      if (parent === undefined) top.push(list);
      else parent.items.push(list);
    } else {
      const atom: Sexp = {
        kind: 'atom',
        value: token.value,
        string: token.kind === 'string',
        start: token.start,
        end: token.end,
      };
      const parent = stack.at(-1);
      if (parent === undefined) top.push(atom);
      else parent.items.push(atom);
    }
  }
  const open = stack.at(-1);
  if (open !== undefined) fail(`unclosed "(" opened at code point ${open.start}`);
  return top;
}

const INTEGER = /^[+-]?\d+$/;
const CLIF_OPERATORS = new Set(['and', 'or', 'not', 'if', 'iff', 'forall', 'exists', '=']);
const KIF_OPERATORS = new Set(['and', 'or', 'not', '=>', '<=>', 'forall', 'exists', '=']);

type Context = {
  readonly syntax: ClifSyntax;
  readonly operators: ReadonlySet<string>;
  readonly other: ReadonlySet<string>;
};

function operatorError(context: Context, operator: string): string | undefined {
  if (!context.other.has(operator)) return undefined;
  const dialect = context.syntax === 'clif' ? 'KIF' : 'CLIF';
  return `operator "${operator}" is ${dialect} syntax, not ${context.syntax.toUpperCase()}`;
}

function variableName(text: string, at: number): string {
  if (!text.startsWith('?')) return text;
  const name = text.slice(1);
  if (name === '') fail('"?" needs a variable name', at);
  return name;
}

type FormulaContext = {
  readonly context: Context;
  readonly bound: ReadonlySet<string>;
};

function parseTerm(sexp: Sexp, scope: FormulaContext): ClifTerm {
  if (sexp.kind === 'atom') {
    if (sexp.string) return { t: 's', v: sexp.value };
    if (sexp.value.startsWith('?')) return { t: 'v', n: variableName(sexp.value, sexp.start) };
    if (scope.bound.has(sexp.value)) return { t: 'v', n: sexp.value };
    if (INTEGER.test(sexp.value)) return { t: 'l', v: sexp.value };
    return { t: 'n', v: sexp.value };
  }
  if (sexp.items.length === 0) fail('an empty form cannot be a term');
  const head = sexp.items[0] as Sexp;
  if (head.kind !== 'atom') fail('a function application needs a name in function position');
  const name: ClifTerm = head.string ? { t: 's', v: head.value } : { t: 'n', v: head.value };
  const args = sexp.items.slice(1).map((item) => parseTerm(item, scope));
  return { t: 'a', f: name, a: args };
}

function parseBindings(sexp: Sexp, scope: FormulaContext): ClifBinding[] {
  if (sexp.kind !== 'list') fail('quantifier needs a variable list');
  if (sexp.items.length === 0) fail('quantifier needs at least one variable');
  const bindings: ClifBinding[] = [];
  const seen = new Set<string>();
  for (const item of sexp.items) {
    if (item.kind === 'atom') {
      if (item.value === '...') continue;
      if (item.string) fail('a variable name must be a name');
      const name = variableName(item.value, item.start);
      if (seen.has(name)) fail(`variable "${name}" is bound twice in one quantifier`);
      seen.add(name);
      bindings.push({ n: name });
      continue;
    }
    if (item.items.length !== 2) {
      fail(`typed variable needs exactly 2 parts, found ${item.items.length}`);
    }
    const head = item.items[0] as Sexp;
    if (head.kind !== 'atom' || head.string) {
      fail('typed variable needs a name and a class');
    }
    const name = variableName(head.value, head.start);
    if (seen.has(name)) fail(`variable "${name}" is bound twice in one quantifier`);
    seen.add(name);
    const classTerm = parseTerm(item.items[1] as Sexp, scope);
    bindings.push({ n: name, c: classTerm });
  }
  if (bindings.length === 0) fail('quantifier needs at least one variable');
  return bindings;
}

function parseFormula(sexp: Sexp, scope: FormulaContext): ClifFormula {
  if (sexp.kind !== 'list') {
    fail(`a sentence must be a parenthesised form, found "${sexp.value}"`, sexp.start);
  }
  if (sexp.items.length === 0) fail('an empty form cannot be a sentence');
  const head = sexp.items[0] as Sexp;
  const args = sexp.items.slice(1);
  if (head.kind !== 'list' && !head.string) {
    const operator = head.value;
    const dialectError = operatorError(scope.context, operator);
    if (dialectError !== undefined) fail(dialectError);
    if (scope.context.operators.has(operator)) {
      if (operator === 'not') {
        if (args.length !== 1) fail(`not needs exactly 1 argument, found ${args.length}`);
        return { k: 'not', f: parseFormula(args[0] as Sexp, scope) };
      }
      if (operator === 'and' || operator === 'or') {
        const formulas = args.map((arg) => parseFormula(arg, scope));
        return operator === 'and' ? { k: 'and', f: formulas } : { k: 'or', f: formulas };
      }
      if (operator === '=') {
        if (args.length !== 2) fail(`= needs exactly 2 arguments, found ${args.length}`);
        return {
          k: 'eq',
          l: parseTerm(args[0] as Sexp, scope),
          r: parseTerm(args[1] as Sexp, scope),
        };
      }
      if (operator === 'if' || operator === '=>' || operator === 'iff' || operator === '<=>') {
        const connective = operator === 'if' || operator === '=>' ? 'implies' : 'iff';
        if (args.length !== 2) {
          fail(`${operator} needs exactly 2 arguments, found ${args.length}`);
        }
        const left = parseFormula(args[0] as Sexp, scope);
        const right = parseFormula(args[1] as Sexp, scope);
        return { k: connective, a: left, b: right };
      }
      // The operators set holds only `forall` and `exists` beyond the connectives above.
      if (args.length !== 2) {
        fail(`${operator} needs a variable list and a body, found ${args.length} arguments`);
      }
      const bindings = parseBindings(args[0] as Sexp, scope);
      const names = new Set(scope.bound);
      for (const binding of bindings) names.add(binding.n);
      const inner = parseFormula(args[1] as Sexp, { context: scope.context, bound: names });
      return operator === 'forall'
        ? { k: 'forall', v: bindings, f: inner }
        : { k: 'exists', v: bindings, f: inner };
    }
  }
  if (head.kind === 'list') fail('a predicate must be a name or a string, found a form');
  const predicate: ClifTerm = head.string ? { t: 's', v: head.value } : { t: 'n', v: head.value };
  const terms = args.map((arg) => parseTerm(arg, scope));
  return { k: 'atom', p: predicate, a: terms };
}

function collectTermVariables(term: ClifTerm, out: string[], seen: Set<string>): void {
  if (term.t === 'v') {
    if (!seen.has(term.n)) {
      seen.add(term.n);
      out.push(term.n);
    }
    return;
  }
  if (term.t === 'a') {
    collectTermVariables(term.f, out, seen);
    for (const arg of term.a) collectTermVariables(arg, out, seen);
  }
}

function collectVariables(formula: ClifFormula, out: string[], seen: Set<string>): void {
  switch (formula.k) {
    case 'atom':
      collectTermVariables(formula.p, out, seen);
      for (const arg of formula.a) collectTermVariables(arg, out, seen);
      return;
    case 'eq':
      collectTermVariables(formula.l, out, seen);
      collectTermVariables(formula.r, out, seen);
      return;
    case 'not':
      collectVariables(formula.f, out, seen);
      return;
    case 'and':
    case 'or':
      for (const item of formula.f) collectVariables(item, out, seen);
      return;
    case 'implies':
    case 'iff':
      collectVariables(formula.a, out, seen);
      collectVariables(formula.b, out, seen);
      return;
    case 'forall':
    case 'exists':
      for (const binding of formula.v) {
        if (!seen.has(binding.n)) {
          seen.add(binding.n);
          out.push(binding.n);
        }
        if (binding.c !== undefined) collectTermVariables(binding.c, out, seen);
      }
      collectVariables(formula.f, out, seen);
      return;
  }
}

/* ------------------------------------------------------------------ document structure */

type ParseState = {
  readonly context: Context;
  readonly imports: ClifImport[];
  readonly modules: ClifModule[];
  readonly sentences: ClifSentence[];
  readonly failures: string[];
  name?: string;
  textSpan?: Span;
  textSeen: boolean;
};

function headName(sexp: ListSexp): string | undefined {
  const head = sexp.items[0];
  if (head === undefined || head.kind !== 'atom' || head.string) return undefined;
  return head.value;
}

function textOfName(sexp: Sexp, what: string): string {
  if (sexp.kind !== 'atom') fail(`${what} must be a name or a string, found a list`);
  if (sexp.value === '') fail(`${what} must not be empty`);
  return sexp.value;
}

function parseImport(sexp: ListSexp, state: ParseState, module: string | undefined): void {
  const args = sexp.items.slice(1);
  if (args.length !== 1) fail(`cl-imports needs exactly 1 argument, found ${args.length}`);
  const href = textOfName(args[0] as Sexp, 'cl-imports argument');
  const entry: ClifImport = module === undefined ? { href } : { href, module };
  state.imports.push(entry);
}

function parseComment(sexp: ListSexp): void {
  const args = sexp.items.slice(1);
  if (args.length !== 1) fail(`cl-comment needs exactly 1 argument, found ${args.length}`);
  const arg = args[0] as Sexp;
  if (arg.kind !== 'atom' || arg.value === '') {
    fail('cl-comment argument must be a name or a string');
  }
}

function parseModule(sexp: ListSexp, state: ParseState): string | undefined {
  const items = sexp.items;
  const nameItem = items[1];
  if (nameItem === undefined) fail('cl-module needs a name');
  const name = textOfName(nameItem, 'cl-module name');
  const last = nameItem as Sexp;
  state.modules.push({ name, span: { start: sexp.start, end: last.end } });
  for (const child of items.slice(2)) {
    const fatal = consumeForm(child, state, name, true);
    if (fatal !== undefined) return fatal;
  }
  return undefined;
}

function parseText(sexp: ListSexp, state: ParseState): string | undefined {
  if (state.textSeen) return 'document carries more than one cl-text';
  state.textSeen = true;
  const items = sexp.items;
  let cursor = 1;
  const first = items[cursor];
  let headerEnd = sexp.start;
  if (first !== undefined && first.kind === 'atom') {
    state.name = textOfName(first, 'cl-text name');
    headerEnd = first.end;
    cursor += 1;
  } else {
    headerEnd = (items[0] as Sexp).end;
  }
  state.textSpan = { start: sexp.start, end: headerEnd };
  for (const child of items.slice(cursor)) {
    const fatal = consumeForm(child, state, undefined, true);
    if (fatal !== undefined) return fatal;
  }
  return undefined;
}

function sentenceFrom(sexp: Sexp, state: ParseState, module: string | undefined): void {
  const formula = parseFormula(sexp, { context: state.context, bound: new Set() });
  const variables: string[] = [];
  collectVariables(formula, variables, new Set());
  const ordinal = state.sentences.length + 1;
  const sentence: ClifSentence = {
    ordinal,
    span: { start: sexp.start, end: sexp.end },
    formula,
    variables,
    ...(module === undefined ? {} : { module }),
  };
  state.sentences.push(sentence);
}

function guarded(sexp: Sexp, state: ParseState, run: () => string | undefined): string | undefined {
  try {
    return run();
  } catch (error) {
    const failure = error as ClifFailure;
    state.failures.push(`${failure.message} at code point ${failure.at ?? sexp.start}`);
    return undefined;
  }
}

function consumeForm(
  sexp: Sexp,
  state: ParseState,
  module: string | undefined,
  insideText: boolean,
): string | undefined {
  if (sexp.kind !== 'list') {
    return guarded(sexp, state, () => {
      sentenceFrom(sexp, state, module);
      return undefined;
    });
  }
  const head = headName(sexp);
  if (head === 'cl-text') {
    if (insideText || module !== undefined) return 'cl-text cannot be nested';
    return guarded(sexp, state, () => parseText(sexp, state));
  }
  if (head === 'cl-module') {
    if (module !== undefined) return 'a cl-module cannot be nested in another cl-module';
    return guarded(sexp, state, () => parseModule(sexp, state));
  }
  if (head === 'cl-imports') {
    return guarded(sexp, state, () => {
      parseImport(sexp, state, module);
      return undefined;
    });
  }
  if (head === 'cl-comment') {
    return guarded(sexp, state, () => {
      parseComment(sexp);
      return undefined;
    });
  }
  return guarded(sexp, state, () => {
    sentenceFrom(sexp, state, module);
    return undefined;
  });
}

function detectSyntax(tokens: readonly Token[]): ClifSyntax {
  for (const token of tokens) {
    if (token.kind !== 'atom') continue;
    if (
      token.value === 'cl-text' ||
      token.value === 'cl-module' ||
      token.value === 'cl-imports' ||
      token.value === 'cl-comment' ||
      token.value === 'if' ||
      token.value === 'iff'
    ) {
      return 'clif';
    }
  }
  for (const token of tokens) {
    if (token.kind !== 'atom') continue;
    if (token.value === '=>' || token.value === '<=>') return 'kif';
    if (token.value.startsWith('?') && token.value.length > 1) return 'kif';
  }
  return 'clif';
}

/** Whether the first token that is not whitespace or a comment opens a form. */
function startsWithForm(text: string): boolean {
  let index = 0;
  while (index < text.length) {
    const ch = text.charAt(index);
    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === ';') {
      while (index < text.length && text[index] !== '\n') index += 1;
      continue;
    }
    if (ch === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      if (end === -1) return false;
      index = end + 2;
      continue;
    }
    return ch === '(';
  }
  return false;
}

export function looksLikeClif(text: string): boolean {
  // A Common Logic document is an S-expression text, so a JSON, YAML or markup container whose string
  // values carry embedded formulas is not one: the first significant character decides that before the
  // content patterns run. Without this guard a JSON ontology description that mentions `(forall …)`
  // was claimed by a higher-confidence content probe than its own format's.
  if (!startsWithForm(text)) return false;
  if (/\(\s*cl-(?:text|module|imports|comment)(?=[\s()])/.test(text)) return true;
  return (
    /\(\s*(?:forall|exists)(?=[\s()])/.test(text) &&
    /\(\s*(?:and|or|not|if|iff|=>|<=>|=)(?=[\s()])/.test(text)
  );
}

function contextOf(syntax: ClifSyntax): Context {
  const operators = syntax === 'clif' ? CLIF_OPERATORS : KIF_OPERATORS;
  const foreign = syntax === 'clif' ? KIF_OPERATORS : CLIF_OPERATORS;
  const other = new Set([...foreign].filter((operator) => !operators.has(operator)));
  return { syntax, operators, other };
}

/**
 * Read one Common Logic document. `syntax` overrides the dialect inferred from the tokens.
 */
export function readClif(text: string, syntax?: ClifSyntax): ClifRead {
  const chars = Array.from(text);
  let tokens: Token[];
  try {
    tokens = tokenizeClif(chars);
  } catch (error) {
    return { status: 'failure', failure: (error as ClifFailure).message };
  }
  if (tokens.length === 0) return { status: 'empty' };
  const dialect = syntax ?? detectSyntax(tokens);
  let top: Sexp[];
  try {
    top = parseSexp(tokens);
  } catch (error) {
    return { status: 'failure', failure: (error as ClifFailure).message };
  }
  const state: ParseState = {
    context: contextOf(dialect),
    imports: [],
    modules: [],
    sentences: [],
    failures: [],
    textSeen: false,
  };
  for (const form of top) {
    if (form.kind !== 'list') {
      return {
        status: 'failure',
        failure: `top-level form must be a list, found "${form.value}" at code point ${form.start}`,
      };
    }
    const fatal = consumeForm(form, state, undefined, false);
    if (fatal !== undefined) return { status: 'failure', failure: fatal };
  }
  return {
    status: 'document',
    syntax: dialect,
    ...(state.name === undefined ? {} : { name: state.name }),
    imports: state.imports,
    modules: state.modules,
    sentences: state.sentences,
    failures: state.failures,
    ...(state.textSpan === undefined ? {} : { textSpan: state.textSpan }),
  };
}
