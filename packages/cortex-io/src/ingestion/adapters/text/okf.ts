/**
 * OKF adapter: one OKF v0.3 concept document (YAML frontmatter plus a CommonMark body) decoded into
 * a concept chunk, one symbol chunk per provenance source and one block chunk per body section.
 *
 * ## What a concept document carries as knowledge
 *
 * A concept is one unit of curated knowledge: its `type` says what kind of thing it describes,
 * its provenance and trust families say where it came from and how strongly it was confirmed, and
 * its body says the knowledge itself (§4, §5). The knowledge unit a reader looks for is the
 * concept, so the frontmatter becomes one `concept` block chunk whose labels carry the fields
 * under the specification's own names: `okfType`, `title`, `description`, `resource`, `tags`,
 * `status`, `supersededBy`, `staleAfter`, `generatedBy`, `generatedAt`, `verifiedBy`,
 * `verifiedAt`, `trustTier`, `runtime`, `parameters`, `computation`, `executorResource`,
 * `executorReceipt`, `attesterResource`, `usageFrom` and `usageTo`.
 *
 * Each `sources[]` entry with its required `resource` becomes its own `symbol` chunk anchored to
 * that entry's YAML slice, so a claim's provenance can be cited on its own; an entry without a
 * `resource` is a named item refusal instead of a silent skip. Body sections mirror the Markdown
 * adapter (`heading`/`level`, or `region: preamble`) and add the section's link targets.
 *
 * ## How the format is told apart from plain Markdown
 *
 * `.okf.md`/`.okf` by hint (0.98) or content (0.97): the first line is `---`, a closing `---`
 * line follows, the frontmatter parses as a YAML mapping and its `type` is a non-blank scalar.
 * The content confidence is above the Markdown extension hint (0.95), so a concept file named
 * `orders.md` is read as OKF; a `README.md`, an `index.md` or a `log.md` without `type` stays
 * Markdown, as §3.2 requires.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { hasOkfConceptHead, readOkf } from '../../text/okf.js';
import type { OkfConceptRecord, OkfReading, OkfSection, OkfSourceRecord } from '../../text/okf.js';
import { accept, emptyProbe, hintSays, mismatch } from '../shared.js';

const FORMAT_ID = 'okf';
const VERSION = '1';
const EXTENSIONS = ['.okf.md', '.okf'];

function conceptLabels(concept: OkfConceptRecord): Record<string, string> {
  const labels: Record<string, string> = {
    okfElement: 'concept',
    okfType: concept.type,
    trustTier: concept.trustTier,
  };
  if (concept.title !== undefined) labels['title'] = concept.title;
  if (concept.description !== undefined) labels['description'] = concept.description;
  if (concept.resource !== undefined) labels['resource'] = concept.resource;
  if (concept.tags.length > 0) labels['tags'] = concept.tags.join(', ');
  if (concept.status !== undefined) labels['status'] = concept.status;
  if (concept.supersededBy !== undefined) labels['supersededBy'] = concept.supersededBy;
  if (concept.staleAfter !== undefined) labels['staleAfter'] = concept.staleAfter;
  if (concept.generatedBy !== undefined) labels['generatedBy'] = concept.generatedBy;
  if (concept.generatedAt !== undefined) labels['generatedAt'] = concept.generatedAt;
  if (concept.verified.length > 0) {
    labels['verifiedBy'] = concept.verified.map((event) => event.by).join(', ');
    labels['verifiedAt'] = concept.verified.map((event) => event.at).join(', ');
  }
  if (concept.runtime !== undefined) labels['runtime'] = concept.runtime;
  if (concept.parameters.length > 0) labels['parameters'] = concept.parameters.join(', ');
  if (concept.computation !== undefined) labels['computation'] = concept.computation;
  if (concept.executorResource !== undefined) labels['executorResource'] = concept.executorResource;
  if (concept.executorReceipt.length > 0) {
    labels['executorReceipt'] = concept.executorReceipt.join(', ');
  }
  if (concept.attesterResource !== undefined) labels['attesterResource'] = concept.attesterResource;
  if (concept.usageFrom !== undefined) labels['usageFrom'] = concept.usageFrom;
  if (concept.usageTo !== undefined) labels['usageTo'] = concept.usageTo;
  return labels;
}

function sourceLabels(source: OkfSourceRecord): Record<string, string> {
  const labels: Record<string, string> = {
    okfElement: 'source',
    sourceIndex: String(source.ordinal),
    sourceResource: source.resource,
  };
  if (source.id !== undefined) labels['sourceId'] = source.id;
  if (source.title !== undefined) labels['sourceTitle'] = source.title;
  if (source.author !== undefined) labels['sourceAuthor'] = source.author;
  if (source.usageCount !== undefined) labels['sourceUsageCount'] = source.usageCount;
  if (source.lastModified !== undefined) labels['sourceLastModified'] = source.lastModified;
  if (source.usageFrom !== undefined) labels['sourceUsageFrom'] = source.usageFrom;
  if (source.usageTo !== undefined) labels['sourceUsageTo'] = source.usageTo;
  return labels;
}

function sectionLabels(section: OkfSection): Record<string, string> {
  const labels: Record<string, string> =
    section.heading === undefined
      ? { region: 'preamble' }
      : { heading: section.heading, level: String(section.level) };
  if (section.links.length > 0) labels['links'] = section.links.join(', ');
  return labels;
}

function chunksOf(text: string, reading: OkfReading): NormalisedChunk[] {
  const chunks: NormalisedChunk[] = [];
  chunks.push({
    id: 'concept',
    kind: 'block',
    span: reading.concept.span,
    text: sliceCodePoints(text, reading.concept.span.start, reading.concept.span.end),
    labels: conceptLabels(reading.concept),
  });
  for (const source of reading.concept.sources) {
    chunks.push({
      id: `source-${String(source.ordinal)}`,
      kind: 'symbol',
      span: source.span,
      text: sliceCodePoints(text, source.span.start, source.span.end),
      labels: sourceLabels(source),
    });
  }
  let headings = 0;
  for (const section of reading.sections) {
    const id = section.heading === undefined ? 'preamble' : `section-${String(headings)}`;
    if (section.heading !== undefined) headings += 1;
    chunks.push({
      id,
      kind: 'block',
      span: section.span,
      text: sliceCodePoints(text, section.span.start, section.span.end),
      labels: sectionLabels(section),
    });
  }
  return chunks;
}

function decodeOkf(text: string): DecodeOutcome {
  const outcome = readOkf(text);
  if (!outcome.ok) return { chunks: [], refusals: [outcome.refusal] };
  return { chunks: chunksOf(text, outcome.reading), refusals: [...outcome.refusals] };
}

const detector: FormatDetector = {
  id: 'okf-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.98);
    if (hasOkfConceptHead(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.97);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    return decodeOkf(utf8Text(blob.bytes));
  },
};

/** The OKF adapter's entry, as registered in the built-in table. */
export const okfAdapter: AdapterEntry = { detector, decoder };
