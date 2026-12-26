/**
 * XML adapter: one chunk per leaf element, anchored to the element's raw inner text, labelled
 * with its tag and its element path.
 *
 * ## Why leaf elements and why the raw inner text
 *
 * XML has no notion of a "paragraph"; it has a tree. The unit that carries a value in a data
 * document is the innermost element that holds text, so a leaf element becomes one chunk and an
 * element that contains other elements is the path its descendants carry (`catalog/book/title`),
 * not a second overlapping chunk over the same words. The chunk keeps the raw inner slice because
 * that is what its span addresses; entities are left as written, the same convention the html
 * adapter uses, so the evidence stays re-readable.
 *
 * ## What is checked, and what is not
 *
 * The decoder checks what makes its own spans trustworthy: one root element, matched opening and
 * closing tags, and terminated tags, comments, CDATA sections, processing instructions and
 * declarations (including an internal DTD subset). It is not an XML processor: attributes are not
 * parsed, entities are not expanded, `xml:id` and namespaces are not resolved, and a mixed-content
 * element (`<p>text <b>x</b></p>`) contributes its child leaves but not the loose text around
 * them. Schema validation, XInclude and external entities are deliberately absent — the last is
 * also what keeps a decoder free of network or file access.
 *
 * ## What is a valid name here
 *
 * A name starts with a letter or underscore and continues with letters, digits, `_`, `.`, `-` or
 * `:` (the colon kept so a namespace prefix is a name this decoder reports as written). Names with
 * other Unicode letters are refused at the tag rather than decoded approximately: a wrong name in
 * a path label would be worse than a named refusal pointing at the code point.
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
import { codePointIndex, findTagEnd } from '../../text/markup.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'xml';
const VERSION = '1';
const EXTENSIONS = ['.xml'];
const TAG_NAME = /^[A-Za-z_][A-Za-z0-9._:-]*/;

/** Content sniff: an XML document opens with its declaration. */
function looksLikeXml(text: string): boolean {
  return text.trimStart().startsWith('<?xml');
}

const detector: FormatDetector = {
  id: 'xml-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeXml(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.85);
    return mismatch(FORMAT_ID);
  },
};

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

type Frame = {
  readonly name: string;
  readonly path: string;
  readonly innerStart: number;
  children: number;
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
      return { chunks, refusals: [refuse('empty', 'xml source has no content')] };
    }
    const cpAt = codePointIndex(text);
    const stack: Frame[] = [];
    const counts = new Map<string, number>();
    const fail = (message: string): DecodeOutcome => {
      refusals.push(refuse('decode-failed', message));
      return { chunks, refusals };
    };
    let seenRoot = false;
    let index = 0;
    while (index < text.length) {
      const lt = text.indexOf('<', index);
      const segmentEnd = lt === -1 ? text.length : lt;
      if (stack.length === 0 && text.slice(index, segmentEnd).trim() !== '') {
        return fail(`text outside the root element at code point ${cpAt[index] as number}`);
      }
      if (lt === -1) break;
      if (text.startsWith('<!--', lt)) {
        const close = text.indexOf('-->', lt + 4);
        if (close === -1) return fail(`unterminated comment at code point ${cpAt[lt] as number}`);
        index = close + 3;
        continue;
      }
      if (text.startsWith('<![CDATA[', lt)) {
        const close = text.indexOf(']]>', lt + 9);
        if (close === -1) {
          return fail(`unterminated CDATA section at code point ${cpAt[lt] as number}`);
        }
        index = close + 3;
        continue;
      }
      if (text.startsWith('<?', lt)) {
        const close = text.indexOf('?>', lt + 2);
        if (close === -1) {
          return fail(`unterminated processing instruction at code point ${cpAt[lt] as number}`);
        }
        index = close + 2;
        continue;
      }
      if (text.startsWith('<!', lt)) {
        const close = declarationEnd(text, lt + 2);
        if (close === -1) {
          return fail(`unterminated declaration at code point ${cpAt[lt] as number}`);
        }
        index = close + 1;
        continue;
      }
      const gt = findTagEnd(text, lt);
      if (gt === -1) return fail(`unterminated tag at code point ${cpAt[lt] as number}`);
      if (text.startsWith('</', lt)) {
        const raw = text.slice(lt + 2, gt).trim();
        const frame = stack.pop();
        if (frame === undefined || frame.name !== raw) {
          return fail(`closing </${raw}> does not match an open element`);
        }
        if (frame.children === 0) {
          const start = frame.innerStart;
          const end = cpAt[lt] as number;
          const inner = sliceCodePoints(text, start, end);
          if (inner.trim() !== '') {
            const ordinal = (counts.get(frame.name) ?? 0) + 1;
            counts.set(frame.name, ordinal);
            chunks.push({
              id: `${frame.name}-${ordinal}`,
              kind: 'block',
              span: { start, end },
              text: inner,
              labels: { tag: frame.name, path: frame.path },
            });
          }
        }
        index = gt + 1;
        continue;
      }
      const raw = text.slice(lt + 1, gt);
      const match = TAG_NAME.exec(raw);
      if (match === null) return fail(`unexpected markup at code point ${cpAt[lt] as number}`);
      const name = match[0];
      const selfClosing = raw.trimEnd().endsWith('/');
      if (stack.length === 0) {
        if (seenRoot) return fail('xml source has more than one root element');
        seenRoot = true;
      } else {
        (stack[stack.length - 1] as Frame).children += 1;
      }
      if (!selfClosing) {
        const parent = stack[stack.length - 1];
        const path = parent === undefined ? name : `${parent.path}/${name}`;
        stack.push({ name, path, innerStart: cpAt[gt + 1] as number, children: 0 });
      }
      index = gt + 1;
    }
    if (stack.length > 0) {
      return fail(`unclosed <${(stack[stack.length - 1] as Frame).name}>`);
    }
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'xml source has no leaf content'));
    }
    return { chunks, refusals };
  },
};

/** The xml adapter's entry, as registered in the built-in table. */
export const xmlAdapter: AdapterEntry = { detector, decoder };
