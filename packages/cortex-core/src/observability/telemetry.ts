/**
 * `createCortexTelemetry` — the one implementation of the telemetry contract.
 *
 * The implementation is small on purpose, and three properties are load-bearing:
 *
 * 1. **Fail-open.** A sink that throws, a host `onError` that throws, a clock that misbehaves: none
 *    of it can change a product result. Every call into host code is wrapped, and `startSpan`
 *    hands back a no-op span if allocating a live one fails.
 * 2. **Frozen copies.** A sink receives plain frozen records. It cannot mutate the instrumentation's
 *    attributes after the fact, nor reach a private object by reference.
 * 3. **Explicit context.** Trace context is passed in and out as values. There is no
 *    AsyncLocalStorage and no per-instance mutable "current span", because one `CortexMemory`
 *    instance serves concurrent requests for different tenants; a shared field would mix them.
 */

import {
  type CortexAttributes,
  type CortexSpan,
  type CortexTelemetry,
  type CortexTelemetryOptions,
  type CortexTelemetrySignal,
  type LogRecord,
  type MetricRecord,
  type SpanEvent,
  type SpanInfo,
  type SpanKind,
  type SpanStatus,
  type TelemetryScope,
  type TelemetryValue,
  type TraceContext,
} from './contract.js';
import { TELEMETRY_LIMITS } from './catalog.js';
import {
  asTelemetryValue,
  isTelemetryKey,
  mergeAttributes,
  projectMetricAttributes,
  sanitizeHostAttributes,
  sanitizeSignalAttributes,
  validateConfigAttributes,
  validateMetricKeys,
} from './dimensions.js';

const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_SPAN_ID = '0'.repeat(16);

/** The non-recording context a no-op span carries (all zeros, as OpenTelemetry does). */
const ZERO_TRACE_CONTEXT: TraceContext = Object.freeze({
  traceId: ZERO_TRACE_ID,
  spanId: ZERO_SPAN_ID,
  traceFlags: 0,
});

function noopSpan(): CortexSpan {
  return Object.freeze({
    context: ZERO_TRACE_CONTEXT,
    setAttribute(_key: string, _value: TelemetryValue): void {},
    addEvent(_name: string, _attributes?: CortexAttributes): void {},
    setStatus(_status: 'ok' | 'error', _reason?: string): void {},
    end(): void {},
  });
}

const NOOP_SPAN: CortexSpan = noopSpan();

/** Shared no-op telemetry. Safe to use as a default; allocates nothing per call. */
export const NOOP_TELEMETRY: CortexTelemetry = Object.freeze({
  startSpan(_info: SpanInfo): CortexSpan {
    return NOOP_SPAN;
  },
  recordMetric(_record: MetricRecord): void {},
  recordLog(_record: LogRecord): void {},
});

/** A uniform [0, 1) source backed by the platform CSPRNG (Node 22 and every modern browser). */
function defaultRandom(): number {
  const bytes = new Uint8Array(2);
  globalThis.crypto.getRandomValues(bytes);
  return ((bytes[0]! << 8) | bytes[1]!) / 0x10000;
}

/** Consumes `random()` until `length` hex characters are produced. */
function hexId(length: number, random: () => number): string {
  let out = '';
  while (out.length < length) {
    out += Math.floor(random() * 0x100000000)
      .toString(16)
      .padStart(8, '0');
  }
  return out.slice(0, length);
}

function resolveContext(
  parent: TraceContext | undefined,
  random: () => number,
): { context: TraceContext; parentSpanId?: string } {
  const record: { traceId: string; spanId: string; traceFlags: number; traceState?: string } = {
    traceId: parent?.traceId ?? hexId(32, random),
    spanId: hexId(16, random),
    traceFlags: parent?.traceFlags ?? 1,
  };
  if (parent?.traceState !== undefined) record.traceState = parent.traceState;
  const context = Object.freeze(record);
  return parent === undefined ? { context } : { context, parentSpanId: parent.spanId };
}

function reportSignalError(
  options: CortexTelemetryOptions,
  error: unknown,
  signal: CortexTelemetrySignal,
): void {
  const onError = options.onError;
  if (onError === undefined) return;
  try {
    onError(error, signal);
  } catch {
    // The diagnostic callback is itself fail-open: a throwing onError must not escape.
  }
}

function deliver(
  options: CortexTelemetryOptions,
  signal: CortexTelemetrySignal,
  call: () => void,
): void {
  try {
    call();
  } catch (error) {
    reportSignalError(options, error, signal);
  }
}

type ResolvedConfig = {
  readonly options: CortexTelemetryOptions;
  readonly baseHost: CortexAttributes;
  readonly metricKeys: readonly string[] | undefined;
  readonly clock: () => number;
  readonly random: () => number;
};

function resolveConfig(options: CortexTelemetryOptions): ResolvedConfig {
  const resource = validateConfigAttributes('resource', options.resource);
  const attributes = validateConfigAttributes('attributes', options.attributes);
  const metricKeys = validateMetricKeys(options.metricKeys);
  return {
    options,
    baseHost: mergeAttributes(resource, attributes),
    metricKeys,
    clock: options.clock ?? (() => Date.now()),
    random: options.random ?? defaultRandom,
  };
}

function hostDimensions(
  config: ResolvedConfig,
  scope: TelemetryScope | undefined,
): CortexAttributes {
  return mergeAttributes(config.baseHost, sanitizeHostAttributes(scope?.attributes));
}

/** Builds the frozen attribute bag of a span from host dims and instrumentation attributes. */
function spanAttributes(config: ResolvedConfig, info: SpanInfo): Record<string, TelemetryValue> {
  const merged = mergeAttributes(
    hostDimensions(config, info.scope),
    sanitizeSignalAttributes(info.attributes),
  );
  return { ...merged };
}

/**
 * Wires a sink and returns a `CortexTelemetry`.
 *
 * Configuration is validated eagerly: a reserved-prefix key or a non-scalar in `resource` /
 * `attributes` / `metricKeys` throws `CortexTelemetryConfigError` with a named reason. Per-call
 * scope attributes are cleaned lazily and never throw.
 */
export function createCortexTelemetry(options: CortexTelemetryOptions): CortexTelemetry {
  const config = resolveConfig(options);

  function openSpan(info: SpanInfo): CortexSpan {
    const parent = info.parent ?? info.scope?.parent;
    const { context, parentSpanId } = resolveContext(parent, config.random);
    const startAt = config.clock();
    const kind: SpanKind = info.kind ?? 'internal';
    const attributes = spanAttributes(config, info);
    const events: SpanEvent[] = [];
    let status: SpanStatus = 'unset';
    let statusReason: string | undefined;
    let ended = false;

    return {
      context,
      setAttribute(key: string, value: TelemetryValue): void {
        if (ended) return;
        if (!isTelemetryKey(key)) return;
        const scalar = asTelemetryValue(value);
        if (scalar === undefined) return;
        if (!(key in attributes) && Object.keys(attributes).length >= TELEMETRY_LIMITS.maxKeys) {
          return;
        }
        attributes[key] = scalar;
      },
      addEvent(name: string, eventAttributes?: CortexAttributes): void {
        if (ended) return;
        events.push(
          Object.freeze({
            name,
            at: config.clock(),
            attributes: sanitizeSignalAttributes(eventAttributes),
          }),
        );
      },
      setStatus(next: 'ok' | 'error', reason?: string): void {
        if (ended) return;
        status = next;
        statusReason = reason;
      },
      end(): void {
        if (ended) return;
        ended = true;
        const record: {
          name: string;
          kind: SpanKind;
          context: TraceContext;
          parentSpanId?: string;
          startAt: number;
          endAt: number;
          status: SpanStatus;
          statusReason?: string;
          attributes: CortexAttributes;
          events: readonly SpanEvent[];
        } = {
          name: info.name,
          kind,
          context,
          startAt,
          endAt: config.clock(),
          status,
          attributes: Object.freeze(attributes),
          events: Object.freeze(events.slice()),
        };
        if (parentSpanId !== undefined) record.parentSpanId = parentSpanId;
        if (statusReason !== undefined) record.statusReason = statusReason;
        const frozen = Object.freeze(record);
        deliver(options, 'span', () => options.sink.span?.(frozen));
      },
    };
  }

  return {
    startSpan(info: SpanInfo): CortexSpan {
      try {
        return openSpan(info);
      } catch (error) {
        reportSignalError(options, error, 'span');
        return NOOP_SPAN;
      }
    },
    recordMetric(record: MetricRecord): void {
      if (!Number.isFinite(record.value)) return;
      const host = hostDimensions(config, record.scope);
      const attributes = mergeAttributes(
        projectMetricAttributes(host, config.metricKeys),
        sanitizeSignalAttributes(record.attributes),
      );
      const frozen: MetricRecord = Object.freeze({
        name: record.name,
        instrument: record.instrument,
        value: record.value,
        unit: record.unit,
        attributes,
        ...(record.scope === undefined ? {} : { scope: record.scope }),
      });
      deliver(options, 'metric', () => options.sink.metric?.(frozen));
    },
    recordLog(record: LogRecord): void {
      const attributes = mergeAttributes(
        hostDimensions(config, record.scope),
        sanitizeSignalAttributes(record.attributes),
      );
      const frozen: LogRecord = Object.freeze({
        severity: record.severity,
        body: record.body,
        attributes,
        ...(record.scope === undefined ? {} : { scope: record.scope }),
      });
      deliver(options, 'log', () => options.sink.log?.(frozen));
    },
  };
}
