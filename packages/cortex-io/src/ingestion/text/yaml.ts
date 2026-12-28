/**
 * Positioned YAML block reader: parses the block-style YAML subset OBO Graphs is published in and
 * returns the same `JsonNode` tree `parseJsonDocument` returns, so one reader serves both
 * serialisations of the model.
 *
 * ## What the subset covers
 *
 * The OBO Graphs reference implementation (geneontology/obographs, Jackson YAML) writes block
 * mappings and block sequences, plain keys, double-quoted scalars (including the escaped-space and
 * escaped-line-break forms Jackson emits for long strings and `\n`/`\t` escapes), single-quoted
 * scalars (`''` escape), plain scalars, and the empty flow collections `[]`/`{}`. Open Knowledge
 * Format frontmatter adds one-line flow collections with items (`tags: [a, b]`,
 * `generated: { by: x, at: y }`, a flow mapping as a sequence item) and plain scalars that fold
 * across consecutive deeper-indented lines (`description: one line\n  and the next`). That is
 * exactly what the subset accepts: an optional leading `---`, block mappings at a fixed column,
 * block sequences (`- item`, `-` alone, or `- key: value` whose keys continue at the item's
 * column), inline scalars, one-line flow collections (nested, with plain or quoted items and
 * plain keys), folded plain scalars, and `#` comments on a line of their own or after whitespace.
 *
 * ## What is refused by name
 *
 * Everything else YAML can express is refused with a line number instead of being misread: tab
 * indentation, anchors and aliases (`&`, `*`), block scalars (`|`, `>`), quoted keys, unknown
 * escapes, unterminated quoted or flow collections, text after a closing quote or flow collection
 * and unexpected indentation. A deeper-indented line that reads as a mapping entry (`key: value`)
 * or a sequence item after a plain scalar is not folded into that scalar; it fails as unexpected
 * indentation, because a plain scalar cannot contain `: ` or start such a line. Each refusal is a
 * {@link YamlSyntaxError} whose message names the construct and the line; no construct is guessed.
 *
 * ## Why offsets are UTF-16
 *
 * Every node carries the UTF-16 range it was read from, exactly like the JSON reader, so a decoder
 * turns both into code-point spans with `codePointIndex` the same way.
 */

import type { JsonMember, JsonNode } from './json.js';

/** A malformed YAML document; `line` is the 1-based line where reading stopped. */
export class YamlSyntaxError extends Error {
  readonly line: number;

  constructor(message: string, line: number) {
    super(`${message} at line ${line}`);
    this.name = 'YamlSyntaxError';
    this.line = line;
  }
}

/** The escapes YAML 1.2 defines for double-quoted scalars. */
const ESCAPES: Readonly<Record<string, string>> = {
  '0': '\0',
  a: '\x07',
  b: '\b',
  t: '\t',
  n: '\n',
  v: '\x0b',
  f: '\f',
  r: '\r',
  e: '\x1b',
  ' ': ' ',
  '"': '"',
  '/': '/',
  '\\': '\\',
  N: '\u0085',
  _: '\u00a0',
  L: '\u2028',
  P: '\u2029',
};

const NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

type RawLine = { readonly text: string; readonly start: number; readonly number: number };
type SigLine = {
  readonly index: number;
  readonly indent: number;
  readonly content: string;
  readonly start: number;
  readonly number: number;
};
type Inline = { readonly content: string; readonly start: number; readonly number: number };

/** True when a line's content begins a block sequence item (`-` alone or `- …`). */
function isSequenceItem(content: string): boolean {
  return content === '-' || content.startsWith('- ');
}

/** The index of the `:` that ends a plain key, or -1 when the content starts no mapping entry. */
function colonIndex(content: string): number {
  if (content.startsWith('"') || content.startsWith("'")) return -1;
  for (let index = 0; index < content.length; index += 1) {
    if (
      content.charAt(index) === ':' &&
      (index + 1 === content.length || content.charAt(index + 1) === ' ')
    ) {
      return index;
    }
  }
  return -1;
}

/** Cut a `#` comment that follows whitespace; the `#` itself and anything after it is dropped. */
function stripComment(text: string): string {
  for (let index = 1; index < text.length; index += 1) {
    if (text.charAt(index) !== '#') continue;
    const before = text.charAt(index - 1);
    if (before === ' ' || before === '\t') return text.slice(0, index);
  }
  return text;
}

/**
 * Parse one block-style YAML document into a positioned node tree.
 *
 * Throws {@link YamlSyntaxError} for any construct outside the subset or any malformed document.
 */
export function parseYamlBlock(text: string): JsonNode {
  const rawLines: RawLine[] = [];
  let lineStart = 0;
  let lineNumber = 1;
  for (let index = 0; index <= text.length; index += 1) {
    if (index === text.length || text.charCodeAt(index) === 0x0a) {
      const body = text.slice(lineStart, index);
      const trimmed = body.endsWith('\r') ? body.slice(0, -1) : body;
      rawLines.push({ text: trimmed, start: lineStart, number: lineNumber });
      lineStart = index + 1;
      lineNumber += 1;
    }
  }

  let pos = 0;

  const fail = (message: string, line: number): never => {
    throw new YamlSyntaxError(message, line);
  };

  const indentOf = (line: RawLine): number => {
    let index = 0;
    while (index < line.text.length && line.text.charCodeAt(index) === 0x20) index += 1;
    if (line.text.charAt(index) === '\t') fail('indentation uses a tab', line.number);
    return index;
  };

  const nextSignificant = (): SigLine | undefined => {
    while (pos < rawLines.length) {
      const line = rawLines[pos] as RawLine;
      const indent = indentOf(line);
      const content = line.text.slice(indent);
      if (content === '' || content.startsWith('#')) {
        pos += 1;
        continue;
      }
      return { index: pos, indent, content, start: line.start + indent, number: line.number };
    }
    return undefined;
  };

  const nullAt = (at: number): JsonNode => ({ kind: 'null', start: at, end: at });

  const parsePlain = (value: string, offset: number): JsonNode => {
    const body = stripComment(value).trimEnd();
    const end = offset + body.length;
    if (body === 'true' || body === 'false') {
      return { kind: 'boolean', start: offset, end, value: body === 'true' };
    }
    if (body === 'null' || body === '~') return { kind: 'null', start: offset, end };
    if (NUMBER.test(body)) return { kind: 'number', start: offset, end, value: Number(body) };
    return { kind: 'string', start: offset, end, value: body };
  };

  /** Read a quoted scalar starting at `firstText` (which begins with the quote); may span lines. */
  const parseQuoted = (firstText: string, offset: number, startLine: number): JsonNode => {
    const quote = firstText.charAt(0);
    const double = quote === '"';
    let out = '';
    let text = firstText;
    let base = offset;
    let line = startLine;
    let lineIndex = pos - 1;
    let column = 1;
    while (true) {
      if (column >= text.length) {
        let nextIndex = lineIndex + 1;
        let blanks = 0;
        while (nextIndex < rawLines.length && (rawLines[nextIndex] as RawLine).text.trim() === '') {
          blanks += 1;
          nextIndex += 1;
        }
        if (nextIndex >= rawLines.length)
          fail(`unterminated quoted scalar starting at line ${startLine}`, line);
        out += blanks === 0 ? ' ' : '\n'.repeat(blanks);
        const next = rawLines[nextIndex] as RawLine;
        lineIndex = nextIndex;
        pos = nextIndex + 1;
        line = next.number;
        base = next.start;
        text = next.text;
        column = 0;
        while (column < text.length && text.charAt(column) === ' ') column += 1;
        continue;
      }
      const ch = text.charAt(column);
      if (ch === quote) {
        if (!double && text.charAt(column + 1) === "'") {
          out += "'";
          column += 2;
          continue;
        }
        const rest = text.slice(column + 1).trimStart();
        if (rest !== '' && !rest.startsWith('#')) fail('unexpected text after quoted scalar', line);
        return { kind: 'string', start: offset, end: base + column + 1, value: out };
      }
      if (double && ch === '\\') {
        if (column + 1 >= text.length) {
          const nextIndex = lineIndex + 1;
          if (nextIndex >= rawLines.length)
            fail(`unterminated quoted scalar starting at line ${startLine}`, line);
          const next = rawLines[nextIndex] as RawLine;
          lineIndex = nextIndex;
          pos = nextIndex + 1;
          line = next.number;
          base = next.start;
          text = next.text;
          column = 0;
          while (column < text.length && text.charAt(column) === ' ') column += 1;
          continue;
        }
        const escape = text.charAt(column + 1);
        const mapped = ESCAPES[escape];
        if (mapped === undefined) fail(`unknown escape "\\${escape}"`, line);
        out += mapped as string;
        column += 2;
        continue;
      }
      out += ch;
      column += 1;
    }
  };

  /**
   * Read a one-line flow collection (`[…]` or `{…}`), nested collections included.
   *
   * Flow syntax is what the OKF frontmatter uses for short lists and inline mappings: items end at
   * `,`/`]`/`}` at the current depth, a plain item keeps a colon that is not followed by a
   * delimiter (`human:jsmith@acme`, `2026-01-05T10:00:00Z`), and a quoted item follows the same
   * escape rules as a quoted block scalar without spanning lines.
   */
  const parseFlow = (value: string, offset: number, line: number): JsonNode => {
    let at = 0;
    const end = value.length;

    const skipSpace = (): void => {
      while (at < end && (value.charAt(at) === ' ' || value.charAt(at) === '\t')) at += 1;
    };

    const readQuotedFlow = (): JsonNode => {
      const quote = value.charAt(at);
      const double = quote === '"';
      const start = at;
      at += 1;
      let out = '';
      while (at < end) {
        const ch = value.charAt(at);
        if (ch === quote) {
          if (!double && value.charAt(at + 1) === "'") {
            out += "'";
            at += 2;
            continue;
          }
          at += 1;
          return { kind: 'string', start: offset + start, end: offset + at, value: out };
        }
        if (double && ch === '\\') {
          const escaped = value.charAt(at + 1);
          const mapped = ESCAPES[escaped];
          if (mapped === undefined) return fail(`unknown escape "\\${escaped}"`, line);
          out += mapped as string;
          at += 2;
          continue;
        }
        out += ch;
        at += 1;
      }
      return fail(`unterminated quoted scalar starting at line ${line}`, line);
    };

    const readPlainFlow = (): JsonNode => {
      const start = at;
      while (at < end) {
        const ch = value.charAt(at);
        if (ch === ',' || ch === ']' || ch === '}' || ch === '[' || ch === '{') break;
        at += 1;
      }
      const raw = value.slice(start, at);
      const trimmed = raw.trimEnd();
      if (trimmed === '') return nullAt(offset + start);
      const lead = trimmed.length - trimmed.trimStart().length;
      return parsePlain(trimmed.trimStart(), offset + start + lead);
    };

    const readItem = (): JsonNode => {
      skipSpace();
      if (at >= end) return fail('unterminated flow collection', line);
      const ch = value.charAt(at);
      if (ch === '[') return readSequenceFlow();
      if (ch === '{') return readMappingFlow();
      if (ch === '"' || ch === "'") return readQuotedFlow();
      return readPlainFlow();
    };

    const readSequenceFlow = (): JsonNode => {
      const startAt = at;
      at += 1;
      const items: JsonNode[] = [];
      skipSpace();
      if (at < end && value.charAt(at) === ']') {
        at += 1;
        return { kind: 'array', start: offset + startAt, end: offset + at, items };
      }
      while (true) {
        skipSpace();
        if (at >= end) return fail('unterminated flow collection', line);
        items.push(readItem());
        skipSpace();
        if (at >= end) return fail('unterminated flow collection', line);
        const next = value.charAt(at);
        if (next === ',') {
          at += 1;
          skipSpace();
          if (at < end && value.charAt(at) === ']') {
            at += 1;
            break;
          }
          continue;
        }
        if (next === ']') {
          at += 1;
          break;
        }
        return fail('expected "," or "]" in flow sequence', line);
      }
      return { kind: 'array', start: offset + startAt, end: offset + at, items };
    };

    const readMappingFlow = (): JsonNode => {
      const startAt = at;
      at += 1;
      const members: JsonMember[] = [];
      skipSpace();
      if (at < end && value.charAt(at) === '}') {
        at += 1;
        return { kind: 'object', start: offset + startAt, end: offset + at, members };
      }
      while (true) {
        skipSpace();
        if (at >= end) return fail('unterminated flow collection', line);
        const keyStartAt = at;
        const first = value.charAt(at);
        if (first === '"' || first === "'") return fail('quoted keys are not supported', line);
        while (at < end) {
          const ch = value.charAt(at);
          if (ch === ':' || ch === ',' || ch === '}' || ch === ']') break;
          at += 1;
        }
        if (at >= end) return fail('unterminated flow collection', line);
        if (value.charAt(at) !== ':') return fail('expected "key: value"', line);
        const key = value.slice(keyStartAt, at).trim();
        if (key === '') return fail('missing mapping key', line);
        at += 1;
        const val = readItem();
        members.push({ key, keyStart: offset + keyStartAt, keyEnd: offset + at, value: val });
        skipSpace();
        if (at >= end) return fail('unterminated flow collection', line);
        const next = value.charAt(at);
        if (next === ',') {
          at += 1;
          skipSpace();
          if (at < end && value.charAt(at) === '}') {
            at += 1;
            break;
          }
          continue;
        }
        if (next === '}') {
          at += 1;
          break;
        }
        return fail('expected "," or "}" in flow mapping', line);
      }
      return { kind: 'object', start: offset + startAt, end: offset + at, members };
    };

    const opening = value.charAt(0);
    const node = opening === '[' ? readSequenceFlow() : readMappingFlow();
    skipSpace();
    if (at < end && value.charAt(at) !== '#') {
      return fail('unexpected text after flow collection', line);
    }
    return node;
  };

  const parseInlineValue = (value: string, offset: number, line: number): JsonNode => {
    const ch = value.charAt(0);
    if (ch === '"' || ch === "'") return parseQuoted(value, offset, line);
    if (ch === '[' || ch === '{') return parseFlow(value, offset, line);
    if (ch === '|' || ch === '>') return fail('block scalars are not supported', line);
    if (ch === '&' || ch === '*') return fail('anchors and aliases are not supported', line);
    return parsePlain(value, offset);
  };

  /** True when an inline text is a plain (unquoted, non-flow) scalar that can fold across lines. */
  const isPlainScalarStart = (ch: string): boolean =>
    ch !== '"' &&
    ch !== "'" &&
    ch !== '[' &&
    ch !== '{' &&
    ch !== '|' &&
    ch !== '>' &&
    ch !== '&' &&
    ch !== '*';

  /** Fold consecutive deeper-indented plain lines into `first`; stops at a mapping entry or item. */
  const foldPlain = (
    first: { readonly start: number; readonly end: number; readonly value: string },
    indent: number,
  ): { readonly start: number; readonly end: number; readonly value: string } => {
    let folded = first.value;
    let end = first.end;
    while (true) {
      const nxt = nextSignificant();
      if (nxt === undefined || nxt.indent <= indent) break;
      if (colonIndex(nxt.content) !== -1 || isSequenceItem(nxt.content)) break;
      pos = nxt.index + 1;
      const text = nxt.content.trimEnd();
      folded += ` ${text}`;
      end = nxt.start + text.length;
    }
    return { start: first.start, end, value: folded };
  };

  const parseMapping = (indent: number, seed?: Inline): JsonNode => {
    const members: JsonMember[] = [];
    let start = -1;
    let end = -1;
    let pending: Inline | undefined = seed;
    while (true) {
      let entry: Inline;
      if (pending !== undefined) {
        entry = pending;
        pending = undefined;
      } else {
        const nxt = nextSignificant();
        if (nxt === undefined || nxt.indent < indent) break;
        if (nxt.indent > indent) fail('unexpected indentation', nxt.number);
        if (isSequenceItem(nxt.content)) break;
        pos = nxt.index + 1;
        entry = { content: nxt.content, start: nxt.start, number: nxt.number };
      }
      const colon = colonIndex(entry.content);
      if (colon === -1) return fail('expected "key: value"', entry.number);
      const key = entry.content.slice(0, colon).trimEnd();
      if (key === '') return fail('missing mapping key', entry.number);
      const after = entry.content.slice(colon + 1);
      const trimmed = after.trimStart();
      const valueOffset = entry.start + colon + 1 + (after.length - trimmed.length);
      let value: JsonNode;
      if (trimmed === '' || trimmed.startsWith('#')) {
        const nxt = nextSignificant();
        if (nxt === undefined || nxt.indent < indent) value = nullAt(valueOffset);
        else if (nxt.indent === indent && !isSequenceItem(nxt.content)) value = nullAt(valueOffset);
        else value = parseBlock(nxt);
      } else {
        value = parseInlineValue(trimmed, valueOffset, entry.number);
        if (isPlainScalarStart(trimmed.charAt(0)) && value.kind === 'string') {
          const folded = foldPlain(value, indent);
          if (folded.end !== value.end) {
            value = { kind: 'string', start: folded.start, end: folded.end, value: folded.value };
          }
        }
      }
      members.push({ key, keyStart: entry.start, keyEnd: entry.start + colon + 1, value });
      if (start === -1) start = entry.start;
      end = value.end;
    }
    return { kind: 'object', start, end, members };
  };

  const parseSequence = (first: SigLine): JsonNode => {
    const indent = first.indent;
    const items: JsonNode[] = [];
    let line: SigLine | undefined = first;
    while (line !== undefined) {
      items.push(parseSequenceItem(line));
      const nxt = nextSignificant();
      line =
        nxt !== undefined && nxt.indent === indent && isSequenceItem(nxt.content) ? nxt : undefined;
    }
    const last = items[items.length - 1] as JsonNode;
    return { kind: 'array', start: first.start, end: last.end, items };
  };

  const parseSequenceItem = (line: SigLine): JsonNode => {
    pos = line.index + 1;
    const afterDash = line.content.slice(1);
    const rest = afterDash.trimStart();
    const itemStart = line.start + 1 + (afterDash.length - rest.length);
    if (rest === '') {
      const nxt = nextSignificant();
      if (nxt === undefined || nxt.indent <= line.indent) return nullAt(itemStart);
      return parseBlock(nxt);
    }
    const head = rest.charAt(0);
    if (head === '[' || head === '{' || head === '"' || head === "'") {
      return parseInlineValue(rest, itemStart, line.number);
    }
    if (colonIndex(rest) !== -1) {
      return parseMapping(line.indent + (line.content.length - rest.length), {
        content: rest,
        start: itemStart,
        number: line.number,
      });
    }
    return parseInlineValue(rest, itemStart, line.number);
  };

  const parseBlock = (first: SigLine): JsonNode => {
    pos = first.index + 1;
    if (isSequenceItem(first.content)) return parseSequence(first);
    return parseMapping(first.indent, {
      content: first.content,
      start: first.start,
      number: first.number,
    });
  };

  const opening = nextSignificant();
  if (opening === undefined) return fail('document is empty', 1);
  let root: JsonNode;
  if (opening.content === '---') {
    pos = opening.index + 1;
    const first = nextSignificant();
    if (first === undefined) return fail('document is empty', opening.number);
    root = parseBlock(first);
  } else {
    root = parseBlock(opening);
  }
  const trailing = nextSignificant();
  if (trailing !== undefined) fail('unexpected content', trailing.number);
  return root;
}
