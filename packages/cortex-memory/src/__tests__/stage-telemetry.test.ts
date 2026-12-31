/**
 * Stage-level telemetry: the retrieve sub-spans, the admission/write-gate spans, the prompt-build
 * span and the nightly consolidation span.
 *
 * Each assertion reads only the records a sink receives and the product result the caller got,
 * so the test states the observable contract rather than a private call sequence.
 */
import { describe, expect, it } from 'vitest';
import type { LLM, MemoryValue, ValueFunction } from '@agentix-e/cortex-core';
import {
  createCortexTelemetry,
  type LogRecord,
  type MetricRecord,
  type SpanRecord,
} from '@agentix-e/cortex-core/observability';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import { digestOfText } from '../envelope.js';
import { Corpus } from '../corpus.js';
import { CortexMemory } from '../memory.js';
import { ScopeError, type PolicyPort } from '../scope.js';
import type { ContextAugmenter } from '../augment.js';
import type { GateOptions } from '../types.js';
import { NightlyInduction } from '../induction/index.js';

const NOW = 1_759_470_000_000;

const TURNS = [
  {
    sessionId: 's1',
    ordinal: 0,
    text: '[2023/05/20 (Sat) 10:00] user: I moved to Berlin in March.',
  },
  {
    sessionId: 's1',
    ordinal: 1,
    text: '[2023/05/20 (Sat) 10:01] user: My landlord is called Anke.',
  },
  {
    sessionId: 's2',
    ordinal: 0,
    text: '[2023/06/02 (Fri) 09:00] user: The invoice was paid late again.',
  },
] as const;

const OPEN_GATE: GateOptions = {
  threshold: 0,
  retrievalThreshold: 0,
  sessionBudget: Number.POSITIVE_INFINITY,
  valueFunction: ((_memory: MemoryValue): number => 1) as ValueFunction,
};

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

async function buildMemory(
  options: {
    readonly reply?: (prompt: string) => string;
    readonly gate?: GateOptions;
    readonly augmenters?: readonly ContextAugmenter[];
  } = {},
): Promise<{
  readonly memory: CortexMemory;
  readonly prompts: string[];
  readonly spans: SpanRecord[];
  readonly metrics: MetricRecord[];
  readonly logs: LogRecord[];
}> {
  const prompts: string[] = [];
  const llm = {
    complete: async (prompt: string): Promise<string> => {
      prompts.push(prompt);
      return options.reply === undefined ? 'Answer: Berlin' : options.reply(prompt);
    },
    completeStructured: async <T>(): Promise<T> => {
      throw new Error('unused by this package');
    },
  } as LLM;
  const corpus = new Corpus({ store: new SqliteStorage(), now: NOW });
  await corpus.append(TURNS);
  const h = harness();
  const memory = new CortexMemory({
    llm,
    now: NOW,
    gate: options.gate ?? OPEN_GATE,
    corpus,
    ...(options.augmenters === undefined ? {} : { contextAugmenters: options.augmenters }),
    telemetry: h.telemetry,
  });
  return { memory, prompts, spans: h.spans, metrics: h.metrics, logs: h.logs };
}

describe('retrieval sub-spans', () => {
  it('parents the filter and rerank spans under the retrieval span with before/after counts', async () => {
    const { memory, spans } = await buildMemory();
    const reading = await memory.retrieve('Where did I move?', {
      scope: { visibility: 'private' },
      k: 2,
      telemetry: { attributes: { 'tenant.id': 'acme' } },
    });
    expect(reading.ok).toBe(true);
    const root = spans.find((row) => row.name === 'cortex.memory.retrieve');
    const filter = spans.find((row) => row.name === 'cortex.memory.retrieve.filter');
    const rerank = spans.find((row) => row.name === 'cortex.memory.retrieve.rerank');
    expect(root).toBeDefined();
    expect(filter?.parentSpanId).toBe(root?.context.spanId);
    expect(filter?.attributes).toMatchObject({
      'cortex.candidates.in': 3,
      'cortex.candidates.out': 3,
      'cortex.visibility.scope': 'provided',
      'cortex.visibility.policy': 'none',
      'cortex.outcome': 'ok',
    });
    expect(filter?.status).toBe('ok');
    expect(rerank?.parentSpanId).toBe(root?.context.spanId);
    expect(rerank?.attributes).toMatchObject({
      'cortex.rerank.enabled': true,
      'cortex.rerank.kind': 'lexical',
      'cortex.candidates.in': 3,
      'cortex.candidates.out': 2,
    });
    expect(rerank?.status).toBe('ok');
  });

  it('records a scope refusal on the filter span and emits no rerank span', async () => {
    const { memory, spans } = await buildMemory();
    const reading = await memory.retrieve('Where did I move?');
    expect(reading).toMatchObject({ ok: false, refusal: 'out-of-scope' });
    const filter = spans.find((row) => row.name === 'cortex.memory.retrieve.filter');
    expect(filter?.status).toBe('error');
    expect(filter?.statusReason).toBe('out-of-scope');
    expect(filter?.attributes['cortex.candidates.out']).toBe(0);
    expect(filter?.attributes['cortex.outcome']).toBe('out-of-scope');
    expect(spans.some((row) => row.name === 'cortex.memory.retrieve.rerank')).toBe(false);
  });

  it('records a thrown scope violation on the filter span and rethrows it', async () => {
    const { memory, spans } = await buildMemory();
    const policy: PolicyPort = { read: () => 'allow' };
    await expect(
      memory.retrieve('Where did I move?', {
        scope: { visibility: 'shared' },
        policy,
      }),
    ).rejects.toBeInstanceOf(ScopeError);
    const filter = spans.find((row) => row.name === 'cortex.memory.retrieve.filter');
    expect(filter?.status).toBe('error');
    expect(filter?.statusReason).toBe('filter-failed');
    expect(filter?.attributes['cortex.outcome']).toBe('error');
    expect(filter?.attributes['error.type']).toBe('ScopeError');
  });
});

describe('prompt-build span', () => {
  it('reports the route, final prompt size, evidence count and empty augmentation', async () => {
    const { memory, prompts, spans } = await buildMemory();
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('answered');
    const build = spans.find((row) => row.name === 'cortex.memory.prompt.build');
    expect(build?.status).toBe('ok');
    expect(build?.attributes).toMatchObject({
      'cortex.route': 'flat',
      'cortex.prompt.chars': prompts[0]?.length,
      'cortex.evidence.count': 3,
      'cortex.stable.chars': 0,
      'cortex.augment.providers': 0,
    });
  });

  it('counts the stable block characters and the contributing providers', async () => {
    const blockText = 'RULE: always cite the invoice date.';
    const augmenter: ContextAugmenter = {
      id: 'rules',
      augment: () => ({
        provider: 'rules',
        text: blockText,
        digest: digestOfText(blockText),
        placement: 'stable',
      }),
    };
    const { memory, prompts, spans } = await buildMemory({ augmenters: [augmenter] });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('answered');
    const build = spans.find((row) => row.name === 'cortex.memory.prompt.build');
    expect(build?.attributes['cortex.stable.chars']).toBe(blockText.length);
    expect(build?.attributes['cortex.augment.providers']).toBe(1);
    expect(build?.attributes['cortex.prompt.chars']).toBe(prompts[0]?.length);
  });
});

describe('admission and write-gate spans', () => {
  it('emits one admit span with counts and one write-gate span per admitted decision', async () => {
    const { memory, spans } = await buildMemory();
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('answered');
    const admit = spans.find((row) => row.name === 'cortex.memory.admit');
    expect(admit?.status).toBe('ok');
    expect(admit?.attributes).toMatchObject({
      'cortex.turns': 3,
      'cortex.admitted': 3,
      'cortex.rejected': 0,
      'cortex.reason': 'ok',
    });
    const gates = spans.filter((row) => row.name === 'cortex.memory.write.gate');
    expect(gates).toHaveLength(3);
    for (const gate of gates) {
      expect(gate.parentSpanId).toBe(admit?.context.spanId);
      expect(gate.attributes).toMatchObject({
        'cortex.decision': 'admitted',
        'cortex.value': 1,
        'cortex.threshold': 0,
      });
      expect(gate.status).toBe('ok');
    }
  });

  it('marks rejections on the gate spans and the admit span when the gate cuts every turn', async () => {
    const lowGate: GateOptions = {
      threshold: 0.5,
      retrievalThreshold: 0,
      sessionBudget: Number.POSITIVE_INFINITY,
      valueFunction: (() => 0.25) as ValueFunction,
    };
    const { memory, spans } = await buildMemory({ gate: lowGate });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('declined');
    const admit = spans.find((row) => row.name === 'cortex.memory.admit');
    expect(admit?.attributes).toMatchObject({
      'cortex.turns': 3,
      'cortex.admitted': 0,
      'cortex.rejected': 3,
      'cortex.reason': 'write-gate',
    });
    const gates = spans.filter((row) => row.name === 'cortex.memory.write.gate');
    expect(gates).toHaveLength(3);
    for (const gate of gates) {
      expect(gate.attributes['cortex.decision']).toBe('rejected');
      expect(gate.attributes['cortex.value']).toBe(0.25);
      expect(gate.attributes['cortex.threshold']).toBe(0.5);
    }
  });

  it('records an empty admission with the closed empty reason', async () => {
    const { memory, spans } = await buildMemory();
    const answer = await memory.answer('Which city?', []);
    expect(answer).toBeNull();
    const admit = spans.find((row) => row.name === 'cortex.memory.admit');
    expect(admit?.attributes).toMatchObject({
      'cortex.turns': 0,
      'cortex.admitted': 0,
      'cortex.rejected': 0,
      'cortex.reason': 'empty',
    });
    expect(spans.some((row) => row.name === 'cortex.memory.write.gate')).toBe(false);
  });

  it('records a throwing value function on the admit span and rethrows', async () => {
    const throwingGate: GateOptions = {
      threshold: 0,
      retrievalThreshold: 0,
      sessionBudget: Number.POSITIVE_INFINITY,
      valueFunction: (() => {
        throw new RangeError('bad value');
      }) as ValueFunction,
    };
    const { memory, spans } = await buildMemory({ gate: throwingGate });
    await expect(memory.answer('Which city?', ['I moved to Berlin.'])).rejects.toBeInstanceOf(
      RangeError,
    );
    const admit = spans.find((row) => row.name === 'cortex.memory.admit');
    expect(admit?.status).toBe('error');
    expect(admit?.statusReason).toBe('admit-failed');
    expect(admit?.attributes['cortex.outcome']).toBe('error');
    expect(admit?.attributes['error.type']).toBe('RangeError');
  });

  it('emits the admit span on the session route with the grouped turn count', async () => {
    const { memory, spans } = await buildMemory();
    const answer = await memory.answerSessions('Where did I live?', [
      ['I moved to Berlin in March.', 'My landlord is called Anke.'],
      ['The invoice was paid late again.'],
    ]);
    expect(answer).toBe('Berlin');
    const admit = spans.find((row) => row.name === 'cortex.memory.admit');
    expect(admit?.attributes).toMatchObject({
      'cortex.turns': 3,
      'cortex.admitted': 3,
      'cortex.rejected': 0,
      'cortex.reason': 'ok',
    });
    expect(spans.filter((row) => row.name === 'cortex.memory.write.gate')).toHaveLength(3);
  });
});

describe('consolidation span', () => {
  const facts = () => [
    { id: 'a1', domain: 'work', text: 'a one', vector: [1, 0] },
    { id: 'a2', domain: 'work', text: 'a two', vector: [1, 0] },
    { id: 'a3', domain: 'work', text: 'a three', vector: [1, 0] },
    { id: 'old', domain: 'work', text: 'retired', vector: [1, 0] },
  ];

  it('reports input, output, removed and merged counts around one nightly pass', () => {
    const { spans, telemetry } = harness();
    const engine = new NightlyInduction({ minSamples: 3, telemetry });
    const census = engine.run({ facts: facts(), now: 1000, supersededFacts: ['old'] });
    expect(census.schemas).toBe(1);
    const span = spans.find((row) => row.name === 'cortex.memory.consolidate');
    expect(span?.status).toBe('ok');
    expect(span?.attributes).toMatchObject({
      'cortex.items.in': 4,
      'cortex.items.out': 3,
      'cortex.removed': 1,
      'cortex.merged': 2,
      'cortex.outcome': 'ok',
    });
  });

  it('reports an empty active set without merging anything', () => {
    const { spans, telemetry } = harness();
    const engine = new NightlyInduction({ minSamples: 3, telemetry });
    engine.run({ facts: facts(), now: 1000, supersededFacts: ['a1', 'a2', 'a3', 'old'] });
    const span = spans.find((row) => row.name === 'cortex.memory.consolidate');
    expect(span?.attributes).toMatchObject({
      'cortex.items.in': 4,
      'cortex.items.out': 0,
      'cortex.removed': 4,
      'cortex.merged': 0,
    });
  });

  it('marks a refused run on the span and rethrows the validation error', () => {
    const { spans, telemetry } = harness();
    const engine = new NightlyInduction({ minSamples: 3, telemetry });
    expect(() => engine.run({ facts: facts(), now: Number.NaN })).toThrow(/now must be a finite/);
    const span = spans.find((row) => row.name === 'cortex.memory.consolidate');
    expect(span?.status).toBe('error');
    expect(span?.statusReason).toBe('consolidate-failed');
    expect(span?.attributes['cortex.outcome']).toBe('error');
    expect(span?.attributes['error.type']).toBe('Error');
  });
});
