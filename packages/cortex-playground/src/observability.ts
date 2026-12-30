/**
 * A bounded, in-process telemetry buffer for the playground's observation page.
 *
 * The core contract (`@agentix-e/cortex-core/observability`) defines what a signal is and never
 * stores one: a host chooses its exporter. This module is the playground's exporter — a ring-like
 * buffer per signal with a hard capacity — so the portal can show the spans, metrics and log
 * records a host's `CortexTelemetry` produced without adding a database, a network service or a
 * second storage dependency.
 *
 * ## Why bounded and why every signal has its own cap
 *
 * A long-running portal receives an unbounded stream of metrics; a buffer that grows with traffic
 * is a memory leak with a nice API. Each signal therefore keeps at most `capacity` most recent
 * records and counts what it dropped, so the page can say "oldest records were dropped" rather
 * than pretending the view is the whole history. A dropped count that only ever grows is the
 * honest signal that the capacity is too small for the traffic.
 *
 * ## Filtering and aggregation are pure functions of the snapshot
 *
 * The HTTP page re-renders from `snapshot()` on every request; nothing here mutates the snapshot
 * when a host filters it. `filterSnapshot` narrows by signal, name, attribute key/value and span
 * status; `aggregate` groups equal metric names (or an attribute's values) into count/sum/min/max
 * rows so a dimension such as `cortex.route` answers "which route costs the most tokens" without
 * a query language.
 */

import {
  createCortexTelemetry,
  type CortexAttributes,
  type CortexTelemetry,
  type CortexTelemetrySink,
  type LogRecord,
  type MetricRecord,
  type SpanRecord,
  type TelemetryValue,
} from '@agentix-e/cortex-core/observability';

/** The three signals a snapshot holds. */
export const OBSERVABILITY_SIGNALS = Object.freeze(['spans', 'metrics', 'logs'] as const);

/** One of the three signal families. */
export type ObservabilitySignal = (typeof OBSERVABILITY_SIGNALS)[number];

/** Default number of records kept per signal. */
export const DEFAULT_OBSERVABILITY_CAPACITY = 256;

/** The full state a page renders from: recent records plus what the cap evicted. */
export type ObservabilitySnapshot = {
  readonly capacity: number;
  readonly spans: readonly SpanRecord[];
  readonly metrics: readonly MetricRecord[];
  readonly logs: readonly LogRecord[];
  readonly dropped: {
    readonly spans: number;
    readonly metrics: number;
    readonly logs: number;
  };
};

/** A bounded buffer and the telemetry that feeds it. */
export type ObservabilityBuffer = {
  /** Records accepted per signal before the oldest is evicted. */
  readonly capacity: number;
  /** The telemetry a host passes into CortexMemory or the ingestion ports. */
  readonly telemetry: CortexTelemetry;
  /** The sink itself, for a host that feeds its own `createCortexTelemetry`. */
  readonly sink: CortexTelemetrySink;
  /** The current records in arrival order, newest last. */
  snapshot(): ObservabilitySnapshot;
  /** Forget every record and drop every dropped-count, for a fresh view. */
  clear(): void;
};

/** Options for {@link createObservabilityBuffer}. */
export type ObservabilityBufferOptions = {
  /** Records kept per signal; defaults to {@link DEFAULT_OBSERVABILITY_CAPACITY}. */
  readonly capacity?: number;
  /** Constant host dimensions attached to every record through the core contract. */
  readonly attributes?: CortexAttributes;
  /** Clock forwarded to `createCortexTelemetry`; defaults to the system clock. */
  readonly clock?: () => number;
  /** Random source forwarded to `createCortexTelemetry`; defaults to `Math.random`. */
  readonly random?: () => number;
};

/** A refused capacity, with a message naming the bound and the value received. */
function checkedCapacity(value: number | undefined): number {
  const capacity = value ?? DEFAULT_OBSERVABILITY_CAPACITY;
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw new RangeError(
      `observability capacity must be a positive integer; received ${String(value)}`,
    );
  }
  return capacity;
}

/**
 * Creates a bounded buffer and the telemetry that records into it.
 *
 * Every record is pushed by reference: the core freezes records before handing them to a sink,
 * so the snapshot exposes immutable objects and the buffer never copies attributes.
 */
export function createObservabilityBuffer(
  options: ObservabilityBufferOptions = {},
): ObservabilityBuffer {
  const capacity = checkedCapacity(options.capacity);
  const spans: SpanRecord[] = [];
  const metrics: MetricRecord[] = [];
  const logs: LogRecord[] = [];
  const dropped = { spans: 0, metrics: 0, logs: 0 };

  const keep = <T>(records: T[], record: T, signal: ObservabilitySignal): void => {
    records.push(record);
    if (records.length > capacity) {
      records.splice(0, records.length - capacity);
      dropped[signal] += 1;
    }
  };

  const sink: CortexTelemetrySink = {
    span: (record) => keep(spans, record, 'spans'),
    metric: (record) => keep(metrics, record, 'metrics'),
    log: (record) => keep(logs, record, 'logs'),
  };

  const telemetry = createCortexTelemetry({
    sink,
    ...(options.attributes === undefined ? {} : { attributes: options.attributes }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.random === undefined ? {} : { random: options.random }),
  });

  return {
    capacity,
    telemetry,
    sink,
    snapshot(): ObservabilitySnapshot {
      return {
        capacity,
        spans: spans.slice(),
        metrics: metrics.slice(),
        logs: logs.slice(),
        dropped: { ...dropped },
      };
    },
    clear(): void {
      spans.length = 0;
      metrics.length = 0;
      logs.length = 0;
      dropped.spans = 0;
      dropped.metrics = 0;
      dropped.logs = 0;
    },
  };
}

/** What a filter narrows a snapshot by; every field is optional and exact-match. */
export type ObservabilityFilter = {
  readonly signal?: ObservabilitySignal | undefined;
  /** Exact signal name, e.g. `cortex.memory.answer`. */
  readonly name?: string | undefined;
  /** Attribute key that must be present with `value` (or any value when `value` is absent). */
  readonly key?: string | undefined;
  /** Expected attribute value, compared as text. */
  readonly value?: string | undefined;
  /** Span status (`ok`, `error`, `unset`); ignored by metrics and logs. */
  readonly status?: string | undefined;
};

/** The text form of a telemetry value, the form a URL query compares against. */
function textOf(value: TelemetryValue): string {
  return typeof value === 'string' ? value : String(value);
}

/** True when any attribute map carries `key`, and carries `value` when one is given. */
function matchesAttributes(
  attributes: CortexAttributes,
  scope: CortexAttributes | undefined,
  key: string,
  value: string | undefined,
): boolean {
  const raw = attributes[key] ?? scope?.[key];
  if (raw === undefined) return false;
  return value === undefined || textOf(raw) === value;
}

/** Narrows one snapshot without mutating it. */
export function filterSnapshot(
  snapshot: ObservabilitySnapshot,
  filter: ObservabilityFilter,
): ObservabilitySnapshot {
  const wantName = filter.name === undefined || filter.name === '' ? undefined : filter.name;
  const wantKey = filter.key === undefined || filter.key === '' ? undefined : filter.key;
  const wantValue = filter.value === undefined || filter.value === '' ? undefined : filter.value;
  const wantStatus =
    filter.status === undefined || filter.status === '' ? undefined : filter.status;
  const signals = filter.signal === undefined ? OBSERVABILITY_SIGNALS : [filter.signal];
  const spanMatch = (record: SpanRecord): boolean =>
    (wantName === undefined || record.name === wantName) &&
    (wantStatus === undefined || record.status === wantStatus) &&
    (wantKey === undefined || matchesAttributes(record.attributes, undefined, wantKey, wantValue));
  const metricMatch = (record: MetricRecord): boolean =>
    (wantName === undefined || record.name === wantName) &&
    (wantKey === undefined ||
      matchesAttributes(record.attributes, record.scope?.attributes, wantKey, wantValue));
  // A log record carries a body rather than a name, so a name filter compares it to the body.
  const logMatch = (record: LogRecord): boolean =>
    (wantName === undefined || record.body === wantName) &&
    (wantKey === undefined ||
      matchesAttributes(record.attributes, record.scope?.attributes, wantKey, wantValue));
  return {
    capacity: snapshot.capacity,
    spans: signals.includes('spans') ? snapshot.spans.filter(spanMatch) : [],
    metrics: signals.includes('metrics') ? snapshot.metrics.filter(metricMatch) : [],
    logs: signals.includes('logs') ? snapshot.logs.filter(logMatch) : [],
    dropped: snapshot.dropped,
  };
}

/** One aggregated row: a group label and the count/sum/min/max of its observations. */
export type AggregationRow = {
  readonly group: string;
  readonly count: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
};

/** Options for {@link aggregateMetrics}: which metric to aggregate and by which dimension. */
export type AggregateOptions = {
  /** Metric name to aggregate; absent aggregates every metric name into one row. */
  readonly name?: string | undefined;
  /** Attribute key whose values form the groups; absent gives one `all` row per metric. */
  readonly key?: string | undefined;
};

/**
 * Groups metric observations and computes count/sum/min/max per group.
 *
 * The `group` label is the dimension's text value when `key` is given, otherwise the metric name
 * (or `all` when neither names a grouping). Rows are ordered by group label, so an identical
 * snapshot always renders the same table.
 */
export function aggregateMetrics(
  metrics: readonly MetricRecord[],
  options: AggregateOptions = {},
): readonly AggregationRow[] {
  const rows = new Map<string, { count: number; sum: number; min: number; max: number }>();
  for (const metric of metrics) {
    if (options.name !== undefined && metric.name !== options.name) continue;
    let group = options.name ?? 'all';
    if (options.key !== undefined) {
      const raw = metric.attributes[options.key] ?? metric.scope?.attributes?.[options.key];
      if (raw === undefined) continue;
      group = textOf(raw);
    }
    const current = rows.get(group);
    if (current === undefined) {
      rows.set(group, { count: 1, sum: metric.value, min: metric.value, max: metric.value });
    } else {
      current.count += 1;
      current.sum += metric.value;
      current.min = Math.min(current.min, metric.value);
      current.max = Math.max(current.max, metric.value);
    }
  }
  return [...rows.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([group, row]) => ({ group, ...row }));
}
