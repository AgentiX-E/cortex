/**
 * The universal chunk reading: text preview, row projection, refusal handling and the summary
 * tree.
 */
import { describe, expect, it } from 'vitest';

import {
  CHUNK_TEXT_PREVIEW,
  MAX_CHUNK_CARDS,
  MAX_CHUNK_ROWS,
  chunkCards,
  chunksComponent,
  previewChunkText,
  readChunks,
} from '../chunks.js';
import type { ChunksAccepted, ChunksReading } from '../chunks.js';

const encoder = new TextEncoder();

const TURTLE = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\nex:a ex:d "e" .\n';
const CSV = 'name,qty\nalice,1\n';

describe('previewChunkText', () => {
  it('returns text that fits unchanged and cuts longer text on a code point boundary', () => {
    expect(previewChunkText('abc', 3)).toBe('abc');
    expect(previewChunkText('abcd', 3)).toBe('abc…');
    expect(previewChunkText('a😀b', 2)).toBe('a😀…');
    expect(previewChunkText('abc', 0)).toBe('');
    expect(previewChunkText('abc', -1)).toBe('');
  });

  it('exports the constants other modules derive a count from', () => {
    expect(MAX_CHUNK_ROWS).toBe(200);
    expect(CHUNK_TEXT_PREVIEW).toBe(160);
  });
});

describe('readChunks', () => {
  it('throws on a blank name and on a non-byte body', async () => {
    await expect(readChunks('', new Uint8Array())).rejects.toThrow(
      'readChunks needs a non-blank file name',
    );
    await expect(readChunks('a.ttl', 'not bytes' as unknown as Uint8Array)).rejects.toThrow(
      'readChunks needs the file bytes as a Uint8Array',
    );
  });

  it('reads a Turtle document into rows with sorted labels and no cells', async () => {
    const reading = await readChunks('sample.ttl', encoder.encode(TURTLE));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.fileName).toBe('sample.ttl');
    expect(reading.formatId).toBe('turtle');
    expect(reading.sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(reading.anchors).toBe(reading.chunks.length);
    expect(reading.chunks.length).toBeGreaterThan(0);
    for (const row of reading.chunks) {
      expect(row.kind).toBe('symbol');
      expect(row.end).toBeGreaterThanOrEqual(row.start);
      expect(row.labels.length).toBeGreaterThan(0);
      const keys = row.labels.map((field) => field.key);
      expect(keys).toEqual([...keys].sort());
      expect(row.cells).toEqual([]);
    }
  });

  it('keeps cell pairs sorted for a CSV upload', async () => {
    const reading = await readChunks('sample.csv', encoder.encode(CSV));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('csv');
    const row = reading.chunks.find((chunk) => chunk.cells.length > 0);
    expect(row).toBeDefined();
    const keys = (row?.cells ?? []).map((field) => field.key);
    expect(keys).toEqual([...keys].sort());
  });

  it('returns a refused reading when no decoder claims the bytes', async () => {
    const reading = await readChunks('empty.ttl', new Uint8Array());
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.fileName).toBe('empty.ttl');
    expect(reading.refusals.length).toBeGreaterThan(0);
    expect(typeof reading.refusals[0]?.reason).toBe('string');
  });
});

describe('chunkCards', () => {
  const readingOf = (
    overrides: Partial<ChunksAccepted> & { readonly chunks?: ChunksAccepted['chunks'] },
  ): ChunksAccepted => ({
    ok: true,
    fileName: 'sample.ttl',
    tenant: 'portal',
    formatId: 'turtle',
    formatVersion: '1',
    sourceHash: '0123456789abcdef'.repeat(4),
    anchors: 0,
    chunks: [],
    refusals: [],
    ...overrides,
  });

  it('maps non-blank chunks to deterministic cards with trimmed text and ordered tags', () => {
    expect(MAX_CHUNK_CARDS).toBe(200);
    const reading = readingOf({
      formatId: 'turtle',
      chunks: [
        {
          id: 'c-1',
          kind: 'symbol',
          start: 0,
          end: 4,
          text: '  ex:a ex:b 1  ',
          labels: [],
          cells: [],
        },
        { id: 'c-2', kind: 'block', start: 4, end: 8, text: '   \n\t ', labels: [], cells: [] },
        {
          id: 'c-3',
          kind: 'block',
          start: 8,
          end: 12,
          text: '\nsecond block\n',
          labels: [],
          cells: [],
        },
      ],
    });
    const mapped = chunkCards(reading);
    expect(mapped.total).toBe(3);
    expect(mapped.blank).toBe(1);
    expect(mapped.limited).toBe(false);
    expect(mapped.cards).toEqual([
      {
        id: 'chunk-01234567-1',
        text: 'ex:a ex:b 1',
        tags: ['extracted', 'turtle', 'symbol'],
      },
      {
        id: 'chunk-01234567-3',
        text: 'second block',
        tags: ['extracted', 'turtle', 'block'],
      },
    ]);
  });

  it('drops blank and repeated tags and strips non-alphanumerics from the hash fragment', () => {
    const mapped = chunkCards(
      readingOf({
        formatId: 'extracted',
        sourceHash: 'AB:CD_EF/GH-IJ.kL',
        chunks: [
          { id: 'c-1', kind: '   ', start: 0, end: 1, text: 'one', labels: [], cells: [] },
          { id: 'c-2', kind: 'block', start: 1, end: 2, text: 'two', labels: [], cells: [] },
        ],
      }),
    );
    expect(mapped.cards.map((card) => card.id)).toEqual(['chunk-ABCDEFGH-1', 'chunk-ABCDEFGH-2']);
    expect(mapped.cards[0]?.tags).toEqual(['extracted']);
    expect(mapped.cards[1]?.tags).toEqual(['extracted', 'block']);
  });

  it('caps the drafts and reports the chunks left over', () => {
    const chunks = [1, 2, 3, 4].map((n) => ({
      id: `c-${String(n)}`,
      kind: 'block',
      start: n,
      end: n + 1,
      text: `chunk ${String(n)}`,
      labels: [],
      cells: [],
    }));
    const capped = chunkCards(readingOf({ chunks }), 2);
    expect(capped.total).toBe(4);
    expect(capped.cards.map((card) => card.text)).toEqual(['chunk 1', 'chunk 2']);
    expect(capped.blank).toBe(0);
    expect(capped.limited).toBe(true);
    for (const limit of [0, -3, 2.5, Number.NaN]) {
      const none = chunkCards(readingOf({ chunks }), limit);
      expect(none.cards).toEqual([]);
      expect(none.limited).toBe(true);
    }
  });

  it('returns no cards for a refused reading and nothing limited for an empty one', () => {
    const refused: ChunksReading = {
      ok: false,
      fileName: 'empty.ttl',
      refusals: [{ reason: 'no-detector', detail: 'nothing claimed the file' }],
    };
    expect(chunkCards(refused)).toEqual({ cards: [], total: 0, blank: 0, limited: false });
    expect(chunkCards(readingOf({ chunks: [] }))).toEqual({
      cards: [],
      total: 0,
      blank: 0,
      limited: false,
    });
  });
});

describe('chunksComponent', () => {
  it('counts chunks per kind and reports a clean accepted reading', () => {
    const reading = {
      ok: true,
      fileName: 'x.ttl',
      tenant: 'portal',
      formatId: 'turtle',
      formatVersion: '1.0',
      sourceHash: 'a'.repeat(64),
      anchors: 3,
      chunks: [
        { id: 'c-1', kind: 'block', start: 0, end: 1, text: 'a', labels: [], cells: [] },
        { id: 'c-2', kind: 'symbol', start: 1, end: 2, text: 'b', labels: [], cells: [] },
        { id: 'c-3', kind: 'symbol', start: 2, end: 3, text: 'c', labels: [], cells: [] },
      ],
      refusals: [],
    } satisfies ChunksReading;
    const tree = chunksComponent(reading);
    const texts = (tree.children ?? []).map(
      (child) => (child.props ?? {})['text'] ?? (child.props ?? {})['value'],
    );
    expect(texts).toContain('turtle');
    expect(texts).toContain('3');
    expect(texts).toContain('block ×1');
    expect(texts).toContain('symbol ×2');
    expect(texts).toContain('no refusals');
    expect(texts).not.toContain('row ×0');
  });

  it('shows the refused badge and each refusal for a rejected reading', () => {
    const tree = chunksComponent({
      ok: false,
      fileName: 'x.bin',
      refusals: [{ reason: 'no-detector', detail: 'nothing claimed the file' }],
    });
    const texts = (tree.children ?? []).map(
      (child) => (child.props ?? {})['text'] ?? (child.props ?? {})['value'],
    );
    expect(texts).toContain('refused');
    expect(texts).toContain('refused: no-detector');
  });
});
