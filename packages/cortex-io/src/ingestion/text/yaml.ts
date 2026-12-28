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
 * scalars (`''` escape), plain scalars, and the empty flow collections `[]`/`{}`. That is exactly
 * what the subset accepts: an optional leading `---`, block mappings at a fixed column, block
 * sequences (`- item`, `-` alone, or `- key: value` whose keys continue at the item's column),
 * inline scalars, and `#` comments on a line of their own or after whitespace.
 *
 * ## What is refused by name
 *
 * Everything else YAML can express is refused with a line number instead of being misread: tab
 * indentation, anchors and aliases (`&`, `*`), block scalars (`|`, `>`), non-empty flow
 * collections (`[a]`, `{a: 1}`), quoted keys, unknown escapes, unterminated quoted scalars, text
 * after a closing quote and unexpected indentation. Each refusal is a {@link YamlSyntaxError}
 * whose message names the construct and the line; no construct is guessed.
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

  const parseInlineValue = (value: string, offset: number, line: number): JsonNode => {
    const ch = value.charAt(0);
    if (ch === '"' || ch === "'") return parseQuoted(value, offset, line);
    if (ch === '[' || ch === '{') {
      const body = stripComment(value).trimEnd();
      if (body === '[]') return { kind: 'array', start: offset, end: offset + 2, items: [] };
      if (body === '{}') return { kind: 'object', start: offset, end: offset + 2, members: [] };
      return fail('only empty flow collections are supported', line);
    }
    if (ch === '|' || ch === '>') return fail('block scalars are not supported', line);
    if (ch === '&' || ch === '*') return fail('anchors and aliases are not supported', line);
    return parsePlain(value, offset);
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
