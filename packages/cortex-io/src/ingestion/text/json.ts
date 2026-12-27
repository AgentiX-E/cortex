/**
 * Positioned JSON reader: a strict RFC 8259 parser that keeps the UTF-16 offset of every value,
 * array item and member key.
 *
 * ## Why not `JSON.parse`
 *
 * `JSON.parse` returns the value and forgets where it came from. The ingestion contract anchors
 * every emitted chunk to a code-point span whose slice is the chunk's text, so a format built on
 * JSON needs the offset of the value that stated each unit. This reader returns a node tree that
 * carries `start` and `end` for every node and `keyStart` for every member, and the JSON-LD
 * decoder converts that tree into plain values while remembering each value's span.
 *
 * ## What it rejects beyond `JSON.parse`
 *
 * RFC 8259 lets a parser pick its own answer for three cases the decoder cannot accept silently:
 * duplicate member names (a JSON-LD context or node whose meaning depends on which copy survived),
 * numbers outside IEEE-754 range (`1e400` becomes `Infinity`, which has no RDF literal form) and
 * nesting deep enough to exhaust the call stack. Each is refused with its offset instead of being
 * resolved by accident.
 */

/** One key/value pair of a JSON object, with the span of the key and of the value. */
export type JsonMember = {
  readonly key: string;
  readonly keyStart: number;
  readonly keyEnd: number;
  readonly value: JsonNode;
};

/** A JSON value with its UTF-16 span in the source text; `end` is exclusive. */
export type JsonNode =
  | {
      readonly kind: 'object';
      readonly start: number;
      readonly end: number;
      readonly members: readonly JsonMember[];
    }
  | {
      readonly kind: 'array';
      readonly start: number;
      readonly end: number;
      readonly items: readonly JsonNode[];
    }
  | {
      readonly kind: 'string';
      readonly start: number;
      readonly end: number;
      readonly value: string;
    }
  | {
      readonly kind: 'number';
      readonly start: number;
      readonly end: number;
      readonly value: number;
    }
  | {
      readonly kind: 'boolean';
      readonly start: number;
      readonly end: number;
      readonly value: boolean;
    }
  | { readonly kind: 'null'; readonly start: number; readonly end: number };

/** A malformed JSON document; `offset` is the UTF-16 offset where reading stopped. */
export class JsonSyntaxError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(`${message} at offset ${offset}`);
    this.name = 'JsonSyntaxError';
    this.offset = offset;
  }
}

const MAX_DEPTH = 256;
const WHITESPACE = new Set([0x20, 0x0a, 0x0d, 0x09]);
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};
const HEX = /^[0-9a-fA-F]{4}$/;

/**
 * Parse a complete JSON document into a positioned node tree.
 *
 * Throws {@link JsonSyntaxError} for any violation, including trailing content after the root
 * value.
 */
export function parseJsonDocument(text: string): JsonNode {
  let pos = 0;
  const length = text.length;

  const fail = (message: string, at: number): never => {
    throw new JsonSyntaxError(message, at);
  };

  const skipSpace = (): void => {
    while (pos < length && WHITESPACE.has(text.charCodeAt(pos))) pos += 1;
  };

  const parseHexEscape = (start: number): string => {
    const digits = text.slice(pos, pos + 4);
    if (!HEX.test(digits)) fail('invalid unicode escape', start);
    pos += 4;
    return String.fromCharCode(Number.parseInt(digits, 16));
  };

  const parseString = (): string => {
    const start = pos;
    pos += 1;
    let out = '';
    let chunk = pos;
    while (pos < length) {
      const code = text.charCodeAt(pos);
      if (code === 0x22) {
        out += text.slice(chunk, pos);
        pos += 1;
        return out;
      }
      if (code === 0x5c) {
        out += text.slice(chunk, pos);
        pos += 1;
        const escape = text.charAt(pos);
        if (escape === 'u') {
          pos += 1;
          out += parseHexEscape(pos - 1);
        } else {
          const mapped = ESCAPES[escape];
          if (mapped === undefined) fail('invalid escape sequence', pos);
          out += mapped;
          pos += 1;
        }
        chunk = pos;
        continue;
      }
      if (code < 0x20) fail('unescaped control character in string', pos);
      pos += 1;
    }
    return fail('unterminated string', start);
  };

  const parseNumber = (): JsonNode => {
    const start = pos;
    if (text[pos] === '-') pos += 1;
    const first = text[pos];
    if (first === '0') {
      pos += 1;
    } else if (first !== undefined && first >= '1' && first <= '9') {
      while (pos < length && text[pos]! >= '0' && text[pos]! <= '9') pos += 1;
    } else {
      fail('invalid number', start);
    }
    if (text[pos] === '.') {
      pos += 1;
      if (!(text[pos] !== undefined && text[pos]! >= '0' && text[pos]! <= '9')) {
        fail('invalid fraction', pos);
      }
      while (pos < length && text[pos]! >= '0' && text[pos]! <= '9') pos += 1;
    }
    if (text[pos] === 'e' || text[pos] === 'E') {
      pos += 1;
      if (text[pos] === '+' || text[pos] === '-') pos += 1;
      if (!(text[pos] !== undefined && text[pos]! >= '0' && text[pos]! <= '9')) {
        fail('invalid exponent', pos);
      }
      while (pos < length && text[pos]! >= '0' && text[pos]! <= '9') pos += 1;
    }
    const value = Number(text.slice(start, pos));
    if (!Number.isFinite(value)) fail('number out of range', start);
    return { kind: 'number', start, end: pos, value };
  };

  const parseLiteral = (word: string, value: boolean | null): JsonNode => {
    const start = pos;
    if (!text.startsWith(word, pos)) fail(`invalid literal, expected ${word}`, pos);
    pos += word.length;
    if (value === null) return { kind: 'null', start, end: pos };
    return { kind: 'boolean', start, end: pos, value };
  };

  const parseObject = (depth: number): JsonNode => {
    const start = pos;
    pos += 1;
    const members: JsonMember[] = [];
    const keys = new Set<string>();
    skipSpace();
    if (text[pos] === '}') {
      pos += 1;
      return { kind: 'object', start, end: pos, members };
    }
    for (;;) {
      skipSpace();
      if (pos >= length) fail('unterminated object', start);
      if (text[pos] !== '"') fail('expected a member name', pos);
      const keyStart = pos;
      const key = parseString();
      const keyEnd = pos;
      if (keys.has(key)) fail(`duplicate member name ${JSON.stringify(key)}`, keyStart);
      keys.add(key);
      skipSpace();
      if (text[pos] !== ':') fail('expected a colon', pos);
      pos += 1;
      const value = parseValue(depth + 1);
      members.push({ key, keyStart, keyEnd, value });
      skipSpace();
      const next = text[pos];
      if (next === ',') {
        pos += 1;
        continue;
      }
      if (next === '}') {
        pos += 1;
        return { kind: 'object', start, end: pos, members };
      }
      return fail('expected a comma or closing brace', pos);
    }
  };

  const parseArray = (depth: number): JsonNode => {
    const start = pos;
    pos += 1;
    const items: JsonNode[] = [];
    skipSpace();
    if (text[pos] === ']') {
      pos += 1;
      return { kind: 'array', start, end: pos, items };
    }
    for (;;) {
      items.push(parseValue(depth + 1));
      skipSpace();
      const next = text[pos];
      if (next === ',') {
        pos += 1;
        continue;
      }
      if (next === ']') {
        pos += 1;
        return { kind: 'array', start, end: pos, items };
      }
      return fail('expected a comma or closing bracket', pos);
    }
  };

  const parseValue = (depth: number): JsonNode => {
    skipSpace();
    if (pos >= length) fail('unexpected end of input', pos);
    const start = pos;
    const ch = text[pos];
    if (ch === '{' || ch === '[') {
      if (depth > MAX_DEPTH) fail('nesting is too deep', pos);
      return ch === '{' ? parseObject(depth) : parseArray(depth);
    }
    if (ch === '"') {
      const value = parseString();
      return { kind: 'string', start, end: pos, value };
    }
    if (ch === 't') return parseLiteral('true', true);
    if (ch === 'f') return parseLiteral('false', false);
    if (ch === 'n') return parseLiteral('null', null);
    if (ch === '-' || (ch !== undefined && ch >= '0' && ch <= '9')) return parseNumber();
    return fail('unexpected character', pos);
  };

  const root = parseValue(0);
  skipSpace();
  if (pos < length) fail('unexpected content after the document', pos);
  return root;
}
