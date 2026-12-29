/**
 * The batch page: per-file rows with escaped names, format, counts, table shape and refusals, the
 * no-script form page, and a summary the catalogue refuses.
 */
import { describe, expect, it } from 'vitest';

import type { BatchReading } from '../batch.js';
import { renderBatchPage } from '../portal.js';
import { renderBatchFormPage } from '../studio.js';
import type { UploadReading } from '../upload.js';

function accepted(fileName: string, extra: { readonly table?: boolean } = {}): UploadReading {
  return {
    ok: true,
    fileName,
    tenant: 'portal',
    formatId: 'turtle',
    formatVersion: '1.0',
    sourceHash: 'a'.repeat(64),
    chunks: 2,
    anchors: 3,
    kinds: [{ kind: 'symbol', count: 2 }],
    refusals: [],
    ...(extra.table === true
      ? { table: { rows: 2, columns: 3, columnKinds: [{ kind: 'text', count: 3 }] } }
      : {}),
  };
}

function refused(fileName: string): UploadReading {
  return {
    ok: false,
    fileName,
    refusals: [{ reason: 'empty', detail: 'the file has no bytes' }],
  };
}

function reading(): BatchReading {
  return {
    tenant: 'portal',
    files: [accepted('a<1>.ttl'), refused('b<2>.ttl')],
    accepted: 1,
    refused: 1,
    chunks: 2,
  };
}

describe('renderBatchPage', () => {
  it('prints one row per file with escaped names, the format badge and the refusals', () => {
    const html = renderBatchPage(reading());
    expect(html).toContain('<h1>Batch</h1>');
    expect(html).toContain('2 file(s): 1 accepted, 1 refused, 2 chunk(s) decoded.');
    expect(html).toContain('<ol class="pg-batch">');
    expect(html).toContain('a&lt;1&gt;.ttl');
    expect(html).not.toContain('a<1>.ttl');
    expect(html).toContain('<span class="pg-badge">turtle</span>');
    expect(html).toContain('2 chunk(s) · 3 anchor(s)');
    expect(html).toContain('<span class="pg-badge">refused</span>');
    expect(html).toContain('<ul class="pg-refusals">');
    expect(html).toContain('empty: the file has no bytes');
    expect(html).not.toContain('<script');
  });

  it('states the table shape when a row-shaped file produced one', () => {
    const html = renderBatchPage({
      tenant: 'acme',
      files: [accepted('rows.csv', { table: true })],
      accepted: 1,
      refused: 0,
      chunks: 2,
    });
    expect(html).toContain('table 2×3');
    expect(html).toContain('<strong class="pg-metric-value">acme</strong>');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe = {
      tenant: 7,
      files: [],
      accepted: 0,
      refused: 0,
      chunks: 0,
    } as unknown as BatchReading;
    expect(() => renderBatchPage(unsafe)).toThrow(
      'portal refused the batch view: root.children[0].props.value',
    );
  });
});

describe('renderBatchFormPage', () => {
  it('serves a no-script multi-file form over an HTTPS-safe boundary and links back', () => {
    const html = renderBatchFormPage();
    expect(html).toContain('action="/batch"');
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toContain('type="file" name="file" multiple required');
    expect(html).toContain('up to 12 files');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
    expect(html).not.toContain('<script');
  });
});
