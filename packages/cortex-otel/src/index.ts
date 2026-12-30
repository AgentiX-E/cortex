/**
 * `@agentix-e/cortex-otel` — the OpenTelemetry adapter for the Cortex telemetry contract.
 *
 * The core package emits spans, metrics and logs through a structural contract and never imports
 * OpenTelemetry. This optional package implements that contract on top of `@opentelemetry/api`, so
 * a host that already runs an OpenTelemetry SDK gets Cortex's signals in its own pipelines without
 * Cortex owning an exporter, a sampler or a periodic reader.
 *
 * What the mapping guarantees:
 *
 * - **Real parent identity.** A span carrying a parent context is started under a context rebuilt
 *   from the parent's W3C trace id and span id, so the SDK exports one trace rather than a second
 *   root.
 * - **Instrument reuse.** Counters, histograms and gauges are cached per `(name, instrument, unit)`;
 *   repeated observations reuse one instrument rather than creating one per call.
 * - **Dimensions.** Host dimensions arrive in `scope.attributes` and pass through the same cleaning
 *   rules as the core (`sanitizeHostAttributes`), optionally narrowed by `metricKeys` for metrics.
 * - **Fail-open.** Every SDK call is wrapped: an exporter that throws cannot change a product
 *   result, and `onError` (itself fail-open) reports the fault.
 * - **No content.** The adapter forwards attributes as they arrived; it never adds payload text.
 */

import { SpanKind, SpanStatusCode, context, logs, metrics, trace } from '@opentelemetry/api';
import type { Attributes, Context } from '@opentelemetry/api';
import {
  NOOP_TELEMETRY,
  mergeAttributes,
  projectMetricAttributes,
  sanitizeHostAttributes,
  type CortexAttributes,
  type CortexSpan,
  type CortexTelemetry,
  type CortexTelemetrySignal,
  type LogRecord,
  type MetricRecord,
  type SpanInfo,
  type SpanKind as CortexSpanKind,
  type TelemetryValue,
  type TraceContext,
} from '@agentix-e/cortex-core/observability';

/** Structural slice of an OpenTelemetry span this adapter calls. */
export type OtelSpanLike = {
  spanContext(): { traceId: string; spanId: string; traceFlags: number };
  setAttribute(key: string, value: TelemetryValue): unknown;
  addEvent(name: string, attributes?: Attributes): unknown;
  setStatus(status: { code: SpanStatusCode; message?: string }): unknown;
  end(endTime?: Date): unknown;
};

/** Structural slice of an OpenTelemetry tracer this adapter calls. */
export type OtelTracerLike = {
  startSpan(
    name: string,
    options?: { kind?: SpanKind; attributes?: Attributes },
    parentContext?: Context,
  ): OtelSpanLike;
};

/** Structural slice of the synchronous OpenTelemetry meter instruments this adapter calls. */
export type OtelMeterLike = {
  createCounter(
    name: string,
    options?: { unit?: string },
  ): {
    add(value: number, attributes?: Attributes): unknown;
  };
  createHistogram(
    name: string,
    options?: { unit?: string },
  ): {
    record(value: number, attributes?: Attributes): unknown;
  };
  createGauge(
    name: string,
    options?: { unit?: string },
  ): {
    record(value: number, attributes?: Attributes): unknown;
  };
};

/** Structural slice of an OpenTelemetry logger this adapter calls. */
export type OtelLoggerLike = {
  emit(record: {
    severityText: string;
    severityNumber: number;
    body: string;
    attributes: Record<string, TelemetryValue>;
  }): unknown;
};

export type OtelTelemetryOptions = {
  /** Tracer; defaults to `trace.getTracer('cortex')` (a no-op until an SDK is registered). */
  readonly tracer?: OtelTracerLike;
  /** Meter; defaults to `metrics.getMeter('cortex')`. */
  readonly meter?: OtelMeterLike;
  /** Logger; defaults to `logs.getLogger('cortex')`. */
  readonly logger?: OtelLoggerLike;
  /** When provided, receives log records instead of emitting them through a logger. */
  readonly onLog?: (record: LogRecord) => void;
  /** Constant dimensions added to every span, metric point and log record. */
  readonly resource?: CortexAttributes;
  /** Host dimension allowlist for metrics; unset keeps every host dimension. */
  readonly metricKeys?: readonly string[];
  /** Called when an SDK call throws; the adapter stays fail-open either way. */
  readonly onError?: (error: unknown, signal: CortexTelemetrySignal) => void;
};

const KIND: Record<CortexSpanKind, SpanKind> = {
  internal: SpanKind.INTERNAL,
  server: SpanKind.SERVER,
  client: SpanKind.CLIENT,
  producer: SpanKind.PRODUCER,
  consumer: SpanKind.CONSUMER,
};

/** OpenTelemetry SeverityNumber values for the three closed severities. */
const SEVERITY_NUMBER: Record<LogRecord['severity'], number> = {
  info: 9,
  warn: 13,
  error: 17,
};

function contextOf(parent: TraceContext): Context {
  const parentSpan = trace.wrapSpanContext({
    traceId: parent.traceId,
    spanId: parent.spanId,
    traceFlags: parent.traceFlags ?? 0,
    isRemote: false,
  });
  return trace.setSpan(context.active(), parentSpan);
}

type OtelInstrument =
  | { readonly kind: 'counter'; readonly add: (value: number, attributes: Attributes) => unknown }
  | {
      readonly kind: 'histogram';
      readonly add: (value: number, attributes: Attributes) => unknown;
    }
  | { readonly kind: 'gauge'; readonly add: (value: number, attributes: Attributes) => unknown };

/**
 * Creates a `CortexTelemetry` that maps onto the currently registered OpenTelemetry providers.
 *
 * The host owns sampling, exporters and batching. With no provider registered the API returns
 * no-op implementations and every method here becomes a no-op, so this is safe to construct
 * unconditionally.
 */
export function createOtelTelemetry(options: OtelTelemetryOptions = {}): CortexTelemetry {
  const tracer: OtelTracerLike = options.tracer ?? trace.getTracer('cortex');
  const meter: OtelMeterLike = options.meter ?? metrics.getMeter('cortex');
  const resource = sanitizeHostAttributes(options.resource);
  const instruments = new Map<string, OtelInstrument>();
  const onError = options.onError;

  const report = (error: unknown, signal: CortexTelemetrySignal): void => {
    if (onError === undefined) return;
    try {
      onError(error, signal);
    } catch {
      // The diagnostic callback is itself fail-open.
    }
  };

  const guarded = (signal: CortexTelemetrySignal, run: () => void): void => {
    try {
      run();
    } catch (error) {
      report(error, signal);
    }
  };

  const instrumentFor = (record: MetricRecord): OtelInstrument => {
    const key = `${record.instrument}:${record.name}:${record.unit}`;
    const existing = instruments.get(key);
    if (existing !== undefined) return existing;
    const instrumentOptions = { unit: record.unit };
    let instrument: OtelInstrument;
    if (record.instrument === 'histogram') {
      const histogram = meter.createHistogram(record.name, instrumentOptions);
      instrument = {
        kind: 'histogram',
        add: (value, attributes) => histogram.record(value, attributes),
      };
    } else if (record.instrument === 'gauge') {
      const gauge = meter.createGauge(record.name, instrumentOptions);
      instrument = { kind: 'gauge', add: (value, attributes) => gauge.record(value, attributes) };
    } else {
      const counter = meter.createCounter(record.name, instrumentOptions);
      instrument = { kind: 'counter', add: (value, attributes) => counter.add(value, attributes) };
    }
    instruments.set(key, instrument);
    return instrument;
  };

  return {
    startSpan(info: SpanInfo): CortexSpan {
      try {
        const parent = info.parent ?? info.scope?.parent;
        const parentContext = parent === undefined ? undefined : contextOf(parent);
        const host = mergeAttributes(resource, sanitizeHostAttributes(info.scope?.attributes));
        const attributes = mergeAttributes(host, info.attributes);
        const spanOptions: { kind?: SpanKind; attributes: Attributes } = {
          attributes: { ...attributes },
        };
        if (info.kind !== undefined) spanOptions.kind = KIND[info.kind];
        const otelSpan = tracer.startSpan(info.name, spanOptions, parentContext);
        const spanContext = otelSpan.spanContext();
        const traceContext: TraceContext = Object.freeze({
          traceId: spanContext.traceId,
          spanId: spanContext.spanId,
          traceFlags: spanContext.traceFlags,
        });
        let ended = false;
        const spanCall = (run: () => void): void => {
          guarded('span', run);
        };
        return {
          context: traceContext,
          setAttribute(key: string, value: TelemetryValue): void {
            if (ended) return;
            spanCall(() => void otelSpan.setAttribute(key, value));
          },
          addEvent(name: string, eventAttributes?: CortexAttributes): void {
            if (ended) return;
            spanCall(() => {
              if (eventAttributes === undefined) otelSpan.addEvent(name);
              else otelSpan.addEvent(name, { ...eventAttributes });
            });
          },
          setStatus(status: 'ok' | 'error', reason?: string): void {
            if (ended) return;
            spanCall(() => {
              // The specification allows a message on ERROR only; an OK status drops it even when the
              // core passed a reason, so the exported status is `{ code: OK }` rather than an invalid pair.
              if (status === 'ok') otelSpan.setStatus({ code: SpanStatusCode.OK });
              else if (reason === undefined) otelSpan.setStatus({ code: SpanStatusCode.ERROR });
              else otelSpan.setStatus({ code: SpanStatusCode.ERROR, message: reason });
            });
          },
          end(): void {
            if (ended) return;
            ended = true;
            spanCall(() => void otelSpan.end());
          },
        };
      } catch (error) {
        report(error, 'span');
        return NOOP_TELEMETRY.startSpan(info);
      }
    },
    recordMetric(record: MetricRecord): void {
      guarded('metric', () => {
        const host = mergeAttributes(
          resource,
          projectMetricAttributes(
            sanitizeHostAttributes(record.scope?.attributes),
            options.metricKeys,
          ),
        );
        const attributes = { ...mergeAttributes(host, record.attributes) };
        instrumentFor(record).add(record.value, attributes);
      });
    },
    recordLog(record: LogRecord): void {
      guarded('log', () => {
        const attributes = mergeAttributes(
          resource,
          sanitizeHostAttributes(record.scope?.attributes),
          record.attributes,
        );
        const onLog = options.onLog;
        if (onLog !== undefined) {
          onLog(Object.freeze({ severity: record.severity, body: record.body, attributes }));
          return;
        }
        const logger: OtelLoggerLike = options.logger ?? logs.getLogger('cortex');
        logger.emit({
          severityText: record.severity.toUpperCase(),
          severityNumber: SEVERITY_NUMBER[record.severity],
          body: record.body,
          attributes: { ...attributes },
        });
      });
    },
  };
}
