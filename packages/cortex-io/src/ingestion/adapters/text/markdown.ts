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
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LIST_ITEM = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/;
const BLOCK_QUOTE = /^ {0,3}>/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/;
const INDENTED_CODE = /^(?: {4}|\t)/;

/**
 * Whether a line can be the paragraph a setext underline turns into a heading. A block quote, list
 * item, indented code line, thematic break, underline or link reference definition cannot: those
 * lines introduce or belong to other blocks, so an underline after them is a thematic break or part
 * of that block, not a heading.
 */
function plainParagraphLine(line: string): boolean {
  if (line.trim() === '') return false;
  if (INDENTED_CODE.test(line) || BLOCK_QUOTE.test(line) || LIST_ITEM.test(line)) return false;
  if (THEMATIC_BREAK.test(line) || SETEXT_UNDERLINE.test(line)) return false;
  return !LINK_DEFINITION.test(line);
}

type Fence = { readonly char: string; readonly length: number };

type AtxHeading = { readonly level: number; readonly heading: string };

/** A CommonMark ATX heading: up to three spaces of indent, 1-6 `#`, then space or end of line. */
function atxHeading(line: string): AtxHeading | undefined {
  const match = ATX_HEADING.exec(line);
  if (match === null) return undefined;
  const level = (match[1] as string).length;
  let content = match[2] ?? '';
  const closing = /(?:^|[ \t])#+[ \t]*$/.exec(content);
  if (closing !== null) content = content.slice(0, closing.index);
  return { level, heading: content.trim() };
}

/** A fence opener line: three or more backticks or tildes; an info string cannot hold a backtick. */
function fenceOpener(line: string): Fence | undefined {
  const match = FENCE_OPEN.exec(line);
  if (match === null) return undefined;
  const run = match[1] as string;
  if (run.startsWith('`') && line.slice(run.length).includes('`')) return undefined;
  return { char: run[0] as string, length: run.length };
}

function closesFence(line: string, fence: Fence): boolean {
  const remainder = line.replace(/^ {0,3}/, '');
  let index = 0;
  while (index < remainder.length && remainder[index] === fence.char) index += 1;
  return index >= fence.length && remainder.slice(index).trim() === '';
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
 * Headings follow CommonMark's ATX and setext forms: up to three spaces of indent, an optional
 * closing run of `#` characters, an empty ATX heading, and a paragraph line followed by `===` (level
 * one) or `---` (level two). Lines inside a fenced code block are section body, never headings — a
 * `# comment` in a shell snippet is not a section title.
 */
function buildSections(lines: readonly Line[]): Section[] {
  const sections: Section[] = [];
  let open: Section | undefined;
  let fence: Fence | undefined;
  const append = (line: Line): void => {
    if (open === undefined) {
      open = { kind: 'preamble', first: line, lines: [] };
      sections.push(open);
    }
    open.lines.push(line);
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as Line;
    if (fence !== undefined) {
      append(line);
      if (closesFence(line.text, fence)) fence = undefined;
      continue;
    }
    const opener = fenceOpener(line.text);
    if (opener !== undefined) {
      fence = opener;
      append(line);
      continue;
    }
    const atx = atxHeading(line.text);
    if (atx !== undefined) {
      open = {
        kind: 'heading',
        first: line,
        lines: [line],
        level: atx.level,
        heading: atx.heading,
      };
      sections.push(open);
      continue;
    }
    const next = lines[index + 1];
    const underline = next === undefined ? null : SETEXT_UNDERLINE.exec(next.text);
    if (plainParagraphLine(line.text) && underline !== null) {
      const marker = underline[1] as string;
      open = {
        kind: 'heading',
        first: line,
        lines: [line, next as Line],
        level: marker.startsWith('=') ? 1 : 2,
        heading: line.text.trim(),
      };
      sections.push(open);
      index += 1;
      continue;
    }
    append(line);
  }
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
