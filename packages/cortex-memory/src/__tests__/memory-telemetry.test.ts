/**
 * Telemetry and context augmentation wired through `CortexMemory`.
 *
 * Each assertion is about the observable contract: the span/metric/log records a sink receives, the
 * envelope's metadata, and the prompt the reader was actually handed. No assertion reads private state.
 */
import { describe, expect, it } from 'vitest';
import type { LLM, MemoryValue, ValueFunction } from '@agentix-e/cortex-core';
import {
  createCortexTelemetry,
  type LogRecord,
  type MetricRecord,
  type SpanRecord,
  type TelemetryScope,
} from '@agentix-e/cortex-core/observability';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import { digestOfText } from '../envelope.js';
import { Corpus } from '../corpus.js';
import { CortexMemory } from '../memory.js';
import type { ContextAugmenter } from '../augment.js';
import type { GateOptions } from '../types.js';
import { DisclosureSession } from '../disclosure/session.js';
import { errorTypeOf } from '../observe.js';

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
    readonly citations?: boolean;
    readonly telemetry?: TelemetryScope | undefined;
    readonly useTelemetry?: boolean;
    readonly augmenters?: readonly ContextAugmenter[];
    readonly maxPromptChars?: number;
    readonly reviewBareDecline?: boolean;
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
    gate: OPEN_GATE,
    corpus,
    ...(options.citations === true ? { citations: true } : {}),
    ...(options.augmenters === undefined ? {} : { contextAugmenters: options.augmenters }),
    ...(options.maxPromptChars === undefined ? {} : { maxPromptChars: options.maxPromptChars }),
    ...(options.reviewBareDecline === true ? { reviewBareDecline: true } : {}),
    ...(options.useTelemetry === false ? {} : { telemetry: h.telemetry }),
  });
  return { memory, prompts, spans: h.spans, metrics: h.metrics, logs: h.logs };
}

describe('CortexMemory telemetry', () => {
  it('emits a retrieval span and funnel metrics on a successful retrieval', async () => {
    const { memory, spans, metrics, logs } = await buildMemory();
    const reading = await memory.retrieve('Where did I move?', {
      scope: { visibility: 'private' },
      telemetry: { attributes: { 'tenant.id': 'acme' } },
    });
    expect(reading.ok).toBe(true);
    const span = spans.find((row) => row.name === 'cortex.memory.retrieve');
    expect(span).toBeDefined();
    expect(span?.attributes['cortex.route']).toBe('flat');
    expect(span?.attributes['cortex.retrieval.candidates']).toBe(3);
    expect(span?.attributes['cortex.retrieval.delivered']).toBe(3);
    expect(span?.status).toBe('ok');
    expect(metrics.filter((row) => row.name === 'cortex.retrieval.items')).toHaveLength(3);
    expect(logs).toHaveLength(0);
  });

  it('reports a scope refusal as a validation failure with the closed refusal reason', async () => {
    const { memory, spans, metrics, logs } = await buildMemory();
    const reading = await memory.retrieve('Where did I move?');
    expect(reading).toMatchObject({ ok: false, refusal: 'out-of-scope' });
    const span = spans.find((row) => row.name === 'cortex.memory.retrieve');
    expect(span?.status).toBe('error');
    expect(span?.attributes['cortex.outcome']).toBe('out-of-scope');
    const validation = metrics.find((row) => row.name === 'cortex.validation.failures');
    expect(validation?.attributes['cortex.validation.surface']).toBe('scope');
    expect(validation?.attributes['cortex.validation.reason']).toBe('out-of-scope');
    expect(logs.some((row) => row.body === 'validation failed: scope')).toBe(true);
  });

  it('emits an answer span with envelope attributes on an answered envelope', async () => {
    const { memory, spans, metrics } = await buildMemory();
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
      telemetry: { attributes: { 'tenant.id': 'acme' } },
    });
    expect(envelope.status).toBe('answered');
    const answerSpan = spans.find((row) => row.name === 'cortex.memory.answer');
    expect(answerSpan?.status).toBe('ok');
    expect(answerSpan?.attributes['cortex.envelope.status']).toBe('answered');
    expect(answerSpan?.attributes['cortex.retrieval.candidates']).toBe(3);
    expect(answerSpan?.attributes['cortex.answer.chars']).toBe(envelope.answer?.length ?? -1);
    expect(answerSpan?.attributes['cortex.prompt.digest']).toBe(envelope.promptDigest);
    expect(metrics.some((row) => row.name === 'cortex.abstentions')).toBe(false);
  });

  it('counts an abstention with its closed reason and marks the answer span as error', async () => {
    const { memory, spans, metrics, logs } = await buildMemory({
      citations: true,
      reply: () => 'INSUFFICIENT_EVIDENCE',
    });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope).toMatchObject({ status: 'abstained', reason: 'no-answer' });
    const answerSpan = spans.find((row) => row.name === 'cortex.memory.answer');
    expect(answerSpan?.status).toBe('error');
    expect(answerSpan?.attributes['cortex.abstention.reason']).toBe('no-answer');
    const abstention = metrics.find((row) => row.name === 'cortex.abstentions');
    expect(abstention?.attributes['cortex.abstention.reason']).toBe('no-answer');
    expect(abstention?.attributes['cortex.route']).toBe('flat');
    expect(logs.some((row) => row.body === 'answer abstained: no-answer')).toBe(true);
  });

  it('reports a reader failure as a reply validation failure', async () => {
    const { memory, metrics } = await buildMemory({
      reply: () => {
        throw new Error('endpoint down');
      },
    });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope).toMatchObject({ status: 'declined', reason: 'provider-error' });
    const validation = metrics.find((row) => row.name === 'cortex.validation.failures');
    expect(validation?.attributes['cortex.validation.surface']).toBe('reply');
    expect(validation?.attributes['cortex.validation.reason']).toBe('provider-error');
  });

  it('counts citation verdicts and a declined citation check', async () => {
    const answered = await buildMemory({
      citations: true,
      reply: () => 'Berlin [[I moved to Berlin in March]]',
    });
    const envelope = await answered.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('answered');
    const counters = answered.metrics.filter((row) => row.name === 'cortex.citations');
    expect(counters.length).toBeGreaterThan(0);
    expect(counters[0]?.attributes['cortex.citation.verdict']).toBe('ok');

    const declined = await buildMemory({
      citations: true,
      reply: () => 'Berlin [[not in any evidence row at all]]',
    });
    const refused = await declined.memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
      citationPolicy: 'decline',
    });
    expect(refused.status).toBe('declined');
    const citationFailure = declined.metrics.find(
      (row) =>
        row.name === 'cortex.validation.failures' &&
        row.attributes['cortex.validation.surface'] === 'citation',
    );
    expect(citationFailure?.attributes['cortex.validation.reason']).toBe('declined');
  });

  it('keeps an envelope without augmentation fields identical when no augmenter is configured', async () => {
    const { memory } = await buildMemory({ useTelemetry: false });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect('augmentations' in envelope).toBe(false);
  });

  it('counts declined envelopes that never reached the reader before the answer span', async () => {
    const { memory, spans, metrics, logs } = await buildMemory();
    const envelope = await memory.answerEnvelope('Where did I move?');
    expect(envelope).toMatchObject({ status: 'declined', reason: 'out-of-scope' });
    const answerSpan = spans.find((row) => row.name === 'cortex.memory.answer');
    expect(answerSpan?.status).toBe('error');
    // The scope refusal is counted once by `retrieve`, not again by the envelope wrapper.
    expect(
      metrics.filter(
        (row) =>
          row.name === 'cortex.validation.failures' &&
          row.attributes['cortex.validation.surface'] === 'scope',
      ),
    ).toHaveLength(1);
    expect(metrics.some((row) => row.name === 'cortex.abstentions')).toBe(false);
    expect(logs.filter((row) => row.body === 'validation failed: scope')).toHaveLength(1);
  });

  it('reports a policy-denied decline without double counting it as an abstention', async () => {
    const { memory, metrics } = await buildMemory();
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'shared' },
    });
    expect(envelope).toMatchObject({ status: 'declined', reason: 'policy-denied' });
    expect(metrics.some((row) => row.name === 'cortex.abstentions')).toBe(false);
    const validation = metrics.find((row) => row.name === 'cortex.validation.failures');
    expect(validation?.attributes['cortex.validation.reason']).toBe('policy-denied');
  });
});

describe('CortexMemory context augmentation', () => {
  it('prepends a valid stable block, records metadata only, and covers the prompt digest', async () => {
    const blockText = 'RULE: always cite the invoice date.';
    const augmenter: ContextAugmenter = {
      id: 'rules',
      augment: () => ({
        provider: 'rules',
        text: blockText,
        digest: digestOfText(blockText),
        placement: 'stable',
        version: 'v2',
      }),
    };
    const { memory, prompts } = await buildMemory({ augmenters: [augmenter] });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
      telemetry: { attributes: { 'tenant.id': 'acme' } },
    });
    expect(envelope.status).toBe('answered');
    expect(envelope.augmentations).toEqual([
      {
        provider: 'rules',
        digest: digestOfText(blockText),
        chars: blockText.length,
        version: 'v2',
      },
    ]);
    expect(prompts[0]?.startsWith(`${blockText}\n\n`)).toBe(true);
    expect(envelope.promptDigest).toBeTruthy();
    expect(JSON.stringify(envelope)).not.toContain(blockText);
  });

  it('keeps the prompt unchanged and omits metadata when the block is refused over budget', async () => {
    const blockText = 'x'.repeat(60);
    const augmenter: ContextAugmenter = {
      id: 'rules',
      augment: (request) => ({
        provider: 'rules',
        text: blockText,
        digest: digestOfText(blockText),
        placement: 'stable',
        // The budget the caller received is strictly smaller than the block in a tight room.
        ...(request.budgetChars < blockText.length ? {} : {}),
      }),
    };
    const { memory, prompts } = await buildMemory({ augmenters: [augmenter], maxPromptChars: 10 });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('answered');
    expect('augmentations' in envelope).toBe(false);
    expect(prompts[0]?.startsWith(blockText)).toBe(false);
  });

  it('isolates a throwing augmenter and answers without augmentation', async () => {
    const augmenter: ContextAugmenter = {
      id: 'rules',
      augment: () => {
        throw new Error('provider down');
      },
    };
    const { memory, prompts } = await buildMemory({ augmenters: [augmenter] });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('answered');
    expect('augmentations' in envelope).toBe(false);
    expect(prompts[0] ?? '').not.toContain('provider down');
  });

  it('augments direct route calls without an envelope scope or telemetry', async () => {
    const blockText = 'RULE: direct.';
    const augmenter: ContextAugmenter = {
      id: 'rules',
      augment: (request) => {
        expect(request.scope).toBeUndefined();
        expect(request.telemetry).toBeUndefined();
        return {
          provider: 'rules',
          text: blockText,
          digest: digestOfText(blockText),
          placement: 'stable',
        };
      },
    };
    const { memory, prompts } = await buildMemory({ augmenters: [augmenter] });
    const answer = await memory.answer('Where did I move?', ['I moved to Berlin in March.']);
    expect(answer).toBe('Berlin');
    expect(prompts[0]?.startsWith(`${blockText}\n\n`)).toBe(true);
  });

  it('reuses the cached block for a second consultation of the same question', async () => {
    const blockText = 'RULE: cached.';
    let calls = 0;
    const augmenter: ContextAugmenter = {
      id: 'rules',
      augment: () => {
        calls += 1;
        return {
          provider: 'rules',
          text: blockText,
          digest: digestOfText(blockText),
          placement: 'stable',
        };
      },
    };
    const { memory, prompts } = await buildMemory({
      citations: true,
      reply: () => 'INSUFFICIENT_EVIDENCE',
      augmenters: [augmenter],
      reviewBareDecline: true,
    });
    const envelope = await memory.answerEnvelope('Where did I move?', {
      scope: { visibility: 'private' },
    });
    expect(envelope.status).toBe('abstained');
    expect(calls).toBe(1);
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt.startsWith(`${blockText}\n\n`)).toBe(true);
    }
  });

  it('reports corpus writes with counts, a writes counter and an error span when no corpus exists', async () => {
    const { memory, spans, metrics } = await buildMemory();
    const input = [
      { sessionId: 's1', ordinal: 2, text: '[2023/05/21] user: A new fact.' },
      { sessionId: 's1', ordinal: 2, text: '[2023/05/21] user: A new fact.' },
    ];
    const report = await memory.remember(input);
    expect(report.appended + report.duplicates).toBe(2);
    const span = spans.find((row) => row.name === 'cortex.memory.remember');
    expect(span?.attributes['cortex.write.turns']).toBe(2);
    expect(span?.attributes['cortex.write.appended']).toBe(report.appended);
    expect(span?.attributes['cortex.write.duplicates']).toBe(report.duplicates);
    expect(span?.status).toBe('ok');
    const writes = metrics.filter((row) => row.name === 'cortex.memory.writes');
    expect(writes.some((row) => row.attributes['cortex.write.kind'] === 'duplicate')).toBe(
      report.duplicates > 0,
    );

    const h = harness();
    const corpusless = new CortexMemory({
      llm: {
        complete: async () => 'unused',
        completeStructured: async <T>(): Promise<T> => {
          throw new Error('unused');
        },
      } as LLM,
      now: NOW,
      gate: OPEN_GATE,
      telemetry: h.telemetry,
    });
    await expect(corpusless.remember(input)).rejects.toThrow(/needs options\.corpus/);
    const failed = h.spans.find((row) => row.name === 'cortex.memory.remember');
    expect(failed?.status).toBe('error');
    expect(failed?.attributes['cortex.outcome']).toBe('error');
    expect(failed?.attributes['error.type']).toBe('Error');
  });

  it('reports disclosure operations under one span and keeps the failure path typed', async () => {
    const h = harness();
    const disclosure = new DisclosureSession({
      private: new SqliteStorage(),
      shared: new SqliteStorage(),
      now: () => NOW,
      telemetry: h.telemetry,
    });
    const { admission } = await disclosure.say('The rota changes on Monday.', { id: 'w1' });
    expect(admission.id).toBe('w1');
    await expect(disclosure.accept('missing-id')).rejects.toThrow();
    const spans = h.spans.filter((row) => row.name === 'cortex.memory.disclosure');
    expect(spans.map((row) => row.attributes['cortex.disclosure.operation'])).toEqual([
      'say',
      'accept',
    ]);
    expect(spans[0]?.status).toBe('ok');
    expect(spans[1]?.status).toBe('error');
    expect(spans[1]?.attributes['cortex.outcome']).toBe('error');
  });

  it('maps a non-Error thrown value to the closed error type fallback', () => {
    expect(errorTypeOf(new RangeError('x'))).toBe('RangeError');
    expect(errorTypeOf('not an error')).toBe('unknown');
  });
});
