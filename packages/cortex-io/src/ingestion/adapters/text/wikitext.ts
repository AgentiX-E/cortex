/**
 * Wikitext adapter: one `block` chunk per heading-delimited section, one `symbol` chunk per link,
 * template invocation and table, each anchored to the source text that stated it.
 *
 * ## What a wikitext page carries as knowledge
 *
 * A MediaWiki page is prose plus structure: `== Heading ==` lines split it into sections, and
 * inside them sit `[[wikilinks]]`, `[https://… external links]`, bare URLs, `{{template|arg}}`
 * invocations and `{| … |}` tables. The section chunk keeps the same shape as the Markdown adapter
 * (`heading`/`level`, or `region: preamble`), so a host can treat a section of a wiki page and a
 * section of a Markdown document the same way. Every link, template and table also becomes its
 * own symbol chunk, labelled `wikitextElement` plus its own fields, so a later stage can cite one
 * link or one template without re-parsing the page. List items are counted per document
 * (`listItems` in the reading, not a chunk).
 *
 * ## How the format is told apart
 *
 * `.wiki`, `.wikitext`, `.mediawiki` and `.wt` by hint (0.97), or by content (0.94): a wikitext
 * heading line, or two of a `[[wikilink]]`, a `{{template}}` and a `{|table|}`. XML, HTML, JSON,
 * Markdown and plain prose are not claimed; a page with only a bare bullet list is accepted by its
 * file extension, not by content.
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
import {
  looksLikeWikitext,
  readWikitext,
  type WikitextLink,
  type WikitextRead,
  type WikitextSection,
  type WikitextTable,
  type WikitextTemplate,
} from '../../text/wikitext.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'wikitext';
const VERSION = '1';
const EXTENSIONS = ['.wiki', '.wikitext', '.mediawiki', '.wt'];

const detector: FormatDetector = {
  id: 'wikitext-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    if (looksLikeWikitext(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.94);
    return mismatch(FORMAT_ID);
  },
};

function sectionChunk(section: WikitextSection, text: string): NormalisedChunk {
  const labels: Record<string, string> =
    section.heading === undefined
      ? { region: 'preamble' }
      : { heading: section.heading, level: String(section.level) };
  return {
    id: section.heading === undefined ? 'preamble' : `section-${String(section.ordinal)}`,
    kind: 'block',
    span: section.span,
    text: sliceCodePoints(text, section.span.start, section.span.end),
    labels,
  };
}

function linkChunk(link: WikitextLink, text: string): NormalisedChunk {
  const labels: Record<string, string> = {
    wikitextElement: 'link',
    wikitextLinkKind: link.kind,
    wikitextTarget: link.target,
  };
  if (link.label !== undefined) labels['wikitextLabel'] = link.label;
  if (link.fragment !== undefined) labels['wikitextFragment'] = link.fragment;
  return {
    id: `link-${String(link.ordinal)}`,
    kind: 'symbol',
    span: link.span,
    text: sliceCodePoints(text, link.span.start, link.span.end),
    labels,
  };
}

function templateChunk(template: WikitextTemplate, text: string): NormalisedChunk {
  return {
    id: `template-${String(template.ordinal)}`,
    kind: 'symbol',
    span: template.span,
    text: sliceCodePoints(text, template.span.start, template.span.end),
    labels: {
      wikitextElement: 'template',
      wikitextTemplate: template.name,
      wikitextArguments: JSON.stringify(template.args),
      wikitextArgumentCount: String(template.args.length),
    },
  };
}

function tableChunk(table: WikitextTable, text: string): NormalisedChunk {
  const labels: Record<string, string> = {
    wikitextElement: 'table',
    wikitextRows: String(table.rows),
    wikitextCells: String(table.cells),
  };
  if (table.caption !== undefined) labels['wikitextCaption'] = table.caption;
  return {
    id: `table-${String(table.ordinal)}`,
    kind: 'symbol',
    span: table.span,
    text: sliceCodePoints(text, table.span.start, table.span.end),
    labels,
  };
}

function decodeDocument(text: string, read: Extract<WikitextRead, { status: 'document' }>) {
  const chunks: NormalisedChunk[] = [
    ...read.sections.map((section) => sectionChunk(section, text)),
    ...read.links.map((link) => linkChunk(link, text)),
    ...read.templates.map((template) => templateChunk(template, text)),
    ...read.tables.map((table) => tableChunk(table, text)),
  ];
  chunks.sort((left, right) => left.span.start - right.span.start);
  const refusals: Refusal[] = read.failures.map((failure) =>
    refuse('decode-failed', `wikitext: ${failure}`),
  );
  if (chunks.length === 0 && refusals.length === 0) {
    refusals.push(refuse('empty', 'wikitext source declares no structure'));
  }
  return { chunks, refusals };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const read = readWikitext(text);
    if (read.status === 'empty') {
      return { chunks: [], refusals: [refuse('empty', 'wikitext source has no content')] };
    }
    return decodeDocument(text, read);
  },
};

/** The wikitext adapter's entry, as registered in the built-in table. */
export const wikitextAdapter: AdapterEntry = { detector, decoder };
