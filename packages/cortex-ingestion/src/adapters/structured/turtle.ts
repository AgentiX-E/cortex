/**
 * Turtle 1.1 adapter: one `symbol` chunk per triple, anchored to the raw slice that stated it and
 * labelled with the resolved subject, predicate and object.
 *
 * ## What a Turtle document carries as knowledge
 *
 * A `.ttl` file is a set of RDF statements written in a compact surface syntax: prefix and base
 * directives, then subject blocks with `;`-separated predicates, `,`-separated objects, `a` for
 * `rdf:type`, and literals in short form. The knowledge unit is the triple, so each predicate-object
 * pair becomes one chunk: its `labels` carry the full resolved subject, predicate and object (plus
 * `objectDatatype` / `objectLanguage` when the object is a typed or tagged literal), and its `span`
 * covers the exact code points that stated it — the subject through the object for the first triple
 * of a block, the predicate through the object after `;`, the object alone after `,`. The slice is
 * checked against `sliceCodePoints`, so evidence stays re-readable and code-point exact.
 *
 * ## A tokenizer and a hand-written subset, not a parser dependency
 *
 * The package ships zero runtime dependencies and every decoder is held to 100% statement, branch,
 * function and line coverage, which a general Turtle parser's escape and collection matrix cannot
 * satisfy from a subset. The tokenizer works on code points so spans count characters the way a
 * reader does, and a recursive descent parses directives and statements. Supported surface:
 * `@prefix`/`@base` and SPARQL-style `PREFIX`/`BASE`, IRIREF with `\u`/`\U` escapes, prefixed names,
 * blank node labels, empty `[]` anonymous nodes, `a`, `;`, `,`, `.`, short single- and double-quoted
 * strings with escapes, language tags, `^^` datatypes, and integer/decimal/double/boolean literals.
 *
 * ## What is refused by name instead of guessed
 *
 * Long strings (`"""`/`'''`), blank-node property lists (`[ … ]`), collections (`( … )`), a literal
 * subject, an unknown prefix, a relative IRI with no base, an unsupported relative base path, and
 * every malformed run are `decode-failed` refusals named `turtle: …`. A statement that fails is
 * refused as a unit and decoding resumes after its terminating `.`, so one bad statement does not
 * discard the triples around it. A tokenizer failure (an unterminated string or IRI, an illegal
 * escape, a stray character) refuses the whole source because no later offset can be trusted.
 * RDF semantics — blank node identity across documents, language-tag normalisation, datatype
 * validity, base resolution beyond prefix replacement — are deliberately left to `cortex-core`.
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

const FORMAT_ID = 'turtle';
const VERSION = '1';
const EXTENSIONS = ['.ttl', '.turtle'];
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const ABSOLUTE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const HEX_ESCAPE = /^[0-9A-Fa-f]+$/;
const LANGUAGE_TAG = /^[A-Za-z]+(?:-[A-Za-z0-9]+)*$/;
const NUMBER =
  /^[+-]?(?:[0-9]*\.[0-9]+[eE][+-]?[0-9]+|[0-9]+\.[0-9]*[eE][+-]?[0-9]+|[0-9]+[eE][+-]?[0-9]+|[0-9]*\.[0-9]+|[0-9]+)/;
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
const WORD_CHAR = /[A-Za-z0-9_-]/;
const NAME_START = /[A-Za-z_]/;
const BLANK_LABEL = /^[A-Za-z0-9_](?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_-]))*$/;
const PUNCTUATION = new Set(['.', ';', ',', '[', ']', '(', ')', '{', '}']);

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
        throw new TurtleFailure(`long strings are not supported at code point ${start}`);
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
      while (end < chars.length) {
        const current = chars[end] as string;
        if (WORD_CHAR.test(current) || current === '.') {
          end += 1;
          continue;
        }
        break;
      }
      while (end > at + 2 && chars[end - 1] === '.') end -= 1;
      const label = chars.slice(at + 2, end).join('');
      if (!BLANK_LABEL.test(label)) {
        throw new TurtleFailure(`invalid blank node label at code point ${at}`);
      }
      tokens.push({ kind: 'blank', label, start: at, end });
      at = end;
      continue;
    }
    if (ch === ':' || NAME_START.test(ch)) {
      let cursor = at;
      if (ch !== ':') {
        while (
          cursor < chars.length &&
          (WORD_CHAR.test(chars[cursor] as string) || chars[cursor] === '.')
        ) {
          cursor += 1;
        }
        while (cursor > at && chars[cursor - 1] === '.') cursor -= 1;
      }
      if (chars[cursor] === ':') {
        let end = cursor + 1;
        while (end < chars.length) {
          const current = chars[end] as string;
          if (WORD_CHAR.test(current) || current === ':' || current === '.') {
            end += 1;
            continue;
          }
          break;
        }
        while (end > cursor + 1 && chars[end - 1] === '.') end -= 1;
        const local = chars.slice(cursor + 1, end).join('');
        if (local.startsWith('-')) {
          throw new TurtleFailure(`invalid prefixed name local part at code point ${cursor + 1}`);
        }
        tokens.push({
          kind: 'pname',
          prefix: chars.slice(at, cursor).join(''),
          local,
          start: at,
          end,
        });
        at = end;
        continue;
      }
      const word = chars.slice(at, cursor).join('');
      const upper = word.toUpperCase();
      if (upper === 'PREFIX' || upper === 'BASE') {
        tokens.push({ kind: 'keyword', value: upper, start: at, end: cursor });
      } else if (upper === 'GRAPH') {
        tokens.push({ kind: 'keyword', value: 'GRAPH', start: at, end: cursor });
      } else if (word === 'a') {
        tokens.push({ kind: 'keyword', value: 'a', start: at, end: cursor });
      } else if (word === 'true' || word === 'false') {
        tokens.push({ kind: 'boolean', value: word, start: at, end: cursor });
      } else {
        throw new TurtleFailure(`unexpected word "${word}" at code point ${at}`);
      }
      at = cursor;
      continue;
    }
    const numeric = NUMBER.exec(chars.slice(at).join(''));
    if (numeric !== null) {
      const text = numeric[0];
      const datatype = /[eE]/.test(text)
        ? `${XSD}double`
        : text.includes('.')
          ? `${XSD}decimal`
          : `${XSD}integer`;
      tokens.push({ kind: 'number', value: text, datatype, start: at, end: at + text.length });
      at += text.length;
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

/** Resolve an IRIREF against the declared base: absolute as-is, otherwise simple prefix replacement. */
function resolveIri(value: string, base: string | undefined, at: number): string {
  if (ABSOLUTE_IRI.test(value)) return value;
  if (base === undefined) fail(`relative IRI "${value}" without a base at code point ${at}`);
  if (value.startsWith('/'))
    fail(`absolute-path IRI "${value}" is not supported at code point ${at}`);
  if (value.startsWith('#')) {
    // `indexOf` rather than a `/^#.*$/`-style replace: the regex scan was flagged as
    // polynomial on a base full of `#` (CodeQL js/polynomial-redos), and slicing
    // says the same thing in linear time.
    const hash = base.indexOf('#');
    return `${hash === -1 ? base : base.slice(0, hash)}${value}`;
  }
  return `${base.slice(0, base.lastIndexOf('/') + 1)}${value}`;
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

function parseAnonymous(p: Parser, open: Token): { term: Term; start: number; end: number } {
  const close = p.tokens[p.at];
  if (close?.kind !== 'punct' || close.value !== ']') {
    fail(`only an empty [] blank node is supported at code point ${open.start}`);
  }
  p.at += 1;
  return { term: { kind: 'blank', text: `_:${p.anonymous()}` }, start: open.start, end: close.end };
}

function parseResource(
  p: Parser,
  role: 'a subject' | 'an object',
): { term: Term; start: number; end: number } {
  const token = p.tokens[p.at];
  if (token === undefined) return fail(`expected ${role} at end of source`);
  if (token.kind === 'iri' || token.kind === 'pname') {
    p.at += 1;
    return { term: iriTerm(p, token), start: token.start, end: token.end };
  }
  if (token.kind === 'blank') {
    p.at += 1;
    return {
      term: { kind: 'blank', text: `_:${token.label}` },
      start: token.start,
      end: token.end,
    };
  }
  if (token.kind === 'punct' && token.value === '[') {
    p.at += 1;
    return parseAnonymous(p, token);
  }
  return fail(`expected ${role} at code point ${token.start}`);
}

function parseStringObject(
  p: Parser,
  token: StringToken,
): { term: Term; start: number; end: number } {
  const next = p.tokens[p.at];
  if (next?.kind === 'lang') {
    p.at += 1;
    return {
      term: { kind: 'literal', text: token.value, language: next.value },
      start: token.start,
      end: next.end,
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
    };
  }
  return { term: { kind: 'literal', text: token.value }, start: token.start, end: token.end };
}

function parseObject(p: Parser): { term: Term; start: number; end: number } {
  const token = p.tokens[p.at];
  if (token?.kind === 'punct' && token.value === '(') {
    fail(`collections are not supported at code point ${token.start}`);
  }
  if (token?.kind === 'string') {
    p.at += 1;
    return parseStringObject(p, token);
  }
  if (token?.kind === 'number') {
    p.at += 1;
    return {
      term: { kind: 'literal', text: token.value, datatype: token.datatype },
      start: token.start,
      end: token.end,
    };
  }
  if (token?.kind === 'boolean') {
    p.at += 1;
    return {
      term: { kind: 'literal', text: token.value, datatype: `${XSD}boolean` },
      start: token.start,
      end: token.end,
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

function parseStatement(p: Parser, dotRequired = true): ParsedTriple[] {
  const subject = parseResource(p, 'a subject');
  const triples: ParsedTriple[] = [];
  let statementFirst = true;
  const parseVerbObjects = (): void => {
    const verb = parseVerb(p);
    let firstObject = true;
    while (true) {
      const object = parseObject(p);
      let spanStart = object.start;
      if (statementFirst) spanStart = subject.start;
      else if (firstObject) spanStart = verb.start;
      triples.push({
        spanStart,
        spanEnd: object.end,
        subject: subject.term,
        predicate: verb.term,
        object: object.term,
      });
      statementFirst = false;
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
    if (next?.kind === 'punct' && (next.value === ';' || next.value === '.' || next.value === '}'))
      continue;
    parseVerbObjects();
  }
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
    const base = ABSOLUTE_IRI.test(blob.ref.uri) ? blob.ref.uri : undefined;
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
    const base = ABSOLUTE_IRI.test(blob.ref.uri) ? blob.ref.uri : undefined;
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
