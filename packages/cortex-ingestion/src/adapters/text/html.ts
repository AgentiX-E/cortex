/**
 * HTML adapter: one chunk per innermost block element, anchored to the element's inner markup.
 *
 * ## Why the chunk text is the raw inner markup
 *
 * Every decoder in this package hands on a slice of the source it was given: a chunk's `text` is
 * exactly the code points its span names, which is what lets a later stage re-read the evidence and
 * get the bytes the decoder saw. Stripping tags here would make `text` a value that does not exist
 * in the source, so the span could no longer address it. Instead the chunk carries the raw inner
 * markup and its labels name the element (`tag`, plus `level` for `h1`–`h6`); `visibleText` is the
 * explicit, separate step that turns that markup into the words a reader sees.
 *
 * ## Why parsing stops at well-formedness
 *
 * A reader-mode extractor (Readability and its descendants) scores paragraphs, penalises link
 * density and picks a main-content container. That is a judgement about what a page means, and this
 * package does not judge: the portal or a host policy decides which chunks matter. What the decoder
 * does enforce is that its own spans are trustworthy, so an unclosed or mismatched element is a
 * `decode-failed` refusal naming the tag rather than an implicitly repaired tree. `script` and
 * `style` bodies are skipped — they are not text a reader of the document sees — and comments,
 * doctypes and processing instructions are passed over.
 *
 * ## What is a block
 *
 * The block set is the elements that hold prose or a row of a table: the six headings, `p`, `li`,
 * `pre`, `blockquote`, `figcaption`, `dt`, `dd`, `td`, `th`, `caption`, `summary`, and the modern
 * sectional containers. Only an innermost block becomes a chunk, so `<blockquote><p>a</p></blockquote>`
 * yields one chunk and not two overlapping spans over the same words.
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

const FORMAT_ID = 'html';
const VERSION = '1';
const EXTENSIONS = ['.html', '.htm'];

const BLOCKS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'li',
  'pre',
  'blockquote',
  'figcaption',
  'dt',
  'dd',
  'td',
  'th',
  'caption',
  'summary',
  'div',
  'section',
  'article',
  'main',
  'header',
  'footer',
  'nav',
  'aside',
]);

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const SKIP = new Set(['script', 'style']);
const TAG_NAME = /^[a-zA-Z][a-zA-Z0-9-]*/;
const TAG_START = /^<\/?[a-zA-Z]/;
const HEADING = /^h[1-6]$/;
const ENTITY = /&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g;
const NAMED: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
});

/** The code-point index of every UTF-16 index of `text`, plus one past the end. */
function codePointIndex(text: string): number[] {
  const map: number[] = [];
  let cp = 0;
  for (const character of text) {
    for (let unit = 0; unit < character.length; unit += 1) map.push(cp);
    cp += 1;
  }
  map.push(cp);
  return map;
}

/** The index of the `>` that ends the tag starting at `lt`, honouring quoted attribute values. */
function findTagEnd(text: string, lt: number): number {
  let quote: string | undefined;
  for (let index = lt + 1; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }
  return -1;
}

/** Content sniff: a document that opens with an HTML doctype or `<html>` tag. */
function looksLikeHtml(text: string): boolean {
  const head = text.trimStart().toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

const detector: FormatDetector = {
  id: 'html-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeHtml(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.8);
    return mismatch(FORMAT_ID);
  },
};

type Frame = {
  readonly tag: string;
  readonly block: boolean;
  readonly innerStart: number;
  childBlocks: number;
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob, _ctx): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    if (text.trim() === '') {
      return { chunks, refusals: [refuse('empty', 'html source has no content')] };
    }
    const cpAt = codePointIndex(text);
    const stack: Frame[] = [];
    const counts = new Map<string, number>();
    const detail = (message: string): DecodeOutcome => {
      refusals.push(refuse('decode-failed', message));
      return { chunks, refusals };
    };
    let index = 0;
    while (index < text.length) {
      const lt = text.indexOf('<', index);
      if (lt === -1) break;
      if (text.startsWith('<!--', lt)) {
        const close = text.indexOf('-->', lt + 4);
        if (close === -1) return detail(`unterminated comment at code point ${cpAt[lt] as number}`);
        index = close + 3;
        continue;
      }
      const gt = findTagEnd(text, lt);
      if (gt === -1) return detail(`unterminated tag at code point ${cpAt[lt] as number}`);
      const raw = text.slice(lt + 1, gt);
      if (raw.startsWith('!') || raw.startsWith('?')) {
        index = gt + 1;
        continue;
      }
      if (raw.startsWith('/')) {
        const name = raw.slice(1).trim().toLowerCase();
        const frame = stack.pop();
        if (frame === undefined || frame.tag !== name) {
          return detail(`closing </${name}> does not match an open element`);
        }
        if (frame.block && frame.childBlocks === 0) {
          const start = frame.innerStart;
          const end = cpAt[lt] as number;
          const inner = sliceCodePoints(text, start, end);
          if (inner.trim() !== '') {
            const ordinal = (counts.get(frame.tag) ?? 0) + 1;
            counts.set(frame.tag, ordinal);
            const labels: Record<string, string> = { tag: frame.tag };
            if (HEADING.test(frame.tag)) labels['level'] = frame.tag.slice(1);
            chunks.push({
              id: `${frame.tag}-${ordinal}`,
              kind: 'block',
              span: { start, end },
              text: inner,
              labels,
            });
          }
        }
        index = gt + 1;
        continue;
      }
      const match = TAG_NAME.exec(raw);
      if (match === null) {
        index = lt + 1;
        continue;
      }
      const tag = (match[0] as string).toLowerCase();
      if (SKIP.has(tag)) {
        const closeRe = new RegExp(`</${tag}\\b`, 'gi');
        closeRe.lastIndex = gt + 1;
        const close = closeRe.exec(text);
        if (close === null) return detail(`unclosed <${tag}>`);
        const closeGt = text.indexOf('>', close.index);
        if (closeGt === -1) return detail(`unterminated </${tag}>`);
        index = closeGt + 1;
        continue;
      }
      const selfClosing = raw.trimEnd().endsWith('/');
      if (!VOID.has(tag) && !selfClosing) {
        const block = BLOCKS.has(tag);
        const parent = stack[stack.length - 1];
        if (block && parent !== undefined) parent.childBlocks += 1;
        stack.push({ tag, block, innerStart: cpAt[gt + 1] as number, childBlocks: 0 });
      }
      index = gt + 1;
    }
    if (stack.length > 0) {
      return detail(`unclosed <${(stack[stack.length - 1] as Frame).tag}>`);
    }
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'html source has no block content'));
    }
    return { chunks, refusals };
  },
};

/** Decode the character entities a text node can carry; unknown entities stay as written. */
function decodeEntities(text: string): string {
  return text.replace(ENTITY, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        return whole;
      }
      return String.fromCodePoint(code);
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/**
 * The words a reader sees in an HTML fragment: tags and comments removed, entities decoded.
 *
 * This is a separate step from decoding on purpose. A chunk's `text` stays the raw markup its span
 * names so the evidence can be re-read; when a reader needs the visible text — a preview, a search
 * term, a prompt — this function produces it without pretending it came from the source verbatim.
 * Whitespace is left alone: collapsing it is a rendering choice, not a decoding fact.
 */
export function visibleText(markup: string): string {
  let out = '';
  let index = 0;
  while (index < markup.length) {
    const lt = markup.indexOf('<', index);
    if (lt === -1) {
      out += decodeEntities(markup.slice(index));
      break;
    }
    out += decodeEntities(markup.slice(index, lt));
    if (markup.startsWith('<!--', lt)) {
      const close = markup.indexOf('-->', lt + 4);
      index = close === -1 ? markup.length : close + 3;
      continue;
    }
    if (!TAG_START.test(markup.slice(lt, lt + 3))) {
      out += '<';
      index = lt + 1;
      continue;
    }
    const gt = findTagEnd(markup, lt);
    index = gt === -1 ? markup.length : gt + 1;
  }
  return out;
}

/** The html adapter's entry, as registered in the built-in table. */
export const htmlAdapter: AdapterEntry = { detector, decoder };
