/**
 * The batch page: per-file rows with escaped names, format, counts, table shape and refusals, the
 * no-script form page, and a summary the catalogue refuses.
 */
import { describe, expect, it } from 'vitest';

import type { BatchConvertReading, BatchReading } from '../batch.js';
import { renderBatchConvertPage, renderBatchPage } from '../portal.js';
import { renderBatchConvertFormPage, renderBatchFormPage } from '../studio.js';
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

describe('renderBatchConvertPage', () => {
  const converted = (fileName: string, text: string): BatchConvertReading => ({
    tenant: 'acme',
    format: 'turtle',
    variant: 'compact',
    files: [
      {
        ok: true,
        fileName,
        formatId: 'turtle',
        kind: 'graph',
        format: 'turtle',
        variant: 'compact',
        extension: 'ttl',
        mediaType: 'text/turtle',
        text,
        bytes: new TextEncoder().encode(text).length,
      },
      {
        ok: false,
        fileName: 'bad<2>.ttl',
        refusals: [{ reason: 'empty', detail: 'the file has no bytes' }],
      },
    ],
    converted: 1,
    refused: 1,
    bytes: new TextEncoder().encode(text).length,
  });

  it('prints the summary, one row per file and each artifact in a details block', () => {
    const html = renderBatchConvertPage(converted('a<1>.ttl', '<s> <p> "o" .\n'));
    expect(html).toContain('<h1>Batch convert</h1>');
    expect(html).toContain('2 file(s) to turtle (compact): 1 converted, 1 refused');
    expect(html).toContain('a&lt;1&gt;.ttl');
    expect(html).not.toContain('a<1>.ttl');
    expect(html).toContain('turtle → turtle');
    expect(html).toContain('compact · 14 byte(s) · text/turtle');
    expect(html).toContain('<summary>converted.ttl</summary>');
    expect(html).toContain('&lt;s&gt; &lt;p&gt; &quot;o&quot; .');
    expect(html).toContain('<span class="pg-badge">refused</span>');
    expect(html).toContain('empty: the file has no bytes');
    expect(html).not.toContain('<script');
  });

  it('truncates a long artifact and says how much it left out', () => {
    const long = 'x'.repeat(2500);
    const html = renderBatchConvertPage(converted('wide.ttl', long));
    expect(html).toContain('showing the first 2000 of 2500 character(s).');
    expect(html).toContain(`<pre class="pg-converted">${'x'.repeat(2000)}</pre>`);
    expect(html).not.toContain('x'.repeat(2001));
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe = {
      ...converted('a.ttl', 'x'),
      format: 'bad<x>',
    } as unknown as BatchConvertReading;
    expect(() => renderBatchConvertPage(unsafe)).toThrow(
      'portal refused the batch convert view: root.children[1].props.value',
    );
  });
});

describe('renderBatchConvertFormPage', () => {
  it('serves a no-script multi-file form with the export formats', () => {
    const html = renderBatchConvertFormPage();
    expect(html).toContain('action="/batch-convert"');
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toContain('type="file" name="file" multiple required');
    expect(html).toContain('<select name="format">');
    expect(html).toContain('<option value="turtle">turtle</option>');
    expect(html).toContain('name="variant"');
    expect(html).toContain(
      '<input type="checkbox" name="archive" value="zip"> Download one ZIP archive',
    );
    expect(html).toContain('ticking the archive box returns the converted files as one ZIP');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
    expect(html).not.toContain('<script');
  });
});
