/**
 * Positioned XML reader: a small strict XML 1.0 element tree that keeps the UTF-16 offset of
 * every element, attribute and text node.
 *
 * ## Why a self-built reader
 *
 * The ingestion contract anchors chunks to code-point spans whose slice is the chunk's text, and
 * the platform offers no XML parser without a DOM: a host-side DOMParser has no offsets and no
 * portable errors, and a stream parser is a runtime dependency. This reader is the same tree the
 * RDF/XML decoder was built on, lifted into a shared module so an XML result format (SPARQL
 * results XML) can reuse it instead of carrying a second parser that could disagree with the first.
 *
 * ## What it checks
 *
 * Matched start and end tags, one root element, terminated comments, processing instructions,
 * CDATA sections and declarations (including an internal DTD subset), quoted attributes and
 * well-formed entity and character references. Namespace resolution and host-language semantics
 * stay with the caller: this module reports names and raw attribute names as written.
 */

import { findTagEnd } from './markup.js';

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export class XmlFailure extends Error {}

function xmlFail(message: string): never {
  throw new XmlFailure(message);
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isNameStart(ch: string): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || ch === ':';
}

function isNameChar(ch: string): boolean {
  return isNameStart(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === '.';
}

export type XmlAttr = {
  readonly name: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
};

export type XmlText = {
  readonly kind: 'text';
  readonly raw: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
};

export type XmlElement = {
  readonly name: string;
  readonly attrs: readonly XmlAttr[];
  readonly children: readonly (XmlElement | XmlText)[];
  readonly start: number;
  readonly openEnd: number;
  readonly innerStart: number;
  readonly innerEnd: number;
  readonly end: number;
  readonly selfClosing: boolean;
};

type MutableElement = {
  readonly name: string;
  readonly attrs: readonly XmlAttr[];
  readonly children: (MutableElement | XmlText)[];
  readonly start: number;
  readonly openEnd: number;
  readonly innerStart: number;
  innerEnd: number;
  end: number;
  readonly selfClosing: boolean;
};

export function isXmlText(child: XmlElement | XmlText): child is XmlText {
  return (child as XmlText).kind === 'text';
}

/** Decode XML entity and character references in text or an attribute value. */
function decodeEntities(
  raw: string,
  at: number,
  named: Readonly<Record<string, string>> = NAMED_ENTITIES,
): string {
  let out = '';
  let index = 0;
  while (index < raw.length) {
    const amp = raw.indexOf('&', index);
    if (amp === -1) {
      out += raw.slice(index);
      break;
    }
    out += raw.slice(index, amp);
    const semi = raw.indexOf(';', amp + 1);
    if (semi === -1) xmlFail(`unterminated entity reference at offset ${at + amp}`);
    const body = raw.slice(amp + 1, semi);
    if (body.startsWith('#')) {
      const hex = body.startsWith('#x') || body.startsWith('#X');
      const digits = hex ? body.slice(2) : body.slice(1);
      const valid = hex ? /^[0-9A-Fa-f]+$/.test(digits) : /^[0-9]+$/.test(digits);
      if (!valid) xmlFail(`invalid character reference "&${body};" at offset ${at + amp}`);
      const code = Number.parseInt(digits, hex ? 16 : 10);
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        xmlFail(`invalid character reference "&${body};" at offset ${at + amp}`);
      }
      out += String.fromCodePoint(code);
    } else {
      const mapped = named[body];
      if (mapped === undefined) xmlFail(`unknown entity "&${body};" at offset ${at + amp}`);
      out += mapped;
    }
    index = semi + 1;
  }
  return out;
}

/** The index of the `>` closing a `<!…>` declaration, honouring quotes and an internal subset. */
function declarationEnd(text: string, from: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let index = from; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '[') {
      depth += 1;
    } else if (character === ']') {
      depth = Math.max(0, depth - 1);
    } else if (character === '>' && depth === 0) {
      return index;
    }
  }
  return -1;
}

const DTD_ENTITY = /<!ENTITY\s+([A-Za-z_][A-Za-z0-9_.-]*)\s+(?:"([^"]*)"|'([^']*)')\s*>/g;

/**
 * The general entities an internal DTD subset declares, as a plain name-to-value map: the
 * `<!ENTITY rif "http://www.w3.org/2007/rif#">` lines XML documents use to abbreviate namespaces.
 * Declarations without a literal value (external entities, parameter entities) are ignored.
 */
export function dtdEntities(text: string): Record<string, string> {
  const entities: Record<string, string> = {};
  for (const match of text.matchAll(DTD_ENTITY)) {
    entities[match[1] as string] = (match[2] ?? match[3]) as string;
  }
  return entities;
}

/**
 * Parse the document into a tree of elements and decoded text nodes. `entities` supplies the
 * general entities an internal DTD subset declared (`<!ENTITY rif "http://www.w3.org/2007/rif#">`);
 * the five XML entities are always known and keep their XML meaning.
 */
export function parseXml(
  text: string,
  entities: Readonly<Record<string, string>> = {},
): XmlElement {
  const named: Readonly<Record<string, string>> =
    Object.keys(entities).length === 0 ? NAMED_ENTITIES : { ...entities, ...NAMED_ENTITIES };
  const stack: MutableElement[] = [];
  let root: MutableElement | undefined;
  let index = 0;
  const addText = (raw: string, value: string, start: number, end: number): void => {
    const parent = stack[stack.length - 1];
    if (parent === undefined) {
      if (raw.trim() !== '') xmlFail(`text outside the root element at offset ${start}`);
      return;
    }
    parent.children.push({ kind: 'text', raw, value, start, end });
  };
  while (index < text.length) {
    const lt = text.indexOf('<', index);
    if (lt === -1) {
      const raw = text.slice(index);
      addText(raw, decodeEntities(raw, index, named), index, text.length);
      break;
    }
    if (lt > index) {
      const raw = text.slice(index, lt);
      addText(raw, decodeEntities(raw, index, named), index, lt);
    }
    const cp = text.charAt(lt + 1);
    if (text.startsWith('<!--', lt)) {
      const close = text.indexOf('-->', lt + 4);
      if (close === -1) xmlFail(`unterminated comment at offset ${lt}`);
      index = close + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const close = text.indexOf(']]>', lt + 9);
      if (close === -1) xmlFail(`unterminated CDATA section at offset ${lt}`);
      if (stack.length === 0) xmlFail(`CDATA section outside the root element at offset ${lt}`);
      const raw = text.slice(lt + 9, close);
      addText(raw, raw, lt + 9, close);
      index = close + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const close = text.indexOf('?>', lt + 2);
      if (close === -1) xmlFail(`unterminated processing instruction at offset ${lt}`);
      index = close + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      const close = declarationEnd(text, lt + 2);
      if (close === -1) xmlFail(`unterminated declaration at offset ${lt}`);
      index = close + 1;
      continue;
    }
    const gt = findTagEnd(text, lt);
    if (gt === -1) xmlFail(`unterminated tag at offset ${lt}`);
    if (cp === '/') {
      const name = text.slice(lt + 2, gt).trim();
      const open = stack.pop();
      if (open === undefined || open.name !== name) {
        xmlFail(`closing </${name}> does not match an open element at offset ${lt}`);
      }
      const done = open as MutableElement;
      done.innerEnd = lt;
      done.end = gt + 1;
      index = gt + 1;
      continue;
    }
    if (!isNameStart(cp)) xmlFail(`expected an element name at offset ${lt}`);
    let cursor = lt + 2;
    while (cursor < gt && isNameChar(text.charAt(cursor))) cursor += 1;
    const name = text.slice(lt + 1, cursor);
    const selfClosing = text.slice(cursor, gt).trimEnd().endsWith('/');
    const tagEnd = selfClosing ? gt - 1 : gt;
    const attrs: XmlAttr[] = [];
    while (cursor < tagEnd) {
      while (cursor < tagEnd && isSpace(text.charAt(cursor))) cursor += 1;
      if (cursor >= tagEnd) break;
      const attrStart = cursor;
      if (!isNameStart(text.charAt(cursor))) {
        xmlFail(`expected an attribute name at offset ${cursor}`);
      }
      cursor += 1;
      while (cursor < tagEnd && isNameChar(text.charAt(cursor))) cursor += 1;
      const attrName = text.slice(attrStart, cursor);
      while (cursor < tagEnd && isSpace(text.charAt(cursor))) cursor += 1;
      if (text.charAt(cursor) !== '=') {
        xmlFail(`expected "=" after attribute ${attrName} at offset ${cursor}`);
      }
      cursor += 1;
      while (cursor < tagEnd && isSpace(text.charAt(cursor))) cursor += 1;
      const quote = text.charAt(cursor);
      if (quote !== '"' && quote !== "'") {
        xmlFail(`expected a quoted value for attribute ${attrName} at offset ${cursor}`);
      }
      const valueStart = cursor + 1;
      // findTagEnd proved every quote inside the tag closes before `>`, so this lookup succeeds.
      const valueEnd = text.indexOf(quote, valueStart);
      const rawValue = text.slice(valueStart, valueEnd);
      if (rawValue.includes('<')) xmlFail(`"<" is not allowed in attribute ${attrName}`);
      attrs.push({
        name: attrName,
        value: decodeEntities(rawValue, valueStart, named),
        start: attrStart,
        end: valueEnd + 1,
      });
      cursor = valueEnd + 1;
    }
    const element: MutableElement = {
      name,
      attrs,
      children: [],
      start: lt,
      openEnd: gt + 1,
      innerStart: gt + 1,
      innerEnd: gt + 1,
      end: gt + 1,
      selfClosing,
    };
    if (stack.length === 0) {
      if (root !== undefined) xmlFail(`more than one root element at offset ${lt}`);
      root = element;
    } else {
      (stack[stack.length - 1] as MutableElement).children.push(element);
    }
    if (!selfClosing) stack.push(element);
    index = gt + 1;
  }
  if (stack.length > 0) {
    xmlFail(`unclosed <${(stack[stack.length - 1] as MutableElement).name}>`);
  }
  if (root === undefined) xmlFail('no root element');
  return root as XmlElement;
}
