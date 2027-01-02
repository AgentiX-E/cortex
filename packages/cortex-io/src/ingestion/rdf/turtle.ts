/**
 * Positioned Turtle reader: a tokenizer and recursive-descent parser that returns every triple it
 * reads with the code-point span that stated it, plus the reason each failed statement failed.
 *
 * ## Why the reader is a module of its own
 *
 * Four adapters read Turtle: `turtle` and `trig` decode the triples themselves, while `skos` and
 * `shacl` project the same triples into domain chunks (concepts, shapes). They must agree on what
 * the document said byte-for-byte, so they share one tokenizer, one parser and one blank-node
 * labelling rule (`anon1`, `anon2`, ... assigned in parse order, skipping labels the document
 * declared). A second reader duplicated for the projections would drift on the first syntax
 * corner it missed.
 *
 * ## Supported surface and refusals
 *
 * `@prefix`/`@base` and SPARQL-style `PREFIX`/`BASE`, IRIREF with `\\u`/`\\U` escapes and RFC 3986
 * reference resolution against the base, full PN_CHARS_BASE/PN_CHARS prefixed names with `%XX`
 * percent escapes and PN_LOCAL_ESC local escapes, Unicode blank node labels, anonymous `[]`,
 * `[ predicateObjectList ]` blank-node property lists (including standalone statements),
 * `( object* )` collections desugared into rdf:first/rdf:rest chains, `a`, `;`, `,`, `.`, short and
 * long strings with escapes (triple-quoted in either quote character), language tags, `^^`
 * datatypes, and integer, decimal, double and boolean literals. A tokenizer failure (an
 * unterminated string or IRI, an illegal escape, a stray character) fails the whole source because
 * no later offset can be trusted; a statement failure is reported by message and the reader
 * resumes after its terminating `.`.
 *
 * ## RDF 1.2 surface syntax
 *
 * The same reader accepts the RDF 1.2 additions the W3C suite exercises: triple terms
 * `<<( s p o )>>` (nested, object position only), reified triples `<< s p o >>` with an optional
 * `~ iri` or `~ _:label` reifier (object or statement-subject position), annotation blocks
 * `{| predicateObjectList |}` and reifiers `~` after an object, directional language tags
 * `"text"@lang--ltr` / `@lang--rtl`, and `VERSION`/`@version` directives. Each reified triple and
 * annotation expands into the `rdf:reifies` triple the abstract syntax defines: a fresh blank node
 * (or the named reifier) with the triple term as object. The `rdf:langString` and
 * `rdf:dirLangString` datatypes are refused with `^^` because the language tag and direction must
 * be written. Unpaired surrogates, an invalid direction, a language subtag longer than eight
 * characters and an empty annotation block are refusals by name.
 *
 * ## What the reader does not do
 *
 * It does not assign meaning to triples, resolve blank node identity across documents, normalise
 * language tags, or validate datatypes — those belong to `cortex-core` and to each adapter's
 * projection.
 */

import { formatTermText, readLanguageTag } from './term-label.js';
import { isAbsoluteIri, resolveIriReference } from '../text/iri.js';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDF_FIRST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#first';
const RDF_REST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest';
const RDF_NIL = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil';
const RDF_REIFIES = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#reifies';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const RDF_DIR_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const HEX_ESCAPE = /^[0-9A-Fa-f]+$/;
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
export class TurtleFailure extends Error {}

type Keyword = '@prefix' | '@base' | '@version' | 'PREFIX' | 'BASE' | 'VERSION' | 'a' | 'GRAPH';

export type Token =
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
      readonly long: boolean;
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
  | {
      readonly kind: 'lang';
      readonly value: string;
      readonly direction?: 'ltr' | 'rtl';
      readonly start: number;
      readonly end: number;
    }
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
  if (upper === 'PREFIX' || upper === 'BASE' || upper === 'VERSION') {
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
export function tokenize(chars: readonly string[]): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < chars.length) {
    const ch = chars[at] as string;
    const chCode = ch.codePointAt(0) as number;
    if (chCode >= 0xd800 && chCode <= 0xdfff) {
      throw new TurtleFailure(`unpaired surrogate at code point ${at}`);
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      at += 1;
      continue;
    }
    if (ch === '#') {
      while (at < chars.length && chars[at] !== '\n') at += 1;
      continue;
    }
    if (ch === '<') {
      if (chars[at + 1] === '<') {
        if (chars[at + 2] === '(') {
          tokens.push({ kind: 'punct', value: '<<(', start: at, end: at + 3 });
          at += 3;
          continue;
        }
        tokens.push({ kind: 'punct', value: '<<', start: at, end: at + 2 });
        at += 2;
        continue;
      }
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
          const currentCode = current.codePointAt(0) as number;
          if (currentCode >= 0xd800 && currentCode <= 0xdfff) {
            throw new TurtleFailure(`unpaired surrogate at code point ${end}`);
          }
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
        tokens.push({ kind: 'string', value, long: true, start, end });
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
        const currentCode = current.codePointAt(0) as number;
        if (currentCode >= 0xd800 && currentCode <= 0xdfff) {
          throw new TurtleFailure(`unpaired surrogate at code point ${end}`);
        }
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
      tokens.push({ kind: 'string', value, long: false, start, end });
      at = end;
      continue;
    }
    if (ch === '@') {
      let end = at + 1;
      while (end < chars.length && /[A-Za-z0-9-]/.test(chars[end] as string)) end += 1;
      const tag = chars.slice(at + 1, end).join('');
      if (tag === 'prefix' || tag === 'base' || tag === 'version') {
        tokens.push({ kind: 'keyword', value: `@${tag}`, start: at, end });
      } else {
        const parsed = readLanguageTag(tag);
        if (parsed === undefined) throw new TurtleFailure(`invalid @ token at code point ${at}`);
        tokens.push({
          kind: 'lang',
          value: parsed.language,
          ...(parsed.direction === undefined ? {} : { direction: parsed.direction }),
          start: at,
          end,
        });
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
    if (ch === ')') {
      if (chars[at + 1] === '>' && chars[at + 2] === '>') {
        tokens.push({ kind: 'punct', value: ')>>', start: at, end: at + 3 });
        at += 3;
        continue;
      }
      tokens.push({ kind: 'punct', value: ')', start: at, end: at + 1 });
      at += 1;
      continue;
    }
    if (ch === '>') {
      if (chars[at + 1] !== '>') throw new TurtleFailure(`stray ">" at code point ${at}`);
      tokens.push({ kind: 'punct', value: '>>', start: at, end: at + 2 });
      at += 2;
      continue;
    }
    if (ch === '{' && chars[at + 1] === '|') {
      tokens.push({ kind: 'punct', value: '{|', start: at, end: at + 2 });
      at += 2;
      continue;
    }
    if (ch === '|') {
      if (chars[at + 1] !== '}') throw new TurtleFailure(`stray "|" at code point ${at}`);
      tokens.push({ kind: 'punct', value: '|}', start: at, end: at + 2 });
      at += 2;
      continue;
    }
    if (ch === '~') {
      tokens.push({ kind: 'punct', value: '~', start: at, end: at + 1 });
      at += 1;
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

export type Term = {
  readonly kind: 'iri' | 'blank' | 'literal' | 'triple';
  readonly text: string;
  readonly datatype?: string;
  readonly language?: string;
  readonly direction?: 'ltr' | 'rtl';
  readonly triple?: ParsedTripleTerm;
};

/** The three terms of a triple term, each a term in its own right. */
type ParsedTripleTerm = {
  readonly subject: Term;
  readonly predicate: Term;
  readonly object: Term;
};

/** Build a triple-term term whose text is its canonical `<<( s p o )>>` spelling. */
function tripleTermOf(subject: Term, predicate: Term, object: Term): Term {
  const triple: ParsedTripleTerm = { subject, predicate, object };
  return { kind: 'triple', text: formatTermText({ kind: 'triple', text: '', triple }), triple };
}

export type ParsedTriple = {
  readonly spanStart: number;
  readonly spanEnd: number;
  readonly subject: Term;
  readonly predicate: Term;
  readonly object: Term;
};

export type Parser = {
  readonly tokens: readonly Token[];
  readonly prefixes: Map<string, string>;
  base: string | undefined;
  at: number;
  readonly anonymous: () => string;
};

export function fail(message: string): never {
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

export function iriTerm(p: Parser, token: Token): Term {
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
export function parseAnonymous(p: Parser, open: Token): { term: Term; start: number; end: number } {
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
    const term: Term =
      next.direction === undefined
        ? { kind: 'literal', text: token.value, language: next.value }
        : { kind: 'literal', text: token.value, language: next.value, direction: next.direction };
    return { term, start: token.start, end: next.end, extra: [] };
  }
  if (next?.kind === 'punct' && next.value === '^^') {
    p.at += 1;
    const datatypeToken = p.tokens[p.at];
    if (datatypeToken === undefined) fail(`expected a datatype after ^^ at end of source`);
    p.at += 1;
    const datatype = iriTerm(p, datatypeToken).text;
    if (datatype === RDF_LANG_STRING || datatype === RDF_DIR_LANG_STRING) {
      fail(
        `the datatype "${datatype}" cannot be written with ^^ at code point ${datatypeToken.start}`,
      );
    }
    return {
      term: { kind: 'literal', text: token.value, datatype },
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

/** Parse a bare term: an IRI, prefixed name or blank node label, with no brackets or lists. */
function parseAtomicTerm(p: Parser, role: string): Resolved {
  const token = p.tokens[p.at];
  if (token === undefined) fail(`expected ${role} at end of source`);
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
    const close = p.tokens[p.at + 1];
    if (close?.kind === 'punct' && close.value === ']') {
      p.at += 2;
      return {
        term: { kind: 'blank', text: `_:${p.anonymous()}` },
        start: token.start,
        end: close.end,
        extra: [],
      };
    }
  }
  return fail(`expected ${role} at code point ${token.start}`);
}

/** Parse one literal object: string with optional tag/datatype, number or boolean. */
function parseLiteralObject(p: Parser, token: Token): Resolved | undefined {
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
  return undefined;
}

/** Parse `<<( ttSubject verb ttObject )>>` and return the triple term as a value. */
function parseTripleTerm(p: Parser, open: Token): Resolved {
  p.at += 1;
  const subject = parseAtomicTerm(p, 'a blank node or IRI');
  const predicate = parseVerb(p);
  const token = p.tokens[p.at];
  if (token === undefined) fail('expected an object at end of source');
  let object = parseLiteralObject(p, token);
  if (object === undefined) {
    if (token.kind === 'punct' && token.value === '<<(') object = parseTripleTerm(p, token);
    else if (
      token.kind === 'iri' ||
      token.kind === 'pname' ||
      token.kind === 'blank' ||
      (token.kind === 'punct' && token.value === '[')
    ) {
      object = parseAtomicTerm(p, 'an object');
    } else {
      fail(`expected an object at code point ${token.start}`);
    }
  }
  const close = p.tokens[p.at];
  if (close?.kind !== 'punct' || close.value !== ')>>') {
    const where = close === undefined ? 'at end of source' : `at code point ${close.start}`;
    fail(`expected ")>>" after a triple term ${where}`);
  }
  p.at += 1;
  const term = tripleTermOf(subject.term, predicate.term, object.term);
  return { term, start: open.start, end: close.end, extra: [] };
}

/** The reifier of a `~ iri`, `~ _:label` or bare `~`; `undefined` when no `~` is present. */
function parseReifier(p: Parser): Term | undefined {
  const marker = p.tokens[p.at];
  if (marker?.kind !== 'punct' || marker.value !== '~') return undefined;
  p.at += 1;
  const id = p.tokens[p.at];
  if (id?.kind === 'iri' || id?.kind === 'pname') {
    p.at += 1;
    return iriTerm(p, id);
  }
  if (id?.kind === 'blank') {
    p.at += 1;
    return { kind: 'blank', text: `_:${id.label}` };
  }
  return { kind: 'blank', text: `_:${p.anonymous()}` };
}

/**
 * Parse `<< rtSubject verb rtObject reifier? >>`, the reified-triple shorthand. The value of the
 * production is its reifier; the returned `extra` carries the `rdf:reifies` triple (and anything
 * nested terms expanded to) under that reifier.
 */
function parseReifiedTriple(p: Parser, open: Token): Resolved {
  p.at += 1;
  const first = p.tokens[p.at];
  let subject: Resolved;
  if (first?.kind === 'punct' && first.value === '<<') subject = parseReifiedTriple(p, first);
  else subject = parseAtomicTerm(p, 'a blank node or IRI');
  const predicate = parseVerb(p);
  const token = p.tokens[p.at];
  if (token === undefined) fail('expected an object at end of source');
  let object = parseLiteralObject(p, token);
  if (object === undefined) {
    if (token.kind === 'punct' && token.value === '<<(') object = parseTripleTerm(p, token);
    else if (token.kind === 'punct' && token.value === '<<') {
      object = parseReifiedTriple(p, token);
    } else if (
      token.kind === 'iri' ||
      token.kind === 'pname' ||
      token.kind === 'blank' ||
      (token.kind === 'punct' && token.value === '[')
    ) {
      object = parseAtomicTerm(p, 'an object');
    } else {
      fail(`expected an object at code point ${token.start}`);
    }
  }
  const reifier = parseReifier(p);
  const close = p.tokens[p.at];
  if (close?.kind !== 'punct' || close.value !== '>>') {
    const where = close === undefined ? 'at end of source' : `at code point ${close.start}`;
    fail(`expected ">>" after a reified triple ${where}`);
  }
  p.at += 1;
  const identifier = reifier ?? { kind: 'blank', text: `_:${p.anonymous()}` };
  const extra: ParsedTriple[] = [
    ...subject.extra,
    ...object.extra,
    {
      spanStart: open.start,
      spanEnd: close.end,
      subject: identifier,
      predicate: { kind: 'iri', text: RDF_REIFIES },
      object: tripleTermOf(subject.term, predicate.term, object.term),
    },
  ];
  return { term: identifier, start: open.start, end: close.end, extra };
}

/**
 * Parse the annotation suffix after an object: any run of `~ reifier` and `{| predicateObjectList |}`
 * items. A `{| |}` block attaches to the reifier named immediately before it, or allocates a fresh
 * blank node when none precedes it; every `~` states one `rdf:reifies` triple.
 */
function parseAnnotations(
  p: Parser,
  subject: Term,
  predicate: Term,
  object: Term,
  sink: ParsedTriple[],
): void {
  let pending: Term | undefined;
  while (true) {
    const marker = p.tokens[p.at];
    if (marker?.kind === 'punct' && marker.value === '~') {
      const reifier = parseReifier(p) as Term;
      sink.push({
        spanStart: marker.start,
        spanEnd: marker.end,
        subject: reifier,
        predicate: { kind: 'iri', text: RDF_REIFIES },
        object: tripleTermOf(subject, predicate, object),
      });
      pending = reifier;
      continue;
    }
    if (marker?.kind === 'punct' && marker.value === '{|') {
      p.at += 1;
      const first = p.tokens[p.at];
      if (first?.kind === 'punct' && first.value === '|}') {
        fail(`empty annotation at code point ${marker.start}`);
      }
      const target = pending ?? { kind: 'blank', text: `_:${p.anonymous()}` };
      if (pending === undefined) {
        sink.push({
          spanStart: marker.start,
          spanEnd: marker.end,
          subject: target,
          predicate: { kind: 'iri', text: RDF_REIFIES },
          object: tripleTermOf(subject, predicate, object),
        });
      }
      parsePredicateObjectList(p, target, marker.start, sink);
      const close = p.tokens[p.at];
      if (close?.kind !== 'punct' || close.value !== '|}') {
        const where = close === undefined ? 'at end of source' : `at code point ${close.start}`;
        fail(`expected "|}" after an annotation ${where}`);
      }
      p.at += 1;
      pending = undefined;
      continue;
    }
    return;
  }
}

function parseObject(p: Parser): Resolved {
  const token = p.tokens[p.at];
  if (token === undefined) fail(`expected an object at end of source`);
  const literal = parseLiteralObject(p, token);
  if (literal !== undefined) return literal;
  if (token.kind === 'punct' && token.value === '<<(') return parseTripleTerm(p, token);
  if (token.kind === 'punct' && token.value === '<<') return parseReifiedTriple(p, token);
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

export function parseDirective(p: Parser, keyword: KeywordToken): void {
  p.at += 1;
  if (keyword.value === '@version' || keyword.value === 'VERSION') {
    const spec = p.tokens[p.at];
    if (spec === undefined)
      fail(`expected a version string after ${keyword.value} at end of source`);
    if (spec.kind !== 'string' || spec.long) {
      fail(`expected a single-line string after ${keyword.value} at code point ${spec.start}`);
    }
    p.at += 1;
    if (keyword.value === '@version') expectDot(p, '@version');
    return;
  }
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
      parseAnnotations(p, subject, verb.term, object.term, sink);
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
      (next.value === ';' ||
        next.value === '.' ||
        next.value === '}' ||
        next.value === ']' ||
        next.value === '|}')
    ) {
      continue;
    }
    parseVerbObjects();
  }
}

export function parseStatement(p: Parser, dotRequired = true): ParsedTriple[] {
  const first = p.tokens[p.at];
  const reifiedSubject = first?.kind === 'punct' && first.value === '<<';
  const subject = reifiedSubject
    ? parseReifiedTriple(p, first as Token)
    : parseResource(p, 'a subject');
  const triples: ParsedTriple[] = [...subject.extra];
  const afterSubject = p.tokens[p.at];
  const bareList =
    (subject.standalone === true || reifiedSubject) &&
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

/** One Turtle read: every triple in document order, the failed statements, and why tokens failed. */
type TurtleRead = {
  /** Triples decoded in document order; a statement that failed contributed none of its triples. */
  readonly triples: readonly ParsedTriple[];
  /** One message per statement that failed, in document order. */
  readonly failures: readonly string[];
  /** Set when the tokenizer refused the source; no triples or statement failures are returned. */
  readonly tokenFailure?: string;
  /** True when the source holds no tokens at all (whitespace and comments only). */
  readonly empty: boolean;
  /** The base IRI in force after the last base directive, or the caller's base when none declares one. */
  readonly base: string | undefined;
};

/**
 * Read a Turtle document into positioned triples. `base` is the document's base IRI when the
 * caller has one; relative IRIREFs without a base are statement failures.
 */
export function readTurtle(text: string, base: string | undefined): TurtleRead {
  const chars = Array.from(text);
  let tokens: Token[];
  try {
    tokens = tokenize(chars);
  } catch (error) {
    return {
      triples: [],
      failures: [],
      tokenFailure: (error as TurtleFailure).message,
      empty: false,
      base,
    };
  }
  if (tokens.length === 0) return { triples: [], failures: [], empty: true, base };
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
  const parser: Parser = { tokens, prefixes: new Map(), base, at: 0, anonymous };
  const triples: ParsedTriple[] = [];
  const failures: string[] = [];
  while (parser.at < tokens.length) {
    const token = tokens[parser.at] as Token;
    try {
      if (token.kind === 'keyword' && token.value !== 'a' && token.value !== 'GRAPH') {
        parseDirective(parser, token);
        continue;
      }
      for (const triple of parseStatement(parser)) triples.push(triple);
    } catch (error) {
      failures.push((error as TurtleFailure).message);
      while (parser.at < tokens.length) {
        const skipped = tokens[parser.at] as Token;
        parser.at += 1;
        if (skipped.kind === 'punct' && skipped.value === '.') break;
      }
    }
  }
  return { triples, failures, empty: false, base: parser.base };
}

/** Triples grouped by subject text; document order is kept inside each group. */
export function triplesBySubject(
  triples: readonly ParsedTriple[],
): ReadonlyMap<string, readonly ParsedTriple[]> {
  const index = new Map<string, ParsedTriple[]>();
  for (const triple of triples) {
    const entry = index.get(triple.subject.text);
    if (entry === undefined) index.set(triple.subject.text, [triple]);
    else entry.push(triple);
  }
  return index;
}

/**
 * The rdf:first cells of the rdf:first/rdf:rest list whose head is `head`, in list order;
 * `undefined` when `head` carries no rdf:first statement. A cycle stops at the first repeated node,
 * so a malformed list cannot loop.
 */
export function rdfListItems(
  index: ReadonlyMap<string, readonly ParsedTriple[]>,
  head: string,
): ParsedTriple[] | undefined {
  const first = index.get(head)?.find((triple) => triple.predicate.text === RDF_FIRST);
  if (first === undefined) return undefined;
  const cells: ParsedTriple[] = [];
  const seen = new Set<string>();
  let node = head;
  while (node !== RDF_NIL && !seen.has(node)) {
    seen.add(node);
    const entry = index.get(node) ?? [];
    const cell = entry.find((triple) => triple.predicate.text === RDF_FIRST);
    if (cell === undefined) break;
    cells.push(cell);
    const rest = entry.find((triple) => triple.predicate.text === RDF_REST);
    if (rest === undefined) break;
    node = rest.object.text;
  }
  return cells;
}
