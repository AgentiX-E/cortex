import { describe, expect, it } from 'vitest';
import type {
  CortexTelemetryOptions,
  LogRecord,
  MetricRecord,
  SpanRecord,
  TraceContext,
} from '../contract.js';
import { CortexTelemetryConfigError } from '../contract.js';
import { NOOP_TELEMETRY, createCortexTelemetry } from '../telemetry.js';

function sequence(...values: number[]): () => number {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)] ?? 0;
    index += 1;
    return value;
  };
}

function recorder() {
  const spans: SpanRecord[] = [];
  const metrics: MetricRecord[] = [];
  const logs: LogRecord[] = [];
  const options: CortexTelemetryOptions = {
    sink: {
      span: (record) => void spans.push(record),
      metric: (record) => void metrics.push(record),
      log: (record) => void logs.push(record),
    },
    clock: sequence(10, 15, 20, 25, 30),
    random: () => 0.5,
  };
  return { spans, metrics, logs, options };
}

const PARENT: TraceContext = {
  traceId: '0123456789abcdef0123456789abcdef',
  spanId: 'fedcba9876543210',
  traceFlags: 0,
  traceState: 'vendor=1',
};

describe('NOOP_TELEMETRY', () => {
  it('returns a zero-context span whose mutators do nothing', () => {
    const span = NOOP_TELEMETRY.startSpan({ name: 'cortex.test' });
    expect(span.context).toEqual({
      traceId: '0'.repeat(32),
      spanId: '0'.repeat(16),
      traceFlags: 0,
    });
    span.setAttribute('a', 1);
    span.addEvent('e', { a: 1 });
    span.setStatus('ok');
    span.end();
    NOOP_TELEMETRY.recordMetric({
      name: 'cortex.test',
      instrument: 'counter',
      value: 1,
      unit: '{call}',
      attributes: {},
    });
    NOOP_TELEMETRY.recordLog({ severity: 'info', body: 'noop', attributes: {} });
    expect(Object.isFrozen(span.context)).toBe(true);
  });
});

describe('createCortexTelemetry spans', () => {
  it('delivers one frozen record with generated ids, clock times and defaults', () => {
    const { spans, options } = recorder();
    const telemetry = createCortexTelemetry(options);
    const span = telemetry.startSpan({ name: 'cortex.memory.retrieve' });
    expect(span.context.traceId).toBe('80000000'.repeat(4));
    expect(span.context.spanId).toBe('80000000'.repeat(2));
    expect(span.context.traceFlags).toBe(1);
    span.end();
    expect(spans).toHaveLength(1);
    const record = spans[0]!;
    expect(record).toMatchObject({
      name: 'cortex.memory.retrieve',
      kind: 'internal',
      startAt: 10,
      endAt: 15,
      status: 'unset',
      attributes: {},
      events: [],
    });
    expect(record.context).toEqual({
      traceId: '80000000'.repeat(4),
      spanId: '80000000'.repeat(2),
      traceFlags: 1,
    });
    expect('parentSpanId' in record).toBe(false);
    expect('statusReason' in record).toBe(false);
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.context)).toBe(true);
    expect(Object.isFrozen(record.attributes)).toBe(true);
    expect(Object.isFrozen(record.events)).toBe(true);
  });

  it('inherits trace identity from an explicit parent and records the parent span id', () => {
    const { spans, options } = recorder();
    const telemetry = createCortexTelemetry(options);
    const span = telemetry.startSpan({ name: 'child', kind: 'client', parent: PARENT });
    span.end();
    const record = spans[0]!;
    expect(record.context.traceId).toBe(PARENT.traceId);
    expect(record.context.traceFlags).toBe(0);
    expect(record.context.traceState).toBe('vendor=1');
    expect(record.parentSpanId).toBe(PARENT.spanId);
    expect(record.context.spanId).not.toBe(PARENT.spanId);
    expect(record.kind).toBe('client');
  });

  it('takes the parent from the scope when no explicit parent is given, and prefers the explicit one', () => {
    const { spans, options } = recorder();
    const telemetry = createCortexTelemetry(options);
    const fromScope = telemetry.startSpan({ name: 'a', scope: { parent: PARENT } });
    fromScope.end();
    expect(spans[0]!.parentSpanId).toBe(PARENT.spanId);
    expect(spans[0]!.context.traceFlags).toBe(0);

    const other: TraceContext = {
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
    };
    const explicit = telemetry.startSpan({ name: 'b', parent: other, scope: { parent: PARENT } });
    explicit.end();
    expect(spans[1]!.parentSpanId).toBe(other.spanId);
    expect(spans[1]!.context.traceId).toBe(other.traceId);
    // A parent without traceFlags falls back to the sampled flag.
    expect(spans[1]!.context.traceFlags).toBe(1);
  });

  it('merges resource, instance defaults, per-call scope and built-in attributes in order', () => {
    const { spans, options } = recorder();
    const telemetry = createCortexTelemetry({
      ...options,
      resource: { 'service.name': 'memory-api', 'tenant.id': 'resource-tenant' },
      attributes: { 'tenant.id': 'default-tenant', 'app.name': 'host' },
    });
    const span = telemetry.startSpan({
      name: 'x',
      scope: {
        attributes: {
          'tenant.id': 'call-tenant',
          'app.request.id': 'r-1',
          'cortex.route': 'forged',
          'bad key': 'dropped',
          'app.nan': Number.NaN,
        },
      },
      attributes: { 'cortex.route': 'hybrid', 'cortex.route.extra': 'x' },
    });
    span.setAttribute('app.name', 'instrumented');
    span.setAttribute('cortex.retrieval.count', 3);
    span.end();
    const record = spans[0]!;
    expect(record.attributes).toEqual({
      'service.name': 'memory-api',
      'tenant.id': 'call-tenant',
      'app.name': 'instrumented',
      'app.request.id': 'r-1',
      'cortex.route': 'hybrid',
      'cortex.route.extra': 'x',
      'cortex.retrieval.count': 3,
    });
  });

  it('ignores invalid setAttribute inputs, caps new keys at 64, and ignores everything after end', () => {
    const { spans, options } = recorder();
    const telemetry = createCortexTelemetry(options);
    const seeded: Record<string, string> = {};
    for (let index = 0; index < 64; index += 1) seeded[`k${index}`] = 'v';
    const span = telemetry.startSpan({ name: 'x', attributes: seeded });
    span.setAttribute('bad key', 'x');
    span.setAttribute('a.new', Number.NaN);
    span.setAttribute('a.new', 'overflow');
    span.setAttribute('k0', 'updated');
    span.setStatus('error', 'boom');
    span.addEvent('before-end', { 'event.attr': 1 });
    span.end();
    span.setAttribute('after', 'x');
    span.setAttribute('k0', 'again');
    span.addEvent('after-end');
    span.setStatus('ok');
    span.end();
    expect(spans).toHaveLength(1);
    const record = spans[0]!;
    expect(Object.keys(record.attributes)).toHaveLength(64);
    expect(record.attributes['k0']).toBe('updated');
    expect(record.attributes['a.new']).toBeUndefined();
    expect(record.attributes['after']).toBeUndefined();
    expect(record.events).toHaveLength(1);
    expect(record.events[0]).toEqual({
      name: 'before-end',
      at: 15,
      attributes: { 'event.attr': 1 },
    });
    expect(Object.isFrozen(record.events[0])).toBe(true);
    expect(record.status).toBe('error');
    expect(record.statusReason).toBe('boom');
  });

  it('supports events without attributes, status without reason, and a final status override', () => {
    const { spans, options } = recorder();
    const telemetry = createCortexTelemetry(options);
    const span = telemetry.startSpan({ name: 'x' });
    span.addEvent('plain');
    span.setStatus('error', 'reason');
    span.setStatus('ok');
    span.end();
    const record = spans[0]!;
    expect(record.events[0]!.attributes).toEqual({});
    expect(record.status).toBe('ok');
    expect('statusReason' in record).toBe(false);
  });

  it('allows an existing key to be updated when the span is already at the 64-key cap', () => {
    const { spans, options } = recorder();
    const telemetry = createCortexTelemetry(options);
    const seeded: Record<string, string> = {};
    for (let index = 0; index < 64; index += 1) seeded[`k${index}`] = 'v';
    const span = telemetry.startSpan({ name: 'x', attributes: seeded });
    span.setAttribute('k0', 'changed');
    span.end();
    expect(spans[0]!.attributes['k0']).toBe('changed');
  });

  it('uses the wall clock and platform randomness when neither is injected', () => {
    const spans: SpanRecord[] = [];
    const telemetry = createCortexTelemetry({
      sink: { span: (record) => void spans.push(record) },
    });
    const span = telemetry.startSpan({ name: 'live' });
    span.end();
    const record = spans[0]!;
    expect(record.context.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(record.context.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(Number.isFinite(record.startAt)).toBe(true);
    expect(record.endAt).toBeGreaterThanOrEqual(record.startAt);
  });

  it('is fail-open when the sink throws, and reports the signal to onError', () => {
    const seen: [unknown, string][] = [];
    const telemetry = createCortexTelemetry({
      sink: {
        span: () => {
          throw new Error('span sink down');
        },
        metric: () => {
          throw new Error('metric sink down');
        },
        log: () => {
          throw new Error('log sink down');
        },
      },
      onError: (error, signal) => void seen.push([error, signal]),
    });
    const span = telemetry.startSpan({ name: 'x' });
    expect(() => span.end()).not.toThrow();
    expect(() =>
      telemetry.recordMetric({
        name: 'cortex.test',
        instrument: 'counter',
        value: 1,
        unit: '{call}',
        attributes: {},
      }),
    ).not.toThrow();
    expect(() =>
      telemetry.recordLog({ severity: 'info', body: 'x', attributes: {} }),
    ).not.toThrow();
    expect(seen.map(([, signal]) => signal)).toEqual(['span', 'metric', 'log']);
  });

  it('swallows an onError that itself throws and stays silent without onError', () => {
    const telemetry = createCortexTelemetry({
      sink: {
        span: () => {
          throw new Error('down');
        },
      },
      onError: () => {
        throw new Error('diagnostic down');
      },
    });
    expect(() => telemetry.startSpan({ name: 'x' }).end()).not.toThrow();

    const silent = createCortexTelemetry({
      sink: {
        span: () => {
          throw new Error('down');
        },
      },
    });
    expect(() => silent.startSpan({ name: 'x' }).end()).not.toThrow();
  });

  it('returns the no-op span when opening a span throws', () => {
    const seen: [unknown, string][] = [];
    const telemetry = createCortexTelemetry({
      sink: {},
      clock: () => {
        throw new Error('clock down');
      },
      onError: (error, signal) => void seen.push([error, signal]),
    });
    const span = telemetry.startSpan({ name: 'x' });
    expect(span.context.traceId).toBe('0'.repeat(32));
    expect(seen).toHaveLength(1);
    expect(seen[0]![1]).toBe('span');
    expect(() => span.end()).not.toThrow();
  });

  it('treats a missing sink member as a no-op', () => {
    const telemetry = createCortexTelemetry({ sink: {} });
    expect(() => telemetry.startSpan({ name: 'x' }).end()).not.toThrow();
    expect(() =>
      telemetry.recordMetric({
        name: 'cortex.test',
        instrument: 'counter',
        value: 1,
        unit: '{call}',
        attributes: {},
      }),
    ).not.toThrow();
    expect(() =>
      telemetry.recordLog({ severity: 'info', body: 'x', attributes: {} }),
    ).not.toThrow();
  });
});

describe('createCortexTelemetry metrics and logs', () => {
  it('delivers frozen metrics with merged dimensions and wins on built-in attributes', () => {
    const { metrics, options } = recorder();
    const telemetry = createCortexTelemetry({
      ...options,
      resource: { 'service.name': 'memory-api' },
      attributes: { 'tenant.id': 'acme' },
    });
    telemetry.recordMetric({
      name: 'cortex.validation.failures',
      instrument: 'counter',
      value: 1,
      unit: '{failure}',
      attributes: {
        'cortex.validation.surface': 'shacl',
        'cortex.validation.reason': 'violations',
      },
      scope: { attributes: { 'app.request.id': 'r-1', 'cortex.validation.surface': 'forged' } },
    });
    expect(metrics).toHaveLength(1);
    const record = metrics[0]!;
    expect(record.attributes).toEqual({
      'service.name': 'memory-api',
      'tenant.id': 'acme',
      'app.request.id': 'r-1',
      'cortex.validation.surface': 'shacl',
      'cortex.validation.reason': 'violations',
    });
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.attributes)).toBe(true);
    expect(record.scope).toEqual({
      attributes: { 'app.request.id': 'r-1', 'cortex.validation.surface': 'forged' },
    });
  });

  it('omits scope when none was given and drops non-finite observations', () => {
    const { metrics, options } = recorder();
    const telemetry = createCortexTelemetry(options);
    telemetry.recordMetric({
      name: 'cortex.llm.calls',
      instrument: 'counter',
      value: 1,
      unit: '{call}',
      attributes: { 'cortex.outcome': 'ok' },
    });
    telemetry.recordMetric({
      name: 'cortex.llm.calls',
      instrument: 'counter',
      value: Number.NaN,
      unit: '{call}',
      attributes: {},
    });
    telemetry.recordMetric({
      name: 'cortex.llm.calls',
      instrument: 'counter',
      value: Number.POSITIVE_INFINITY,
      unit: '{call}',
      attributes: {},
    });
    expect(metrics).toHaveLength(1);
    expect('scope' in metrics[0]!).toBe(false);
  });

  it('applies the metricKeys allowlist to host dimensions but keeps built-ins', () => {
    const { metrics, options } = recorder();
    const telemetry = createCortexTelemetry({
      ...options,
      attributes: { 'tenant.id': 'acme', 'app.request.id': 'r-1' },
      metricKeys: ['tenant.id'],
    });
    telemetry.recordMetric({
      name: 'cortex.llm.calls',
      instrument: 'counter',
      value: 2,
      unit: '{call}',
      attributes: { 'cortex.outcome': 'ok' },
      scope: { attributes: { 'app.experiment.arm': 'b' } },
    });
    expect(metrics[0]!.attributes).toEqual({ 'tenant.id': 'acme', 'cortex.outcome': 'ok' });
  });

  it('records logs with sanitised dimensions and optional scope', () => {
    const { logs, options } = recorder();
    const telemetry = createCortexTelemetry({
      ...options,
      attributes: { 'tenant.id': 'acme' },
    });
    telemetry.recordLog({
      severity: 'warn',
      body: 'validation failed: shacl',
      attributes: {
        'cortex.validation.surface': 'shacl',
        'cortex.validation.reason': 'violations',
      },
    });
    telemetry.recordLog({
      severity: 'error',
      body: 'quota exhausted: embedding',
      attributes: { 'cortex.quota.kind': 'embedding' },
      scope: { attributes: { 'app.request.id': 'r-1', 'cortex.quota.kind': 'forged' } },
    });
    expect(logs).toHaveLength(2);
    expect(logs[0]!.attributes).toEqual({
      'tenant.id': 'acme',
      'cortex.validation.surface': 'shacl',
      'cortex.validation.reason': 'violations',
    });
    expect('scope' in logs[0]!).toBe(false);
    expect(logs[1]!.attributes).toEqual({
      'tenant.id': 'acme',
      'app.request.id': 'r-1',
      'cortex.quota.kind': 'embedding',
    });
    expect(Object.isFrozen(logs[1]!)).toBe(true);
  });
});

describe('createCortexTelemetry configuration', () => {
  it('throws a named configuration error for invalid resource, attributes or metricKeys', () => {
    expect(() =>
      createCortexTelemetry({ sink: {}, resource: { 'cortex.route': 'x' } }),
    ).toThrowError(CortexTelemetryConfigError);
    expect(() =>
      createCortexTelemetry({ sink: {}, attributes: { 'app.obj': {} as never } }),
    ).toThrowError(CortexTelemetryConfigError);
    expect(() => createCortexTelemetry({ sink: {}, metricKeys: ['cortex.x'] })).toThrowError(
      CortexTelemetryConfigError,
    );
  });
});
