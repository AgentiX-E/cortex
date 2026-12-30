import { describe, expect, it } from 'vitest';
import { CORTEX_METRICS, CORTEX_SPANS } from '../catalog.js';
import {
  asTelemetryValue,
  isReservedAttributeKey,
  isTelemetryKey,
  mergeAttributes,
  projectMetricAttributes,
  sanitizeHostAttributes,
  sanitizeSignalAttributes,
  validateConfigAttributes,
  validateMetricKeys,
} from '../dimensions.js';
import { CortexTelemetryConfigError } from '../contract.js';

function keys(count: number, prefix = 'k'): Record<string, string> {
  const out: Record<string, string> = {};
  for (let index = 0; index < count; index += 1) out[`${prefix}${index}`] = 'v';
  return out;
}

describe('dimension helpers', () => {
  it('recognises the four reserved prefixes and only those', () => {
    for (const key of ['cortex.route', 'gen_ai.system', 'error.type', 'otel.scope']) {
      expect(isReservedAttributeKey(key)).toBe(true);
    }
    expect(isReservedAttributeKey('app.tenant')).toBe(false);
    expect(isReservedAttributeKey('cortex')).toBe(false);
  });

  it('matches the key grammar', () => {
    expect(isTelemetryKey('app_id')).toBe(true);
    expect(isTelemetryKey('a')).toBe(true);
    expect(isTelemetryKey('1bad')).toBe(false);
    expect(isTelemetryKey('bad key')).toBe(false);
    expect(isTelemetryKey('a'.repeat(129))).toBe(false);
    expect(isTelemetryKey('a'.repeat(128))).toBe(true);
  });

  it('accepts strings, finite numbers and booleans as scalars only', () => {
    expect(asTelemetryValue('ok')).toBe('ok');
    expect(asTelemetryValue('a'.repeat(256))).toBe('a'.repeat(256));
    expect(asTelemetryValue('a'.repeat(257))).toBeUndefined();
    expect(asTelemetryValue(0.5)).toBe(0.5);
    expect(asTelemetryValue(Number.NaN)).toBeUndefined();
    expect(asTelemetryValue(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(asTelemetryValue(true)).toBe(true);
    expect(asTelemetryValue(null)).toBeUndefined();
    expect(asTelemetryValue(undefined)).toBeUndefined();
    expect(asTelemetryValue({ nested: 1 })).toBeUndefined();
    expect(asTelemetryValue(['a'])).toBeUndefined();
  });
});

describe('validateConfigAttributes', () => {
  it('returns a frozen empty bag for undefined', () => {
    const bag = validateConfigAttributes('resource', undefined);
    expect(bag).toEqual({});
    expect(Object.isFrozen(bag)).toBe(true);
  });

  it('returns a frozen copy of a valid bag', () => {
    const input = { 'tenant.id': 'acme', 'app.retries': 2, 'app.debug': false };
    const bag = validateConfigAttributes('resource', input);
    expect(bag).toEqual(input);
    expect(Object.isFrozen(bag)).toBe(true);
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'x'],
  ])('rejects %s as non-scalar', (_label, value) => {
    expect(() => validateConfigAttributes('resource', value)).toThrowError(
      CortexTelemetryConfigError,
    );
    try {
      validateConfigAttributes('resource', value);
    } catch (error) {
      expect((error as CortexTelemetryConfigError).reason).toBe('non-scalar');
    }
  });

  it('rejects a bag over 64 keys', () => {
    expect(() => validateConfigAttributes('resource', keys(65))).toThrowError(/too-many|limit/);
    try {
      validateConfigAttributes('resource', keys(65));
    } catch (error) {
      expect((error as CortexTelemetryConfigError).reason).toBe('too-many');
    }
  });

  it('rejects bad keys, reserved keys, long values and non-scalar values by reason', () => {
    const cases: [string, unknown, string][] = [
      ['bad-key', { '1bad': 'x' }, 'bad-key'],
      ['reserved-key', { 'cortex.route': 'x' }, 'reserved-key'],
      ['too-long', { 'app.note': 'a'.repeat(257) }, 'too-long'],
      ['object', { 'app.obj': { a: 1 } }, 'non-scalar'],
      ['array', { 'app.list': [1] }, 'non-scalar'],
      ['nan', { 'app.num': Number.NaN }, 'non-scalar'],
      ['infinity', { 'app.num': Number.POSITIVE_INFINITY }, 'non-scalar'],
    ];
    for (const [label, input, reason] of cases) {
      try {
        validateConfigAttributes(label, input);
        throw new Error(`expected ${label} to throw`);
      } catch (error) {
        expect(error).toBeInstanceOf(CortexTelemetryConfigError);
        expect((error as CortexTelemetryConfigError).reason).toBe(reason);
      }
    }
  });
});

describe('validateMetricKeys', () => {
  it('returns undefined when unset and a frozen list when valid', () => {
    expect(validateMetricKeys(undefined)).toBeUndefined();
    const keysValue = validateMetricKeys(['tenant.id', 'app.arm']);
    expect(keysValue).toEqual(['tenant.id', 'app.arm']);
    expect(Object.isFrozen(keysValue)).toBe(true);
  });

  it('rejects non-arrays, oversized lists, bad entries and reserved entries', () => {
    const cases: [unknown, string][] = [
      ['tenant.id', 'bad-key'],
      [Object.keys(keys(65)), 'too-many'],
      [[42] as unknown as string[], 'bad-key'],
      [['1bad'] as unknown as string[], 'bad-key'],
      [['cortex.tenant'] as unknown as string[], 'reserved-key'],
    ];
    for (const [input, reason] of cases) {
      try {
        validateMetricKeys(input);
        throw new Error('expected throw');
      } catch (error) {
        expect(error).toBeInstanceOf(CortexTelemetryConfigError);
        expect((error as CortexTelemetryConfigError).reason).toBe(reason);
      }
    }
  });
});

describe('sanitizeHostAttributes', () => {
  it('drops the invalid entries and keeps the rest', () => {
    const input: Record<string, unknown> = {
      'tenant.id': 'acme',
      'app.ratio': 0.5,
      'app.flag': true,
      'cortex.route': 'forged',
      'gen_ai.model': 'forged',
      '1bad': 'x',
      'app.note': 'a'.repeat(257),
      'app.nan': Number.NaN,
      'app.inf': Number.POSITIVE_INFINITY,
      'app.obj': { nested: true },
      'app.null': null,
    };
    expect(sanitizeHostAttributes(input)).toEqual({
      'tenant.id': 'acme',
      'app.ratio': 0.5,
      'app.flag': true,
    });
  });

  it('returns a frozen empty bag for non-objects and all-invalid bags', () => {
    expect(sanitizeHostAttributes(undefined)).toEqual({});
    expect(sanitizeHostAttributes(null)).toEqual({});
    expect(sanitizeHostAttributes('x')).toEqual({});
    expect(sanitizeHostAttributes([])).toEqual({});
    expect(sanitizeHostAttributes({ 'cortex.x': 'y' })).toEqual({});
  });

  it('caps the accepted keys at 64', () => {
    const input = keys(70);
    const cleaned = sanitizeHostAttributes(input);
    expect(Object.keys(cleaned)).toHaveLength(64);
    expect(cleaned['k63']).toBe('v');
    expect(cleaned['k64']).toBeUndefined();
  });
});

describe('sanitizeSignalAttributes', () => {
  it('allows reserved keys but still drops bad keys and non-scalars', () => {
    const cleaned = sanitizeSignalAttributes({
      'cortex.route': 'hybrid',
      'gen_ai.request.model': 'deepseek-chat',
      'app.tenant': 'acme',
      'bad key': 'x',
      'app.obj': { a: 1 },
      'app.nan': Number.NaN,
      'app.long': 'a'.repeat(257),
    });
    expect(cleaned).toEqual({
      'cortex.route': 'hybrid',
      'gen_ai.request.model': 'deepseek-chat',
      'app.tenant': 'acme',
    });
  });

  it('returns a frozen empty bag for undefined and caps at 64 keys', () => {
    expect(sanitizeSignalAttributes(undefined)).toEqual({});
    expect(sanitizeSignalAttributes(null)).toEqual({});
    const cleaned = sanitizeSignalAttributes(keys(70, 'cortex.k'));
    expect(Object.keys(cleaned)).toHaveLength(64);
  });
});

describe('mergeAttributes', () => {
  it('merges left to right, later bags win and undefined bags are skipped', () => {
    const merged = mergeAttributes({ 'tenant.id': 'acme', 'app.name': 'host' }, undefined, {
      'app.name': 'override',
      'app.arm': 'b',
    });
    expect(merged).toEqual({ 'tenant.id': 'acme', 'app.name': 'override', 'app.arm': 'b' });
    expect(Object.isFrozen(merged)).toBe(true);
  });

  it('skips runtime garbage values and returns a frozen empty bag when nothing survives', () => {
    const merged = mergeAttributes(
      { 'app.ok': 'yes', 'app.bad': Number.NaN as never },
      { 'app.bad2': null as never },
    );
    expect(merged).toEqual({ 'app.ok': 'yes' });
    expect(mergeAttributes(undefined)).toEqual({});
    expect(mergeAttributes({})).toEqual({});
  });

  it('caps the merged bag at 64 keys while still allowing overrides of existing keys', () => {
    const first = keys(64, 'a');
    const second = { ...keys(10, 'b'), a5: 'override' };
    const merged = mergeAttributes(first, second);
    expect(Object.keys(merged)).toHaveLength(64);
    expect(merged['a5']).toBe('override');
    expect(merged['b0']).toBeUndefined();
  });
});

describe('projectMetricAttributes', () => {
  it('keeps every host key when no allowlist is configured', () => {
    const bag = { 'tenant.id': 'acme', 'app.request.id': 'r-1' };
    expect(projectMetricAttributes(bag, undefined)).toBe(bag);
  });

  it('keeps only allowlisted keys and returns a frozen empty bag when none match', () => {
    const bag = { 'tenant.id': 'acme', 'app.request.id': 'r-1', 'app.arm': 'b' };
    expect(projectMetricAttributes(bag, ['tenant.id', 'app.arm'])).toEqual({
      'tenant.id': 'acme',
      'app.arm': 'b',
    });
    expect(projectMetricAttributes(bag, ['other'])).toEqual({});
  });
});

describe('catalogue integrity', () => {
  it('has unique span and metric names with non-empty metadata', () => {
    const spanNames = CORTEX_SPANS.map((entry) => entry.name);
    expect(new Set(spanNames).size).toBe(spanNames.length);
    for (const entry of CORTEX_SPANS) {
      expect(entry.name.startsWith('cortex.')).toBe(true);
      expect(entry.package).not.toBe('');
      expect(entry.description).not.toBe('');
    }
    const metricNames = CORTEX_METRICS.map((entry) => entry.name);
    expect(new Set(metricNames).size).toBe(metricNames.length);
    for (const entry of CORTEX_METRICS) {
      expect(entry.name.startsWith('cortex.')).toBe(true);
      expect(entry.unit).not.toBe('');
      expect(['counter', 'histogram', 'gauge']).toContain(entry.instrument);
    }
  });
});
