/**
 * The universal chunk inspector: one upload in, every decoded chunk out as the same shape whatever
 * the format is.
 *
 * ## Why one inspector over every format
 *
 * Forty-two built-in formats each have a domain view that projects their own fields (concepts,
 * shapes, rules, spans, relations). Those views answer "what does this format mean"; the chunk
 * inspector answers the one question that is the same for every format and every one of them hides:
 * "what units did the decoder actually emit, with which id, kind, span, text, labels and cells?"
 * The unified chunk contract is the promise `cortex-io` makes across all decoders, so one page can
 * show it for every format without knowing which format it is looking at.
 *
 * ## What a row carries
 *
 * Each row keeps the chunk's id, kind, span (`start`–`end`, code points into the decoded text), its
 * text and its label and cell maps flattened to sorted key/value pairs. Sorting the keys in the
 * reading, not in the page, is what makes two readings of the same source compare equal and the
 * rendered order stable.
 *
 * ## Trust and size
 *
 * The reading carries chunk text, which is source text: the page escapes every value and never
 * puts it into a component tree. At most {@link MAX_CHUNK_ROWS} rows are drawn on the page; the
 * reading keeps every chunk and the page states how many it did not draw, so a long decode is
 * never presented as complete when it is not.
 */

import { ingest } from '@agentix-e/cortex-io';
import type { NormalisedChunk, Refusal } from '@agentix-e/cortex-io';
import type { CardDraft } from './cards.js';
import { portalTenant } from './tenant.js';
import type { TreeNode } from './components.js';
import type { UploadRefusal } from './upload.js';

/** The most chunk rows one page draws; the reading keeps every chunk. */
export const MAX_CHUNK_ROWS = 200;

/** The most cards one import writes for a decoded reading; the rest are reported, not hidden. */
export const MAX_CHUNK_CARDS = 200;

/** The most code points one row's text preview shows on the page. */
export const CHUNK_TEXT_PREVIEW = 160;

/** One label or cell entry, flattened and sorted by key. */
export type ChunkField = {
  readonly key: string;
  readonly value: string;
};

/** One decoded chunk as the inspector carries it. */
export type ChunkRow = {
  readonly id: string;
  readonly kind: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly labels: readonly ChunkField[];
  readonly cells: readonly ChunkField[];
};

/** A decoded upload: the detected format, its chunks and any per-unit refusals. */
export type ChunksAccepted = {
  readonly ok: true;
  readonly fileName: string;
  readonly tenant: string;
  readonly formatId: string;
  readonly formatVersion: string;
  readonly sourceHash: string;
  readonly anchors: number;
  readonly chunks: readonly ChunkRow[];
  readonly refusals: readonly UploadRefusal[];
};

/** An upload the registry could not decode: only the refusals. */
export type ChunksRefused = {
  readonly ok: false;
  readonly fileName: string;
  readonly refusals: readonly UploadRefusal[];
};

/** What one inspected upload produced. */
export type ChunksReading = ChunksAccepted | ChunksRefused;

/**
 * What one reading contributes to a card vault: the drafts to write, how many chunks the reading
 * held and how many were skipped or left over.
 */
export type ChunkCardDrafts = {
  /** The cards to write, in reading order, at most the limit. */
  readonly cards: readonly CardDraft[];
  /** The reading's chunk count; zero for a refused reading. */
  readonly total: number;
  /** Chunks skipped because their text has no visible characters. */
  readonly blank: number;
  /** True when the card limit kept some non-blank chunks from becoming cards. */
  readonly limited: boolean;
};

/**
 * Turn one chunk reading into memory-card drafts: one card per non-blank chunk, with a
 * deterministic id, the trimmed source text and the format and chunk kind as tags.
 *
 * The id is `chunk-<8 chars of sourceHash>-<1-based position in the reading>`, so re-importing the
 * same file writes the same ids instead of piling up duplicates and two files with different
 * content never share ids. The tags are `extracted`, the format id and the chunk kind, deduplicated
 * in that order; a blank tag is dropped because the card contract refuses it. A refused reading
 * yields no cards. At most `limit` drafts are returned and `limited` records that chunks were left
 * over, so a page can say how many cards it did not make rather than presenting a truncated import
 * as complete.
 */
export function chunkCards(
  reading: ChunksReading,
  limit: number = MAX_CHUNK_CARDS,
): ChunkCardDrafts {
  if (!reading.ok) {
    return Object.freeze({ cards: Object.freeze([]), total: 0, blank: 0, limited: false });
  }
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 0;
  const hash = reading.sourceHash.replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
  const drafts: CardDraft[] = [];
  let blank = 0;
  for (const [position, chunk] of reading.chunks.entries()) {
    const text = chunk.text.trim();
    if (text === '') {
      blank += 1;
      continue;
    }
    const tags: string[] = [];
    for (const tag of ['extracted', reading.formatId, chunk.kind]) {
      if (tag.trim() === '' || tags.includes(tag)) continue;
      tags.push(tag);
    }
    drafts.push(
      Object.freeze({
        id: `chunk-${hash}-${String(position + 1)}`,
        text,
        tags: Object.freeze(tags) as readonly string[],
      }),
    );
  }
  const cards = drafts.slice(0, cap);
  return Object.freeze({
    cards: Object.freeze(cards),
    total: reading.chunks.length,
    blank,
    limited: cards.length < drafts.length,
  });
}

function refusalOf(refusal: Refusal): UploadRefusal {
  return Object.freeze({ reason: refusal.reason, detail: refusal.detail });
}

function fieldsOf(map: Readonly<Record<string, string>> | undefined): readonly ChunkField[] {
  if (map === undefined) return Object.freeze([]);
  // Keys of one record are distinct, so the comparator never needs a tie-break.
  const keys = Object.keys(map).sort((a, b) => (a < b ? -1 : 1));
  return Object.freeze(keys.map((key) => Object.freeze({ key, value: map[key] as string })));
}

function rowOf(chunk: NormalisedChunk): ChunkRow {
  return Object.freeze({
    id: chunk.id,
    kind: chunk.kind,
    start: chunk.span.start,
    end: chunk.span.end,
    text: chunk.text,
    labels: fieldsOf(chunk.labels),
    cells: fieldsOf(chunk.cells),
  });
}

/**
 * Shorten text to at most `limit` code points for one page row, marking the cut with an ellipsis.
 * The cut is on code points, so a surrogate pair is never split; a text that already fits comes
 * back unchanged.
 */
export function previewChunkText(text: string, limit: number): string {
  if (limit <= 0) return '';
  const points = Array.from(text);
  if (points.length <= limit) return text;
  return `${points.slice(0, limit).join('')}…`;
}

/**
 * Read one uploaded file through the built-in decoders and keep every chunk.
 *
 * A blank file name or a non-`Uint8Array` body is a caller mistake and throws; a source that does
 * not decode is an outcome and returns a refused reading, the same split `readUpload` makes.
 */
export async function readChunks(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<ChunksReading> {
  if (typeof fileName !== 'string' || fileName.trim() === '') {
    throw new Error('readChunks needs a non-blank file name');
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('readChunks needs the file bytes as a Uint8Array');
  }
  const resolvedTenant = portalTenant(tenant);
  const outcome = await ingest(
    { uri: fileName, tenant: resolvedTenant, workspace: 'chunks' },
    { readSource: async () => bytes },
  );
  if (!outcome.ok) {
    return Object.freeze({
      ok: false,
      fileName,
      refusals: Object.freeze(outcome.refusals.map(refusalOf)),
    });
  }
  const { bundle } = outcome;
  return Object.freeze({
    ok: true,
    fileName,
    tenant: resolvedTenant,
    formatId: bundle.formatId,
    formatVersion: bundle.formatVersion,
    sourceHash: bundle.sourceHash,
    anchors: bundle.anchors.length,
    chunks: Object.freeze(bundle.chunks.map(rowOf)),
    refusals: Object.freeze(bundle.refusals.map(refusalOf)),
  });
}

/** The chunk kinds the summary counts, in the order the SPI declares them. */
const CHUNK_KINDS: readonly string[] = ['block', 'turn', 'row', 'symbol'];

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'instrument' | 'gap' | 'product'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The component view of one reading: the format, how many chunks and anchors it produced, one
 * badge per chunk kind and the refusal badges. Only format ids, kind vocabularies and counts enter
 * the tree; chunk text and label values stay outside it.
 */
export function chunksComponent(reading: ChunksReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    children.push(metric('format', reading.formatId));
    children.push(metric('chunks', String(reading.chunks.length)));
    children.push(metric('anchors', String(reading.anchors)));
    for (const kind of CHUNK_KINDS) {
      const count = reading.chunks.filter((chunk) => chunk.kind === kind).length;
      if (count > 0) children.push(badge(`${kind} ×${String(count)}`, 'instrument'));
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'Chunks' }, children };
}
