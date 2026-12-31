/**
 * Markdown adapter: one chunk per heading-delimited section, with the heading kept in the chunk.
 *
 * ## Why sections rather than paragraphs
 *
 * A paragraph has no stable identity across edits; a section does, because its heading is the thing
 * a reader uses to name it. The decoder reports the heading as a label, the raw section text
 * (heading included) as the chunk, and a span into the source, so a later stage can re-read the
 * evidence without trusting this decoder's copy of it.
 *
 * Text before the first heading is kept as a `preamble` block rather than dropped: a document whose
 * title lives outside a heading is common enough that discarding it would silently lose the first
 * paragraph of the corpus.
 *
 * ## Why the scanner keeps containers
 *
 * A heading does not have to sit at the left margin: CommonMark lets an ATX or setext heading live
 * inside a block quote (`> # Foo`) or a list item (`- # Foo`, `- Bar` / `  ---`), and a lazy
 * paragraph continuation may not be turned into a setext underline. Those were the only seven
 * disagreements the 652-example CommonMark corpus found in the line-based scanner this module used
 * before; the fix is to match the open block-quote and list-item containers on every line before
 * asking whether what is left is a heading. The scanner models containers only — the leaf blocks it
 * needs are ATX, setext, fences, thematic breaks, indented code and paragraphs — which is enough to
 * place every heading where CommonMark places it.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
} from '../../spi/contracts.js';
import type { Line } from '../../text/codepoints.js';
import { sliceCodePoints, splitLines, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'markdown';
const VERSION = '1';
const EXTENSIONS = ['.md', '.markdown'];
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const ATX_RUN = /^(#{1,6})(?:[ \t]+(.*))?$/;
const SETEXT_RUN = /^(=+|-+)[ \t]*$/;
const FENCE_RUN = /^(`{3,}|~{3,})/;
const LINK_DEFINITION = /^\[[^\]]+\]:/;

type Fence = { readonly char: string; readonly length: number };

type AtxHeading = { readonly level: number; readonly heading: string };

/** A position in a line and the indentation columns consumed to reach it. */
type Cursor = { readonly pos: number; readonly cols: number };

/**
 * Consume up to `limit` columns of leading spaces and tabs, stopping at the first other character.
 * A tab advances to the next multiple of four columns, which is the CommonMark tab stop; a tab
 * that overshoots `limit` is consumed whole, so its columns are counted in full.
 */
function leading(text: string, pos: number, limit: number): Cursor {
  let cursor = pos;
  let cols = 0;
  while (cursor < text.length && cols < limit) {
    const character = text.charAt(cursor);
    if (character === ' ') {
      cursor += 1;
      cols += 1;
    } else if (character === '\t') {
      cursor += 1;
      cols += 4 - (cols % 4);
    } else {
      break;
    }
  }
  return { pos: cursor, cols };
}

/** Whether everything from `pos` to the end of the line is spaces and tabs. */
function blankFrom(text: string, pos: number): boolean {
  return leading(text, pos, Number.MAX_SAFE_INTEGER).pos === text.length;
}

/**
 * A thematic break: three or more `*`, `-` or `_`, optionally separated by spaces and tabs, with
 * at most three columns of indent. Checked before a list item because `- - -` is a break.
 */
function thematicBreakAt(text: string, pos: number): boolean {
  const ind = leading(text, pos, 4);
  if (ind.cols >= 4) return false;
  const rest = text.slice(ind.pos);
  const first = rest.charAt(0);
  if (first !== '*' && first !== '-' && first !== '_') return false;
  let count = 0;
  for (const character of rest) {
    if (character === first) count += 1;
    else if (character !== ' ' && character !== '\t') return false;
  }
  return count >= 3;
}

/** A fence opener at `pos`: up to three columns of indent, then three or more backticks or tildes. */
function fenceAt(text: string, pos: number): Fence | undefined {
  const ind = leading(text, pos, 4);
  if (ind.cols >= 4) return undefined;
  const rest = text.slice(ind.pos);
  const match = FENCE_RUN.exec(rest);
  if (match === null) return undefined;
  const run = match[1] as string;
  if (run.startsWith('`') && rest.slice(run.length).includes('`')) return undefined;
  return { char: run.charAt(0), length: run.length };
}

/** Whether `rest` (a line after its container prefixes) closes `fence`. */
function closesFence(rest: string, fence: Fence): boolean {
  const stripped = rest.replace(/^ {0,3}/, '');
  let index = 0;
  while (index < stripped.length && stripped.charAt(index) === fence.char) index += 1;
  return index >= fence.length && stripped.slice(index).trim() === '';
}

/** An ATX heading at `pos`: up to three columns of indent, 1-6 `#`, then space or end of line. */
function atxAt(text: string, pos: number): AtxHeading | undefined {
  const ind = leading(text, pos, 4);
  if (ind.cols >= 4) return undefined;
  const match = ATX_RUN.exec(text.slice(ind.pos));
  if (match === null) return undefined;
  const level = (match[1] as string).length;
  let content = match[2] ?? '';
  const closing = /(?:^|[ \t])#+[ \t]*$/.exec(content);
  if (closing !== null) content = content.slice(0, closing.index);
  return { level, heading: content.trim() };
}

/** A CommonMark ATX heading on a bare line: up to three spaces of indent, no container prefix. */
function atxHeading(line: string): AtxHeading | undefined {
  const match = ATX_HEADING.exec(line);
  if (match === null) return undefined;
  const level = (match[1] as string).length;
  let content = match[2] ?? '';
  const closing = /(?:^|[ \t])#+[ \t]*$/.exec(content);
  if (closing !== null) content = content.slice(0, closing.index);
  return { level, heading: content.trim() };
}

/** A list item marker found at `pos`, with its content indentation relative to the container. */
type ItemMarker = {
  readonly contentIndent: number;
  readonly nextPos: number;
  readonly empty: boolean;
  readonly ordered: boolean;
  readonly start: number;
};

/**
 * A CommonMark list item marker at `pos`: a bullet or an ordered marker, followed by a space, a
 * tab or the end of the line. One to four columns of padding after the marker set the content
 * indent; five or more leave the content an indented code block and indent it by marker plus one.
 */
function itemAt(text: string, pos: number): ItemMarker | undefined {
  const ind = leading(text, pos, 4);
  if (ind.cols >= 4) return undefined;
  const start = ind.pos;
  const first = text.charAt(start);
  let markerWidth: number;
  let ordered = false;
  let number = 0;
  if (first === '-' || first === '+' || first === '*') {
    markerWidth = 1;
  } else {
    const match = /^(\d{1,9})([.)])/.exec(text.slice(start));
    if (match === null) return undefined;
    ordered = true;
    number = Number(match[1]);
    markerWidth = match[0].length;
  }
  const afterMarker = start + markerWidth;
  if (afterMarker < text.length) {
    const next = text.charAt(afterMarker);
    if (next !== ' ' && next !== '\t') return undefined;
  }
  const spaces = leading(text, afterMarker, Number.MAX_SAFE_INTEGER);
  if (spaces.pos === text.length) {
    return {
      contentIndent: ind.cols + markerWidth + 1,
      nextPos: text.length,
      empty: true,
      ordered,
      start: number,
    };
  }
  if (spaces.cols >= 5) {
    return {
      contentIndent: ind.cols + markerWidth + 1,
      nextPos: leading(text, afterMarker, 1).pos,
      empty: false,
      ordered,
      start: number,
    };
  }
  return {
    contentIndent: ind.cols + markerWidth + spaces.cols,
    nextPos: spaces.pos,
    empty: false,
    ordered,
    start: number,
  };
}

/** One open container block: a block quote, or a list item with its content indent. */
type Container = { readonly kind: 'quote' } | { readonly kind: 'item'; readonly indent: number };

/**
 * Whether a line at `pos` interrupts the open paragraph, which closes any container it does not
 * continue.
 *
 * A list may interrupt a paragraph only when it is non-empty and, if ordered, starts at 1 — unless
 * it continues a list that is already open at that level (`siblingItem`), where the next item may
 * be empty or numbered anywhere (`- foo` / `-` is the ordinary case).
 */
function startsBlock(text: string, pos: number, siblingItem: boolean): boolean {
  const ind = leading(text, pos, 4);
  if (ind.cols < 4 && text.charAt(ind.pos) === '>') return true;
  if (thematicBreakAt(text, pos)) return true;
  if (fenceAt(text, pos) !== undefined) return true;
  if (atxAt(text, pos) !== undefined) return true;
  const item = itemAt(text, pos);
  if (item === undefined) return false;
  if (siblingItem) return true;
  return !item.empty && (!item.ordered || item.start === 1);
}

type Section =
  | { readonly kind: 'preamble'; readonly first: Line; readonly lines: Line[] }
  | {
      readonly kind: 'heading';
      readonly first: Line;
      readonly lines: Line[];
      readonly level: number;
      readonly heading: string;
    };

function looksLikeMarkdown(text: string): boolean {
  const first = splitLines(text).find((line) => line.text.trim() !== '');
  return first !== undefined && atxHeading(first.text) !== undefined;
}

const detector: FormatDetector = {
  id: 'markdown-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeMarkdown(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.6);
    return mismatch(FORMAT_ID);
  },
};

/**
 * Collect lines into heading-delimited sections, keeping any preamble.
 *
 * Headings follow CommonMark's ATX and setext forms wherever they appear — up to three columns of
 * indent, an optional closing run of `#` characters, an empty ATX heading, a paragraph line
 * followed by `===` (level one) or `---` (level two), and inside block quotes or list items after
 * their container prefixes are matched. Lines inside a fenced code block are section body, never
 * headings: a `# comment` in a shell snippet is not a section title, and neither is one inside a
 * fence opened in a list item. A paragraph line that continues a block quote or list item lazily
 * (without its marker) cannot be turned into a setext heading; the underline is paragraph text.
 */
function buildSections(lines: readonly Line[]): Section[] {
  const sections: Section[] = [];
  let open: Section | undefined;
  const append = (line: Line): void => {
    if (open === undefined) {
      open = { kind: 'preamble', first: line, lines: [] };
      sections.push(open);
    }
    open.lines.push(line);
  };
  const openHeading = (first: Line, body: Line[], level: number, heading: string): void => {
    open = { kind: 'heading', first, lines: body, level, heading };
    sections.push(open);
  };
  const containers: Container[] = [];
  let fence: Fence | undefined;
  /** The last paragraph line: held back until the next line shows whether it is a setext heading. */
  let paragraph: { readonly line: Line; readonly text: string } | undefined;
  const flush = (): void => {
    if (paragraph !== undefined) append(paragraph.line);
  };
  const clearParagraph = (): void => {
    flush();
    paragraph = undefined;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as Line;
    const text = line.text;
    let pos = 0;
    let matched = 0;

    // 1. Continue the open containers, outermost first.
    for (; matched < containers.length; matched += 1) {
      const container = containers[matched] as Container;
      if (container.kind === 'quote') {
        const ind = leading(text, pos, 4);
        if (ind.cols < 4 && text.charAt(ind.pos) === '>') {
          pos = ind.pos + 1;
          if (text.charAt(pos) === ' ' || text.charAt(pos) === '\t') pos += 1;
          continue;
        }
        break;
      }
      if (blankFrom(text, pos)) {
        pos = text.length;
        continue;
      }
      const ind = leading(text, pos, container.indent);
      if (ind.cols < container.indent) break;
      pos = ind.pos;
    }

    if (matched < containers.length) {
      const siblingItem = (containers[matched] as Container).kind === 'item';
      const rest = blankFrom(text, pos);
      if (!rest && paragraph !== undefined && !startsBlock(text, pos, siblingItem)) {
        // A lazy continuation line: it belongs to the open paragraph inside the container, and an
        // underline here cannot close a setext heading.
        flush();
        paragraph = { line, text: text.slice(pos).trim() };
        continue;
      }
      containers.length = matched;
      fence = undefined;
      clearParagraph();
    }

    // 2. Start new containers at `pos`, each one closing the paragraph it interrupts.
    for (;;) {
      if (blankFrom(text, pos)) break;
      const ind = leading(text, pos, 4);
      if (ind.cols >= 4) break;
      if (text.charAt(ind.pos) === '>') {
        pos = ind.pos + 1;
        if (text.charAt(pos) === ' ' || text.charAt(pos) === '\t') pos += 1;
        containers.push({ kind: 'quote' });
        clearParagraph();
        continue;
      }
      if (thematicBreakAt(text, pos)) break;
      const item = itemAt(text, pos);
      if (
        item === undefined ||
        (paragraph !== undefined && (item.empty || (item.ordered && item.start !== 1)))
      ) {
        break;
      }
      containers.push({ kind: 'item', indent: item.contentIndent });
      pos = item.nextPos;
      clearParagraph();
    }

    // 3. Leaf blocks inside the containers.
    if (fence !== undefined) {
      append(line);
      if (closesFence(text.slice(pos), fence)) fence = undefined;
      continue;
    }
    if (blankFrom(text, pos)) {
      clearParagraph();
      append(line);
      continue;
    }
    if (paragraph !== undefined) {
      const ind = leading(text, pos, 4);
      const underline = ind.cols < 4 ? SETEXT_RUN.exec(text.slice(ind.pos)) : null;
      if (underline !== null) {
        const marker = (underline[1] as string).charAt(0);
        openHeading(paragraph.line, [paragraph.line, line], marker === '=' ? 1 : 2, paragraph.text);
        paragraph = undefined;
        continue;
      }
    }
    const atx = atxAt(text, pos);
    if (atx !== undefined) {
      clearParagraph();
      openHeading(line, [line], atx.level, atx.heading);
      continue;
    }
    const opener = fenceAt(text, pos);
    if (opener !== undefined) {
      clearParagraph();
      fence = opener;
      append(line);
      continue;
    }
    if (thematicBreakAt(text, pos)) {
      clearParagraph();
      append(line);
      continue;
    }
    const indented = leading(text, pos, 4);
    if (indented.cols >= 4) {
      clearParagraph();
      append(line);
      continue;
    }
    if (paragraph === undefined && LINK_DEFINITION.test(text.slice(indented.pos))) {
      append(line);
      continue;
    }
    flush();
    paragraph = { line, text: text.slice(pos).trim() };
  }
  clearParagraph();
  return sections;
}

/** The last line of a section that carries text, ignoring trailing blank lines. */
function lastContentLine(section: Section): Line | undefined {
  for (const line of [...section.lines].reverse()) {
    if (line.text.trim() !== '') return line;
  }
  return undefined;
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob, _ctx): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const chunks: NormalisedChunk[] = [];
    if (text.trim() === '') {
      return { chunks, refusals: [refuse('empty', 'markdown source has no content')] };
    }
    let headings = 0;
    for (const section of buildSections(splitLines(text))) {
      const end = lastContentLine(section);
      if (end === undefined) continue;
      const span = { start: section.first.startCp, end: end.endCp };
      const labels =
        section.kind === 'heading'
          ? { heading: section.heading, level: String(section.level) }
          : { region: 'preamble' };
      const id = section.kind === 'heading' ? `section-${headings}` : 'preamble';
      if (section.kind === 'heading') headings += 1;
      chunks.push({
        id,
        kind: 'block',
        span,
        text: sliceCodePoints(text, span.start, span.end),
        labels,
      });
    }
    return { chunks, refusals: [] };
  },
};

/** The markdown adapter's entry, as registered in the built-in table. */
export const markdownAdapter: AdapterEntry = { detector, decoder };
