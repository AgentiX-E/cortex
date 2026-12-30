import { describe, expect, it } from 'vitest';
import {
  createCortexTelemetry,
  type LogRecord,
  type MetricRecord,
  type SpanRecord,
} from '@agentix-e/cortex-core/observability';
import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  IngestionPorts,
  NormalisedChunk,
  Refusal,
  SourceRef,
} from '../spi/contracts.js';
import { ingest } from '../ingest.js';
import { createRegistry } from '../registry/registry.js';

const ref = (uri: string, kind?: string): SourceRef => ({
  uri,
  tenant: 'T',
  workspace: 'W',
  ...(kind === undefined ? {} : { kind }),
});
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

function recorder() {
  const spans: SpanRecord[] = [];
  const metrics: MetricRecord[] = [];
  const logs: LogRecord[] = [];
  const observer = createCortexTelemetry({
    sink: {
      span: (record) => void spans.push(record),
      metric: (record) => void metrics.push(record),
      log: (record) => void logs.push(record),
    },
    attributes: { 'tenant.id': 'acme' },
    clock: () => 100,
    random: () => 0.25,
  });
  return { spans, metrics, logs, observer };
}

const chunk = (
  id: string,
  span: { start: number; end: number },
  text: string,
): NormalisedChunk => ({ id, kind: 'block', span, text });

function adapter(
  formatId: string,
  outcome: () => DecodeOutcome,
  reported: { formatId?: string; version?: string } = {},
): AdapterEntry {
  const decoder: Decoder = {
    formatId,
    version: '1',
    capabilities: [],
    decode: outcome,
  };
  const det: FormatDetector = {
    id: `${formatId}-detector`,
    version: '1',
    probe: () => ({
      ok: true,
      formatId: reported.formatId ?? formatId,
      version: reported.version ?? '1',
      encoding: 'utf-8',
      confidence: 0.5,
    }),
  };
  return { detector: det, decoder };
}

function portsFor(text: string, extra: Partial<IngestionPorts> = {}): IngestionPorts {
  return { readSource: async () => bytesOf(text), ...extra };
}

describe('ingest observer spans and metrics', () => {
  it('emits the root span with probe, decode, anchor and profile children for a table source', async () => {
    const { spans, metrics, logs, observer } = recorder();
    const outcome = await ingest(
      ref('lake/orders.csv', 'lake'),
      portsFor('id,amount\n1,10\n2,20\n', { observer }),
    );
    expect(outcome.ok).toBe(true);
    expect(spans.map((span) => span.name).sort()).toEqual([
      'cortex.ingest.anchor',
      'cortex.ingest.decode',
      'cortex.ingest.probe',
      'cortex.ingest.profile',
      'cortex.ingest.source',
    ]);
    const byName = (name: string) => spans.find((span) => span.name === name)!;
    const root = byName('cortex.ingest.source');
    const probe = byName('cortex.ingest.probe');
    const decode = byName('cortex.ingest.decode');
    const anchor = byName('cortex.ingest.anchor');
    const profile = byName('cortex.ingest.profile');
    expect(root!.kind).toBe('consumer');
    expect(root!.context.traceId).toBe(probe!.context.traceId);
    expect(root!.attributes).toMatchObject({
      'tenant.id': 'acme',
      'source.kind': 'lake',
      'cortex.ingest.bytes': 20,
      'format.id': 'csv',
      'cortex.outcome': 'ok',
    });
    for (const child of [probe!, decode!, anchor!, profile!]) {
      expect(child.parentSpanId).toBe(root!.context.spanId);
    }
    expect(probe!.attributes).toMatchObject({ 'format.id': 'csv', 'cortex.outcome': 'ok' });
    expect(decode!.attributes).toMatchObject({
      'format.id': 'csv',
      chunks: 3,
      refusals: 0,
      'cortex.outcome': 'ok',
    });
    expect(anchor!.attributes).toMatchObject({
      'format.id': 'csv',
      candidates: 3,
      chunks: 3,
      refusals: 0,
      'cortex.outcome': 'ok',
    });
    expect(profile!.attributes).toMatchObject({
      'format.id': 'csv',
      rows: 2,
      columns: 2,
      'cortex.outcome': 'ok',
    });
    expect(metrics).toHaveLength(1);
    expect(metrics[0]).toMatchObject({
      name: 'cortex.ingestion.chunks',
      instrument: 'counter',
      value: 3,
      unit: '{chunk}',
      attributes: { 'tenant.id': 'acme', 'format.id': 'csv' },
    });
    expect(logs).toEqual([]);
  });

  it('omits the profile span for a non-table source and defaults the source kind', async () => {
    const { spans, metrics, observer } = recorder();
    const outcome = await ingest(ref('notes.md'), portsFor('# Title\nbody', { observer }));
    expect(outcome.ok).toBe(true);
    expect(spans.map((span) => span.name).sort()).toEqual([
      'cortex.ingest.anchor',
      'cortex.ingest.decode',
      'cortex.ingest.probe',
      'cortex.ingest.source',
    ]);
    expect(
      spans.find((span) => span.name === 'cortex.ingest.source')!.attributes['source.kind'],
    ).toBe('unknown');
    expect(metrics.map((metric) => metric.name)).toEqual(['cortex.ingestion.chunks']);
  });

  it('counts refusals by closed reason and aggregates repeated reasons', async () => {
    const { spans, metrics, observer } = recorder();
    const registry = createRegistry([
      adapter('dup', () => ({
        chunks: [
          chunk('c', { start: 0, end: 1 }, 'a'),
          chunk('c', { start: 1, end: 2 }, 'x'),
          chunk('m', { start: 0, end: 5 }, 'ab'),
        ],
        refusals: [
          { reason: 'invalid-entry', detail: 'first' },
          { reason: 'invalid-entry', detail: 'second' },
        ],
      })),
    ]);
    const outcome = await ingest(ref('thing'), portsFor('ab', { adapters: registry, observer }));
    if (!outcome.ok) throw new Error('expected a bundle');
    expect(outcome.bundle.refusals).toHaveLength(4);
    const refusals = metrics.filter((metric) => metric.name === 'cortex.ingestion.refusals');
    expect(
      refusals.map((metric) => [metric.attributes['cortex.refusal.reason'], metric.value]),
    ).toEqual([
      ['invalid-entry', 2],
      ['duplicate-chunk-id', 1],
      ['span-text-mismatch', 1],
    ]);
    for (const metric of refusals) {
      expect(metric.attributes['format.id']).toBe('dup');
      expect(metric.unit).toBe('{refusal}');
    }
    const anchor = spans.find((span) => span.name === 'cortex.ingest.anchor')!;
    expect(anchor.attributes).toMatchObject({ chunks: 1, refusals: 4, 'cortex.outcome': 'ok' });
  });

  it('marks a read failure and an empty source as refused without a format', async () => {
    const readFailed = recorder();
    const failed = await ingest(ref('lake/x.csv'), {
      readSource: async () => {
        throw new Error('disk gone');
      },
      observer: readFailed.observer,
    });
    expect(failed).toMatchObject({ ok: false, refusals: [{ reason: 'read-failed' }] });
    expect(readFailed.spans.map((span) => span.name)).toEqual(['cortex.ingest.source']);
    expect(readFailed.spans[0]!).toMatchObject({
      status: 'error',
      statusReason: 'read-failed',
    });
    expect(readFailed.spans[0]!.attributes).toMatchObject({
      'cortex.outcome': 'refused',
      'cortex.refusal.reason': 'read-failed',
    });
    expect(readFailed.metrics).toHaveLength(1);
    expect(readFailed.metrics[0]!.name).toBe('cortex.ingestion.refusals');
    expect(readFailed.metrics[0]!.attributes).toEqual({
      'tenant.id': 'acme',
      'cortex.refusal.reason': 'read-failed',
    });

    const empty = recorder();
    const outcome = await ingest(ref('lake/empty.csv'), {
      readSource: async () => new Uint8Array(),
      observer: empty.observer,
    });
    expect(outcome).toMatchObject({ ok: false, refusals: [{ reason: 'empty' }] });
    expect(empty.spans[0]!).toMatchObject({ status: 'error', statusReason: 'empty' });
    expect(empty.metrics[0]!.attributes['cortex.refusal.reason']).toBe('empty');
  });

  it('marks an unrecognised source in the probe span', async () => {
    const { spans, metrics, observer } = recorder();
    const outcome = await ingest(ref('notes.txt'), portsFor('plain words only', { observer }));
    expect(outcome).toMatchObject({ ok: false, refusals: [{ reason: 'no-detector' }] });
    expect(spans.map((span) => span.name).sort()).toEqual([
      'cortex.ingest.probe',
      'cortex.ingest.source',
    ]);
    const probe = spans.find((span) => span.name === 'cortex.ingest.probe')!;
    const root = spans.find((span) => span.name === 'cortex.ingest.source')!;
    expect(probe).toMatchObject({ status: 'error', statusReason: 'no-detector' });
    expect(probe.attributes).toMatchObject({
      'cortex.outcome': 'refused',
      'cortex.refusal.reason': 'no-detector',
      'error.type': 'no-detector',
    });
    expect(root.attributes['cortex.outcome']).toBe('refused');
    expect(metrics[0]!.attributes['cortex.refusal.reason']).toBe('no-detector');
  });

  it('records the detected format when resolution fails', async () => {
    const { spans, metrics, observer } = recorder();
    const registry = createRegistry([
      adapter('mine', () => ({ chunks: [chunk('a', { start: 0, end: 1 }, 'a')], refusals: [] }), {
        formatId: 'ghost',
        version: '9',
      }),
    ]);
    const outcome = await ingest(ref('thing'), portsFor('a', { adapters: registry, observer }));
    expect(outcome).toMatchObject({ ok: false, refusals: [{ reason: 'unknown-format' }] });
    const probe = spans.find((span) => span.name === 'cortex.ingest.probe')!;
    expect(probe.status).toBe('error');
    expect(probe.attributes).toMatchObject({
      'format.id': 'ghost',
      'cortex.refusal.reason': 'unknown-format',
      'error.type': 'unknown-format',
    });
    expect(metrics[0]!.attributes).toEqual({
      'tenant.id': 'acme',
      'cortex.refusal.reason': 'unknown-format',
      'format.id': 'ghost',
    });
    expect(spans.some((span) => span.name === 'cortex.ingest.decode')).toBe(false);
  });

  it('records a decoder that produced nothing, with and without its own refusals', async () => {
    const silent = recorder();
    const silentRegistry = createRegistry([adapter('none', () => ({ chunks: [], refusals: [] }))]);
    const silentOutcome = await ingest(
      ref('in/none'),
      portsFor('a', { adapters: silentRegistry, observer: silent.observer }),
    );
    expect(silentOutcome).toMatchObject({ ok: false, refusals: [{ reason: 'decode-failed' }] });
    expect(
      silent.spans.find((span) => span.name === 'cortex.ingest.source')!.attributes,
    ).toMatchObject({
      'cortex.outcome': 'refused',
      'cortex.refusal.reason': 'decode-failed',
    });
    const silentRefusals = silent.metrics.filter(
      (metric) => metric.name === 'cortex.ingestion.refusals',
    );
    expect(silentRefusals).toHaveLength(1);
    expect(silentRefusals[0]!.attributes['format.id']).toBe('none');

    const explained = recorder();
    const refusal: Refusal = { reason: 'decode-failed', detail: 'bad bytes' };
    const explainedRegistry = createRegistry([
      adapter('none', () => ({ chunks: [], refusals: [refusal] })),
    ]);
    const explainedOutcome = await ingest(
      ref('in/none'),
      portsFor('a', { adapters: explainedRegistry, observer: explained.observer }),
    );
    expect(explainedOutcome).toMatchObject({ ok: false, refusals: [refusal] });
    expect(
      explained.metrics.filter((metric) => metric.name === 'cortex.ingestion.refusals')[0]!
        .attributes['cortex.refusal.reason'],
    ).toBe('decode-failed');
  });

  it('leaves the legacy sink events untouched when an observer is attached', async () => {
    const { observer } = recorder();
    const events: string[] = [];
    await ingest(
      ref('lake/orders.csv', 'lake'),
      portsFor('id,amount\n1,10\n2,20\n', {
        observer,
        telemetry: { record: (event) => void events.push(event.kind) },
      }),
    );
    expect(events).toEqual(['probe', 'decode']);
  });
});
