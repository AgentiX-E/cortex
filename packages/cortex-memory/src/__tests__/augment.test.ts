import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCortexTelemetry,
  type LogRecord,
  type MetricRecord,
  type SpanRecord,
} from '@agentix-e/cortex-core/observability';
import { augmentContext, type Augmentation, type ContextAugmenter } from '../augment.js';
import { digestOfText } from '../envelope.js';

function harness() {
  const spans: SpanRecord[] = [];
  const metrics: MetricRecord[] = [];
  const logs: LogRecord[] = [];
  const telemetry = createCortexTelemetry({
    sink: {
      span: (record) => void spans.push(record),
      metric: (record) => void metrics.push(record),
      log: (record) => void logs.push(record),
    },
    attributes: { 'tenant.id': 'acme' },
    clock: (() => {
      let tick = 0;
      return () => ++tick;
    })(),
    random: () => 0.5,
  });
  return { spans, metrics, logs, telemetry };
}

function block(provider: string, text: string, extra: Partial<Augmentation> = {}): Augmentation {
  return {
    provider,
    text,
    digest: digestOfText(text),
    placement: 'stable',
    ...extra,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('augmentContext', () => {
  it('returns an empty result without calling any provider when the list is empty', async () => {
    const result = await augmentContext({
      augmenters: [],
      request: { question: 'q', route: 'flat', budgetChars: 100 },
    });
    expect(result).toEqual({ text: '', readings: [], attempts: [] });
  });

  it('joins successful blocks in order and records readings and spans', async () => {
    const { spans, metrics, logs, telemetry } = harness();
    const first: ContextAugmenter = {
      id: 'alpha',
      augment: () => block('alpha', 'first', { version: 'v1' }),
    };
    const second: ContextAugmenter = {
      id: 'beta',
      augment: async () => block('beta', 'second'),
    };
    const result = await augmentContext({
      augmenters: [first, second],
      request: {
        question: 'q',
        route: 'flat',
        budgetChars: 100,
        telemetry: { attributes: { 'tenant.id': 'acme' } },
      },
      telemetry,
    });
    expect(result.text).toBe('first\n\nsecond');
    expect(result.readings).toEqual([
      { provider: 'alpha', digest: digestOfText('first'), chars: 5, version: 'v1' },
      { provider: 'beta', digest: digestOfText('second'), chars: 6 },
    ]);
    expect(result.attempts).toEqual([
      { provider: 'alpha', outcome: 'ok' },
      { provider: 'beta', outcome: 'ok' },
    ]);
    expect(spans).toHaveLength(2);
    expect(spans[0]?.name).toBe('cortex.context.augment');
    expect(spans[0]?.attributes['cortex.augment.chars']).toBe(5);
    expect(spans[0]?.attributes['cortex.augment.digest']).toBe(digestOfText('first'));
    expect(spans[0]?.attributes['cortex.augment.version']).toBe('v1');
    expect(spans[0]?.attributes['tenant.id']).toBe('acme');
    expect(spans[0]?.status).toBe('ok');
    expect(metrics.filter((row) => row.name === 'cortex.context.augment.calls')).toHaveLength(2);
    expect(metrics.filter((row) => row.name === 'cortex.context.augment.chars')).toHaveLength(2);
    expect(logs).toHaveLength(0);
  });

  it('treats a missing or empty block as empty and keeps the prompt unchanged', async () => {
    const { metrics, logs, telemetry } = harness();
    const absent: ContextAugmenter = { id: 'alpha', augment: () => undefined };
    const blank: ContextAugmenter = { id: 'beta', augment: () => block('beta', '') };
    const result = await augmentContext({
      augmenters: [absent, blank],
      request: { question: 'q', route: 'flat', budgetChars: 100 },
      telemetry,
    });
    expect(result.text).toBe('');
    expect(result.attempts.map((row) => row.outcome)).toEqual(['empty', 'empty']);
    expect(logs).toHaveLength(0);
    expect(metrics.some((row) => row.name === 'cortex.context.augment.calls')).toBe(true);
  });

  it('refuses an augmenter with an invalid identifier before calling it', async () => {
    const { telemetry } = harness();
    let called = false;
    const bad: ContextAugmenter = {
      id: 'Bad Id',
      augment: () => {
        called = true;
        return undefined;
      },
    };
    const result = await augmentContext({
      augmenters: [bad],
      request: { question: 'q', route: 'flat', budgetChars: 100 },
      telemetry,
    });
    expect(called).toBe(false);
    expect(result.attempts).toEqual([
      { provider: 'Bad Id', outcome: 'refused', reason: 'invalid-provider' },
    ]);
  });

  it('refuses malformed values with a closed reason and continues to the next provider', async () => {
    const { telemetry } = harness();
    const cases: Array<[ContextAugmenter, string]> = [
      [{ id: 'nullish', augment: () => null as unknown as Augmentation }, 'invalid-shape'],
      [
        {
          id: 'notext',
          augment: () => ({ ...block('notext', 'x'), text: 1 as unknown as string }),
        },
        'invalid-shape',
      ],
      [
        {
          id: 'baddprovider',
          augment: () => ({ ...block('baddprovider', 'x'), provider: 'BAD' }),
        },
        'invalid-provider',
      ],
      [{ id: 'mismatch', augment: () => block('other', 'x') }, 'provider-mismatch'],
      [
        {
          id: 'placement',
          augment: () => ({ ...block('placement', 'x'), placement: 'dynamic' as 'stable' }),
        },
        'invalid-placement',
      ],
      [
        {
          id: 'digest',
          augment: () => ({ ...block('digest', 'x'), digest: 'deadbeef' }),
        },
        'digest-mismatch',
      ],
      [{ id: 'budget', augment: () => block('budget', 'x'.repeat(20)) }, 'over-budget'],
    ];
    for (const [augmenter, reason] of cases) {
      const result = await augmentContext({
        augmenters: [augmenter, { id: 'after', augment: () => block('after', 'ok') }],
        request: {
          question: 'q',
          route: 'flat',
          budgetChars: 10,
          telemetry: { attributes: { 'tenant.id': 'acme' } },
        },
        telemetry,
      });
      expect(result.attempts[0]).toMatchObject({
        provider: augmenter.id,
        outcome: 'refused',
        reason,
      });
      expect(result.attempts[1]).toEqual({ provider: 'after', outcome: 'ok' });
      expect(result.text).toBe('ok');
    }
  });

  it('isolates a thrown provider, including a non-Error rejection', async () => {
    const { telemetry } = harness();
    const thrown: ContextAugmenter = {
      id: 'throws',
      augment: () => {
        throw new Error('boom');
      },
    };
    const rejects: ContextAugmenter = {
      id: 'rejects',
      augment: () => Promise.reject('plain string'),
    };
    const result = await augmentContext({
      augmenters: [thrown, rejects, { id: 'fine', augment: () => block('fine', 'ok') }],
      request: { question: 'q', route: 'flat', budgetChars: 100 },
      telemetry,
    });
    expect(result.attempts).toEqual([
      { provider: 'throws', outcome: 'error', reason: 'threw' },
      { provider: 'rejects', outcome: 'error', reason: 'threw' },
      { provider: 'fine', outcome: 'ok' },
    ]);
    expect(result.text).toBe('ok');
  });

  it('times out a provider that declares a timeout and aborts its signal', async () => {
    const { telemetry } = harness();
    vi.useFakeTimers();
    let aborted = false;
    const slow: ContextAugmenter = {
      id: 'slow',
      timeoutMs: 25,
      augment: (request) =>
        new Promise((resolve) => {
          request.signal?.addEventListener('abort', () => {
            aborted = true;
            resolve(undefined);
          });
        }),
    };
    const pending = augmentContext({
      augmenters: [slow],
      request: { question: 'q', route: 'flat', budgetChars: 100 },
      telemetry,
    });
    await vi.advanceTimersByTimeAsync(50);
    const result = await pending;
    expect(result.attempts).toEqual([{ provider: 'slow', outcome: 'timeout' }]);
    expect(aborted).toBe(true);
    expect(result.text).toBe('');
  });
});
