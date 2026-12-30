/**
 * `@agentix-e/cortex-core/observability` — the public telemetry surface.
 *
 * A subpath rather than a root export, for the same reason `./ontology` and `./isolation` are:
 * a consumer that never attaches a sink should not pay for the contracts in its bundle, and the
 * root barrel stays exactly as it was.
 *
 * What a host needs, in order:
 *
 * 1. `createCortexTelemetry({ sink, resource, attributes, metricKeys, onError })` — wire callbacks.
 * 2. `CortexTelemetry` / `CortexTelemetrySink` / `SpanRecord` / `MetricRecord` / `LogRecord` — the
 *    structural contract (no OpenTelemetry import required).
 * 3. `CORTEX_SPANS` / `CORTEX_METRICS` / `CORTEX_VALIDATION_SURFACES` — the frozen catalogue.
 * 4. `sanitizeHostAttributes` / `mergeAttributes` — the dimension rules, exported so a host-side
 *    adapter can reproduce the cleaning without guessing.
 */
export { CortexTelemetryConfigError } from './contract.js';
export type {
  CortexAttributes,
  CortexSpan,
  CortexTelemetry,
  CortexTelemetryErrorReason,
  CortexTelemetryOptions,
  CortexTelemetrySignal,
  CortexTelemetrySink,
  LogRecord,
  LogSeverity,
  MetricInstrument,
  MetricRecord,
  SpanEvent,
  SpanInfo,
  SpanKind,
  SpanRecord,
  SpanStatus,
  TelemetryScope,
  TelemetryValue,
  TraceContext,
} from './contract.js';
export type { MetricCatalogEntry, SpanCatalogEntry } from './catalog.js';
export {
  CORTEX_METRICS,
  CORTEX_RESERVED_PREFIXES,
  CORTEX_SPANS,
  CORTEX_VALIDATION_SURFACES,
  TELEMETRY_LIMITS,
} from './catalog.js';
export { mergeAttributes, projectMetricAttributes, sanitizeHostAttributes } from './dimensions.js';
export { NOOP_TELEMETRY, createCortexTelemetry } from './telemetry.js';
