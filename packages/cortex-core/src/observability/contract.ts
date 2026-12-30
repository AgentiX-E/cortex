/**
 * `@agentix-e/cortex-core/observability` — structural contracts for Cortex telemetry.
 *
 * These types are deliberately dependency-free: the core emits signals, a host receives them, and
 * neither side should have to import an OpenTelemetry SDK to agree on what a span or a metric is.
 * A sink is any object with callbacks; an adapter is any object with `startSpan`, `recordMetric`
 * and `recordLog`. A host that does not wire a sink keeps the old behaviour exactly: readings only,
 * no exporters, no timers, no aggregation.
 *
 * The record shapes are intentionally small:
 *
 * - `SpanRecord` is delivered once, when the span has ended. An exporter that needs a live span
 *   (OpenTelemetry does) reconstructs one from `startAt`/`endAt`; that is cheaper and far less
 *   error-prone than handing out handles that must be ended exactly once.
 * - `MetricRecord` is a single observation, not a time series. Aggregation belongs to the host's
 *   meter or exporter.
 * - `LogRecord` carries a fixed short body and closed-vocabulary attributes, never content.
 *
 * Host dimensions are passed as `TelemetryScope.attributes` and cleaned separately from the
 * instrumentation attributes: a host may not write into the reserved namespaces (`cortex.*`,
 * `gen_ai.*`, `error.*`, `otel.*`), while instrumentation always may. That separation is what keeps
 * the filter/aggregation contract honest — two callers cannot forge a `cortex.validation.surface`.
 */

/** A scalar dimension value. Nested objects and arrays are rejected: they multiply cardinality. */
export type TelemetryValue = string | number | boolean;

/** A frozen bag of scalar dimensions. */
export type CortexAttributes = Readonly<Record<string, TelemetryValue>>;

/** W3C-trace-context-compatible identifiers. */
export type TraceContext = {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceFlags?: number;
  readonly traceState?: string;
};

export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer';

/** One timestamped event recorded on a span. */
export type SpanEvent = {
  readonly name: string;
  readonly at: number;
  readonly attributes: CortexAttributes;
};

export type SpanStatus = 'ok' | 'error' | 'unset';

/** A completed span, frozen before it reaches a sink. */
export type SpanRecord = {
  readonly name: string;
  readonly kind: SpanKind;
  readonly context: TraceContext;
  readonly parentSpanId?: string;
  readonly startAt: number;
  readonly endAt: number;
  readonly status: SpanStatus;
  readonly statusReason?: string;
  readonly attributes: CortexAttributes;
  readonly events: readonly SpanEvent[];
};

export type MetricInstrument = 'counter' | 'histogram' | 'gauge';

/** A single observation. `attributes` are instrumentation labels; `scope` is the host dimension bag. */
export type MetricRecord = {
  readonly name: string;
  readonly instrument: MetricInstrument;
  readonly value: number;
  readonly unit: string;
  readonly attributes: CortexAttributes;
  readonly scope?: TelemetryScope;
};

export type LogSeverity = 'info' | 'warn' | 'error';

export type LogRecord = {
  readonly severity: LogSeverity;
  readonly body: string;
  readonly attributes: CortexAttributes;
  readonly scope?: TelemetryScope;
};

/** Per-call correlation and dimensions, passed explicitly (no AsyncLocalStorage). */
export type TelemetryScope = {
  readonly parent?: TraceContext;
  readonly attributes?: CortexAttributes;
};

/** What a span is opened with. `attributes` are instrumentation attributes and win over host dims. */
export type SpanInfo = {
  readonly name: string;
  readonly kind?: SpanKind;
  readonly parent?: TraceContext;
  readonly scope?: TelemetryScope;
  readonly attributes?: CortexAttributes;
};

/** A live span handle. All mutators are no-ops after `end()`. */
export interface CortexSpan {
  readonly context: TraceContext;
  setAttribute(key: string, value: TelemetryValue): void;
  addEvent(name: string, attributes?: CortexAttributes): void;
  setStatus(status: 'ok' | 'error', reason?: string): void;
  end(): void;
}

export interface CortexTelemetry {
  startSpan(info: SpanInfo): CortexSpan;
  recordMetric(record: MetricRecord): void;
  recordLog(record: LogRecord): void;
}

/** The callback surface a host implements. Every member is optional. */
export interface CortexTelemetrySink {
  readonly span?: (span: SpanRecord) => void;
  readonly metric?: (record: MetricRecord) => void;
  readonly log?: (record: LogRecord) => void;
}

export type CortexTelemetrySignal = 'span' | 'metric' | 'log';

/** Why a telemetry configuration was rejected. Closed vocabulary. */
export type CortexTelemetryErrorReason =
  'reserved-key' | 'non-scalar' | 'bad-key' | 'too-long' | 'too-many';

/** Thrown by `createCortexTelemetry` for invalid construction-time configuration. */
export class CortexTelemetryConfigError extends Error {
  readonly reason: CortexTelemetryErrorReason;

  constructor(message: string, reason: CortexTelemetryErrorReason) {
    super(message);
    this.name = 'CortexTelemetryConfigError';
    this.reason = reason;
  }
}

export type CortexTelemetryOptions = {
  readonly sink: CortexTelemetrySink;
  /** Constant dimensions (service.name, deployment.environment, tenant.id...) added to every signal. */
  readonly resource?: CortexAttributes;
  /** Instance defaults added to every signal; override `resource` on non-reserved keys. */
  readonly attributes?: CortexAttributes;
  /** Host dimension allowlist for metrics; unset keeps every host dimension (high cardinality risk). */
  readonly metricKeys?: readonly string[];
  /** Injected clock, epoch milliseconds. Defaults to `Date.now`. */
  readonly clock?: () => number;
  /** Injected uniform [0, 1) source for trace/span ids. Defaults to `crypto.getRandomValues`. */
  readonly random?: () => number;
  /** Called when a sink throws. Must not throw; throwing from it is swallowed (fail-open). */
  readonly onError?: (error: unknown, signal: CortexTelemetrySignal) => void;
};
