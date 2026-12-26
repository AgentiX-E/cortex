/**
 * `ingest`: the order of the steps, the two outcomes, and every refusal that stops a bundle.
 */
import { describe, expect, it } from 'vitest';
import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  IngestionPorts,
  NormalisedChunk,
  SourceRef,
  TelemetryEvent,
} from '../spi/contracts.js';
import { ingest } from '../ingest.js';
import { createRegistry } from '../registry/registry.js';

const ref = (uri: string): SourceRef => ({ uri, tenant: 'T', workspace: 'W' });
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

function ports(text: string, extra: Partial<IngestionPorts> = {}): IngestionPorts {
  return { readSource: async () => bytesOf(text), ...extra };
}

const chunk = (
  id: string,
  span: { start: number; end: number },
  text: string,
): NormalisedChunk => ({
  id,
  kind: 'block',
  span,
  text,
});

function adapter(
  formatId: string,
  decode: (bytes: Uint8Array) => DecodeOutcome,
  confidence = 0.5,
  reported: { formatId?: string; version?: string } = {},
): AdapterEntry {
  const decoder: Decoder = {
    formatId,
    version: '1',
    capabilities: [],
    decode: () => decode(bytesOf('')),
  };
  const det: FormatDetector = {
    id: `${formatId}-detector`,
    version: '1',
    probe: () => ({
      ok: true,
      formatId: reported.formatId ?? formatId,
      version: reported.version ?? '1',
      encoding: 'utf-8',
      confidence,
    }),
  };
  return { detector: det, decoder };
}

describe('ingest success paths', () => {
  it('decodes a csv into anchored chunks and profiles the table', async () => {
    const events: TelemetryEvent[] = [];
    const outcome = await ingest(
      ref('lake/orders.csv'),
      ports('id,amount\n1,10\n2,20\n', { telemetry: { record: (event) => events.push(event) } }),
    );
    if (!outcome.ok) throw new Error('expected a bundle');
    const bundle = outcome.bundle;
    expect(bundle.formatId).toBe('csv');
    expect(bundle.formatVersion).toBe('1');
    expect(bundle.chunks.map((one) => one.id)).toEqual(['header', 'row-2', 'row-3']);
    expect(bundle.anchors).toHaveLength(3);
    expect(bundle.anchors[1]).toMatchObject({
      sourceHash: bundle.sourceHash,
      graph: 'lake/orders.csv',
      file: 'lake/orders.csv',
      span: '10:14',
    });
    expect(bundle.table?.table).toBe('orders.csv');
    expect(bundle.table?.rows).toBe(2);
    expect(bundle.table?.columns.map((column) => column.name)).toEqual(['amount', 'id']);
    expect(bundle.refusals).toEqual([]);
    expect(events.map((event) => event.kind)).toEqual(['probe', 'decode']);
    expect(events[0]?.formatId).toBe('csv');
    expect(events[1]).toMatchObject({ chunks: 3, refusals: 0 });
  });

  it('returns a markdown bundle with no table and no telemetry sink required', async () => {
    const outcome = await ingest(ref('notes.md'), ports('# Title\nbody'));
    if (!outcome.ok) throw new Error('expected a bundle');
    expect(outcome.bundle.formatId).toBe('markdown');
    expect('table' in outcome.bundle).toBe(false);
    expect(outcome.bundle.chunks).toHaveLength(1);
  });

  it('breaks a confidence tie by registration order, which the registry sorts by format', async () => {
    const registry = createRegistry([
      adapter('zeta', () => ({ chunks: [chunk('z', { start: 0, end: 1 }, 'a')], refusals: [] })),
      adapter('alpha', () => ({ chunks: [chunk('a', { start: 0, end: 1 }, 'a')], refusals: [] })),
    ]);
    const outcome = await ingest(ref('thing'), ports('a', { adapters: registry }));
    if (!outcome.ok) throw new Error('expected a bundle');
    expect(outcome.bundle.formatId).toBe('alpha');
    expect(outcome.bundle.chunks[0]?.id).toBe('a');
  });

  it('prefers the detector with the higher confidence', async () => {
    const registry = createRegistry([
      adapter(
        'alpha',
        () => ({ chunks: [chunk('a', { start: 0, end: 1 }, 'a')], refusals: [] }),
        0.4,
      ),
      adapter(
        'beta',
        () => ({ chunks: [chunk('b', { start: 0, end: 1 }, 'a')], refusals: [] }),
        0.9,
      ),
    ]);
    const outcome = await ingest(ref('thing'), ports('a', { adapters: registry }));
    if (!outcome.ok) throw new Error('expected a bundle');
    expect(outcome.bundle.formatId).toBe('beta');
  });
});

describe('ingest refusal paths', () => {
  it('refuses a read that rejects with an Error and with a non-Error value', async () => {
    const events: TelemetryEvent[] = [];
    const failed = await ingest(ref('lake/x.csv'), {
      readSource: async () => {
        throw new Error('disk gone');
      },
      telemetry: { record: (event) => events.push(event) },
    });
    expect(failed).toMatchObject({ ok: false, refusals: [{ reason: 'read-failed' }] });
    if (!failed.ok) expect(failed.refusals[0]?.detail).toContain('disk gone');
    expect(events).toEqual([{ kind: 'refusal', refusals: 1, detail: 'read-failed' }]);

    const thrown = await ingest(ref('lake/x.csv'), {
      readSource: async () => {
        throw 'plain string';
      },
    });
    expect(thrown).toMatchObject({ ok: false, refusals: [{ reason: 'read-failed' }] });
    if (!thrown.ok) expect(thrown.refusals[0]?.detail).toContain('plain string');
  });

  it('refuses an empty source', async () => {
    const outcome = await ingest(ref('lake/empty.csv'), {
      readSource: async () => new Uint8Array(),
    });
    expect(outcome).toMatchObject({ ok: false, refusals: [{ reason: 'empty' }] });
    if (!outcome.ok) expect(outcome.refusals[0]?.detail).toContain('lake/empty.csv');
  });

  it('refuses a source no detector recognised', async () => {
    const outcome = await ingest(ref('notes.txt'), ports('plain words only'));
    expect(outcome).toMatchObject({ ok: false, refusals: [{ reason: 'no-detector' }] });
    if (!outcome.ok) expect(outcome.refusals[0]?.detail).toContain('notes.txt');
  });

  it('refuses when the detected format cannot be resolved', async () => {
    const registry = createRegistry([
      adapter(
        'mine',
        () => ({ chunks: [chunk('a', { start: 0, end: 1 }, 'a')], refusals: [] }),
        0.5,
        {
          formatId: 'ghost',
          version: '9',
        },
      ),
    ]);
    const outcome = await ingest(ref('thing'), ports('a', { adapters: registry }));
    expect(outcome).toMatchObject({ ok: false, refusals: [{ reason: 'unknown-format' }] });
    if (!outcome.ok) expect(outcome.refusals[0]?.detail).toContain('ghost@9');
  });

  it('refuses a duplicate chunk id and keeps the first occurrence', async () => {
    const registry = createRegistry([
      adapter('dup', () => ({
        chunks: [
          chunk('same', { start: 0, end: 1 }, 'a'),
          chunk('same', { start: 1, end: 2 }, 'b'),
        ],
        refusals: [],
      })),
    ]);
    const outcome = await ingest(ref('thing'), ports('ab', { adapters: registry }));
    if (!outcome.ok) throw new Error('expected a bundle');
    expect(outcome.bundle.chunks).toHaveLength(1);
    expect(outcome.bundle.chunks[0]?.text).toBe('a');
    expect(outcome.bundle.refusals).toEqual([
      { reason: 'duplicate-chunk-id', detail: 'chunk id same appears more than once' },
    ]);
  });

  it('refuses a chunk whose span disagrees with its text', async () => {
    const registry = createRegistry([
      adapter('bad', () => ({
        chunks: [chunk('c', { start: 0, end: 5 }, 'ab'), chunk('ok', { start: 0, end: 1 }, 'a')],
        refusals: [],
      })),
    ]);
    const outcome = await ingest(ref('thing'), ports('ab', { adapters: registry }));
    if (!outcome.ok) throw new Error('expected a bundle');
    expect(outcome.bundle.chunks.map((one) => one.id)).toEqual(['ok']);
    expect(outcome.bundle.refusals[0]?.reason).toBe('span-text-mismatch');
  });

  it('refuses a decoder that produced nothing and gave no reason', async () => {
    const registry = createRegistry([adapter('none', () => ({ chunks: [], refusals: [] }))]);
    const outcome = await ingest(ref('in/none'), ports('a', { adapters: registry }));
    expect(outcome).toMatchObject({ ok: false, refusals: [{ reason: 'decode-failed' }] });
    if (!outcome.ok) expect(outcome.refusals[0]?.detail).toBe('none: decoder produced no chunks');
  });

  it('carries the decoder refusal when nothing survived', async () => {
    const outcome = await ingest(ref('blank.md'), ports('   \n'));
    expect(outcome).toMatchObject({ ok: false, refusals: [{ reason: 'empty' }] });
    if (!outcome.ok) expect(outcome.refusals[0]?.detail).toBe('markdown source has no content');
  });
});
