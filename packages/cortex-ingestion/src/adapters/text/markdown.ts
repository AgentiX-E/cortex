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
const HEADING = /^(#{1,6})\s+(.+?)\s*$/;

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
  return first !== undefined && HEADING.test(first.text);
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

/** Collect lines into heading-delimited sections, keeping any preamble. */
function buildSections(lines: readonly Line[]): Section[] {
  const sections: Section[] = [];
  let open: Section | undefined;
  for (const line of lines) {
    const match = HEADING.exec(line.text);
    if (match !== null) {
      open = {
        kind: 'heading',
        first: line,
        lines: [line],
        level: (match[1] as string).length,
        heading: match[2] as string,
      };
      sections.push(open);
      continue;
    }
    if (open === undefined) {
      open = { kind: 'preamble', first: line, lines: [] };
      sections.push(open);
    }
    open.lines.push(line);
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
