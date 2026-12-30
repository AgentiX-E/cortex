/**
 * Dimension governance: what a host may attach, what is silently dropped and what is rejected.
 *
 * Hosts want to filter and aggregate by their own dimensions (`tenant.id`, `app.workspace.id`,
 * `app.experiment.arm`). They must not be able to forge instrumentation namespaces, and a single
 * request cannot be allowed to blow up a metric's cardinality with an unbounded object. The two
 * entry points reflect that tension:
 *
 * - `validateConfigAttributes` is strict. Construction is the host's own code and a mistake there
 *   is a configuration bug that should fail loudly, by name.
 * - `sanitizeHostAttributes` is lenient. It runs on every per-call scope; invalid entries are
 *   dropped rather than thrown, because telemetry must never break a request.
 */

import { CORTEX_RESERVED_PREFIXES, TELEMETRY_LIMITS } from './catalog.js';
import {
  CortexTelemetryConfigError,
  type CortexAttributes,
  type CortexTelemetryErrorReason,
  type TelemetryValue,
} from './contract.js';

const KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/;

const EMPTY_ATTRIBUTES: CortexAttributes = Object.freeze({});

/** True when a key belongs to a namespace only instrumentation may write. */
export function isReservedAttributeKey(key: string): boolean {
  return CORTEX_RESERVED_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** True when a key matches the telemetry key grammar. */
export function isTelemetryKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

/** Returns the value when it is an accepted scalar, otherwise `undefined`. */
export function asTelemetryValue(value: unknown): TelemetryValue | undefined {
  return scalarValue(value);
}

function scalarString(value: string): string | undefined {
  return value.length <= TELEMETRY_LIMITS.maxStringLength ? value : undefined;
}

function scalarNumber(value: number): number | undefined {
  return Number.isFinite(value) ? value : undefined;
}

/** Returns the value when it is an accepted scalar, otherwise `undefined`. */
function scalarValue(value: unknown): TelemetryValue | undefined {
  if (typeof value === 'string') return scalarString(value);
  if (typeof value === 'number') return scalarNumber(value);
  if (typeof value === 'boolean') return value;
  return undefined;
}

function asRecord(input: unknown): Record<string, unknown> | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  return input as Record<string, unknown>;
}

function fail(label: string, message: string, reason: CortexTelemetryErrorReason): never {
  throw new CortexTelemetryConfigError(`${label}: ${message}`, reason);
}

/**
 * Validates a construction-time attribute bag and returns a frozen copy.
 *
 * Throws `CortexTelemetryConfigError` with a named reason: `non-scalar`, `too-many`, `bad-key`,
 * `reserved-key` or `too-long`.
 */
export function validateConfigAttributes(label: string, input: unknown): CortexAttributes {
  if (input === undefined) return EMPTY_ATTRIBUTES;
  const record = asRecord(input);
  if (record === undefined) fail(label, 'must be a plain attribute bag', 'non-scalar');
  const entries = Object.entries(record);
  if (entries.length > TELEMETRY_LIMITS.maxKeys) {
    fail(label, `has ${entries.length} keys; the limit is ${TELEMETRY_LIMITS.maxKeys}`, 'too-many');
  }
  const out: Record<string, TelemetryValue> = {};
  for (const [key, value] of entries) {
    if (!KEY_PATTERN.test(key))
      fail(label, `key ${JSON.stringify(key)} is not a valid key`, 'bad-key');
    if (isReservedAttributeKey(key))
      fail(label, `key ${JSON.stringify(key)} is reserved`, 'reserved-key');
    if (typeof value === 'string' && value.length > TELEMETRY_LIMITS.maxStringLength) {
      fail(
        label,
        `value for ${JSON.stringify(key)} exceeds ${TELEMETRY_LIMITS.maxStringLength} characters`,
        'too-long',
      );
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      fail(label, `value for ${JSON.stringify(key)} must be a scalar`, 'non-scalar');
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      fail(label, `value for ${JSON.stringify(key)} must be finite`, 'non-scalar');
    }
    out[key] = value;
  }
  return Object.freeze(out);
}

/** Validates the metric-side allowlist. Unset keeps every host dimension. */
export function validateMetricKeys(input: unknown): readonly string[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) fail('metricKeys', 'must be an array of attribute keys', 'bad-key');
  if (input.length > TELEMETRY_LIMITS.maxKeys) {
    fail(
      'metricKeys',
      `has ${input.length} keys; the limit is ${TELEMETRY_LIMITS.maxKeys}`,
      'too-many',
    );
  }
  const keys: string[] = [];
  for (const key of input) {
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
      fail('metricKeys', `entry ${JSON.stringify(key)} is not a valid key`, 'bad-key');
    }
    if (isReservedAttributeKey(key)) {
      fail('metricKeys', `entry ${JSON.stringify(key)} is reserved`, 'reserved-key');
    }
    keys.push(key);
  }
  return Object.freeze(keys);
}

/**
 * Cleans a host-supplied per-call attribute bag. Invalid entries are dropped, never thrown:
 * reserved prefixes, bad keys, non-finite numbers, non-scalars, over-long strings and anything past
 * the 64-key cap. Returns a frozen bag (a shared empty bag when nothing survives).
 */
export function sanitizeHostAttributes(input: unknown): CortexAttributes {
  const record = asRecord(input);
  if (record === undefined) return EMPTY_ATTRIBUTES;
  const out: Record<string, TelemetryValue> = {};
  let accepted = 0;
  for (const [key, value] of Object.entries(record)) {
    if (accepted >= TELEMETRY_LIMITS.maxKeys) break;
    if (!KEY_PATTERN.test(key) || isReservedAttributeKey(key)) continue;
    const scalar = scalarValue(value);
    if (scalar === undefined) continue;
    out[key] = scalar;
    accepted += 1;
  }
  return accepted === 0 ? EMPTY_ATTRIBUTES : Object.freeze(out);
}

/**
 * Cleans instrumentation attributes: reserved keys are allowed (instrumentation owns them), but the
 * scalar, key and length rules still apply. Returns a frozen bag.
 */
export function sanitizeSignalAttributes(input: unknown): CortexAttributes {
  const record = asRecord(input);
  if (record === undefined) return EMPTY_ATTRIBUTES;
  const out: Record<string, TelemetryValue> = {};
  let accepted = 0;
  for (const [key, value] of Object.entries(record)) {
    if (accepted >= TELEMETRY_LIMITS.maxKeys) break;
    if (!KEY_PATTERN.test(key)) continue;
    const scalar = scalarValue(value);
    if (scalar === undefined) continue;
    out[key] = scalar;
    accepted += 1;
  }
  return accepted === 0 ? EMPTY_ATTRIBUTES : Object.freeze(out);
}

/** Merges attribute bags left to right; later bags win. Returns a frozen bag. */
export function mergeAttributes(
  ...bags: readonly (CortexAttributes | undefined)[]
): CortexAttributes {
  const out: Record<string, TelemetryValue> = {};
  for (const bag of bags) {
    if (bag === undefined) continue;
    for (const [key, value] of Object.entries(bag)) {
      const scalar = scalarValue(value);
      if (scalar === undefined) continue;
      if (key in out) {
        out[key] = scalar;
        continue;
      }
      if (Object.keys(out).length >= TELEMETRY_LIMITS.maxKeys) continue;
      out[key] = scalar;
    }
  }
  return Object.keys(out).length === 0 ? EMPTY_ATTRIBUTES : Object.freeze(out);
}

/** Projects host dimensions onto the metric allowlist. `undefined` keeps every key. */
export function projectMetricAttributes(
  attributes: CortexAttributes,
  metricKeys: readonly string[] | undefined,
): CortexAttributes {
  if (metricKeys === undefined) return attributes;
  const allowed = new Set(metricKeys);
  const out: Record<string, TelemetryValue> = {};
  let count = 0;
  for (const [key, value] of Object.entries(attributes)) {
    if (!allowed.has(key)) continue;
    out[key] = value;
    count += 1;
  }
  return count === 0 ? EMPTY_ATTRIBUTES : Object.freeze(out);
}
