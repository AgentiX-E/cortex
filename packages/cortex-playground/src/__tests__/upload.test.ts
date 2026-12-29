import { describe, expect, it } from 'vitest';

import {
  readUpload,
  renderUploadPage,
  uploadComponent,
  validateComponent,
  type TreeNode,
  type UploadReading,
} from '../index.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

function textsOf(node: TreeNode): string[] {
  const out: string[] = [];
  if (node.props !== undefined) {
    for (const value of Object.values(node.props)) out.push(String(value));
  }
  for (const child of node.children ?? []) out.push(...textsOf(child));
  return out;
}

describe('readUpload', () => {
  it('reads a markdown upload into a block-counted, refusal-free reading', async () => {
    const reading = await readUpload('notes.md', bytesOf('# Title\n\nSome body text.\n'));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.fileName).toBe('notes.md');
    expect(reading.formatId).toBe('markdown');
    expect(reading.formatVersion.length).toBeGreaterThan(0);
    expect(reading.sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(reading.chunks).toBeGreaterThan(0);
    expect(reading.anchors).toBe(reading.chunks);
    expect(reading.kinds).toEqual([{ kind: 'block', count: reading.chunks }]);
    expect(reading.refusals).toEqual([]);
    expect(reading.table).toBeUndefined();
  });

  it('summarises a table by rows, columns and column kinds in catalogue order', async () => {
    const reading = await readUpload(
      'people.csv',
      bytesOf('name,city,age,joined,active\nAda,London,36,2024-01-02,true\n'),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('csv');
    expect(reading.kinds).toEqual([
      { kind: 'block', count: 1 },
      { kind: 'row', count: 1 },
    ]);
    expect(reading.table).toEqual({
      rows: 1,
      columns: 5,
      columnKinds: [
        { kind: 'numeric', count: 1 },
        { kind: 'boolean', count: 1 },
        { kind: 'date', count: 1 },
        { kind: 'text', count: 2 },
      ],
    });
  });

  it('keeps a decoded bundle whose one broken row was refused, with the refusal attached', async () => {
    const reading = await readUpload('broken.csv', bytesOf('a,b\n1,2\n3\n4,5\n'));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.chunks).toBe(3);
    expect(reading.refusals).toHaveLength(1);
    expect(reading.refusals[0]?.reason).toBe('decode-failed');
    expect(reading.refusals[0]?.detail).toContain('line 3');
    expect(reading.table).toEqual({
      rows: 2,
      columns: 2,
      columnKinds: [{ kind: 'numeric', count: 2 }],
    });
  });

  it('returns a rejected reading for empty bytes instead of throwing', async () => {
    const reading = await readUpload('empty.md', new Uint8Array());
    expect(reading.ok).toBe(false);
    expect(reading.fileName).toBe('empty.md');
    expect(reading.refusals.map((refusal) => refusal.reason)).toEqual(['empty']);
  });

  it('returns a rejected reading when no detector recognises the bytes', async () => {
    const reading = await readUpload('blob.bin', Uint8Array.from([0, 1, 2, 3, 255]));
    expect(reading.ok).toBe(false);
    expect(reading.refusals.map((refusal) => refusal.reason)).toEqual(['no-detector']);
  });

  it('throws for a blank file name, a non-string file name and a non-Uint8Array body', async () => {
    await expect(readUpload('  ', bytesOf('x'))).rejects.toThrow(/non-blank file name/);
    await expect(readUpload(42 as unknown as string, bytesOf('x'))).rejects.toThrow(
      /non-blank file name/,
    );
    await expect(readUpload('a.md', 'not bytes' as unknown as Uint8Array)).rejects.toThrow(
      /Uint8Array/,
    );
  });
});

describe('uploadComponent', () => {
  it('builds a catalogue-valid tree of metrics and badges for an accepted tabular reading', async () => {
    const reading = await readUpload(
      'people.csv',
      bytesOf('name,city,age,joined,active\nAda,London,36,2024-01-02,true\n'),
    );
    const tree = uploadComponent(reading);
    expect(validateComponent(tree)).toEqual({ ok: true });
    const texts = textsOf(tree);
    expect(texts).toContain('Extraction');
    expect(texts).toContain('csv');
    expect(texts).toContain('table rows');
    expect(texts).toContain('1');
    expect(texts).toContain('table columns');
    expect(texts).toContain('5');
    expect(texts).toContain('numeric column ×1');
    expect(texts).toContain('text column ×2');
    expect(texts).toContain('block ×1');
    expect(texts).toContain('row ×1');
    expect(texts).toContain('no refusals');
  });

  it('names each refusal as a gap badge on a partially refused upload', async () => {
    const reading = await readUpload('broken.csv', bytesOf('a,b\n1,2\n3\n'));
    const tree = uploadComponent(reading);
    expect(validateComponent(tree)).toEqual({ ok: true });
    const badges = (tree.children ?? []).filter((child) => child.kind === 'badge');
    expect(badges.map((badge) => badge.props?.['tone'])).toEqual([
      'instrument',
      'instrument',
      'instrument',
      'gap',
    ]);
    expect(badges[2]?.props?.['text']).toBe('numeric column ×2');
    expect(badges[3]?.props?.['text']).toBe('refused: decode-failed');
    expect(textsOf(tree)).not.toContain('no refusals');
  });

  it('marks a rejected reading as refused with one badge per refusal', async () => {
    const reading = await readUpload('empty.md', new Uint8Array());
    const tree = uploadComponent(reading);
    expect(validateComponent(tree)).toEqual({ ok: true });
    const badges = (tree.children ?? []).filter((child) => child.kind === 'badge');
    expect(badges.map((badge) => badge.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: empty', tone: 'gap' },
    ]);
  });

  it('omits the table metrics for a reading with no table', async () => {
    const reading = await readUpload('notes.md', bytesOf('# Heading\n\ntext\n'));
    const texts = textsOf(uploadComponent(reading));
    expect(texts).toContain('format');
    expect(texts).not.toContain('table rows');
  });
});

describe('renderUploadPage', () => {
  it('renders an accepted reading as a denying-CSP page with escaped file name', async () => {
    const reading = await readUpload('notes & <x>.md', bytesOf('# Heading\n\ntext\n'));
    const html = renderUploadPage(reading);
    expect(html.startsWith('<!doctype html>\n')).toBe(true);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain(
      '<title>Cortex playground — extraction: notes &amp; &lt;x&gt;.md</title>',
    );
    expect(html).toContain('<p class="pg-file">notes &amp; &lt;x&gt;.md</p>');
    expect(html).toContain('Extraction');
    expect(html).toContain('accepted as markdown');
    expect(html).not.toContain('<script');
  });

  it('renders a rejected reading with its refusal count', async () => {
    const reading = await readUpload('empty.md', new Uint8Array());
    const html = renderUploadPage(reading);
    expect(html).toContain('refused with 1 refusal(s)');
    expect(html).toContain('refused: empty');
  });

  it('throws instead of printing a page around a hand-built reading with markup', () => {
    const reading: UploadReading = {
      ok: true,
      fileName: 'x.csv',
      tenant: 'portal',
      formatId: '<script>',
      formatVersion: '1',
      sourceHash: 'a'.repeat(64),
      chunks: 1,
      anchors: 1,
      kinds: [],
      refusals: [],
    };
    expect(() => renderUploadPage(reading)).toThrow(
      /portal refused the extraction view: root\.children\[0\]\.props\.value/,
    );
  });
});
