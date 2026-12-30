import { describe, expect, it } from 'vitest';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import type { Attributes } from '@opentelemetry/api';
import {
  MeterProvider,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import {
  LoggerProvider,
  SimpleLogRecordProcessor,
  InMemoryLogRecordExporter,
} from '@opentelemetry/sdk-logs';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import type { LogRecord, MetricRecord, TelemetryValue } from '@agentix-e/cortex-core/observability';
import {
  createOtelTelemetry,
  type OtelLoggerLike,
  type OtelMeterLike,
  type OtelSpanLike,
} from '../index.js';

function traceProvider() {
  const exporter = new InMemorySpanExporter();
  // SDK 2.x takes processors in the provider configuration; `addSpanProcessor` was removed.
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });
  return { exporter, tracer: provider.getTracer('cortex-test') };
}

function meterProvider() {
  const exporter = new InMemoryMetricExporter(1);
  const reader = new PeriodicExportingMetricReader({
    exporter,
    exportIntervalMillis: 60_000,
  });
  const provider = new MeterProvider({ readers: [reader] });
  return { exporter, provider, meter: provider.getMeter('cortex-test') };
}

function loggerProvider() {
  const exporter = new InMemoryLogRecordExporter();
  const provider = new LoggerProvider({
    processors: [new SimpleLogRecordProcessor({ exporter })],
  });
  return { exporter, logger: provider.getLogger('cortex-test') };
}

function flakySpan(record: string[]): OtelSpanLike {
  const context = { traceId: 'f'.repeat(32), spanId: '1'.repeat(16), traceFlags: 1 };
  return {
    spanContext: () => context,
    setAttribute: () => {
      record.push('setAttribute');
      throw new Error('attr down');
    },
    addEvent: () => {
      record.push('addEvent');
      throw new Error('event down');
    },
    setStatus: () => {
      record.push('setStatus');
      throw new Error('status down');
    },
    end: () => {
      record.push('end');
      throw new Error('end down');
    },
  };
}

function metricRecord(overrides: Partial<MetricRecord> = {}): MetricRecord {
  return {
    name: 'cortex.validation.failures',
    instrument: 'counter',
    value: 1,
    unit: '{failure}',
    attributes: { 'cortex.validation.surface': 'shacl' },
    ...overrides,
  };
}

describe('createOtelTelemetry spans', () => {
  it('exports a live span with parent identity, kind, dimensions, events and status', () => {
    const { exporter, tracer } = traceProvider();
    const telemetry = createOtelTelemetry({
      tracer,
      resource: { 'service.name': 'memory-api' },
    });
    const parent = {
      traceId: '0'.repeat(31) + '1',
      spanId: 'a'.repeat(16),
      traceFlags: 1,
    };
    const span = telemetry.startSpan({
      name: 'cortex.memory.answer',
      kind: 'server',
      scope: {
        parent,
        attributes: { 'tenant.id': 'acme', 'cortex.route': 'forged', 'bad key': 'x' },
      },
      attributes: { 'cortex.route': 'hybrid' },
    });
    expect(span.context.traceId).toBe(parent.traceId);
    expect(span.context.spanId).toMatch(/^[0-9a-f]{16}$/);
    span.setAttribute('cortex.outcome', 'ok');
    span.addEvent('retrieval.done', { 'cortex.route': 'hybrid' });
    span.addEvent('bare');
    span.setStatus('ok');
    span.end();
    span.end();
    span.setAttribute('after.end', 'ignored');
    span.addEvent('after.end');
    span.setStatus('error', 'after.end');

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const exported = spans[0]!;
    expect(exported.name).toBe('cortex.memory.answer');
    expect(exported.kind).toBe(SpanKind.SERVER);
    // SDK 2.x exposes the parent as a span context rather than a bare id.
    expect(exported.parentSpanContext?.spanId).toBe(parent.spanId);
    expect(exported.spanContext().traceId).toBe(parent.traceId);
    expect(exported.attributes).toEqual({
      'service.name': 'memory-api',
      'tenant.id': 'acme',
      'cortex.route': 'hybrid',
      'cortex.outcome': 'ok',
    });
    expect(exported.events.map((event) => event.name)).toEqual(['retrieval.done', 'bare']);
    expect(exported.events[0]!.attributes).toEqual({ 'cortex.route': 'hybrid' });
    expect(exported.status).toEqual({ code: SpanStatusCode.OK });
    expect(exported.startTime[0]).toBeGreaterThan(0);
    expect(exported.endTime[0]).toBeGreaterThanOrEqual(exported.startTime[0]);
  });

  it('takes the parent from the scope, defaults kind and trace flags, and marks errors with a reason', () => {
    const { exporter, tracer } = traceProvider();
    const telemetry = createOtelTelemetry({ tracer });
    const span = telemetry.startSpan({
      name: 'cortex.memory.retrieve',
      scope: { parent: { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1 } },
    });
    span.setStatus('error', 'retrieval-failed');
    span.end();
    const exported = exporter.getFinishedSpans()[0]!;
    expect(exported.kind).toBe(SpanKind.INTERNAL);
    expect(exported.parentSpanContext?.spanId).toBe('2'.repeat(16));
    expect(exported.spanContext().traceId).toBe('1'.repeat(32));
    expect(exported.status).toEqual({ code: SpanStatusCode.ERROR, message: 'retrieval-failed' });

    // An explicit parent wins over a scope parent.
    const second = telemetry.startSpan({
      name: 'child',
      parent: { traceId: '3'.repeat(32), spanId: '4'.repeat(16), traceFlags: 1 },
      scope: { parent: { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1 } },
    });
    second.setStatus('ok', 'ignored-reason');
    second.end();
    const rootExported = exporter.getFinishedSpans()[1]!;
    expect(rootExported.parentSpanContext?.spanId).toBe('4'.repeat(16));
    expect(rootExported.spanContext().traceId).toBe('3'.repeat(32));
    // The specification permits a message on ERROR only, so an OK status carries none.
    expect(rootExported.status).toEqual({ code: SpanStatusCode.OK });

    // A parent without trace flags defaults to unsampled, which still preserves the trace identity.
    const unsampled = telemetry.startSpan({
      name: 'unsampled',
      scope: { parent: { traceId: '5'.repeat(32), spanId: '6'.repeat(16) } },
    });
    expect(unsampled.context.traceId).toBe('5'.repeat(32));
    unsampled.end();
  });

  it('records an error status without a message when none is given', () => {
    const { exporter, tracer } = traceProvider();
    const telemetry = createOtelTelemetry({ tracer });
    const span = telemetry.startSpan({ name: 'bare-error' });
    span.setStatus('error');
    span.end();
    const exported = exporter.getFinishedSpans()[0]!;
    expect(exported.status).toEqual({ code: SpanStatusCode.ERROR });
  });

  it('fails open when the tracer throws and returns the shared no-op span', () => {
    const errors: string[] = [];
    const telemetry = createOtelTelemetry({
      tracer: {
        startSpan: () => {
          throw new Error('tracer down');
        },
      },
      onError: (error, signal) => void errors.push(`${signal}:${(error as Error).message}`),
    });
    const span = telemetry.startSpan({ name: 'x' });
    expect(span.context.traceId).toBe('0'.repeat(32));
    expect(() => span.end()).not.toThrow();
    expect(errors).toEqual(['span:tracer down']);
  });

  it('reports every failing span method to onError and swallows a throwing onError', () => {
    const record: string[] = [];
    const signals: string[] = [];
    const telemetry = createOtelTelemetry({
      tracer: {
        startSpan: () => flakySpan(record),
      },
      onError: (_error, signal) => void signals.push(signal),
    });
    const span = telemetry.startSpan({ name: 'x' });
    span.setAttribute('a', 1);
    span.addEvent('e');
    span.addEvent('e2', { a: 1 });
    span.setStatus('ok');
    span.setStatus('error', 'boom');
    span.end();
    expect(record).toEqual([
      'setAttribute',
      'addEvent',
      'addEvent',
      'setStatus',
      'setStatus',
      'end',
    ]);
    expect(signals).toEqual(['span', 'span', 'span', 'span', 'span', 'span']);

    const throwing = createOtelTelemetry({
      tracer: { startSpan: () => flakySpan([]) },
      onError: () => {
        throw new Error('diagnostic down');
      },
    });
    expect(() => {
      const live = throwing.startSpan({ name: 'x' });
      live.setAttribute('a', 1);
      live.end();
    }).not.toThrow();

    const silent = createOtelTelemetry({ tracer: { startSpan: () => flakySpan([]) } });
    expect(() => {
      const live = silent.startSpan({ name: 'x' });
      live.setAttribute('a', 1);
      live.end();
    }).not.toThrow();
  });
});

describe('createOtelTelemetry metrics', () => {
  it('exports counters, histograms and gauges with and without scoped dimensions', async () => {
    const { exporter, provider, meter } = meterProvider();
    const telemetry = createOtelTelemetry({
      meter,
      resource: { 'service.name': 'memory-api' },
      metricKeys: ['tenant.id'],
    });
    telemetry.recordMetric(
      metricRecord({
        value: 1,
        scope: { attributes: { 'tenant.id': 'acme', 'app.request.id': 'r-1' } },
      }),
    );
    telemetry.recordMetric(metricRecord({ value: 2 }));
    telemetry.recordMetric(
      metricRecord({
        name: 'cortex.llm.duration',
        instrument: 'histogram',
        value: 50,
        unit: 'ms',
        attributes: { 'cortex.operation': 'complete' },
      }),
    );
    telemetry.recordMetric(
      metricRecord({
        name: 'cortex.queue.depth',
        instrument: 'gauge',
        value: 7,
        unit: '{item}',
        attributes: {},
      }),
    );
    await provider.forceFlush();
    const metrics = exporter
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics));
    const failures = metrics.find(
      (metric) => metric.descriptor.name === 'cortex.validation.failures',
    )!;
    expect(failures.descriptor.unit).toBe('{failure}');
    expect(failures.dataPoints).toHaveLength(2);
    const scoped = failures.dataPoints.find((point) => point.attributes['tenant.id'] === 'acme')!;
    expect(scoped.attributes).toEqual({
      'service.name': 'memory-api',
      'tenant.id': 'acme',
      'cortex.validation.surface': 'shacl',
    });
    expect(scoped.value).toBe(1);
    const unscoped = failures.dataPoints.find(
      (point) => point.attributes['tenant.id'] === undefined,
    )!;
    expect(unscoped.value).toBe(2);
    expect(unscoped.attributes).toEqual({
      'service.name': 'memory-api',
      'cortex.validation.surface': 'shacl',
    });
    const duration = metrics.find((metric) => metric.descriptor.name === 'cortex.llm.duration')!;
    expect(duration.descriptor.unit).toBe('ms');
    expect(duration.dataPoints[0]!.value).toMatchObject({ count: 1, sum: 50 });
    const depth = metrics.find((metric) => metric.descriptor.name === 'cortex.queue.depth')!;
    expect(depth.dataPoints[0]!.value).toBe(7);
  });

  it('reuses one instrument per name, kind and unit', () => {
    const created: string[] = [];
    const meter: OtelMeterLike = {
      createCounter: (name, options) => {
        created.push(`counter:${name}:${options?.unit}`);
        return { add: () => undefined };
      },
      createHistogram: (name, options) => {
        created.push(`histogram:${name}:${options?.unit}`);
        return { record: () => undefined };
      },
      createGauge: (name, options) => {
        created.push(`gauge:${name}:${options?.unit}`);
        return { record: () => undefined };
      },
    };
    const telemetry = createOtelTelemetry({ meter });
    telemetry.recordMetric(metricRecord());
    telemetry.recordMetric(metricRecord());
    telemetry.recordMetric(metricRecord({ unit: '{other}' }));
    telemetry.recordMetric(metricRecord({ instrument: 'histogram' }));
    telemetry.recordMetric(metricRecord({ instrument: 'gauge' }));
    expect(created).toEqual([
      'counter:cortex.validation.failures:{failure}',
      'counter:cortex.validation.failures:{other}',
      'histogram:cortex.validation.failures:{failure}',
      'gauge:cortex.validation.failures:{failure}',
    ]);
  });

  it('fails open and reports metric errors', () => {
    const signals: string[] = [];
    const failingCreate = createOtelTelemetry({
      meter: {
        createCounter: () => {
          throw new Error('meter down');
        },
        createHistogram: () => {
          throw new Error('unused');
        },
        createGauge: () => {
          throw new Error('unused');
        },
      },
      onError: (_error, signal) => void signals.push(`${signal}:create`),
    });
    expect(() => failingCreate.recordMetric(metricRecord())).not.toThrow();
    expect(signals).toEqual(['metric:create']);

    const failingAdd = createOtelTelemetry({
      meter: {
        createCounter: () => ({
          add: () => {
            throw new Error('add down');
          },
        }),
        createHistogram: () => ({ record: () => undefined }),
        createGauge: () => ({ record: () => undefined }),
      },
      onError: (_error, signal) => void signals.push(`${signal}:add`),
    });
    expect(() => failingAdd.recordMetric(metricRecord())).not.toThrow();
    expect(signals).toEqual(['metric:create', 'metric:add']);
  });
});

describe('createOtelTelemetry logs', () => {
  it('delegates to onLog with merged dimensions when provided', () => {
    const seen: LogRecord[] = [];
    const telemetry = createOtelTelemetry({
      resource: { 'service.name': 'memory-api' },
      onLog: (record) => void seen.push(record),
    });
    telemetry.recordLog({
      severity: 'warn',
      body: 'validation failed: shacl',
      attributes: { 'cortex.validation.surface': 'shacl' },
      scope: { attributes: { 'tenant.id': 'acme', 'cortex.validation.surface': 'forged' } },
    });
    expect(seen).toEqual([
      {
        severity: 'warn',
        body: 'validation failed: shacl',
        attributes: {
          'service.name': 'memory-api',
          'tenant.id': 'acme',
          'cortex.validation.surface': 'shacl',
        },
      },
    ]);
    expect(Object.isFrozen(seen[0]!)).toBe(true);
  });

  it('emits severity text and number through a real OpenTelemetry logger', () => {
    const { exporter, logger } = loggerProvider();
    const telemetry = createOtelTelemetry({
      logger,
      resource: { 'service.name': 'memory-api' },
    });
    telemetry.recordLog({
      severity: 'error',
      body: 'quota exhausted: llm',
      attributes: { 'cortex.quota.kind': 'llm' },
    });
    telemetry.recordLog({ severity: 'info', body: 'answer abstained: stale', attributes: {} });
    telemetry.recordLog({ severity: 'warn', body: 'retry exhausted', attributes: {} });
    const records = exporter.getFinishedLogRecords();
    expect(
      records.map((record) => [record.severityText, record.severityNumber, record.body]),
    ).toEqual([
      ['ERROR', 17, 'quota exhausted: llm'],
      ['INFO', 9, 'answer abstained: stale'],
      ['WARN', 13, 'retry exhausted'],
    ]);
    expect(records[0]!.attributes).toEqual({
      'service.name': 'memory-api',
      'cortex.quota.kind': 'llm',
    });
  });

  it('fails open when the logger throws', () => {
    const signals: string[] = [];
    const logger: OtelLoggerLike = {
      emit: () => {
        throw new Error('logger down');
      },
    };
    const telemetry = createOtelTelemetry({
      logger,
      onError: (_error, signal) => void signals.push(signal),
    });
    expect(() =>
      telemetry.recordLog({ severity: 'info', body: 'x', attributes: {} }),
    ).not.toThrow();
    expect(signals).toEqual(['log']);
  });
});

describe('createOtelTelemetry defaults', () => {
  it('constructs against the no-op global providers without throwing', () => {
    const telemetry = createOtelTelemetry();
    const span = telemetry.startSpan({ name: 'cortex.test' });
    span.setAttribute('a', 1);
    span.addEvent('e');
    span.setStatus('ok');
    span.end();
    expect(() => telemetry.recordMetric(metricRecord())).not.toThrow();
    expect(() =>
      telemetry.recordLog({ severity: 'info', body: 'x', attributes: {} }),
    ).not.toThrow();
  });

  it('forwards only valid host attributes and ignores reserved prefixes from resource', () => {
    const attrs: Attributes[] = [];
    const telemetry = createOtelTelemetry({
      tracer: {
        startSpan: (_name, options) => {
          attrs.push(options?.attributes ?? {});
          return flakySpan([]);
        },
      },
      resource: { 'cortex.route': 'forged', 'service.name': 'svc', 'app.ok': true } as Record<
        string,
        TelemetryValue
      >,
    });
    const span = telemetry.startSpan({ name: 'x', attributes: { 'cortex.route': 'hybrid' } });
    span.end();
    expect(attrs[0]).toEqual({ 'service.name': 'svc', 'app.ok': true, 'cortex.route': 'hybrid' });
  });
});
