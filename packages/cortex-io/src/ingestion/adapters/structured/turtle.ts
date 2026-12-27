/**
 * Turtle 1.1 adapter: one `symbol` chunk per triple, anchored to the raw slice that stated it and
 * labelled with the resolved subject, predicate and object.
 *
 * ## What a Turtle document carries as knowledge
 *
 * A `.ttl` file is a set of RDF statements written in a compact surface syntax: prefix and base
 * directives, then subject blocks with `;`-separated predicates, `,`-separated objects, `a` for
 * `rdf:type`, and literals in short or long form. The knowledge unit is the triple, so each
 * predicate-object pair becomes one chunk: its `labels` carry the full resolved subject, predicate
 * and object (plus `objectDatatype` / `objectLanguage` when the object is a typed or tagged
 * literal), and its `span` covers the exact code points that stated it — the subject through the
 * object for the first triple of a block, the predicate through the object after `;`, the object
 * alone after `,`. Triples expanded from a bracketed property list or collection anchor to the
 * bracketed expression that stated them. The slice is checked against `sliceCodePoints`, so
 * evidence stays re-readable and code-point exact.
 *
 * ## A tokenizer and a hand-written parser, not a parser dependency
 *
 * The package ships zero runtime dependencies and every decoder is held to 100% statement, branch,
 * function and line coverage, which a general Turtle parser's escape and collection matrix cannot
 * satisfy from a subset. The tokenizer works on code points so spans count characters the way a
 * reader does, and a recursive descent parses directives and statements. Supported surface:
 * `@prefix`/`@base` and SPARQL-style `PREFIX`/`BASE`, IRIREF with `\u`/`\U` escapes and RFC 3986
 * reference resolution against the base, full PN_CHARS_BASE/PN_CHARS prefixed names with `%XX`
 * percent escapes and PN_LOCAL_ESC local escapes, Unicode blank node labels, anonymous `[]`,
 * `[ predicateObjectList ]` blank-node property lists (including standalone statements),
 * `( object* )` collections desugared into rdf:first/rdf:rest chains, `a`, `;`, `,`, `.`, short and
 * long strings with escapes (triple-quoted in either quote character), language tags, `^^`
 * datatypes, and integer, decimal, double and boolean literals.
 *
 * ## What is refused by name instead of guessed
 *
 * A literal subject, an unknown prefix, a relative IRI with no base, an invalid escape in a
 * prefixed name, a dash-start local part, an unclosed collection or property list, a stray quote
 * after a long string, and every malformed run are `decode-failed` refusals named `turtle: …`. A
 * statement that fails is refused as a unit and decoding resumes after its terminating `.`, so one
 * bad statement does not discard the triples around it. A tokenizer failure (an unterminated
 * string or IRI, an illegal escape, a stray character) refuses the whole source because no later
 * offset can be trusted. RDF semantics — blank node identity across documents, language-tag
 * normalisation, datatype validity — are deliberately left to `cortex-core`.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';
import { isAbsoluteIri, resolveIriReference } from '../../text/iri.js';

const FORMAT_ID = 'turtle';
const VERSION = '1';
const EXTENSIONS = ['.ttl', '.turtle'];
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDF_FIRST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#first';
const RDF_REST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest';
const RDF_NIL = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const HEX_ESCAPE = /^[0-9A-Fa-f]+$/;
const LANGUAGE_TAG = /^[A-Za-z]+(?:-[A-Za-z0-9]+)*$/;
const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  t: '\t',
  b: '\b',
  n: '\n',
  r: '\r',
  f: '\f',
  '"': '"',
  "'": "'",
  '\\': '\\',
};
const IRI_FORBIDDEN = new Set(['<', '>', '"', '{', '}', '|', '^', '`']);

/** True for a control, space or one of the characters Turtle forbids unescaped inside an IRIREF. */
function isIllegalIriCharacter(ch: string): boolean {
  const code = ch.codePointAt(0) as number;
  return code <= 0x20 || IRI_FORBIDDEN.has(ch);
}

const PUNCTUATION = new Set(['.', ';', ',', '[', ']', '(', ')', '{', '}']);
const PN_LOCAL_ESCAPES = new Set([
  '_',
  '~',
  '.',
  '-',
  '!',
  '$',
  '&',
  "'",
  '(',
  ')',
  '*',
  '+',
  ',',
  ';',
  '=',
  '/',
  '?',
  '#',
  '@',
  '%',
]);

// Turtle's PN_CHARS_BASE as inclusive code-point ranges, flattened as [lo, hi, lo, hi, ...]. A
// table lookup keeps the scanner branch-light and total over the full Unicode space.
const PN_BASE_RANGES: readonly number[] = [
  0x41, 0x5a, 0x61, 0x7a, 0xc0, 0xd6, 0xd8, 0xf6, 0xf8, 0x2ff, 0x370, 0x37d, 0x37f, 0x1fff, 0x200c,
  0x200d, 0x2070, 0x218f, 0x2c00, 0x2fef, 0x3001, 0xd7ff, 0xf900, 0xfdcf, 0xfdf0, 0xfffd, 0x10000,
  0xeffff,
];
const PN_CHARS_EXTRA: readonly number[] = [0xb7, 0xb7, 0x300, 0x36f, 0x203f, 0x2040];

/** True when the code point falls inside one of the inclusive [lo, hi] pairs in `ranges`. */
function withinRanges(code: number, ranges: readonly number[]): boolean {
  for (let i = 0; i < ranges.length; i += 2) {
    if (code >= (ranges[i] as number) && code <= (ranges[i + 1] as number)) return true;
  }
  return false;
}

function isPnCharsBase(code: number): boolean {
  return withinRanges(code, PN_BASE_RANGES);
}

function isPnCharsU(code: number): boolean {
  return isPnCharsBase(code) || code === 0x5f;
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function isPnChars(code: number): boolean {
  return (
    isPnCharsU(code) ||
    code === 0x2d ||
    (code >= 0x30 && code <= 0x39) ||
    withinRanges(code, PN_CHARS_EXTRA)
  );
}

/** True for a code point that may continue a prefix, a keyword-free word or a local name. */
function isNameTail(ch: string): boolean {
  return ch === '.' || isPnChars(ch.codePointAt(0) as number);
}

/** Raised by the tokenizer or parser; caught and turned into a named `decode-failed` refusal. */
class TurtleFailure extends Error {}

type Keyword = '@prefix' | '@base' | 'PREFIX' | 'BASE' | 'a' | 'GRAPH';

type Token =
  | { readonly kind: 'iri'; readonly value: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'pname';
      readonly prefix: string;
      readonly local: string;
      readonly start: number;
      readonly end: number;
    }
  | { readonly kind: 'blank'; readonly label: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'string';
      readonly value: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'number';
      readonly value: string;
      readonly datatype: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'boolean';
      readonly value: string;
      readonly start: number;
      readonly end: number;
    }
  | { readonly kind: 'lang'; readonly value: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'keyword';
      readonly value: Keyword;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'punct';
      readonly value: string;
      readonly start: number;
      readonly end: number;
    };

type StringToken = Extract<Token, { kind: 'string' }>;
type KeywordToken = Extract<Token, { kind: 'keyword' }>;

/** Content sniff: a directive, or a subject followed by a predicate, at the start of the text. */
function looksLikeTurtle(text: string): boolean {
  const trimmed = text.trimStart();
  if (/^@(?:prefix|base)\b/.test(trimmed)) return true;
  if (/^(?:PREFIX|BASE)\s/i.test(trimmed)) return true;
  return /^(?:<[^>\s]+>|_:[A-Za-z0-9_]+)\s+(?:<[^>\s]+>|a\s)/.test(trimmed);
}

const detector: FormatDetector = {
  id: 'turtle-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeTurtle(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.85);
    return mismatch(FORMAT_ID);
  },
};

/**
 * Decode one backslash escape starting at `at`. Short escapes are allowed only inside strings;
 * `\uXXXX` and `\UXXXXXXXX` are allowed in both strings and IRIREF.
 */
function readEscape(
  chars: readonly string[],
  at: number,
  allowShort: boolean,
): { readonly text: string; readonly next: number } {
  const marker = chars[at + 1] as string | undefined;
  if (marker === undefined) throw new TurtleFailure(`unterminated escape at code point ${at}`);
  if (marker === 'u' || marker === 'U') {
    const length = marker === 'u' ? 4 : 8;
    const hex = chars.slice(at + 2, at + 2 + length).join('');
    if (hex.length !== length || !HEX_ESCAPE.test(hex)) {
      throw new TurtleFailure(`invalid unicode escape at code point ${at}`);
    }
    const code = Number.parseInt(hex, 16);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      throw new TurtleFailure(`invalid code point in escape at code point ${at}`);
    }
    return { text: String.fromCodePoint(code), next: at + 2 + length };
  }
  const mapped = SHORT_ESCAPES[marker];
  if (mapped === undefined || !allowShort) {
    throw new TurtleFailure(`invalid escape sequence at code point ${at}`);
  }
  return { text: mapped, next: at + 2 };
}

/** True when `ch` is a hexadecimal digit. */
function isHexDigit(ch: string | undefined): boolean {
  return ch !== undefined && /^[0-9A-Fa-f]$/.test(ch);
}

type LocalScan = { readonly value: string; readonly end: number };

/**
 * Scan the local part of a prefixed name starting at `start`. A trailing `.` never belongs to the
 * local name, percent escapes are kept verbatim (`%25` stays `%25`), and PN_LOCAL_ESC escapes
 * (`\~`, `\/`, ...) contribute the escaped character alone.
 */
function scanLocalName(chars: readonly string[], start: number): LocalScan {
  let end = start;
  let value = '';
  let keptEnd = start;
  let keptValue = '';
  while (end < chars.length) {
    const current = chars[end] as string;
    if (current === '%' && isHexDigit(chars[end + 1]) && isHexDigit(chars[end + 2])) {
      value += chars.slice(end, end + 3).join('');
      end += 3;
      keptEnd = end;
      keptValue = value;
      continue;
    }
    if (current === '\\') {
      const escaped = chars[end + 1];
      if (escaped === undefined || !PN_LOCAL_ESCAPES.has(escaped)) {
        throw new TurtleFailure(`invalid escape in prefixed name at code point ${end}`);
      }
      value += escaped;
      end += 2;
      keptEnd = end;
      keptValue = value;
      continue;
    }
    if (current === '.') {
      value += '.';
      end += 1;
      continue;
    }
    const code = current.codePointAt(0) as number;
    if (code === 0x3a || isPnChars(code)) {
      value += current;
      end += 1;
      keptEnd = end;
      keptValue = value;
      continue;
    }
    break;
  }
  if (chars[start] === '-') {
    throw new TurtleFailure(`invalid prefixed name local part at code point ${start}`);
  }
  return { value: keptValue, end: keptEnd };
}

type NumberScan = { readonly text: string; readonly datatype: string; readonly end: number };

/** True when an exponent (`e`/`E`, optional sign, at least one digit) starts at `at`. */
function startsExponent(chars: readonly string[], at: number): boolean {
  const marker = chars[at];
  if (marker !== 'e' && marker !== 'E') return false;
  let cursor = at + 1;
  if (chars[cursor] === '+' || chars[cursor] === '-') cursor += 1;
  return isDigit(chars[cursor]);
}

/**
 * Scan an INTEGER, DECIMAL or DOUBLE literal at `at` and return its lexical form and datatype.
 * Returns `undefined` when no numeric literal starts there, so `+` and `-` alone stay stray
 * characters instead of being half-consumed.
 */
function scanNumber(chars: readonly string[], at: number): NumberScan | undefined {
  let cursor = at;
  const sign = chars[cursor];
  if (sign === '+' || sign === '-') cursor += 1;
  const digitsStart = cursor;
  while (isDigit(chars[cursor])) cursor += 1;
  const integerDigits = cursor - digitsStart;
  let dot = false;
  if (chars[cursor] === '.') {
    const afterDot = cursor + 1;
    if (isDigit(chars[afterDot])) {
      dot = true;
      cursor = afterDot;
      while (isDigit(chars[cursor])) cursor += 1;
    } else if (integerDigits > 0 && startsExponent(chars, afterDot)) {
      dot = true;
      cursor = afterDot;
    }
  }
  if (integerDigits === 0 && !dot) return undefined;
  let exponent = false;
  if (startsExponent(chars, cursor)) {
    cursor += 1;
    if (chars[cursor] === '+' || chars[cursor] === '-') cursor += 1;
    while (isDigit(chars[cursor])) cursor += 1;
    exponent = true;
  }
  const text = chars.slice(at, cursor).join('');
  const datatype = exponent ? `${XSD}double` : dot ? `${XSD}decimal` : `${XSD}integer`;
  return { text, datatype, end: cursor };
}

/** Read the run of one quote character starting at `at`; returns its length. */
function quoteRun(chars: readonly string[], at: number, quote: string): number {
  let end = at;
  while (chars[end] === quote) end += 1;
  return end - at;
}

/** Tokenize a prefixed name, keyword, boolean or `a`, or refuse an unexpected word. */
function prefixedOrWord(chars: readonly string[], at: number, tokens: Token[]): number {
  let prefixEnd = at;
  if (chars[at] !== ':') {
    prefixEnd = at + 1;
    while (prefixEnd < chars.length && isNameTail(chars[prefixEnd] as string)) prefixEnd += 1;
    while (chars[prefixEnd - 1] === '.') prefixEnd -= 1;
  }
  if (prefixEnd < chars.length && chars[prefixEnd] === ':') {
    const local = scanLocalName(chars, prefixEnd + 1);
    tokens.push({
      kind: 'pname',
      prefix: chars.slice(at, prefixEnd).join(''),
      local: local.value,
      start: at,
      end: local.end,
    });
    return local.end;
  }
  const word = chars.slice(at, prefixEnd).join('');
  const upper = word.toUpperCase();
  if (upper === 'PREFIX' || upper === 'BASE') {
    tokens.push({ kind: 'keyword', value: upper, start: at, end: prefixEnd });
  } else if (upper === 'GRAPH') {
    tokens.push({ kind: 'keyword', value: 'GRAPH', start: at, end: prefixEnd });
  } else if (word === 'a') {
    tokens.push({ kind: 'keyword', value: 'a', start: at, end: prefixEnd });
  } else if (word === 'true' || word === 'false') {
    tokens.push({ kind: 'boolean', value: word, start: at, end: prefixEnd });
  } else {
    throw new TurtleFailure(`unexpected word "${word}" at code point ${at}`);
  }
  return prefixEnd;
}

/** Split a decoded document into tokens carrying code-point offsets. */
function tokenize(chars: readonly string[]): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < chars.length) {
    const ch = chars[at] as string;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      at += 1;
      continue;
    }
    if (ch === '#') {
      while (at < chars.length && chars[at] !== '\n') at += 1;
      continue;
    }
    if (ch === '<') {
      const start = at;
      let end = at + 1;
      let value = '';
      while (true) {
        if (end >= chars.length) throw new TurtleFailure(`unterminated IRI at code point ${start}`);
        const current = chars[end] as string;
        if (current === '>') {
          end += 1;
          break;
        }
        if (current === '\\') {
          const escape = readEscape(chars, end, false);
          if (isIllegalIriCharacter(escape.text)) {
            throw new TurtleFailure(
              `escaped character is not allowed in an IRI at code point ${end}`,
            );
          }
          value += escape.text;
          end = escape.next;
          continue;
        }
        if (isIllegalIriCharacter(current)) {
          throw new TurtleFailure(`illegal character in IRI at code point ${end}`);
        }
        value += current;
        end += 1;
      }
      tokens.push({ kind: 'iri', value, start, end });
      at = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = at;
      const quote = ch;
      if (chars[at + 1] === quote && chars[at + 2] === quote) {
        let end = at + 3;
        let value = '';
        while (true) {
          if (end >= chars.length) {
            throw new TurtleFailure(`unterminated long string at code point ${start}`);
          }
          const current = chars[end] as string;
          if (current === '\\') {
            const escape = readEscape(chars, end, true);
            value += escape.text;
            end = escape.next;
            continue;
          }
          if (current === quote) {
            const run = quoteRun(chars, end, quote);
            if (run >= 3) {
              // The first three quotes close the literal; any fourth quote stays in the stream
              // and fails as a stray quote, which is how the suite reads `""""` endings.
              end += 3;
              break;
            }
            value += ch.repeat(run);
            end += run;
            continue;
          }
          value += current;
          end += 1;
        }
        tokens.push({ kind: 'string', value, start, end });
        at = end;
        continue;
      }
      let end = at + 1;
      let value = '';
      while (true) {
        if (end >= chars.length) {
          throw new TurtleFailure(`unterminated string at code point ${start}`);
        }
        const current = chars[end] as string;
        if (current === quote) {
          end += 1;
          break;
        }
        if (current === '\n' || current === '\r') {
          throw new TurtleFailure(`newline in string at code point ${end}`);
        }
        if (current === '\\') {
          const escape = readEscape(chars, end, true);
          value += escape.text;
          end = escape.next;
          continue;
        }
        value += current;
        end += 1;
      }
      tokens.push({ kind: 'string', value, start, end });
      at = end;
      continue;
    }
    if (ch === '@') {
      let end = at + 1;
      while (end < chars.length && /[A-Za-z0-9-]/.test(chars[end] as string)) end += 1;
      const tag = chars.slice(at + 1, end).join('');
      if (tag === 'prefix' || tag === 'base') {
        tokens.push({ kind: 'keyword', value: `@${tag}`, start: at, end });
      } else if (LANGUAGE_TAG.test(tag)) {
        tokens.push({ kind: 'lang', value: tag, start: at, end });
      } else {
        throw new TurtleFailure(`invalid @ token at code point ${at}`);
      }
      at = end;
      continue;
    }
    if (ch === '_') {
      if (chars[at + 1] !== ':') {
        throw new TurtleFailure(`invalid blank node label at code point ${at}`);
      }
      let end = at + 2;
      let label = '';
      let keptEnd = at + 2;
      let keptLabel = '';
      while (end < chars.length) {
        const current = chars[end] as string;
        if (current === '.') {
          label += '.';
          end += 1;
          continue;
        }
        const code = current.codePointAt(0) as number;
        if (isPnChars(code)) {
          label += current;
          end += 1;
          keptEnd = end;
          keptLabel = label;
          continue;
        }
        break;
      }
      const firstCode = keptLabel.codePointAt(0);
      if (
        firstCode === undefined ||
        !(isPnCharsU(firstCode) || (firstCode >= 0x30 && firstCode <= 0x39))
      ) {
        throw new TurtleFailure(`invalid blank node label at code point ${at}`);
      }
      tokens.push({ kind: 'blank', label: keptLabel, start: at, end: keptEnd });
      at = keptEnd;
      continue;
    }
    if (ch === ':' || isPnCharsBase(ch.codePointAt(0) as number)) {
      at = prefixedOrWord(chars, at, tokens);
      continue;
    }
    const numeric = scanNumber(chars, at);
    if (numeric !== undefined) {
      tokens.push({
        kind: 'number',
        value: numeric.text,
        datatype: numeric.datatype,
        start: at,
        end: numeric.end,
      });
      at = numeric.end;
      continue;
    }
    if (PUNCTUATION.has(ch)) {
      tokens.push({ kind: 'punct', value: ch, start: at, end: at + 1 });
      at += 1;
      continue;
    }
    if (ch === '^') {
      if (chars[at + 1] !== '^') throw new TurtleFailure(`stray "^" at code point ${at}`);
      tokens.push({ kind: 'punct', value: '^^', start: at, end: at + 2 });
      at += 2;
      continue;
    }
    throw new TurtleFailure(`unexpected character "${ch}" at code point ${at}`);
  }
  return tokens;
}

type Term = {
  readonly kind: 'iri' | 'blank' | 'literal';
  readonly text: string;
  readonly datatype?: string;
  readonly language?: string;
};

type ParsedTriple = {
  readonly spanStart: number;
  readonly spanEnd: number;
  readonly subject: Term;
  readonly predicate: Term;
  readonly object: Term;
};

type Parser = {
  readonly tokens: readonly Token[];
  readonly prefixes: Map<string, string>;
  base: string | undefined;
  at: number;
  readonly anonymous: () => string;
};

function fail(message: string): never {
  throw new TurtleFailure(message);
}

/** Resolve an IRIREF against the declared base using RFC 3986 section 5.2. */
function resolveIri(value: string, base: string | undefined, at: number): string {
  if (base === undefined) {
    if (isAbsoluteIri(value)) return value;
    fail(`relative IRI "${value}" without a base at code point ${at}`);
  }
  return resolveIriReference(base, value);
}

function iriTerm(p: Parser, token: Token): Term {
  if (token.kind === 'iri')
    return { kind: 'iri', text: resolveIri(token.value, p.base, token.start) };
  if (token.kind === 'pname') {
    const namespace = p.prefixes.get(token.prefix);
    if (namespace === undefined) {
      fail(`unknown prefix "${token.prefix}" at code point ${token.start}`);
    }
    return { kind: 'iri', text: `${namespace}${token.local}` };
  }
  return fail(`expected an IRI at code point ${token.start}`);
}

type Resolved = {
  readonly term: Term;
  readonly start: number;
  readonly end: number;
  readonly extra: readonly ParsedTriple[];
  readonly standalone?: boolean;
};

/** Re-anchor every triple an expansion produced onto the bracketed text that stated it. */
function anchorTriples(
  triples: readonly ParsedTriple[],
  start: number,
  end: number,
): ParsedTriple[] {
  return triples.map((triple) => ({ ...triple, spanStart: start, spanEnd: end }));
}

/** Parse the empty `[]` anonymous node a TriG graph label allows. */
function parseAnonymous(p: Parser, open: Token): { term: Term; start: number; end: number } {
  const close = p.tokens[p.at];
  if (close?.kind !== 'punct' || close.value !== ']') {
    fail(`only an empty [] graph label is supported at code point ${open.start}`);
  }
  p.at += 1;
  return { term: { kind: 'blank', text: `_:${p.anonymous()}` }, start: open.start, end: close.end };
}

/** Parse `[ predicateObjectList ]` or `[]` as a fresh blank node with its inner triples. */
function parseBracketed(p: Parser, open: Token): Resolved {
  const term: Term = { kind: 'blank', text: `_:${p.anonymous()}` };
  const close = p.tokens[p.at];
  if (close?.kind === 'punct' && close.value === ']') {
    p.at += 1;
    return { term, start: open.start, end: close.end, extra: [] };
  }
  const inner: ParsedTriple[] = [];
  parsePredicateObjectList(p, term, open.start, inner);
  const end = p.tokens[p.at];
  if (end?.kind !== 'punct' || end.value !== ']') {
    const where = end === undefined ? 'at end of source' : `at code point ${end.start}`;
    fail(`expected "]" after a blank node property list ${where}`);
  }
  p.at += 1;
  return {
    term,
    start: open.start,
    end: end.end,
    extra: anchorTriples(inner, open.start, end.end),
    standalone: true,
  };
}

/** Parse `( object* )` into an rdf:first/rdf:rest chain over fresh blank nodes. */
function parseCollection(p: Parser, open: Token): Resolved {
  const items: Resolved[] = [];
  let close: Token;
  while (true) {
    const token = p.tokens[p.at];
    if (token === undefined) fail(`unclosed collection opened at code point ${open.start}`);
    if (token.kind === 'punct' && token.value === ')') {
      p.at += 1;
      close = token;
      break;
    }
    items.push(parseObject(p));
  }
  if (items.length === 0) {
    return {
      term: { kind: 'iri', text: RDF_NIL },
      start: open.start,
      end: close.end,
      extra: [],
    };
  }
  const nodes: Term[] = items.map(() => ({ kind: 'blank', text: `_:${p.anonymous()}` }));
  const produced: ParsedTriple[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] as Resolved;
    const node = nodes[index] as Term;
    const next: Term =
      index + 1 < items.length
        ? { kind: 'blank', text: (nodes[index + 1] as Term).text }
        : { kind: 'iri', text: RDF_NIL };
    produced.push(...item.extra);
    produced.push({
      spanStart: open.start,
      spanEnd: close.end,
      subject: node,
      predicate: { kind: 'iri', text: RDF_FIRST },
      object: item.term,
    });
    produced.push({
      spanStart: open.start,
      spanEnd: close.end,
      subject: node,
      predicate: { kind: 'iri', text: RDF_REST },
      object: next,
    });
  }
  return {
    term: nodes[0] as Term,
    start: open.start,
    end: close.end,
    extra: produced,
  };
}

/** Parse a resource: an IRI, a prefixed name, a blank node, a `[ … ]` list or a collection. */
function parseResource(p: Parser, role: 'a subject' | 'an object'): Resolved {
  // Both callers (parseStatement and parseObject) have already rejected the end of the source,
  // so a token is present here.
  const token = p.tokens[p.at] as Token;
  if (token.kind === 'iri' || token.kind === 'pname') {
    p.at += 1;
    return { term: iriTerm(p, token), start: token.start, end: token.end, extra: [] };
  }
  if (token.kind === 'blank') {
    p.at += 1;
    return {
      term: { kind: 'blank', text: `_:${token.label}` },
      start: token.start,
      end: token.end,
      extra: [],
    };
  }
  if (token.kind === 'punct' && token.value === '[') {
    p.at += 1;
    return parseBracketed(p, token);
  }
  if (token.kind === 'punct' && token.value === '(') {
    p.at += 1;
    return parseCollection(p, token);
  }
  return fail(`expected ${role} at code point ${token.start}`);
}

function parseStringObject(p: Parser, token: StringToken): Resolved {
  const next = p.tokens[p.at];
  if (next?.kind === 'lang') {
    p.at += 1;
    return {
      term: { kind: 'literal', text: token.value, language: next.value },
      start: token.start,
      end: next.end,
      extra: [],
    };
  }
  if (next?.kind === 'punct' && next.value === '^^') {
    p.at += 1;
    const datatypeToken = p.tokens[p.at];
    if (datatypeToken === undefined) fail(`expected a datatype after ^^ at end of source`);
    p.at += 1;
    return {
      term: { kind: 'literal', text: token.value, datatype: iriTerm(p, datatypeToken).text },
      start: token.start,
      end: datatypeToken.end,
      extra: [],
    };
  }
  return {
    term: { kind: 'literal', text: token.value },
    start: token.start,
    end: token.end,
    extra: [],
  };
}

function parseObject(p: Parser): Resolved {
  const token = p.tokens[p.at];
  if (token === undefined) fail(`expected an object at end of source`);
  if (token.kind === 'string') {
    p.at += 1;
    return parseStringObject(p, token);
  }
  if (token.kind === 'number') {
    p.at += 1;
    return {
      term: { kind: 'literal', text: token.value, datatype: token.datatype },
      start: token.start,
      end: token.end,
      extra: [],
    };
  }
  if (token.kind === 'boolean') {
    p.at += 1;
    return {
      term: { kind: 'literal', text: token.value, datatype: `${XSD}boolean` },
      start: token.start,
      end: token.end,
      extra: [],
    };
  }
  return parseResource(p, 'an object');
}

function parseVerb(p: Parser): { term: Term; start: number; end: number } {
  const token = p.tokens[p.at];
  if (token === undefined) fail('expected a predicate at end of source');
  if (token.kind === 'keyword' && token.value === 'a') {
    p.at += 1;
    return { term: { kind: 'iri', text: RDF_TYPE }, start: token.start, end: token.end };
  }
  if (token.kind !== 'iri' && token.kind !== 'pname') {
    fail(`expected a predicate at code point ${token.start}`);
  }
  p.at += 1;
  return { term: iriTerm(p, token), start: token.start, end: token.end };
}

function expectDot(p: Parser, directive: string): void {
  const dot = p.tokens[p.at];
  if (dot?.kind !== 'punct' || dot.value !== '.') {
    const where = dot === undefined ? 'at end of source' : `at code point ${dot.start}`;
    fail(`expected "." after ${directive} ${where}`);
  }
  p.at += 1;
}

function parseDirective(p: Parser, keyword: KeywordToken): void {
  p.at += 1;
  if (keyword.value === '@prefix' || keyword.value === 'PREFIX') {
    const name = p.tokens[p.at];
    if (name === undefined) fail(`expected a prefix name after ${keyword.value} at end of source`);
    if (name.kind !== 'pname' || name.local !== '') {
      fail(`expected a bare prefix name after ${keyword.value} at code point ${name.start}`);
    }
    p.at += 1;
    const iri = p.tokens[p.at];
    if (iri === undefined) fail(`expected a namespace IRI after ${keyword.value} at end of source`);
    if (iri.kind !== 'iri')
      fail(`expected a namespace IRI after ${keyword.value} at code point ${iri.start}`);
    p.at += 1;
    p.prefixes.set(name.prefix, resolveIri(iri.value, p.base, iri.start));
    if (keyword.value === '@prefix') expectDot(p, '@prefix');
    return;
  }
  const iri = p.tokens[p.at];
  if (iri === undefined) fail(`expected a base IRI after ${keyword.value} at end of source`);
  if (iri.kind !== 'iri')
    fail(`expected a base IRI after ${keyword.value} at code point ${iri.start}`);
  p.at += 1;
  p.base = resolveIri(iri.value, p.base, iri.start);
  if (keyword.value === '@base') expectDot(p, '@base');
}

/**
 * Parse one verb-object list and every `;` continuation after it, appending triples to `sink`.
 * `subjectStart` anchors the first triple of the block (the subject through the object); later
 * triples start at their predicate. Trailing semicolons before `.`, `}`, `]` or `)` are allowed.
 */
function parsePredicateObjectList(
  p: Parser,
  subject: Term,
  subjectStart: number,
  sink: ParsedTriple[],
): void {
  let blockFirst = true;
  const parseVerbObjects = (): void => {
    const verb = parseVerb(p);
    let firstObject = true;
    while (true) {
      const object = parseObject(p);
      let spanStart = object.start;
      if (blockFirst) spanStart = subjectStart;
      else if (firstObject) spanStart = verb.start;
      sink.push(...object.extra);
      sink.push({
        spanStart,
        spanEnd: object.end,
        subject,
        predicate: verb.term,
        object: object.term,
      });
      blockFirst = false;
      firstObject = false;
      const separator = p.tokens[p.at];
      if (separator?.kind === 'punct' && separator.value === ',') {
        p.at += 1;
        continue;
      }
      break;
    }
  };
  parseVerbObjects();
  while (true) {
    const token = p.tokens[p.at];
    if (token?.kind !== 'punct' || token.value !== ';') break;
    p.at += 1;
    const next = p.tokens[p.at];
    if (
      next?.kind === 'punct' &&
      (next.value === ';' || next.value === '.' || next.value === '}' || next.value === ']')
    ) {
      continue;
    }
    parseVerbObjects();
  }
}

function parseStatement(p: Parser, dotRequired = true): ParsedTriple[] {
  const subject = parseResource(p, 'a subject');
  const triples: ParsedTriple[] = [...subject.extra];
  const afterSubject = p.tokens[p.at];
  const bareList =
    subject.standalone === true &&
    (afterSubject === undefined ||
      (afterSubject.kind === 'punct' &&
        (afterSubject.value === '.' || afterSubject.value === '}')));
  if (!bareList) parsePredicateObjectList(p, subject.term, subject.start, triples);
  if (dotRequired) {
    expectDot(p, 'the statement');
    return triples;
  }
  const after = p.tokens[p.at];
  if (after?.kind === 'punct' && after.value === '.') {
    p.at += 1;
    return triples;
  }
  if (after === undefined || (after.kind === 'punct' && after.value === '}')) return triples;
  fail(`expected "." or "}" after the statement at code point ${after.start}`);
}

function labelsOf(triple: ParsedTriple): Record<string, string> {
  return {
    subject: triple.subject.text,
    predicate: triple.predicate.text,
    object: triple.object.text,
    objectKind: triple.object.kind,
    ...(triple.object.datatype === undefined ? {} : { objectDatatype: triple.object.datatype }),
    ...(triple.object.language === undefined ? {} : { objectLanguage: triple.object.language }),
  };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'turtle source has no content')] };
    }
    const chars = Array.from(text);
    let tokens: Token[];
    try {
      tokens = tokenize(chars);
    } catch (error) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `turtle: ${(error as TurtleFailure).message}`)],
      };
    }
    if (tokens.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'turtle source has no triples')] };
    }
    const labels = new Set<string>();
    for (const token of tokens) {
      if (token.kind === 'blank') labels.add(token.label);
    }
    let anonymousCounter = 0;
    const anonymous = (): string => {
      let label: string;
      do {
        anonymousCounter += 1;
        label = `anon${anonymousCounter}`;
      } while (labels.has(label));
      labels.add(label);
      return label;
    };
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const parser: Parser = { tokens, prefixes: new Map(), base, at: 0, anonymous };
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    let ordinal = 0;
    while (parser.at < tokens.length) {
      const token = tokens[parser.at] as Token;
      try {
        if (token.kind === 'keyword' && token.value !== 'a' && token.value !== 'GRAPH') {
          parseDirective(parser, token);
          continue;
        }
        const triples = parseStatement(parser);
        for (const triple of triples) {
          ordinal += 1;
          chunks.push({
            id: `triple-${ordinal}`,
            kind: 'symbol',
            span: { start: triple.spanStart, end: triple.spanEnd },
            text: sliceCodePoints(text, triple.spanStart, triple.spanEnd),
            labels: labelsOf(triple),
          });
        }
      } catch (error) {
        refusals.push(refuse('decode-failed', `turtle: ${(error as TurtleFailure).message}`));
        while (parser.at < tokens.length) {
          const skipped = tokens[parser.at] as Token;
          parser.at += 1;
          if (skipped.kind === 'punct' && skipped.value === '.') break;
        }
      }
    }
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'turtle source has no triples'));
    }
    return { chunks, refusals };
  },
};

/** The turtle adapter's entry, as registered in the built-in table. */
export const turtleAdapter: AdapterEntry = { detector, decoder };

/** Content sniff for TriG: a tokenizable document that contains at least one `{` block. */
function looksLikeTrig(text: string): boolean {
  try {
    return tokenize(Array.from(text)).some(
      (token) => token.kind === 'punct' && token.value === '{',
    );
  } catch {
    return false;
  }
}

const trigDetector: FormatDetector = {
  id: 'trig-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, 'trig', ['.trig'])) return accept('trig', VERSION, 0.95);
    if (looksLikeTrig(utf8Text(bytes))) return accept('trig', VERSION, 0.9);
    return mismatch('trig');
  },
};

/** Read the graph label of a TriG wrapper: an IRI, a prefixed name or a blank node label. */
function parseGraphLabel(p: Parser): Term {
  const token = p.tokens[p.at];
  if (token === undefined) fail('expected a graph label at end of source');
  if (token.kind === 'iri' || token.kind === 'pname') {
    p.at += 1;
    return iriTerm(p, token);
  }
  if (token.kind === 'blank') {
    p.at += 1;
    return { kind: 'blank', text: `_:${token.label}` };
  }
  if (token.kind === 'punct' && token.value === '[') {
    p.at += 1;
    return parseAnonymous(p, token).term;
  }
  fail(`expected a graph label at code point ${token.start}`);
}

/** Consume one `{` after a wrapper keyword or label and return its token. */
function expectOpenBrace(p: Parser, after: string): Token {
  const open = p.tokens[p.at];
  if (open?.kind !== 'punct' || open.value !== '{') {
    const where = open === undefined ? 'at end of source' : `at code point ${open.start}`;
    fail(`expected "{" after ${after} ${where}`);
  }
  p.at += 1;
  return open;
}

/** Parse statements inside one wrapped graph until its closing `}`. */
function parseWrappedGraph(p: Parser, open: Token): ParsedTriple[] {
  const triples: ParsedTriple[] = [];
  while (true) {
    const token = p.tokens[p.at];
    if (token === undefined) fail(`unclosed graph block opened at code point ${open.start}`);
    if (token.kind === 'punct' && token.value === '}') {
      p.at += 1;
      return triples;
    }
    triples.push(...parseStatement(p, false));
  }
}

const trigDecoder: Decoder = {
  formatId: 'trig',
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'trig source has no content')] };
    }
    const chars = Array.from(text);
    let tokens: Token[];
    try {
      tokens = tokenize(chars);
    } catch (error) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `trig: ${(error as TurtleFailure).message}`)],
      };
    }
    if (tokens.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'trig source has no triples')] };
    }
    const labels = new Set<string>();
    for (const token of tokens) {
      if (token.kind === 'blank') labels.add(token.label);
    }
    let anonymousCounter = 0;
    const anonymous = (): string => {
      let label: string;
      do {
        anonymousCounter += 1;
        label = `anon${anonymousCounter}`;
      } while (labels.has(label));
      labels.add(label);
      return label;
    };
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const parser: Parser = { tokens, prefixes: new Map(), base, at: 0, anonymous };
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    let ordinal = 0;
    const emit = (triples: readonly ParsedTriple[], graph: Term | undefined): void => {
      for (const triple of triples) {
        ordinal += 1;
        chunks.push({
          id: `triple-${ordinal}`,
          kind: 'symbol',
          span: { start: triple.spanStart, end: triple.spanEnd },
          text: sliceCodePoints(text, triple.spanStart, triple.spanEnd),
          labels:
            graph === undefined
              ? labelsOf(triple)
              : { ...labelsOf(triple), graph: graph.text, graphKind: graph.kind },
        });
      }
    };
    while (parser.at < tokens.length) {
      const token = tokens[parser.at] as Token;
      try {
        if (token.kind === 'keyword' && token.value !== 'a' && token.value !== 'GRAPH') {
          parseDirective(parser, token);
          continue;
        }
        if (token.kind === 'keyword' && token.value === 'GRAPH') {
          parser.at += 1;
          const graph = parseGraphLabel(parser);
          const open = expectOpenBrace(parser, 'GRAPH');
          emit(parseWrappedGraph(parser, open), graph);
          continue;
        }
        if (token.kind === 'punct' && token.value === '{') {
          parser.at += 1;
          emit(parseWrappedGraph(parser, token), undefined);
          continue;
        }
        if (token.kind === 'punct' && token.value === '}') {
          fail(`unexpected "}" at code point ${token.start}`);
        }
        const after = tokens[parser.at + 1];
        const third = tokens[parser.at + 2];
        const labeledBlock =
          (token.kind === 'iri' || token.kind === 'pname' || token.kind === 'blank') &&
          after?.kind === 'punct' &&
          after.value === '{';
        const anonymousBlock =
          token.kind === 'punct' &&
          token.value === '[' &&
          after?.kind === 'punct' &&
          after.value === ']' &&
          third?.kind === 'punct' &&
          third.value === '{';
        if (labeledBlock || anonymousBlock) {
          const graph = parseGraphLabel(parser);
          const open = expectOpenBrace(parser, 'a graph label');
          emit(parseWrappedGraph(parser, open), graph);
          continue;
        }
        emit(parseStatement(parser), undefined);
      } catch (error) {
        refusals.push(refuse('decode-failed', `trig: ${(error as TurtleFailure).message}`));
        while (parser.at < tokens.length) {
          const skipped = tokens[parser.at] as Token;
          parser.at += 1;
          if (skipped.kind === 'punct' && (skipped.value === '.' || skipped.value === '}')) break;
        }
      }
    }
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'trig source has no triples'));
    }
    return { chunks, refusals };
  },
};

/** The TriG adapter's entry, as registered in the built-in table. */
export const trigAdapter: AdapterEntry = { detector: trigDetector, decoder: trigDecoder };
