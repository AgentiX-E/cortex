import { describe, expect, it } from 'vitest';
import type {
  CompleteOptions,
  EmbeddingIdentity,
  EmbeddingModel,
  LLM,
  RerankPair,
} from '@agentix-e/cortex-core';
import {
  createCortexTelemetry,
  type LogRecord,
  type MetricRecord,
  type SpanRecord,
  type TelemetryScope,
} from '@agentix-e/cortex-core/observability';
import { EmbeddingQuotaExhaustedError } from '../embedding/quota-error.js';
import { OpenAICompatibleLLM } from '../llm/openai-compatible.js';
import { LlmQuotaExhaustedError } from '../llm/quota-error.js';
import { observeEmbedding, observeLLM, observeRerank } from '../observe.js';

function sequence(...values: number[]): () => number {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)] ?? 0;
    index += 1;
    return value;
  };
}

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
    clock: sequence(1, 2, 3, 4, 5, 6, 7, 8),
    random: () => 0.5,
  });
  return { spans, metrics, logs, telemetry };
}

function fakeLLM(answer: string, usage?: Parameters<NonNullable<CompleteOptions['onUsage']>>[0]) {
  return {
    async complete(_prompt: string, opts?: CompleteOptions): Promise<string> {
      if (usage !== undefined) opts?.onUsage?.(usage);
      return answer;
    },
    async completeStructured<T>(): Promise<T> {
      if (usage !== undefined) return { value: answer } as unknown as T;
      return { value: answer } as unknown as T;
    },
  };
}

function fakeEmbedder(vectors: Float64Array[], identity?: EmbeddingIdentity): EmbeddingModel {
  return {
    async embed(): Promise<Float64Array[]> {
      return vectors;
    },
    dimension(): number {
      return 3;
    },
    ...(identity === undefined ? {} : { identity: (): EmbeddingIdentity => identity }),
  };
}

describe('observeLLM', () => {
  it('emits a span and call/token/duration metrics for a priced completion', async () => {
    const { spans, metrics, logs, telemetry } = harness();
    const seen: unknown[] = [];
    const llm = observeLLM(
      fakeLLM('answer', {
        promptTokens: 10,
        completionTokens: 5,
        cacheHitPromptTokens: 2,
        answerChars: 6,
        truncated: false,
        priced: true,
      }),
      {
        telemetry,
        model: 'deepseek-chat',
        system: 'deepseek',
        clock: sequence(100, 150),
      },
    );
    const answer = await llm.complete('question', { onUsage: (usage) => void seen.push(usage) });
    expect(answer).toBe('answer');
    expect(seen).toHaveLength(1);
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.name).toBe('cortex.llm.complete');
    expect(span.kind).toBe('client');
    expect(span.status).toBe('ok');
    expect(span.attributes).toEqual({
      'tenant.id': 'acme',
      'cortex.operation': 'complete',
      'gen_ai.request.model': 'deepseek-chat',
      'gen_ai.system': 'deepseek',
      'gen_ai.usage.input_tokens': 10,
      'gen_ai.usage.output_tokens': 5,
      'gen_ai.usage.cache_read_input_tokens': 2,
      'cortex.usage.truncated': false,
      'cortex.outcome': 'ok',
    });
    expect(logs).toEqual([]);
    expect(metrics.map((metric) => [metric.name, metric.value, metric.unit])).toEqual([
      ['cortex.llm.tokens', 10, '{token}'],
      ['cortex.llm.tokens', 5, '{token}'],
      ['cortex.llm.tokens', 2, '{token}'],
      ['cortex.llm.calls', 1, '{call}'],
      ['cortex.llm.duration', 50, 'ms'],
    ]);
    expect(metrics[0]!.attributes).toMatchObject({
      'cortex.token_type': 'input',
      'gen_ai.request.model': 'deepseek-chat',
    });
    expect(metrics[3]!.attributes).toMatchObject({ 'cortex.outcome': 'ok' });
  });

  it('records an unpriced response without inventing token counts', async () => {
    const { spans, metrics, telemetry } = harness();
    const llm = observeLLM(
      fakeLLM('partial', {
        promptTokens: 0,
        completionTokens: 0,
        truncated: true,
        priced: false,
      }),
      { telemetry, clock: sequence(0, 10) },
    );
    await llm.complete('q');
    const span = spans[0]!;
    expect(span.attributes['cortex.usage.truncated']).toBe(true);
    expect(span.attributes['gen_ai.usage.input_tokens']).toBeUndefined();
    expect(metrics.map((metric) => metric.name)).toEqual([
      'cortex.llm.calls',
      'cortex.llm.duration',
    ]);
  });

  it('omits cache metrics when the response carries no cache count and tolerates a throwing host observer', async () => {
    const { spans, metrics, telemetry } = harness();
    const llm = observeLLM(fakeLLM('ok', { promptTokens: 3, completionTokens: 4 }), {
      telemetry,
      clock: sequence(0, 10),
    });
    const answer = await llm.complete('q', {
      signal: new AbortController().signal,
      onUsage: () => {
        throw new Error('host observer down');
      },
    });
    expect(answer).toBe('ok');
    expect(spans[0]!.attributes['gen_ai.usage.cache_read_input_tokens']).toBeUndefined();
    expect(spans[0]!.attributes['cortex.usage.truncated']).toBe(false);
    expect(metrics.filter((metric) => metric.name === 'cortex.llm.tokens')).toHaveLength(2);
  });

  it('observes completeStructured with its own span name and forwards per-call scope dimensions', async () => {
    const { spans, metrics, telemetry } = harness();
    const llm = observeLLM(
      {
        async complete(): Promise<string> {
          return 'unused';
        },
        async completeStructured<T>(
          _prompt: string,
          _schema: unknown,
          opts?: CompleteOptions,
        ): Promise<T> {
          opts?.onUsage?.({ promptTokens: 1, completionTokens: 2, cacheHitPromptTokens: 0 });
          return { ok: true } as unknown as T;
        },
      } satisfies LLM,
      { telemetry, model: 'm', clock: sequence(0, 25) },
    );
    const scope: TelemetryScope = { attributes: { 'app.request.id': 'r-1' } };
    const result = await llm.completeStructured<{ ok: boolean }>('p', { type: 'object' }, {});
    expect(result).toEqual({ ok: true });
    expect(spans[0]!.name).toBe('cortex.llm.complete_structured');
    expect(spans[0]!.attributes['cortex.operation']).toBe('complete_structured');
    expect(spans[0]!.attributes['gen_ai.request.model']).toBe('m');
    expect(metrics[0]!.attributes['cortex.operation']).toBe('complete_structured');
    // Scope dimensions flow through when the wrapper is configured with one.
    const scoped = harness();
    const scopedLlm = observeLLM(fakeLLM('x', { promptTokens: 1, completionTokens: 1 }), {
      telemetry: scoped.telemetry,
      scope,
      clock: sequence(0, 5),
    });
    await scopedLlm.complete('q');
    expect(scoped.spans[0]!.attributes['app.request.id']).toBe('r-1');
    expect(scoped.metrics[0]!.attributes['app.request.id']).toBe('r-1');
    expect(scoped.metrics[0]!.scope).toEqual(scope);
  });

  it('marks generic, aborted, quota and non-Error failures with closed outcomes', async () => {
    // Assert the emitted shapes on a dedicated harness for each distinct outcome.
    const generic = harness();
    await expect(
      observeLLM(
        {
          async complete(): Promise<string> {
            throw new Error('boom');
          },
          async completeStructured<T>(): Promise<T> {
            throw new Error('unused');
          },
        },
        { telemetry: generic.telemetry },
      ).complete('q'),
    ).rejects.toThrow('boom');
    expect(generic.spans[0]!.status).toBe('error');
    expect(generic.spans[0]!.statusReason).toBe('Error');
    expect(generic.spans[0]!.attributes['cortex.outcome']).toBe('error');
    expect(generic.metrics.every((m) => m.attributes['cortex.outcome'] === 'error')).toBe(true);
    expect(generic.logs).toEqual([]);

    const quota = harness();
    await expect(
      observeLLM(
        {
          async complete(): Promise<string> {
            throw new LlmQuotaExhaustedError('empty balance', 429, '');
          },
          async completeStructured<T>(): Promise<T> {
            throw new Error('unused');
          },
        },
        { telemetry: quota.telemetry, scope: { attributes: { 'app.request.id': 'r-q' } } },
      ).complete('q'),
    ).rejects.toBeInstanceOf(LlmQuotaExhaustedError);
    expect(quota.spans[0]!.attributes['cortex.outcome']).toBe('refused');
    expect(quota.spans[0]!.attributes['error.type']).toBe('LlmQuotaExhaustedError');
    expect(quota.logs).toHaveLength(1);
    expect(quota.logs[0]).toMatchObject({
      severity: 'error',
      body: 'quota exhausted: llm',
      attributes: { 'tenant.id': 'acme', 'app.request.id': 'r-q', 'cortex.quota.kind': 'llm' },
    });

    const abortedByName = harness();
    const abortError = new Error('cancelled');
    abortError.name = 'AbortError';
    await expect(
      observeLLM(
        {
          async complete(): Promise<string> {
            throw abortError;
          },
          async completeStructured<T>(): Promise<T> {
            throw new Error('unused');
          },
        },
        { telemetry: abortedByName.telemetry },
      ).complete('q'),
    ).rejects.toBe(abortError);
    expect(abortedByName.spans[0]!.attributes['cortex.outcome']).toBe('aborted');
    expect(abortedByName.spans[0]!.statusReason).toBe('AbortError');

    const abortedBySignal = harness();
    const controller = new AbortController();
    controller.abort();
    await expect(
      observeLLM(
        {
          async complete(): Promise<string> {
            throw new Error('stale');
          },
          async completeStructured<T>(): Promise<T> {
            throw new Error('unused');
          },
        },
        { telemetry: abortedBySignal.telemetry },
      ).complete('q', { signal: controller.signal }),
    ).rejects.toThrow('stale');
    expect(abortedBySignal.spans[0]!.attributes['cortex.outcome']).toBe('aborted');

    const nonError = harness();
    await expect(
      observeLLM(
        {
          async complete(): Promise<string> {
            throw 'not-an-error';
          },
          async completeStructured<T>(): Promise<T> {
            throw new Error('unused');
          },
        },
        { telemetry: nonError.telemetry },
      ).complete('q'),
    ).rejects.toBe('not-an-error');
    expect(nonError.spans[0]!.attributes['error.type']).toBe('error');
    expect(nonError.spans[0]!.attributes['cortex.outcome']).toBe('error');
  });

  it('returns an already observed model unchanged and uses the wall clock by default', async () => {
    const { telemetry } = harness();
    const once = observeLLM(fakeLLM('x'), { telemetry });
    expect(observeLLM(once, { telemetry })).toBe(once);
    expect(await once.complete('q')).toBe('x');
  });
});

describe('observeEmbedding', () => {
  it('records model, count and dimensions and forwards dimension/identity', async () => {
    const { spans, metrics, logs, telemetry } = harness();
    const identity: EmbeddingIdentity = {
      provider: 'zhipu',
      model: 'embedding-3',
      endpoint: 'https://example.invalid',
      dimensions: 3,
    };
    const observed = observeEmbedding(fakeEmbedder([new Float64Array([1, 2, 3])], identity), {
      telemetry,
      system: 'zhipu',
      scope: { attributes: { 'app.request.id': 'r-2' } },
    });
    const vectors = await observed.embed(['a', 'b']);
    expect(vectors).toHaveLength(1);
    expect(observed.dimension()).toBe(3);
    expect(observed.identity?.()).toEqual(identity);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.name).toBe('cortex.embedding.embed');
    expect(spans[0]!.attributes).toMatchObject({
      'tenant.id': 'acme',
      'app.request.id': 'r-2',
      'cortex.embedding.count': 2,
      'gen_ai.request.model': 'embedding-3',
      'gen_ai.system': 'zhipu',
      'cortex.embedding.dimensions': 3,
      'cortex.outcome': 'ok',
    });
    expect(metrics).toHaveLength(1);
    expect(metrics[0]).toMatchObject({
      name: 'cortex.embedding.calls',
      instrument: 'counter',
      value: 1,
      unit: '{call}',
      attributes: { 'cortex.outcome': 'ok' },
    });
    expect(metrics[0]!.scope).toEqual({ attributes: { 'app.request.id': 'r-2' } });
    expect(logs).toEqual([]);
  });

  it('handles empty batches, an explicit model override and an embedder without identity', async () => {
    const first = harness();
    const noIdentity = observeEmbedding(fakeEmbedder([]), {
      telemetry: first.telemetry,
      model: 'explicit-model',
    });
    expect(observeEmbedding(noIdentity, { telemetry: first.telemetry })).toBe(noIdentity);
    await noIdentity.embed([]);
    expect(first.spans[0]!.attributes['cortex.embedding.dimensions']).toBe(0);
    expect(first.spans[0]!.attributes['gen_ai.request.model']).toBe('explicit-model');
    // An embedder with no identity and no model override omits the model attribute.
    const second = harness();
    const anonymous = observeEmbedding(fakeEmbedder([new Float64Array([1])]), {
      telemetry: second.telemetry,
    });
    await anonymous.embed(['a']);
    expect('gen_ai.request.model' in second.spans[0]!.attributes).toBe(false);
  });

  it('reports quota refusals and generic failures by outcome', async () => {
    const quota = harness();
    const quotaModel: EmbeddingModel = {
      async embed(): Promise<Float64Array[]> {
        throw new EmbeddingQuotaExhaustedError('no credit', 429, '');
      },
      dimension: () => 3,
    };
    await expect(
      observeEmbedding(quotaModel, { telemetry: quota.telemetry }).embed(['a']),
    ).rejects.toBeInstanceOf(EmbeddingQuotaExhaustedError);
    expect(quota.spans[0]!.status).toBe('error');
    expect(quota.spans[0]!.attributes['cortex.outcome']).toBe('refused');
    expect(quota.metrics[0]!.attributes['cortex.outcome']).toBe('refused');
    expect(quota.logs[0]).toMatchObject({
      body: 'quota exhausted: embedding',
      attributes: { 'cortex.quota.kind': 'embedding' },
    });

    const generic = harness();
    const broken: EmbeddingModel = {
      async embed(): Promise<Float64Array[]> {
        throw new Error('transport down');
      },
      dimension: () => 3,
    };
    await expect(
      observeEmbedding(broken, { telemetry: generic.telemetry }).embed(['a']),
    ).rejects.toThrow('transport down');
    expect(generic.spans[0]!.attributes['cortex.outcome']).toBe('error');
    expect(generic.logs).toEqual([]);
  });
});

describe('observeRerank', () => {
  const pairs: RerankPair[] = [
    { candidateId: 'a', question: 'q', text: 'a' },
    { candidateId: 'b', question: 'q', text: 'b' },
  ];

  it('records candidate count, kind and model, and forwards the scores', async () => {
    const { spans, telemetry } = harness();
    const observed = observeRerank(async () => [0.9, 0.1], {
      telemetry,
      kind: 'http',
      model: 'rerank-v3',
      scope: { attributes: { 'app.request.id': 'r-3' } },
    });
    expect(await observed(pairs)).toEqual([0.9, 0.1]);
    const span = spans[0]!;
    expect(span.name).toBe('cortex.rerank.score');
    expect(span.status).toBe('ok');
    expect(span.attributes).toMatchObject({
      'tenant.id': 'acme',
      'app.request.id': 'r-3',
      'cortex.rerank.candidates': 2,
      'cortex.rerank.kind': 'http',
      'gen_ai.request.model': 'rerank-v3',
      'cortex.outcome': 'ok',
    });
  });

  it('defaults the kind, tolerates empty batches, and returns the same wrapper on rewrapping', async () => {
    const { spans, telemetry } = harness();
    const once = observeRerank(async () => [], { telemetry });
    expect(observeRerank(once, { telemetry })).toBe(once);
    expect(await once([])).toEqual([]);
    expect(spans[0]!.attributes['cortex.rerank.kind']).toBe('unknown');
    expect('gen_ai.request.model' in spans[0]!.attributes).toBe(false);
  });

  it('marks failures, including non-Error throws, and rethrows', async () => {
    const generic = harness();
    const failing = observeRerank(
      async () => {
        throw new Error('rerank down');
      },
      { telemetry: generic.telemetry },
    );
    await expect(failing(pairs)).rejects.toThrow('rerank down');
    expect(generic.spans[0]!.status).toBe('error');
    expect(generic.spans[0]!.statusReason).toBe('Error');
    expect(generic.spans[0]!.attributes['cortex.outcome']).toBe('error');

    const nonError = harness();
    const stringThrow = observeRerank(
      (async () => {
        throw 'boom';
      }) as never,
      { telemetry: nonError.telemetry },
    );
    await expect(stringThrow(pairs)).rejects.toBe('boom');
    expect(nonError.spans[0]!.attributes['error.type']).toBe('error');
  });
});

describe('OpenAI-compatible adapter per-call usage callback', () => {
  function responseWith(body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  it('reports priced usage, answer characters and truncation to the per-call observer', async () => {
    const seen: unknown[] = [];
    const llm = new OpenAICompatibleLLM({
      baseUrl: 'https://example.invalid',
      apiKey: 'test',
      model: 'm',
      fetchFn: (async () =>
        responseWith({
          choices: [{ message: { content: 'hello' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 7, completion_tokens: 3, prompt_cache_hit_tokens: 1 },
        })) as unknown as typeof fetch,
    });
    await llm.complete('q', { onUsage: (usage) => void seen.push(usage) });
    expect(seen).toEqual([
      {
        promptTokens: 7,
        completionTokens: 3,
        cacheHitPromptTokens: 1,
        answerChars: 5,
        truncated: true,
        priced: true,
      },
    ]);
  });

  it('reports an unpriced response explicitly and stays fail-open when the observer throws', async () => {
    const seen: unknown[] = [];
    const llm = new OpenAICompatibleLLM({
      baseUrl: 'https://example.invalid',
      apiKey: 'test',
      model: 'm',
      fetchFn: (async () =>
        responseWith({ choices: [{ message: { content: 'x' } }] })) as unknown as typeof fetch,
    });
    await llm.complete('q', { onUsage: (usage) => void seen.push(usage) });
    expect(seen).toEqual([
      {
        promptTokens: 0,
        completionTokens: 0,
        answerChars: 1,
        truncated: false,
        priced: false,
      },
    ]);
    await expect(
      llm.complete('q', {
        onUsage: () => {
          throw new Error('observer down');
        },
      }),
    ).resolves.toBe('x');
  });

  it('forwards the callback through completeStructured', async () => {
    const seen: unknown[] = [];
    const llm = new OpenAICompatibleLLM({
      baseUrl: 'https://example.invalid',
      apiKey: 'test',
      model: 'm',
      fetchFn: (async () =>
        responseWith({
          choices: [{ message: { content: '{"value":1}' } }],
          usage: { prompt_tokens: 4, completion_tokens: 2 },
        })) as unknown as typeof fetch,
    });
    const result = await llm.completeStructured<{ value: number }>(
      'q',
      { type: 'object' },
      { onUsage: (usage) => void seen.push(usage) },
    );
    expect(result).toEqual({ value: 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ promptTokens: 4, completionTokens: 2, priced: true });
  });
});
