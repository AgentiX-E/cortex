/**
 * The universal chunk inspector page: the summary, one row per chunk with escaped text, the label
 * and cell pairs, the row cap and the three empty states.
 */
import { describe, expect, it } from 'vitest';

import { MAX_CHUNK_ROWS } from '../chunks.js';
import type { ChunkRow, ChunksReading } from '../chunks.js';
import { renderChunksPage } from '../portal.js';

function row(index: number, overrides: Partial<ChunkRow> = {}): ChunkRow {
  return {
    id: `chunk-${String(index)}`,
    kind: 'symbol',
    start: index,
    end: index + 1,
    text: `t${String(index)}`,
    labels: [],
    cells: [],
    ...overrides,
  };
}

function accepted(chunks: readonly ChunkRow[], refusalCount = 0): ChunksReading {
  return {
    ok: true,
    fileName: 'sample.ttl',
    tenant: 'portal',
    formatId: 'turtle',
    formatVersion: '1.0',
    sourceHash: 'a'.repeat(64),
    anchors: chunks.length,
    chunks,
    refusals: Array.from({ length: refusalCount }, (_unused, index) => ({
      reason: 'decode-failed',
      detail: `unit ${String(index)} failed`,
    })),
  };
}

describe('renderChunksPage', () => {
  it('prints a row per chunk with span, escaped text, labels and cells', () => {
    const html = renderChunksPage(
      accepted([
        row(0, {
          id: 'c-1',
          kind: 'row',
          start: 4,
          end: 9,
          text: '<script>alert(1)</script>',
          labels: [{ key: 'a', value: 'x&y' }],
          cells: [
            { key: 'col1', value: 'v1' },
            { key: 'col2', value: 'v2' },
          ],
        }),
      ]),
    );
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<h1>Chunks</h1>');
    expect(html).toContain('sample.ttl');
    expect(html).toContain('<li class="pg-chunk"><code>c-1</code>');
    expect(html).toContain('<span class="pg-kind">row</span>');
    expect(html).toContain('<span class="pg-span">4–9</span>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('<span class="pg-field"><code>a</code>=x&amp;y</span>');
    expect(html).toContain(
      '<p class="pg-cells"><span class="pg-field"><code>col1</code>=v1</span> · ' +
        '<span class="pg-field"><code>col2</code>=v2</span></p>',
    );
    expect(html).not.toContain('showing the first');
  });

  it('shortens a long row text to the preview length with an ellipsis', () => {
    const html = renderChunksPage(
      accepted([row(0, { text: 'x'.repeat(500), labels: [], cells: [] })]),
    );
    expect(html).toContain(`${'x'.repeat(160)}…`);
    expect(html).not.toContain('x'.repeat(161));
  });

  it('draws at most the row cap and states how many chunks were left out', () => {
    const chunks = Array.from({ length: MAX_CHUNK_ROWS + 5 }, (_unused, index) => row(index));
    const html = renderChunksPage(accepted(chunks));
    expect(html).toContain(
      `<p class="pg-notes">showing the first ${String(MAX_CHUNK_ROWS)} of ${String(
        MAX_CHUNK_ROWS + 5,
      )} chunk(s).</p>`,
    );
    expect(html.match(/<li class="pg-chunk">/g)?.length).toBe(MAX_CHUNK_ROWS);
  });

  it('prints the refused state with each refusal', () => {
    const html = renderChunksPage({
      ok: false,
      fileName: 'bad.bin',
      refusals: [{ reason: 'no-detector', detail: 'nothing claimed <bad>' }],
    });
    expect(html).toContain('The file did not decode.');
    expect(html).toContain('no-detector: nothing claimed &lt;bad&gt;');
    expect(html).not.toContain('<ol class="pg-chunks">');
  });

  it('prints the empty state when a decode produced no chunk, and still lists refusals', () => {
    const html = renderChunksPage(accepted([], 1));
    expect(html).toContain('No chunk was decoded.');
    expect(html).toContain('decode-failed: unit 0 failed');
  });

  it('prints partial refusals under the chunk list', () => {
    const html = renderChunksPage(accepted([row(0)], 1));
    expect(html).toContain('<ol class="pg-chunks">');
    expect(html).toContain('<ul class="pg-refusals">');
    expect(html).toContain('decode-failed: unit 0 failed');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: ChunksReading = {
      ok: true,
      fileName: 'x.ttl',
      tenant: 'portal',
      formatId: 'bad<x>',
      formatVersion: '1.0',
      sourceHash: 'a'.repeat(64),
      anchors: 0,
      chunks: [],
      refusals: [],
    };
    let message = '';
    try {
      renderChunksPage(unsafe);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe('portal refused the chunks view: root.children[0].props.value');
  });
});
