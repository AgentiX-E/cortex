/**
 * N-Triples and N-Quads adapters: one `symbol` chunk per statement line, anchored to that line.
 *
 * ## What a line-oriented RDF file carries as knowledge
 *
 * N-Triples and N-Quads are the line format of RDF 1.1: every statement is one subject, one
 * predicate, one object, an optional graph label (N-Quads only) and a terminating dot, with `#`
 * comments to end of line. There is no prefix machinery and no shorthand: an IRI is always
 * `<...>`, a blank node always `_:label`, a literal always `"..."` with an optional `@lang` or
 * `^^<datatype>` suffix, and `true` is three letters, not a boolean. That narrower grammar is the
 * point — the lossless document form of a graph — so each line is decoded on its own and a broken
 * line is refused by name without hiding the lines around it.
 *
 * ## Why these two formats share a scanner and not `turtle.ts`
 *
 * Sharing the Turtle tokenizer would be wrong in both directions: Turtle accepts prefixes,
 * numbers, booleans and `a` that these formats forbid, and these formats accept escape and literal
 * shapes Turtle handles differently. The scanner here reads one line at a time and keeps the
 * grammar exactly as the RDF 1.1 N-Triples/N-Quads productions define it, with code-point spans
 * into the decoded text. Whitespace between terms is optional (the suite's `minimal_whitespace`
 * case writes `<s><p><o>.`), a blank node label may contain internal dots but a trailing dot is the
 * statement terminator, and an escape that decodes to a character an IRI forbids is refused.
 * `nquads` differs from `ntriples` only by the optional graph label before the dot; an N-Triples
 * document that carries a fourth term is refused by name rather than silently accepted.
 *
 * ## RDF 1.2 statements
 *
 * The line grammar also accepts the RDF 1.2 additions N-Triples and N-Quads define: a triple-term
 * object `<<( s p o )>>` (nested), a directional language tag `"text"@lang--ltr` / `@lang--rtl`,
 * and one `VERSION "1.2"` announcement line before the statements. The reified-triple shorthand
 * `<< s p o >>`, annotation blocks `{| ... |}` and triple terms in subject, predicate or graph
 * position stay outside these line formats and are refused by name; `rdf:langString` and
 * `rdf:dirLangString` cannot be written with `^^`.
 *
 * ## What is refused by name
 *
 * A relative IRI (no base exists in this syntax), a single-quoted or long string, an unterminated
 * literal or IRI, an illegal character inside an IRI, an unknown escape, a missing dot, trailing
 * content after the dot, a graph label in N-Triples, a literal graph label, a predicate that is
 * not an IRI, and any line that does not parse are `decode-failed` refusals named
 * `ntriples: … at line N` or `nquads: … at line N`. A file with no substantive lines is `empty`.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { sliceCodePoints, splitLines, utf8Text } from '../../text/codepoints.js';
import { formatTermText, readLanguageTag, tripleLabelJson } from '../../rdf/term-label.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const VERSION = '1';

const ABSOLUTE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const HEX_ESCAPE = /^[0-9A-Fa-f]+$/;
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const RDF_DIR_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString';
const BLANK_START = /[A-Za-z0-9_]/;
const BLANK_PART = /[A-Za-z0-9_-]/;
const IRI_FORBIDDEN = new Set(['<', '>', '"', '{', '}', '|', '^', '`']);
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

/** Raised for one line's syntax problem; turned into that line's named refusal. */
class RdfLineFailure extends Error {}

type RdfTerm = {
  readonly kind: 'iri' | 'blank' | 'literal' | 'triple';
  readonly text: string;
  readonly datatype?: string;
  readonly language?: string;
  readonly direction?: 'ltr' | 'rtl';
  readonly triple?: ParsedTripleTerm;
};

type ParsedTripleTerm = {
  readonly subject: RdfTerm;
  readonly predicate: RdfTerm;
  readonly object: RdfTerm;
};

type ParsedLine = {
  readonly subject: RdfTerm;
  readonly predicate: RdfTerm;
  readonly object: RdfTerm;
  readonly graph?: RdfTerm;
  readonly spanStart: number;
  readonly spanEnd: number;
};

function fail(message: string): never {
  throw new RdfLineFailure(message);
}

function isIllegalIriCharacter(ch: string): boolean {
  const code = ch.codePointAt(0) as number;
  return code <= 0x20 || IRI_FORBIDDEN.has(ch);
}

/** Read one `\u`/`\U` or (inside strings) short escape starting at `at`. */
function readEscape(
  chars: readonly string[],
  at: number,
  allowShort: boolean,
): { readonly text: string; readonly next: number } {
  const marker = chars[at + 1] as string | undefined;
  if (marker === undefined) fail(`unterminated escape at code point ${at}`);
  if (marker === 'u' || marker === 'U') {
    const length = marker === 'u' ? 4 : 8;
    const hex = chars.slice(at + 2, at + 2 + length).join('');
    if (hex.length !== length || !HEX_ESCAPE.test(hex)) {
      fail(`invalid unicode escape at code point ${at}`);
    }
    const code = Number.parseInt(hex, 16);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      fail(`invalid code point in escape at code point ${at}`);
    }
    return { text: String.fromCodePoint(code), next: at + 2 + length };
  }
  const mapped = SHORT_ESCAPES[marker];
  if (mapped === undefined || !allowShort) {
    fail(`invalid escape sequence at code point ${at}`);
  }
  return { text: mapped, next: at + 2 };
}

/** Skip spaces and tabs inside one line; returns the next non-space index. */
function skipSpace(chars: readonly string[], at: number, end: number): number {
  let index = at;
  while (index < end && (chars[index] === ' ' || chars[index] === '\t')) index += 1;
  return index;
}

function readIri(
  chars: readonly string[],
  at: number,
  end: number,
): { readonly term: RdfTerm; readonly next: number } {
  let index = at + 1;
  let value = '';
  while (true) {
    if (index >= end) fail(`unterminated IRI at code point ${at}`);
    const ch = chars[index] as string;
    if (ch === '>') {
      index += 1;
      break;
    }
    if (ch === '\\') {
      const escape = readEscape(chars, index, false);
      if (isIllegalIriCharacter(escape.text)) {
        fail(`escaped character is not allowed in an IRI at code point ${index}`);
      }
      value += escape.text;
      index = escape.next;
      continue;
    }
    if (isIllegalIriCharacter(ch)) {
      fail(`illegal character in IRI at code point ${index}`);
    }
    value += ch;
    index += 1;
  }
  if (!ABSOLUTE_IRI.test(value)) {
    fail(`relative IRI "${value}" is not allowed in this syntax at code point ${at}`);
  }
  return { term: { kind: 'iri', text: value }, next: index };
}

function readBlank(
  chars: readonly string[],
  at: number,
  end: number,
): { readonly term: RdfTerm; readonly next: number } {
  if (chars[at + 1] !== ':') fail(`invalid blank node label at code point ${at}`);
  let index = at + 2;
  if (index >= end || !BLANK_START.test(chars[index] as string)) {
    fail(`invalid blank node label at code point ${at}`);
  }
  index += 1;
  while (index < end) {
    const ch = chars[index] as string;
    if (BLANK_PART.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === '.' && BLANK_PART.test(chars[index + 1] ?? '')) {
      index += 1;
      continue;
    }
    break;
  }
  const label = chars.slice(at + 2, index).join('');
  return { term: { kind: 'blank', text: `_:${label}` }, next: index };
}

function readLiteral(
  chars: readonly string[],
  at: number,
  end: number,
): { readonly term: RdfTerm; readonly next: number } {
  if (chars[at + 1] === '"' && chars[at + 2] === '"') {
    fail(`long strings are not supported at code point ${at}`);
  }
  let index = at + 1;
  let value = '';
  while (true) {
    if (index >= end) fail(`unterminated string at code point ${at}`);
    const ch = chars[index] as string;
    if (ch === '"') {
      index += 1;
      break;
    }
    if (ch === '\\') {
      const escape = readEscape(chars, index, true);
      value += escape.text;
      index = escape.next;
      continue;
    }
    value += ch;
    index += 1;
  }
  // N-Triples/N-Quads allow horizontal white space between tokens, so the language tag or the
  // `^^` datatype marker may be separated from the closing quote by spaces (the suite's
  // extra_whitespace-03/04 cases write `"Alice" @en` and `"2"  ^^  <...>`).
  const suffix = skipSpace(chars, index, end);
  if (suffix < end && chars[suffix] === '@') {
    let tagEnd = suffix + 1;
    while (tagEnd < end && /[A-Za-z0-9-]/.test(chars[tagEnd] as string)) tagEnd += 1;
    const raw = chars.slice(suffix + 1, tagEnd).join('');
    const tag = readLanguageTag(raw);
    if (tag === undefined) fail(`invalid language tag "@${raw}" at code point ${suffix}`);
    return {
      term: {
        kind: 'literal',
        text: value,
        language: tag.language,
        ...(tag.direction === undefined ? {} : { direction: tag.direction }),
      },
      next: tagEnd,
    };
  }
  if (suffix + 1 < end && chars[suffix] === '^' && chars[suffix + 1] === '^') {
    const datatypeAt = skipSpace(chars, suffix + 2, end);
    if (chars[datatypeAt] !== '<') {
      fail(`expected a datatype IRI after ^^ at code point ${suffix}`);
    }
    const datatype = readIri(chars, datatypeAt, end);
    if (datatype.term.text === RDF_LANG_STRING || datatype.term.text === RDF_DIR_LANG_STRING) {
      fail(
        `the datatype "${datatype.term.text}" cannot be written with ^^ at code point ${suffix}`,
      );
    }
    return {
      term: { kind: 'literal', text: value, datatype: datatype.term.text },
      next: datatype.next,
    };
  }
  return { term: { kind: 'literal', text: value }, next: index };
}

/**
 * Read `<<( subject predicate object )>>` starting at `at` and return the triple term. Whitespace
 * between the terms and around the parentheses is optional; nesting is allowed in object position.
 */
function readTripleTerm(
  chars: readonly string[],
  at: number,
  end: number,
): { readonly term: RdfTerm; readonly next: number } {
  let index = skipSpace(chars, at + 3, end);
  const subject = readTerm(chars, index, end, 'subject');
  index = skipSpace(chars, subject.next, end);
  const predicate = readTerm(chars, index, end, 'predicate');
  index = skipSpace(chars, predicate.next, end);
  const object = readTerm(chars, index, end, 'object');
  index = skipSpace(chars, object.next, end);
  if (chars[index] !== ')' || chars[index + 1] !== '>' || chars[index + 2] !== '>') {
    fail(`expected ")>>" after a triple term at code point ${at}`);
  }
  const triple: ParsedTripleTerm = {
    subject: subject.term,
    predicate: predicate.term,
    object: object.term,
  };
  return {
    term: {
      kind: 'triple',
      text: formatTermText({ kind: 'triple', text: '', triple }),
      triple,
    },
    next: index + 3,
  };
}

function readTerm(
  chars: readonly string[],
  at: number,
  end: number,
  role: 'subject' | 'predicate' | 'object' | 'graph',
): { readonly term: RdfTerm; readonly next: number } {
  if (at >= end) fail(`expected ${role} at end of line`);
  const ch = chars[at] as string;
  if (ch === '<') {
    if (chars[at + 1] === '<') {
      if (chars[at + 2] === '(') {
        if (role !== 'object') {
          fail(`a triple term is not allowed as a ${role} at code point ${at}`);
        }
        return readTripleTerm(chars, at, end);
      }
      fail(`reified triples are not allowed in this syntax at code point ${at}`);
    }
    const read = readIri(chars, at, end);
    return read;
  }
  if (role === 'predicate') fail(`predicate must be an IRI at code point ${at}`);
  if (ch === '_') return readBlank(chars, at, end);
  if (role === 'object' && ch === '"') return readLiteral(chars, at, end);
  fail(`unexpected character "${ch}" where a ${role} was expected at code point ${at}`);
}

/** Parse one `VERSION "1.2"` line (case-sensitive) when the line starts with the keyword. */
function parseVersionLine(
  chars: readonly string[],
  start: number,
  end: number,
): { readonly ok: true } | { readonly ok: false; readonly message: string } | undefined {
  const keyword = chars.slice(start, start + 7).join('');
  if (keyword !== 'VERSION') return undefined;
  const after = chars[start + 7];
  if (after !== undefined && after !== ' ' && after !== '\t') return undefined;
  let index = skipSpace(chars, start + 7, end);
  if (chars[index] !== '"') {
    return { ok: false, message: 'VERSION needs a single-line double-quoted string' };
  }
  index += 1;
  while (index < end && chars[index] !== '"') {
    if (chars[index] === '\\') index += 1;
    index += 1;
  }
  if (index >= end) return { ok: false, message: 'unterminated VERSION string' };
  index = skipSpace(chars, index + 1, end);
  if (index < end && chars[index] !== '#') {
    return { ok: false, message: `unexpected content after VERSION at code point ${index}` };
  }
  return { ok: true };
}

/** Parse one substantive line (no leading comment) into a statement or a named failure. */
function parseStatementLine(
  chars: readonly string[],
  start: number,
  end: number,
  allowGraph: boolean,
): ParsedLine {
  const subject = readTerm(chars, start, end, 'subject');
  let at = skipSpace(chars, subject.next, end);
  const predicate = readTerm(chars, at, end, 'predicate');
  at = skipSpace(chars, predicate.next, end);
  const object = readTerm(chars, at, end, 'object');
  at = skipSpace(chars, object.next, end);
  let graph: RdfTerm | undefined;
  if (at < end && chars[at] === '{' && chars[at + 1] === '|') {
    fail(`annotation syntax is not allowed in this syntax at code point ${at}`);
  }
  if (at < end && chars[at] !== '.') {
    if (!allowGraph) {
      fail(`a fourth term appears at code point ${at}, which N-Triples does not allow`);
    }
    const fourth = readTerm(chars, at, end, 'graph');
    graph = fourth.term;
    at = skipSpace(chars, fourth.next, end);
  }
  if (at >= end || chars[at] !== '.') {
    fail(`expected "." at ${at >= end ? 'end of line' : `code point ${at}`}`);
  }
  const spanEnd = at + 1;
  let tail = skipSpace(chars, spanEnd, end);
  if (tail < end && chars[tail] === '#') tail = end;
  if (tail < end) fail(`unexpected content after "." at code point ${tail}`);
  return {
    subject: subject.term,
    predicate: predicate.term,
    object: object.term,
    ...(graph === undefined ? {} : { graph }),
    spanStart: start,
    spanEnd,
  };
}

/** First index in a line that is neither whitespace nor inside a comment, or `undefined` if none. */
function firstContentIndex(
  chars: readonly string[],
  start: number,
  end: number,
): number | undefined {
  let at = start;
  while (at < end) {
    const ch = chars[at] as string;
    if (ch === ' ' || ch === '\t') {
      at += 1;
      continue;
    }
    if (ch === '#') return undefined;
    return at;
  }
  return undefined;
}

type Sniff = { readonly ok: true; readonly withGraph: boolean } | { readonly ok: false };

/** Try the first substantive line to tell whether the content looks like NT or NQ. */
function sniff(text: string, allowGraph: boolean): Sniff {
  const chars = Array.from(text);
  for (const line of splitLines(text)) {
    const start = firstContentIndex(chars, line.startCp, line.endCp);
    if (start === undefined) continue;
    const version = parseVersionLine(chars, start, line.endCp);
    if (version !== undefined) {
      if (version.ok) continue;
      return { ok: false };
    }
    try {
      const parsed = parseStatementLine(chars, start, line.endCp, allowGraph);
      return { ok: true, withGraph: parsed.graph !== undefined };
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

function labelsOf(statement: ParsedLine): Record<string, string> {
  return {
    subject: statement.subject.text,
    predicate: statement.predicate.text,
    object: statement.object.text,
    objectKind: statement.object.kind,
    ...(statement.object.datatype === undefined
      ? {}
      : { objectDatatype: statement.object.datatype }),
    ...(statement.object.language === undefined
      ? {}
      : { objectLanguage: statement.object.language }),
    ...(statement.object.direction === undefined
      ? {}
      : { objectDirection: statement.object.direction }),
    ...(statement.object.triple === undefined
      ? {}
      : { objectTriple: tripleLabelJson(statement.object.triple) }),
    ...(statement.graph === undefined
      ? {}
      : { graph: statement.graph.text, graphKind: statement.graph.kind }),
  };
}

/** Build one adapter over the shared line grammar: `nquads` allows a graph label, `ntriples` does not. */
function makeAdapter(formatId: 'ntriples' | 'nquads'): AdapterEntry {
  const extensions = formatId === 'ntriples' ? ['.nt', '.ntriples'] : ['.nq', '.nquads'];
  const allowGraph = formatId === 'nquads';
  const detector: FormatDetector = {
    id: `${formatId}-detector`,
    version: VERSION,
    probe(bytes, hint) {
      if (bytes.length === 0) return emptyProbe();
      if (hintSays(hint, formatId, extensions)) return accept(formatId, VERSION, 0.95);
      const found = sniff(utf8Text(bytes), allowGraph);
      if (!found.ok) return mismatch(formatId);
      if (allowGraph) {
        return found.withGraph ? accept(formatId, VERSION, 0.85) : mismatch(formatId);
      }
      return accept(formatId, VERSION, 0.85);
    },
  };
  const decoder: Decoder = {
    formatId,
    version: VERSION,
    capabilities: ['span-addressable', 'streaming'],
    decode(blob): DecodeOutcome {
      const text = utf8Text(blob.bytes);
      if (text.trim() === '') {
        return { chunks: [], refusals: [refuse('empty', `${formatId} source has no content`)] };
      }
      const chars = Array.from(text);
      const chunks: NormalisedChunk[] = [];
      const refusals: Refusal[] = [];
      let ordinal = 0;
      for (const line of splitLines(text)) {
        const start = firstContentIndex(chars, line.startCp, line.endCp);
        if (start === undefined) continue;
        const version = parseVersionLine(chars, start, line.endCp);
        if (version !== undefined) {
          if (!version.ok) {
            refusals.push(
              refuse('decode-failed', `${formatId}: ${version.message} at line ${line.index + 1}`),
            );
          }
          continue;
        }
        try {
          const parsed = parseStatementLine(chars, start, line.endCp, allowGraph);
          ordinal += 1;
          chunks.push({
            id: `triple-${ordinal}`,
            kind: 'symbol',
            span: { start: parsed.spanStart, end: parsed.spanEnd },
            text: sliceCodePoints(text, parsed.spanStart, parsed.spanEnd),
            labels: labelsOf(parsed),
          });
        } catch (error) {
          refusals.push(
            refuse(
              'decode-failed',
              `${formatId}: ${(error as RdfLineFailure).message} at line ${line.index + 1}`,
            ),
          );
        }
      }
      if (chunks.length === 0 && refusals.length === 0) {
        refusals.push(refuse('empty', `${formatId} source has no triples`));
      }
      return { chunks, refusals };
    },
  };
  return { detector, decoder };
}

/** The N-Triples adapter's entry, as registered in the built-in table. */
export const ntriplesAdapter: AdapterEntry = makeAdapter('ntriples');

/** The N-Quads adapter's entry, as registered in the built-in table. */
export const nquadsAdapter: AdapterEntry = makeAdapter('nquads');
