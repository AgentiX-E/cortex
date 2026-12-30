/**
 * The bounded telemetry buffer, its pure filter/aggregation helpers, the no-script page and the
 * two HTTP routes that expose a host-injected buffer.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import type { CortexAttributes } from '@agentix-e/cortex-core/observability';

import {
  DEFAULT_OBSERVABILITY_CAPACITY,
  OBSERVABILITY_SIGNALS,
  aggregateMetrics,
  createObservabilityBuffer,
  filterSnapshot,
} from '../observability.js';
import {
  observabilityFilterOf,
  observabilityQueryOf,
  renderObservabilityPage,
} from '../observability-view.js';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'observability-test-key';

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'write value gate',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

const roots: string[] = [];
const servers: RunningPlayground[] = [];

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

function clock(): () => number {
  let tick = 0;
  return () => ++tick;
}

function emit(telemetry: ReturnType<typeof createObservabilityBuffer>['telemetry']): void {
  const span = telemetry.startSpan({
    name: 'cortex.memory.answer',
    kind: 'internal',
    scope: { attributes: { 'tenant.id': 'acme' } },
    attributes: { 'cortex.route': 'flat' },
  });
  span.setStatus('ok');
  span.end();
  telemetry.recordMetric({
    name: 'cortex.retrieval.items',
    instrument: 'histogram',
    value: 3,
    unit: '{item}',
    attributes: { 'cortex.stage': 'delivered' },
    scope: { attributes: { 'tenant.id': 'acme' } },
  });
  telemetry.recordLog({
    severity: 'warn',
    body: 'validation failed: scope',
    attributes: { 'cortex.validation.surface': 'scope' },
    scope: { attributes: { 'tenant.id': 'acme' } },
  });
}

describe('the bounded observability buffer', () => {
  it('rejects a capacity that is not a positive integer', () => {
    expect(() => createObservabilityBuffer({ capacity: 0 })).toThrow(/positive integer/);
    expect(() => createObservabilityBuffer({ capacity: 1.5 })).toThrow(/positive integer/);
    expect(() => createObservabilityBuffer({ capacity: Number.NaN })).toThrow(/positive integer/);
  });

  it('records every signal in arrival order and defaults its capacity', () => {
    const buffer = createObservabilityBuffer({
      clock: clock(),
      random: () => 0.25,
      attributes: { 'service.name': 'playground' },
    });
    expect(buffer.snapshot().capacity).toBe(DEFAULT_OBSERVABILITY_CAPACITY);
    expect(buffer.capacity).toBe(DEFAULT_OBSERVABILITY_CAPACITY);
    emit(buffer.telemetry);
    const snapshot = buffer.snapshot();
    expect(snapshot.capacity).toBe(DEFAULT_OBSERVABILITY_CAPACITY);
    expect(snapshot.spans.map((row) => row.name)).toEqual(['cortex.memory.answer']);
    expect(snapshot.metrics.map((row) => row.name)).toEqual(['cortex.retrieval.items']);
    expect(snapshot.logs.map((row) => row.body)).toEqual(['validation failed: scope']);
    expect(snapshot.dropped).toEqual({ spans: 0, metrics: 0, logs: 0 });
    // Records are frozen by the core contract, so a reader cannot mutate the buffer through them.
    expect(Object.isFrozen(snapshot.spans[0])).toBe(true);
  });

  it('keeps only the newest records per signal and counts what it evicted', () => {
    const buffer = createObservabilityBuffer({ capacity: 1, clock: clock(), random: () => 0.5 });
    const first = buffer.telemetry.startSpan({ name: 'first' });
    first.end();
    const second = buffer.telemetry.startSpan({ name: 'second' });
    second.end();
    buffer.telemetry.recordMetric({
      name: 'm',
      instrument: 'counter',
      value: 1,
      unit: '{x}',
      attributes: {},
    });
    buffer.telemetry.recordLog({ severity: 'info', body: 'one', attributes: {} });
    const snapshot = buffer.snapshot();
    expect(snapshot.spans.map((row) => row.name)).toEqual(['second']);
    expect(snapshot.metrics).toHaveLength(1);
    expect(snapshot.logs.map((row) => row.body)).toEqual(['one']);
    expect(snapshot.dropped).toEqual({ spans: 1, metrics: 0, logs: 0 });
  });

  it('clears records and dropped counters', () => {
    const buffer = createObservabilityBuffer({ capacity: 2, clock: clock(), random: () => 0.5 });
    emit(buffer.telemetry);
    emit(buffer.telemetry);
    emit(buffer.telemetry);
    expect(buffer.snapshot().dropped.spans).toBe(1);
    buffer.clear();
    expect(buffer.snapshot()).toEqual({
      capacity: 2,
      spans: [],
      metrics: [],
      logs: [],
      dropped: { spans: 0, metrics: 0, logs: 0 },
    });
  });

  it('exposes the signals as a frozen list of three families', () => {
    expect(OBSERVABILITY_SIGNALS).toEqual(['spans', 'metrics', 'logs']);
    expect(Object.isFrozen(OBSERVABILITY_SIGNALS)).toBe(true);
  });
});

describe('filtering a snapshot', () => {
  it('narrows by signal, name, dimension and span status without mutating the source', () => {
    const buffer = createObservabilityBuffer({ capacity: 8, clock: clock(), random: () => 0.5 });
    emit(buffer.telemetry);
    const snapshot = buffer.snapshot();
    expect(filterSnapshot(snapshot, { signal: 'spans' }).metrics).toEqual([]);
    expect(filterSnapshot(snapshot, { signal: 'logs' }).logs).toHaveLength(1);
    expect(filterSnapshot(snapshot, { name: 'cortex.memory.answer' }).spans).toHaveLength(1);
    expect(filterSnapshot(snapshot, { name: 'validation failed: scope' }).logs).toHaveLength(1);
    expect(filterSnapshot(snapshot, { key: 'tenant.id', value: 'acme' }).metrics).toHaveLength(1);
    expect(filterSnapshot(snapshot, { key: 'tenant.id', value: 'other' }).metrics).toHaveLength(0);
    expect(filterSnapshot(snapshot, { key: 'cortex.route' }).spans).toHaveLength(1);
    expect(filterSnapshot(snapshot, { key: 'cortex.route', value: 'flat' }).spans).toHaveLength(1);
    expect(filterSnapshot(snapshot, { status: 'error' }).spans).toHaveLength(0);
    expect(filterSnapshot(snapshot, { status: 'ok' }).spans).toHaveLength(1);
    expect(filterSnapshot(snapshot, { key: 'absent' }).spans).toHaveLength(0);
    expect(filterSnapshot(snapshot, { key: 'cortex.stage', value: 'delivered' }).logs).toEqual([]);
    expect(snapshot.spans).toHaveLength(1);
  });

  it('matches numeric attribute values by their text form and compares both query sides', () => {
    const buffer = createObservabilityBuffer({ capacity: 8, clock: clock(), random: () => 0.5 });
    buffer.telemetry.recordMetric({
      name: 'cortex.llm.tokens',
      instrument: 'counter',
      value: 10,
      unit: '{token}',
      attributes: { 'cortex.attempt': 2 },
    });
    const snapshot = buffer.snapshot();
    expect(filterSnapshot(snapshot, { key: 'cortex.attempt', value: '2' }).metrics).toHaveLength(1);
    expect(filterSnapshot(snapshot, { key: 'cortex.attempt', value: '3' }).metrics).toHaveLength(0);
  });

  it('treats empty filter fields and an unknown signal as no restriction', () => {
    const buffer = createObservabilityBuffer({ capacity: 8, clock: clock(), random: () => 0.5 });
    emit(buffer.telemetry);
    const snapshot = buffer.snapshot();
    const filtered = filterSnapshot(snapshot, {
      signal: undefined,
      name: '',
      key: '',
      value: '',
      status: '',
    });
    expect(filtered.spans).toHaveLength(1);
    expect(filtered.metrics).toHaveLength(1);
    expect(filtered.logs).toHaveLength(1);
  });

  it('parses a query string and ignores unknown signal names', () => {
    const query = observabilityQueryOf(
      new URLSearchParams({
        signal: 'metrics',
        name: 'm',
        key: 'k',
        value: 'v',
        status: 'error',
        agg: 'm',
        group: 'k',
      }),
    );
    expect(query).toEqual({
      signal: 'metrics',
      name: 'm',
      key: 'k',
      value: 'v',
      status: 'error',
      agg: 'm',
      group: 'k',
    });
    expect(observabilityQueryOf(new URLSearchParams('signal=bogus'))).toEqual({
      signal: 'bogus',
    });
    expect(observabilityQueryOf(new URLSearchParams('name=&signal='))).toEqual({});
    const filter = observabilityFilterOf({ signal: 'bogus' });
    expect(filter.signal).toBeUndefined();
    expect(observabilityFilterOf({ signal: 'spans' }).signal).toBe('spans');
    expect(observabilityFilterOf({})).toEqual({});
    expect(
      observabilityFilterOf({
        signal: 'spans',
        name: 'n',
        key: 'k',
        value: 'v',
        status: 'ok',
      }),
    ).toEqual({ signal: 'spans', name: 'n', key: 'k', value: 'v', status: 'ok' });
  });
});

describe('aggregating metrics', () => {
  function record(
    value: number,
    attributes: CortexAttributes = {},
    name = 'cortex.llm.tokens',
  ): Parameters<typeof aggregateMetrics>[0][number] {
    return {
      name,
      instrument: 'counter',
      value,
      unit: '{token}',
      attributes,
      scope: { attributes: { 'tenant.id': 'acme' } },
    };
  }

  it('groups by a dimension key and sorts the rows', () => {
    const rows = aggregateMetrics(
      [
        record(2, { 'cortex.route': 'temporal' }),
        record(5, { 'cortex.route': 'zeta' }),
        record(3, { 'cortex.route': 'flat' }),
      ],
      { name: 'cortex.llm.tokens', key: 'cortex.route' },
    );
    expect(rows).toEqual([
      { group: 'flat', count: 1, sum: 3, min: 3, max: 3 },
      { group: 'temporal', count: 1, sum: 2, min: 2, max: 2 },
      { group: 'zeta', count: 1, sum: 5, min: 5, max: 5 },
    ]);
  });

  it('falls back to scope host dimensions and skips records without the key', () => {
    const full = record(8, {});
    const unscoped = {
      name: full.name,
      instrument: full.instrument,
      value: full.value,
      unit: full.unit,
      attributes: full.attributes,
    };
    const rows = aggregateMetrics([record(1, {}), record(4, { 'tenant.id': 'other' }), unscoped], {
      key: 'tenant.id',
    });
    expect(rows).toEqual([
      { group: 'acme', count: 1, sum: 1, min: 1, max: 1 },
      { group: 'other', count: 1, sum: 4, min: 4, max: 4 },
    ]);
  });

  it('returns one all row when neither name nor key is given, and filters by name', () => {
    const rows = aggregateMetrics([record(1), record(2), record(9, {}, 'other')]);
    expect(rows).toEqual([{ group: 'all', count: 3, sum: 12, min: 1, max: 9 }]);
    expect(aggregateMetrics([record(1), record(9, {}, 'other')], { name: 'other' })).toEqual([
      { group: 'other', count: 1, sum: 9, min: 9, max: 9 },
    ]);
    expect(aggregateMetrics([], {})).toEqual([]);
  });
});

describe('the no-script observation page', () => {
  it('renders empty states and the buffer summary', () => {
    const buffer = createObservabilityBuffer({ capacity: 4 });
    const snapshot = buffer.snapshot();
    const html = renderObservabilityPage(snapshot, snapshot);
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain('No spans recorded.');
    expect(html).toContain('No metric observations.');
    expect(html).toContain('No log records.');
    expect(html).toContain('No metrics recorded.');
    expect(html).toContain('Capacity per signal: 4.');
    expect(html).toContain('href="/api/observability"');
  });

  it('renders tables, escapes text, and prints the aggregated and per-metric views', () => {
    const buffer = createObservabilityBuffer({ capacity: 8, clock: clock(), random: () => 0.5 });
    emit(buffer.telemetry);
    buffer.telemetry.recordMetric({
      name: 'cortex.abstentions',
      instrument: 'counter',
      value: 1,
      unit: '{abstention}',
      attributes: {},
    });
    buffer.telemetry.recordLog({ severity: 'info', body: 'no dimensions', attributes: {} });
    const bare = buffer.telemetry.startSpan({ name: 'bare.span' });
    bare.end();
    const snapshot = buffer.snapshot();
    const html = renderObservabilityPage(snapshot, snapshot, {
      agg: 'cortex.retrieval.items',
      group: 'cortex.stage',
    });
    expect(html).toContain('<td>—</td>');
    expect(
      renderObservabilityPage(snapshot, snapshot, { agg: 'cortex.retrieval.items' }),
    ).toContain('<td>cortex.retrieval.items</td><td>1</td><td>3</td><td>3</td><td>3</td>');
    expect(html).toContain('cortex.memory.answer');
    expect(html).toContain('cortex.retrieval.items');
    expect(html).toContain('validation failed: scope');
    expect(html).toContain('cortex.route=flat');
    expect(html).toContain('<td>delivered</td><td>1</td><td>3</td><td>3</td><td>3</td>');
    const perMetric = renderObservabilityPage(snapshot, snapshot);
    expect(perMetric).toContain('<td>cortex.retrieval.items</td><td>1</td><td>3</td>');
    const escaped = renderObservabilityPage(snapshot, snapshot, {
      agg: 'nope',
      name: '"><script>alert(1)</script>',
      signal: 'spans',
    });
    expect(escaped).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(escaped).not.toContain('<script>alert(1)</script>');
    expect(escaped).toContain('No metric matches that aggregation.');
  });
});

describe('the observability routes', () => {
  it('serves the injected buffer as HTML and JSON', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cortex-observability-'));
    roots.push(root);
    const observability = createObservabilityBuffer({
      capacity: 16,
      clock: clock(),
      random: () => 0.5,
    });
    emit(observability.telemetry);
    const server = await startPlaygroundServer({
      tiles: [tile()],
      approvalKey: KEY,
      store: openQueueFile(join(root, 'queue.json')),
      observability,
    });
    servers.push(server);

    const page = await fetch(`${server.url}/observability?signal=spans&name=cortex.memory.answer`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    const html = await page.text();
    expect(html).toContain('Cortex playground — observability');
    expect(html).toContain('cortex.memory.answer');

    const api = await fetch(`${server.url}/api/observability`);
    expect(api.status).toBe(200);
    const body = (await api.json()) as {
      capacity: number;
      spans: { name: string }[];
      metrics: { name: string }[];
      logs: { body: string }[];
    };
    expect(body.capacity).toBe(16);
    expect(body.spans.map((row) => row.name)).toEqual(['cortex.memory.answer']);
    expect(body.metrics).toHaveLength(1);
    expect(body.logs).toHaveLength(1);
  });

  it('answers the routes with an empty buffer when the server was not given one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cortex-observability-empty-'));
    roots.push(root);
    const server = await startPlaygroundServer({
      tiles: [tile()],
      approvalKey: KEY,
      store: openQueueFile(join(root, 'queue.json')),
    });
    servers.push(server);
    const page = await fetch(`${server.url}/observability`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('No spans recorded.');
    const api = await fetch(`${server.url}/api/observability`);
    expect(await api.json()).toEqual({
      capacity: DEFAULT_OBSERVABILITY_CAPACITY,
      spans: [],
      metrics: [],
      logs: [],
      dropped: { spans: 0, metrics: 0, logs: 0 },
    });
    const studio = await fetch(`${server.url}/studio`);
    expect(await studio.text()).toContain('<a href="/observability">Observability</a>');
  });
});
