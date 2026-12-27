/**
 * The registry: registration, collision, override, resolution and the capability table.
 */
import { describe, expect, it } from 'vitest';
import type { AdapterEntry, Decoder, FormatDetector } from '../spi/contracts.js';
import { createRegistry } from '../registry/registry.js';

const decoder = (
  formatId: string,
  version = '1',
  capabilities: Decoder['capabilities'] = [],
): Decoder => ({
  formatId,
  version,
  capabilities,
  decode: () => ({ chunks: [], refusals: [] }),
});

const detector = (id: string, version = '1'): FormatDetector => ({
  id,
  version,
  probe: () => ({
    ok: true,
    formatId: 'unused',
    version: '1',
    encoding: 'utf-8',
    confidence: 1,
  }),
});

const connector = { id: 'c', open: async function* () {} };

describe('register and validate', () => {
  it('accepts an entry with a decoder and refuses a malformed one', () => {
    const registry = createRegistry();
    expect(registry.register({ decoder: decoder('a') })).toMatchObject({ ok: true });
    expect(registry.register(null as unknown as AdapterEntry)).toMatchObject({
      ok: false,
      refusal: { reason: 'invalid-entry' },
    });
    expect(registry.register({} as AdapterEntry)).toMatchObject({
      ok: false,
      refusal: { reason: 'invalid-entry', detail: 'adapter entry carries no decoder' },
    });
    expect(registry.register({ decoder: decoder('') })).toMatchObject({
      ok: false,
      refusal: { reason: 'invalid-entry', detail: 'decoder.formatId must be a non-empty string' },
    });
    expect(registry.register({ decoder: { ...decoder('x'), formatId: '  ' } })).toMatchObject({
      ok: false,
      refusal: { reason: 'invalid-entry' },
    });
    expect(registry.register({ decoder: decoder('x', '') })).toMatchObject({
      ok: false,
      refusal: { reason: 'invalid-entry', detail: 'decoder.version must be a non-empty string' },
    });
  });

  it('refuses a detector without an id or a version', () => {
    const registry = createRegistry();
    const emptyId = { ...detector('d'), id: '' };
    const emptyVersion = { ...detector('d'), version: '' };
    expect(registry.register({ decoder: decoder('a'), detector: emptyId })).toMatchObject({
      ok: false,
      refusal: {
        reason: 'invalid-entry',
        detail: 'detector.id and detector.version must be non-empty strings',
      },
    });
    expect(registry.register({ decoder: decoder('a'), detector: emptyVersion })).toMatchObject({
      ok: false,
      refusal: { reason: 'invalid-entry' },
    });
  });

  it('refuses a second registration of the same format and version', () => {
    const registry = createRegistry();
    expect(registry.register({ decoder: decoder('a') })).toMatchObject({ ok: true });
    const second = registry.register({ decoder: decoder('a') });
    expect(second).toMatchObject({ ok: false, refusal: { reason: 'duplicate-format' } });
    if (!second.ok) expect(second.refusal.detail).toContain('a@1');
  });

  it('registers entries given at construction and throws on a refused one', () => {
    const registry = createRegistry([{ decoder: decoder('a') }, { decoder: decoder('b', '2') }]);
    expect(registry.capabilities().map((row) => `${row.formatId}@${row.version}`)).toEqual([
      'a@1',
      'b@2',
    ]);
    expect(() => createRegistry([{ decoder: decoder('a') }, { decoder: decoder('a') }])).toThrow(
      /duplicate-format/,
    );
  });
});

describe('override', () => {
  it('replaces an existing entry and refuses a missing one', () => {
    const registry = createRegistry([{ decoder: decoder('a', '1', []) }]);
    const replaced = registry.override({
      decoder: decoder('a', '1', ['span-addressable']),
      detector: detector('d'),
      connector,
      binding: { category: 'ontology', assembly: 'ontology', functions: ['compileOntology'] },
    });
    expect(replaced).toMatchObject({ ok: true });
    expect(registry.capabilities()).toEqual([
      {
        formatId: 'a',
        version: '1',
        capabilities: ['span-addressable'],
        hasDetector: true,
        hasConnector: true,
        hasBinding: true,
      },
    ]);
    expect(registry.override({ decoder: decoder('missing') })).toMatchObject({
      ok: false,
      refusal: { reason: 'unknown-format' },
    });
    expect(registry.override({ decoder: decoder('') })).toMatchObject({
      ok: false,
      refusal: { reason: 'invalid-entry' },
    });
  });
});

describe('resolve', () => {
  it('resolves by name and version, and refuses unknown or ambiguous requests', () => {
    const registry = createRegistry([
      { decoder: decoder('a', '1') },
      { decoder: decoder('a', '2') },
      { decoder: decoder('b') },
    ]);
    expect(registry.resolve('a', '2')).toMatchObject({
      ok: true,
      value: { formatId: 'a', version: '2' },
    });
    expect(registry.resolve('b')).toMatchObject({
      ok: true,
      value: { formatId: 'b', version: '1' },
    });
    expect(registry.resolve('a', '3')).toMatchObject({
      ok: false,
      refusal: { reason: 'unknown-format' },
    });
    const ambiguous = registry.resolve('a');
    expect(ambiguous).toMatchObject({ ok: false, refusal: { reason: 'ambiguous-format' } });
    if (!ambiguous.ok) expect(ambiguous.refusal.detail).toContain('1, 2');
    expect(registry.resolve('zzz')).toMatchObject({
      ok: false,
      refusal: { reason: 'unknown-format' },
    });
  });

  it('carries detector, connector and binding only when they were registered', () => {
    const registry = createRegistry([
      {
        decoder: decoder('a'),
        detector: detector('d'),
        connector,
        binding: {
          category: 'episodic',
          assembly: 'knowledge-memory',
          functions: ['projectAtoms'],
        },
      },
      { decoder: decoder('b') },
    ]);
    const full = registry.resolve('a');
    if (!full.ok) throw new Error('expected a resolution');
    expect(full.value.detector?.id).toBe('d');
    expect(full.value.connector).toBe(connector);
    expect(full.value.binding?.category).toBe('episodic');
    const bare = registry.resolve('b', '1');
    if (!bare.ok) throw new Error('expected a resolution');
    expect('detector' in bare.value).toBe(false);
    expect('connector' in bare.value).toBe(false);
    expect('binding' in bare.value).toBe(false);
  });
});

describe('detectors and capabilities', () => {
  it('lists detectors in format order and skips entries without one', () => {
    const registry = createRegistry([
      { decoder: decoder('zeta'), detector: detector('zeta-detector') },
      { decoder: decoder('alpha', '2') },
      { decoder: decoder('alpha', '1'), detector: detector('alpha-detector-1') },
      { decoder: decoder('beta'), detector: detector('beta-detector') },
    ]);
    expect(registry.detectors().map((one) => one.id)).toEqual([
      'alpha-detector-1',
      'beta-detector',
      'zeta-detector',
    ]);
    expect(registry.capabilities().map((row) => `${row.formatId}@${row.version}`)).toEqual([
      'alpha@1',
      'alpha@2',
      'beta@1',
      'zeta@1',
    ]);
  });

  it('orders two versions of one format by version number', () => {
    const forwards = createRegistry([
      { decoder: decoder('a', '1') },
      { decoder: decoder('a', '2') },
    ]);
    expect(forwards.capabilities().map((row) => row.version)).toEqual(['1', '2']);
    const backwards = createRegistry([
      { decoder: decoder('a', '2') },
      { decoder: decoder('a', '1') },
    ]);
    expect(backwards.capabilities().map((row) => row.version)).toEqual(['1', '2']);
    const three = createRegistry([
      { decoder: decoder('a', '3') },
      { decoder: decoder('a', '1') },
      { decoder: decoder('a', '2') },
    ]);
    expect(three.capabilities().map((row) => row.version)).toEqual(['1', '2', '3']);
  });

  it('sorts by format and reports absent optional roles as false', () => {
    const registry = createRegistry([{ decoder: decoder('only') }]);
    expect(registry.capabilities()).toEqual([
      {
        formatId: 'only',
        version: '1',
        capabilities: [],
        hasDetector: false,
        hasConnector: false,
        hasBinding: false,
      },
    ]);
  });
});
