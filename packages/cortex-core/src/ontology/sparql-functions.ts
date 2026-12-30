/**
 * The SHACL SPARQL function library (`sparql:` in `http://www.w3.org/ns/sparql#`), section 5 of the
 * SHACL 1.2 node-expression draft.
 *
 * These are the functions that map argument values to one value: arithmetic, string, date and
 * term/cast operations. The five functions that have to see an argument's evaluation state rather
 * than its value (`sparql:coalesce`, `sparql:if`, `sparql:bound`, `sparql:logical-and`,
 * `sparql:logical-or`) are applied in `node-expr.ts`, where the argument outcomes are known.
 *
 * Every function here takes evaluated nodes and answers either a term or an error with a reason; the
 * caller turns the error into an evaluation failure, which is how the draft's section 5 defines a
 * SPARQL error. Argument counts are checked in one table rather than in each arm so that the
 * wrong-arity answer is one branch with one message, not eighty copies of it.
 *
 * Numeric semantics follow SPARQL's promotion rules: integer and decimal arithmetic is exact (a
 * decimal is a scaled BigInt so `4.0` and `42.0` come out with the lexical form the suite expects),
 * and a float or double operand switches the operation to IEEE double. Division by zero is an error
 * for exact operands. The hash functions use the in-package digests in `hashes.ts` and
 * `cache/sha256.ts`, so this module adds no platform surface to the browser bundle.
 */

import { sha256Hex } from '../cache/sha256.js';
import { md5Hex, sha1Hex, sha384Hex, sha512Hex } from './hashes.js';
import {
  XSD,
  blankNode,
  codePointCompare,
  dirLangLiteral,
  iri,
  langLiteral,
  literal,
  termKey,
  tripleTerm,
  type Literal,
  type Term,
} from './terms.js';

type SparqlResult =
  { readonly ok: true; readonly term: Term } | { readonly ok: false; readonly reason: string };

const ok = (term: Term): SparqlResult => ({ ok: true, term });
const error = (reason: string): SparqlResult => ({ ok: false, reason });

const XSD_STRING = `${XSD}string`;
const XSD_INTEGER = `${XSD}integer`;
const XSD_DECIMAL = `${XSD}decimal`;
const XSD_DOUBLE = `${XSD}double`;
const XSD_BOOLEAN = `${XSD}boolean`;
const XSD_DATE = `${XSD}date`;
const XSD_DATETIME = `${XSD}dateTime`;
const XSD_DAYTIME = `${XSD}dayTimeDuration`;

/** Argument count bounds per function; a name missing here is not a SPARQL function. */
const ARITY: Readonly<Record<string, readonly [number, number]>> = {
  abs: [1, 1],
  bnode: [0, 0],
  ceil: [1, 1],
  concat: [1, Number.POSITIVE_INFINITY],
  contains: [2, 2],
  datatype: [1, 1],
  day: [1, 1],
  divide: [2, 2],
  'encode-for-uri': [1, 1],
  equals: [2, 2],
  floor: [1, 1],
  'greater-than': [2, 2],
  'greater-than-or-equal': [2, 2],
  hasLang: [1, 1],
  hasLangdir: [1, 1],
  hours: [1, 1],
  iri: [1, 1],
  isBlank: [1, 1],
  isIRI: [1, 1],
  isLiteral: [1, 1],
  isNumeric: [1, 1],
  isTriple: [1, 1],
  isURI: [1, 1],
  lang: [1, 1],
  langdir: [1, 1],
  langMatches: [2, 2],
  lcase: [1, 1],
  'less-than': [2, 2],
  'less-than-or-equal': [2, 2],
  'logical-not': [1, 1],
  md5: [1, 1],
  minutes: [1, 1],
  month: [1, 1],
  multiply: [2, 2],
  'not-equals': [2, 2],
  now: [0, 0],
  object: [1, 1],
  plus: [2, 2],
  predicate: [1, 1],
  rand: [0, 0],
  regex: [2, 3],
  replace: [3, 4],
  round: [1, 1],
  sameTerm: [2, 2],
  sameValue: [2, 2],
  seconds: [1, 1],
  sha1: [1, 1],
  sha256: [1, 1],
  sha384: [1, 1],
  sha512: [1, 1],
  str: [1, 1],
  strafter: [2, 2],
  strbefore: [2, 2],
  strdt: [2, 2],
  strends: [2, 2],
  strlang: [2, 2],
  strlangdir: [3, 3],
  strlen: [1, 1],
  strstarts: [2, 2],
  struuid: [0, 0],
  subject: [1, 1],
  substr: [2, 3],
  subtract: [2, 2],
  timezone: [1, 1],
  triple: [3, 3],
  tz: [1, 1],
  ucase: [1, 1],
  'unary-minus': [1, 1],
  'unary-plus': [1, 1],
  uri: [1, 1],
  uuid: [0, 0],
  year: [1, 1],
};

/**
 * The functions that observe whether an argument is unbound or failed, so they are applied lazily
 * in `node-expr.ts` rather than through {@link applySparqlFunction}.
 */
const LAZY_FUNCTIONS: ReadonlySet<string> = new Set([
  'bound',
  'coalesce',
  'if',
  'logical-and',
  'logical-or',
]);

/** Whether `name` is one of the SPARQL functions of the node-expression specification §5. */
export function isSparqlFunction(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(ARITY, name) || LAZY_FUNCTIONS.has(name);
}

const INTEGER_LOCALS = new Set([
  'integer',
  'int',
  'long',
  'short',
  'byte',
  'nonNegativeInteger',
  'positiveInteger',
  'nonPositiveInteger',
  'negativeInteger',
  'unsignedLong',
  'unsignedInt',
  'unsignedShort',
  'unsignedByte',
]);

const booleanLiteral = (value: boolean): Term => literal(value ? 'true' : 'false', XSD_BOOLEAN);

/** The lexical value of a string-like literal: plain, language-tagged or directional. */
function textOf(term: Term): string | undefined {
  if (term.kind !== 'literal') return undefined;
  if (term.language !== undefined) return term.value;
  return term.datatype === XSD_STRING ? term.value : undefined;
}

/** A plain `xsd:string` literal, the form the constructor functions accept. */
function simpleString(term: Term): string | undefined {
  if (term.kind !== 'literal' || term.language !== undefined) return undefined;
  return term.datatype === XSD_STRING ? term.value : undefined;
}

type Numeric = {
  readonly kind: 'integer' | 'decimal' | 'double';
  readonly value: number;
  readonly scaled: bigint;
  readonly scale: number;
};

function decimalParts(
  text: string,
): { readonly scaled: bigint; readonly scale: number } | undefined {
  const match = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(text);
  if (match === null) return undefined;
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = match[2] as string;
  const fraction = match[3] ?? '';
  return { scaled: sign * BigInt(`${whole}${fraction}`), scale: fraction.length };
}

function numericOf(term: Term): Numeric | undefined {
  if (term.kind !== 'literal') return undefined;
  const local = term.datatype.startsWith(XSD) ? term.datatype.slice(XSD.length) : '';
  if (INTEGER_LOCALS.has(local)) {
    if (!/^[+-]?[0-9]+$/.test(term.value)) return undefined;
    return { kind: 'integer', value: Number(term.value), scaled: BigInt(term.value), scale: 0 };
  }
  if (local === 'decimal') {
    const parsed = decimalParts(term.value);
    if (parsed === undefined) return undefined;
    return {
      kind: 'decimal',
      value: Number(term.value),
      scaled: parsed.scaled,
      scale: parsed.scale,
    };
  }
  if (local === 'float' || local === 'double') {
    const value = Number(term.value);
    if (Number.isNaN(value)) return undefined;
    return { kind: 'double', value, scaled: 0n, scale: 0 };
  }
  return undefined;
}

function decimalLiteral(scaled: bigint, scale: number): Literal {
  const width = Math.max(scale, 1);
  const value = width === scale ? scaled : scaled * 10n ** BigInt(width - scale);
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(width + 1, '0');
  const whole = digits.slice(0, digits.length - width);
  const fraction = digits.slice(digits.length - width);
  return literal(`${negative ? '-' : ''}${whole}.${fraction}`, XSD_DECIMAL);
}

function numericResult(kind: 'integer' | 'decimal', scaled: bigint, scale: number): Term {
  return kind === 'integer'
    ? literal(scaled.toString(), XSD_INTEGER)
    : decimalLiteral(scaled, scale);
}

const promotion = (left: Numeric, right: Numeric): Numeric['kind'] =>
  left.kind === 'double' || right.kind === 'double'
    ? 'double'
    : left.kind === 'decimal' || right.kind === 'decimal'
      ? 'decimal'
      : 'integer';

function arithmetic(name: string, args: readonly Term[]): SparqlResult {
  const left = numericOf(args[0] as Term);
  const right = numericOf(args[1] as Term);
  if (left === undefined || right === undefined) {
    return error(`sparql:${name} expects numeric arguments`);
  }
  const kind = promotion(left, right);
  if (kind === 'double') {
    const value =
      name === 'plus'
        ? left.value + right.value
        : name === 'subtract'
          ? left.value - right.value
          : name === 'multiply'
            ? left.value * right.value
            : left.value / right.value;
    return ok(literal(String(value), XSD_DOUBLE));
  }
  if (name === 'plus' || name === 'subtract') {
    const scale = Math.max(left.scale, right.scale);
    const l = left.scaled * 10n ** BigInt(scale - left.scale);
    const r = right.scaled * 10n ** BigInt(scale - right.scale);
    return ok(numericResult(kind, name === 'plus' ? l + r : l - r, scale));
  }
  if (name === 'multiply') {
    return ok(numericResult(kind, left.scaled * right.scaled, left.scale + right.scale));
  }
  if (right.scaled === 0n) return error('sparql:divide by zero');
  const align = Math.max(left.scale, right.scale);
  const l = left.scaled * 10n ** BigInt(align - left.scale);
  const r = right.scaled * 10n ** BigInt(align - right.scale);
  let quotient = (l * 10n ** 18n) / r;
  let scale = 18;
  while (scale > 1 && quotient % 10n === 0n) {
    quotient /= 10n;
    scale -= 1;
  }
  return ok(decimalLiteral(quotient, scale));
}

function unaryNumeric(name: string, term: Term): SparqlResult {
  const numeric = numericOf(term);
  if (numeric === undefined) return error(`sparql:${name} expects a numeric argument`);
  const kind = numeric.kind;
  if (kind === 'double') {
    const value =
      name === 'abs'
        ? Math.abs(numeric.value)
        : name === 'unary-minus'
          ? -numeric.value
          : name === 'unary-plus'
            ? numeric.value
            : name === 'ceil'
              ? Math.ceil(numeric.value)
              : name === 'floor'
                ? Math.floor(numeric.value)
                : Math.round(numeric.value);
    return ok(literal(String(value), XSD_DOUBLE));
  }
  if (name === 'abs') {
    return ok(
      numericResult(kind, numeric.scaled < 0n ? -numeric.scaled : numeric.scaled, numeric.scale),
    );
  }
  if (name === 'unary-minus') return ok(numericResult(kind, -numeric.scaled, numeric.scale));
  if (name === 'unary-plus') return ok(numericResult(kind, numeric.scaled, numeric.scale));
  if (kind === 'integer') return ok(literal(numeric.scaled.toString(), XSD_INTEGER));
  const unit = 10n ** BigInt(numeric.scale);
  const negative = numeric.scaled < 0n;
  const magnitude = negative ? -numeric.scaled : numeric.scaled;
  const whole = magnitude / unit;
  const rest = magnitude % unit;
  if (name === 'ceil') {
    const rounded = negative ? -whole : rest === 0n ? whole : whole + 1n;
    return ok(decimalLiteral(rounded, 0));
  }
  if (name === 'floor') {
    const rounded = negative ? (rest === 0n ? -whole : -(whole + 1n)) : whole;
    return ok(decimalLiteral(rounded, 0));
  }
  const up = rest * 2n >= unit;
  const rounded = up ? whole + 1n : whole;
  return ok(decimalLiteral(negative ? -rounded : rounded, 0));
}

type DateParts = {
  readonly year: string;
  readonly month: string;
  readonly day: string;
  readonly hours?: string;
  readonly minutes?: string;
  readonly seconds?: string;
  readonly zone?: string;
};

function dateParts(term: Term): DateParts | undefined {
  if (term.kind !== 'literal') return undefined;
  if (term.datatype === XSD_DATETIME) {
    const match =
      /^(-?\d{4,})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})?$/.exec(
        term.value,
      );
    if (match === null) return undefined;
    return {
      year: match[1] as string,
      month: match[2] as string,
      day: match[3] as string,
      hours: match[4] as string,
      minutes: match[5] as string,
      seconds: match[6] as string,
      ...(match[7] === undefined ? {} : { zone: match[7] }),
    };
  }
  if (term.datatype === XSD_DATE) {
    const match = /^(-?\d{4,})-(\d{2})-(\d{2})(Z|[+-]\d{2}:\d{2})?$/.exec(term.value);
    if (match === null) return undefined;
    return {
      year: match[1] as string,
      month: match[2] as string,
      day: match[3] as string,
      ...(match[4] === undefined ? {} : { zone: match[4] }),
    };
  }
  return undefined;
}

/** Whether two terms can be ordered, and the comparison result when they can. */
function compareTerms(left: Term, right: Term): number | undefined {
  const leftNumber = numericOf(left);
  const rightNumber = numericOf(right);
  if (leftNumber !== undefined && rightNumber !== undefined) {
    return leftNumber.value < rightNumber.value ? -1 : leftNumber.value > rightNumber.value ? 1 : 0;
  }
  const leftText = textOf(left);
  const rightText = textOf(right);
  if (leftText !== undefined && rightText !== undefined) {
    if (left.kind !== 'literal' || right.kind !== 'literal') return undefined;
    if (left.language !== right.language || left.direction !== right.direction) return undefined;
    return codePointCompare(leftText, rightText);
  }
  const leftDate = dateParts(left);
  const rightDate = dateParts(right);
  if (leftDate !== undefined && rightDate !== undefined) {
    if (left.kind !== 'literal' || right.kind !== 'literal') return undefined;
    const l = Date.parse(left.value);
    const r = Date.parse(right.value);
    if (Number.isNaN(l) || Number.isNaN(r)) return undefined;
    return l < r ? -1 : l > r ? 1 : 0;
  }
  if (
    left.kind === 'literal' &&
    right.kind === 'literal' &&
    left.datatype === XSD_BOOLEAN &&
    right.datatype === XSD_BOOLEAN
  ) {
    if (left.value === right.value) return 0;
    return left.value === 'false' ? -1 : 1;
  }
  return undefined;
}

function compareBoolean(name: string, args: readonly Term[]): SparqlResult {
  const compared = compareTerms(args[0] as Term, args[1] as Term);
  if (compared === undefined) return error(`sparql:${name} cannot compare these terms`);
  const answer =
    name === 'greater-than'
      ? compared > 0
      : name === 'greater-than-or-equal'
        ? compared >= 0
        : name === 'less-than'
          ? compared < 0
          : name === 'less-than-or-equal'
            ? compared <= 0
            : name === 'equals' || name === 'sameValue'
              ? compared === 0
              : compared !== 0;
  return ok(booleanLiteral(answer));
}

function stringOperation(name: string, args: readonly Term[]): SparqlResult {
  if (name === 'concat') {
    let joined = '';
    for (const arg of args) {
      const text = textOf(arg);
      if (text === undefined) return error('sparql:concat expects string literals');
      joined += text;
    }
    return ok(literal(joined));
  }
  const first = textOf(args[0] as Term);
  if (first === undefined) return error(`sparql:${name} expects a string literal`);
  if (name === 'encode-for-uri') {
    return ok(
      literal(
        encodeURIComponent(first).replace(
          /[!'()*]/g,
          (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
        ),
      ),
    );
  }
  if (name === 'strlen') return ok(literal(String(Array.from(first).length), XSD_INTEGER));
  if (name === 'ucase') return ok(literal(first.toUpperCase()));
  if (name === 'lcase') return ok(literal(first.toLowerCase()));
  if (name === 'substr') {
    const start = numericOf(args[1] as Term);
    if (start === undefined || !Number.isInteger(start.value)) {
      return error('sparql:substr expects an integer start');
    }
    const characters = Array.from(first);
    const from = Math.max(start.value - 1, 0);
    if (args.length === 2) return ok(literal(characters.slice(from).join('')));
    const length = numericOf(args[2] as Term);
    if (length === undefined || !Number.isInteger(length.value)) {
      return error('sparql:substr expects an integer length');
    }
    return ok(literal(characters.slice(from, from + Math.max(length.value, 0)).join('')));
  }
  const second = textOf(args[1] as Term);
  if (name === 'strdt' || name === 'strlang' || name === 'strlangdir') {
    const plain = simpleString(args[0] as Term);
    if (plain === undefined) return error(`sparql:${name} expects a plain string literal`);
    if (name === 'strdt') {
      if ((args[1] as Term).kind !== 'iri') return error('sparql:strdt expects an IRI datatype');
      return ok(literal(plain, (args[1] as { value: string }).value));
    }
    if (second === undefined) return error(`sparql:${name} expects a language tag`);
    if (name === 'strlang') return ok(langLiteral(plain, second));
    const direction = textOf(args[2] as Term);
    if (direction !== 'ltr' && direction !== 'rtl') {
      return error('sparql:strlangdir expects "ltr" or "rtl"');
    }
    return ok(dirLangLiteral(plain, second, direction));
  }
  if (name === 'langMatches') {
    const tag = first.toLowerCase();
    const pattern = second;
    if (pattern === undefined) return error('sparql:langMatches expects two strings');
    if (pattern === '*') return ok(booleanLiteral(tag.length > 0));
    const wanted = pattern.toLowerCase();
    return ok(booleanLiteral(tag === wanted || tag.startsWith(`${wanted}-`)));
  }
  if (second === undefined) return error(`sparql:${name} expects string literals`);
  if (name === 'contains') return ok(booleanLiteral(first.includes(second)));
  if (name === 'strstarts') return ok(booleanLiteral(first.startsWith(second)));
  if (name === 'strends') return ok(booleanLiteral(first.endsWith(second)));
  if (name === 'strbefore') {
    const at = first.indexOf(second);
    return ok(literal(at === -1 ? '' : first.slice(0, at)));
  }
  if (name === 'strafter') {
    const at = first.indexOf(second);
    return ok(literal(at === -1 ? '' : first.slice(at + second.length)));
  }
  if (name === 'regex' || name === 'replace') {
    const flagTerm = name === 'regex' ? args[2] : args[3];
    const flagsText = flagTerm === undefined ? '' : (textOf(flagTerm) ?? '');
    try {
      if (name === 'regex') {
        const pattern = new RegExp(second, flagsText);
        return ok(booleanLiteral(pattern.test(first)));
      }
      const replacement = textOf(args[2] as Term);
      if (replacement === undefined) return error('sparql:replace expects a replacement string');
      const pattern = new RegExp(second, flagsText.includes('g') ? flagsText : `${flagsText}g`);
      return ok(literal(first.replace(pattern, replacement)));
    } catch {
      return error(`sparql:${name} received an invalid regular expression`);
    }
  }
  return error(`sparql:${name} is not a string function`);
}

/**
 * The non-deterministic inputs of the SPARQL function library.
 *
 * `sparql:now`, `sparql:rand`, `sparql:uuid`, `sparql:struuid` and `sparql:bnode` are, by the
 * specification, not functions of their arguments: they read a clock, an entropy pool or a fresh
 * node counter. The ontology layer may not read any of those itself
 * (`tools/ontology-independence.mjs` refuses `new Date` and `Math.random`), so the caller passes
 * the answers in as a source. One source per evaluation is what makes `now` constant inside one
 * query execution, as SPARQL requires of NOW, while `random` and `uuid` advance call by call.
 */
export type SparqlSource = {
  /** The xsd:dateTime lexical form answered by `now`: fixed for the whole evaluation. */
  readonly now: string;
  /** The next value in [0, 1) for `rand`. */
  random(): number;
  /** A lowercase UUID-shaped string, unique per call, for `uuid` and `struuid`. */
  uuid(): string;
  /** A blank node label, unique per call, for `bnode`. */
  blank(): string;
};

/**
 * The deterministic source: time frozen at the Unix epoch, a fixed-seed sequence for `rand` and
 * `uuid`, and a counter for `bnode` labels. Two sources made with no arguments produce the same
 * sequence, so an evaluation over the same graphs answers the same report on every run; a host
 * that wants the wall clock injects a source that reads one. The sequence is a reproducibility
 * device, not a security source, and is documented as such.
 */
export function deterministicSparqlSource(): SparqlSource {
  let state = 0x9e3779b9;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  let blanks = 0;
  return {
    now: '1970-01-01T00:00:00.000Z',
    random: next,
    uuid(): string {
      const hex = '0123456789abcdef';
      let out = '';
      for (let i = 0; i < 36; i += 1) {
        if (i === 8 || i === 13 || i === 18 || i === 23) out += '-';
        else if (i === 14) out += '4';
        else if (i === 19) out += hex[8 + Math.floor(next() * 4)] as string;
        else out += hex[Math.floor(next() * 16)] as string;
      }
      return out;
    },
    blank(): string {
      blanks += 1;
      return `sparql-bnode-${blanks}`;
    },
  };
}

/** Applies one eager SPARQL function to evaluated argument values under `source`. */
export function applySparqlFunction(
  name: string,
  args: readonly Term[],
  source: SparqlSource,
): SparqlResult {
  const bounds = ARITY[name];
  if (bounds === undefined) return error(`unknown SPARQL function ${name}`);
  if (args.length < bounds[0] || args.length > bounds[1]) {
    return error(
      `sparql:${name} expects ${bounds[0] === bounds[1] ? bounds[0] : `${bounds[0]}..${bounds[1]}`} argument(s), got ${args.length}`,
    );
  }
  const first = args[0] as Term;
  if (
    name === 'abs' ||
    name === 'ceil' ||
    name === 'floor' ||
    name === 'round' ||
    name === 'unary-minus' ||
    name === 'unary-plus'
  ) {
    return unaryNumeric(name, first);
  }
  if (name === 'plus' || name === 'subtract' || name === 'multiply' || name === 'divide') {
    return arithmetic(name, args);
  }
  if (
    name === 'greater-than' ||
    name === 'greater-than-or-equal' ||
    name === 'less-than' ||
    name === 'less-than-or-equal' ||
    name === 'equals' ||
    name === 'not-equals' ||
    name === 'sameValue'
  ) {
    return compareBoolean(name, args);
  }
  if (
    name === 'concat' ||
    name === 'contains' ||
    name === 'encode-for-uri' ||
    name === 'langMatches' ||
    name === 'lcase' ||
    name === 'regex' ||
    name === 'replace' ||
    name === 'strbefore' ||
    name === 'strafter' ||
    name === 'strdt' ||
    name === 'strends' ||
    name === 'strstarts' ||
    name === 'strlang' ||
    name === 'strlangdir' ||
    name === 'strlen' ||
    name === 'substr' ||
    name === 'ucase'
  ) {
    return stringOperation(name, args);
  }
  switch (name) {
    case 'bnode':
      return ok(blankNode(source.blank()));
    case 'datatype':
      return first.kind === 'literal'
        ? ok(iri(first.datatype))
        : error('sparql:datatype expects a literal');
    case 'day':
    case 'hours':
    case 'minutes':
    case 'month':
    case 'seconds':
    case 'timezone':
    case 'tz':
    case 'year': {
      const parts = dateParts(first);
      if (parts === undefined) return error(`sparql:${name} expects a date or dateTime`);
      if (name === 'year') return ok(literal(String(Number(parts.year)), XSD_INTEGER));
      if (name === 'month') return ok(literal(String(Number(parts.month)), XSD_INTEGER));
      if (name === 'day') return ok(literal(String(Number(parts.day)), XSD_INTEGER));
      if (name === 'hours' || name === 'minutes' || name === 'seconds') {
        const value =
          name === 'hours' ? parts.hours : name === 'minutes' ? parts.minutes : parts.seconds;
        if (value === undefined) {
          return error(`sparql:${name} expects a dateTime, not a date`);
        }
        if (name === 'seconds') return ok(literal(value, XSD_DECIMAL));
        return ok(literal(String(Number(value)), XSD_INTEGER));
      }
      if (name === 'tz') return ok(literal(parts.zone ?? ''));
      const zone = parts.zone;
      if (zone === undefined) return error('sparql:timezone expects a dateTime with a timezone');
      if (zone === 'Z') return ok(literal('PT0S', XSD_DAYTIME));
      const sign = zone.startsWith('-') ? '-' : '';
      const hours = Number(zone.slice(1, 3));
      const minutes = Number(zone.slice(4, 6));
      let body = 'PT';
      if (hours !== 0) body += `${hours}H`;
      if (minutes !== 0) body += `${minutes}M`;
      if (body === 'PT') body = 'PT0S';
      return ok(literal(`${sign}${body}`, XSD_DAYTIME));
    }
    case 'hasLang':
      return ok(booleanLiteral(first.kind === 'literal' && first.language !== undefined));
    case 'hasLangdir':
      return ok(booleanLiteral(first.kind === 'literal' && first.direction !== undefined));
    case 'iri':
    case 'uri': {
      if (first.kind === 'iri') return ok(first);
      const text = simpleString(first);
      return text === undefined
        ? error(`sparql:${name} expects a string literal or an IRI`)
        : ok(iri(text));
    }
    case 'isBlank':
      return ok(booleanLiteral(first.kind === 'blank'));
    case 'isIRI':
    case 'isURI':
      return ok(booleanLiteral(first.kind === 'iri'));
    case 'isLiteral':
      return ok(booleanLiteral(first.kind === 'literal'));
    case 'isNumeric':
      return ok(booleanLiteral(numericOf(first) !== undefined));
    case 'isTriple':
      return ok(booleanLiteral(first.kind === 'triple'));
    case 'lang':
      return ok(literal(first.kind === 'literal' ? (first.language ?? '') : ''));
    case 'langdir':
      return ok(literal(first.kind === 'literal' ? (first.direction ?? '') : ''));
    case 'logical-not': {
      if (first.kind !== 'literal' || first.datatype !== XSD_BOOLEAN) {
        return error('sparql:logical-not expects a boolean');
      }
      return ok(booleanLiteral(first.value !== 'true'));
    }
    case 'md5':
    case 'sha1':
    case 'sha256':
    case 'sha384':
    case 'sha512': {
      const text = textOf(first);
      if (text === undefined) return error(`sparql:${name} expects a string literal`);
      const digest =
        name === 'md5'
          ? md5Hex(text)
          : name === 'sha1'
            ? sha1Hex(text)
            : name === 'sha256'
              ? sha256Hex(text)
              : name === 'sha384'
                ? sha384Hex(text)
                : sha512Hex(text);
      return ok(literal(digest));
    }
    case 'now':
      return ok(literal(source.now, XSD_DATETIME));
    case 'rand':
      return ok(literal(String(source.random()), XSD_DOUBLE));
    case 'object':
      return first.kind === 'triple'
        ? ok(first.object)
        : error('sparql:object expects a triple term');
    case 'predicate':
      return first.kind === 'triple'
        ? ok(first.predicate)
        : error('sparql:predicate expects a triple term');
    case 'subject':
      return first.kind === 'triple'
        ? ok(first.subject)
        : error('sparql:subject expects a triple term');
    case 'sameTerm':
      return ok(booleanLiteral(termKey(first) === termKey(args[1] as Term)));
    case 'str':
      if (first.kind === 'literal') return ok(literal(first.value));
      if (first.kind === 'iri') return ok(literal(first.value));
      return error('sparql:str expects a literal or an IRI');
    case 'struuid':
      return ok(literal(source.uuid()));
    case 'triple': {
      const predicate = args[1] as Term;
      if (predicate.kind !== 'iri') return error('sparql:triple expects an IRI predicate');
      return ok(tripleTerm(first, predicate, args[2] as Term));
    }
    case 'uuid':
      return ok(iri(`urn:uuid:${source.uuid()}`));
    default:
      return error(`unknown SPARQL function ${name}`);
  }
}
