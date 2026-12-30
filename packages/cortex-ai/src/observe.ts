/**
 * Per-call observation decorators for the model adapters.
 *
 * Why decorators instead of instrumentation inside each adapter: the adapters (OpenAI-compatible,
 * local, web, cross-encoder, LLM reranker) each own their transport quirks, and mixing telemetry
 * into them would mean five copies of the same span/metric bookkeeping that can drift. A wrapper
 * around the `LLM`, `EmbeddingModel` and `RerankScoreFn` contracts observes every implementation
 * uniformly, needs no SDK import in the core, and composes with the host's own adapters.
 *
 * Two rules from the observability contract are enforced here:
 *
 * - **No content.** Spans carry counts, token totals, model ids and closed outcomes. Prompts and
 *   answers never enter an attribute; a schema is referenced by name/field count, never by body.
 * - **Fail-open.** If an inner callback (the host's `onUsage`) throws, the call still resolves.
 *   Telemetry delivery itself is already fail-open inside `createCortexTelemetry`.
 */

import type {
  CompleteOptions,
  CompletionUsage,
  EmbeddingIdentity,
  EmbeddingModel,
  JsonSchema,
  LLM,
  RerankScoreFn,
} from '@agentix-e/cortex-core';
import type {
  CortexAttributes,
  CortexSpan,
  CortexTelemetry,
  TelemetryScope,
  TelemetryValue,
} from '@agentix-e/cortex-core/observability';
import { EmbeddingQuotaExhaustedError } from './embedding/quota-error.js';
import { LlmQuotaExhaustedError } from './llm/quota-error.js';

/** Shared options for the three observation decorators. */
export type ObserveOptions = {
  readonly telemetry: CortexTelemetry;
  /** Per-call correlation and host dimensions, forwarded to every span/metric/log. */
  readonly scope?: TelemetryScope;
  /** Model id placed on `gen_ai.request.model`; embedders fall back to `identity().model`. */
  readonly model?: string;
  /** Provider name placed on `gen_ai.system` (e.g. `openai-compatible`). */
  readonly system?: string;
  /**
   * Clock used for duration metrics; defaults to `Date.now`. Pass the same clock the telemetry
   * instance was built with when deterministic timings are required.
   */
  readonly clock?: () => number;
};

export type ObserveRerankOptions = ObserveOptions & {
  /** Rerank family placed on `cortex.rerank.kind` (http, llm, cross-encoder...). */
  readonly kind?: string;
};

type FailureOutcome = 'error' | 'refused' | 'aborted';

/** Guards against double-wrapping the same model instance with two decorators. */
const OBSERVED = new WeakSet<object>();

function labelsOf(options: ObserveOptions, operation: string): Record<string, TelemetryValue> {
  const labels: Record<string, TelemetryValue> = { 'cortex.operation': operation };
  if (options.model !== undefined) labels['gen_ai.request.model'] = options.model;
  if (options.system !== undefined) labels['gen_ai.system'] = options.system;
  return labels;
}

function startSpan(
  telemetry: CortexTelemetry,
  scope: TelemetryScope | undefined,
  name: string,
  attributes: CortexAttributes,
): CortexSpan {
  return telemetry.startSpan({
    name,
    kind: 'client',
    attributes,
    ...(scope === undefined ? {} : { scope }),
  });
}

type MetricInput = {
  readonly name: string;
  readonly instrument: 'counter' | 'histogram' | 'gauge';
  readonly value: number;
  readonly unit: string;
  readonly attributes: CortexAttributes;
};

function recordMetric(
  telemetry: CortexTelemetry,
  scope: TelemetryScope | undefined,
  record: MetricInput,
): void {
  telemetry.recordMetric({ ...record, ...(scope === undefined ? {} : { scope }) });
}

function recordLog(
  telemetry: CortexTelemetry,
  scope: TelemetryScope | undefined,
  severity: 'info' | 'warn' | 'error',
  body: string,
  attributes: CortexAttributes,
): void {
  telemetry.recordLog({
    severity,
    body,
    attributes,
    ...(scope === undefined ? {} : { scope }),
  });
}

function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.name : 'error';
}

function failureOutcome(
  error: unknown,
  aborted: boolean,
  quota: (error: unknown) => boolean,
): FailureOutcome {
  if (aborted || (error instanceof Error && error.name === 'AbortError')) return 'aborted';
  if (quota(error)) return 'refused';
  return 'error';
}

function markFailure(span: CortexSpan, outcome: FailureOutcome, error: unknown): void {
  const type = errorTypeOf(error);
  span.setAttribute('cortex.outcome', outcome);
  span.setAttribute('error.type', type);
  span.setStatus('error', type);
}

function markSuccess(span: CortexSpan): void {
  span.setAttribute('cortex.outcome', 'ok');
  span.setStatus('ok');
}

/**
 * Wraps an `LLM` so every `complete` and `completeStructured` call emits a `cortex.llm.*` span and
 * the `cortex.llm.calls`, `cortex.llm.duration` and `cortex.llm.tokens` metrics.
 *
 * Tokens are attributed through `CompleteOptions.onUsage`, which is per call; the process-level
 * `observeUsage` pipe is neither read nor replaced. Wrapping an already observed model returns it
 * unchanged.
 */
export function observeLLM(model: LLM, options: ObserveOptions): LLM {
  if (OBSERVED.has(model)) return model;
  const clock = options.clock ?? (() => Date.now());

  async function wrap<T>(
    operation: 'complete' | 'complete_structured',
    spanName: string,
    opts: CompleteOptions,
    run: (forwarded: CompleteOptions) => Promise<T>,
  ): Promise<T> {
    const labels = labelsOf(options, operation);
    const span = startSpan(options.telemetry, options.scope, spanName, labels);
    const startedAt = clock();
    const onUsage = (next: CompletionUsage): void => {
      span.setAttribute('cortex.usage.truncated', next.truncated === true);
      if (next.priced === false) return;
      span.setAttribute('gen_ai.usage.input_tokens', next.promptTokens);
      span.setAttribute('gen_ai.usage.output_tokens', next.completionTokens);
      if (next.cacheHitPromptTokens !== undefined) {
        span.setAttribute('gen_ai.usage.cache_read_input_tokens', next.cacheHitPromptTokens);
      }
      recordMetric(options.telemetry, options.scope, {
        name: 'cortex.llm.tokens',
        instrument: 'counter',
        value: next.promptTokens,
        unit: '{token}',
        attributes: { ...labels, 'cortex.token_type': 'input' },
      });
      recordMetric(options.telemetry, options.scope, {
        name: 'cortex.llm.tokens',
        instrument: 'counter',
        value: next.completionTokens,
        unit: '{token}',
        attributes: { ...labels, 'cortex.token_type': 'output' },
      });
      if (next.cacheHitPromptTokens !== undefined) {
        recordMetric(options.telemetry, options.scope, {
          name: 'cortex.llm.tokens',
          instrument: 'counter',
          value: next.cacheHitPromptTokens,
          unit: '{token}',
          attributes: { ...labels, 'cortex.token_type': 'cache_read' },
        });
      }
    };
    const hostOnUsage = opts.onUsage;
    const forwarded: CompleteOptions = {
      ...opts,
      onUsage: (next: CompletionUsage): void => {
        onUsage(next);
        if (hostOnUsage !== undefined) {
          try {
            hostOnUsage(next);
          } catch {
            // The host observer is fail-open as well: a throwing callback cannot fail the model call.
          }
        }
      },
    };
    try {
      const result = await run(forwarded);
      markSuccess(span);
      const attributes = { ...labels, 'cortex.outcome': 'ok' };
      recordMetric(options.telemetry, options.scope, {
        name: 'cortex.llm.calls',
        instrument: 'counter',
        value: 1,
        unit: '{call}',
        attributes,
      });
      recordMetric(options.telemetry, options.scope, {
        name: 'cortex.llm.duration',
        instrument: 'histogram',
        value: clock() - startedAt,
        unit: 'ms',
        attributes,
      });
      return result;
    } catch (error) {
      const outcome = failureOutcome(error, opts.signal?.aborted === true, (value) => {
        return value instanceof LlmQuotaExhaustedError;
      });
      markFailure(span, outcome, error);
      const attributes = { ...labels, 'cortex.outcome': outcome };
      recordMetric(options.telemetry, options.scope, {
        name: 'cortex.llm.calls',
        instrument: 'counter',
        value: 1,
        unit: '{call}',
        attributes,
      });
      recordMetric(options.telemetry, options.scope, {
        name: 'cortex.llm.duration',
        instrument: 'histogram',
        value: clock() - startedAt,
        unit: 'ms',
        attributes,
      });
      if (outcome === 'refused') {
        recordLog(options.telemetry, options.scope, 'error', 'quota exhausted: llm', {
          'cortex.quota.kind': 'llm',
        });
      }
      throw error;
    } finally {
      span.end();
    }
  }

  const wrapper: LLM = {
    async complete(prompt: string, opts: CompleteOptions = {}): Promise<string> {
      return wrap('complete', 'cortex.llm.complete', opts, (forwarded) => {
        return model.complete(prompt, forwarded);
      });
    },
    async completeStructured<T>(
      prompt: string,
      schema: JsonSchema,
      opts: CompleteOptions = {},
    ): Promise<T> {
      return wrap('complete_structured', 'cortex.llm.complete_structured', opts, (forwarded) => {
        return model.completeStructured<T>(prompt, schema, forwarded);
      });
    },
  };
  OBSERVED.add(wrapper);
  return wrapper;
}

/**
 * Wraps an `EmbeddingModel` so every `embed` call emits `cortex.embedding.embed` and
 * `cortex.embedding.calls`. `dimension` and `identity` are forwarded unchanged.
 */
export function observeEmbedding(base: EmbeddingModel, options: ObserveOptions): EmbeddingModel {
  if (OBSERVED.has(base)) return base;
  const wrapper: EmbeddingModel = {
    async embed(texts: string[]): Promise<Float64Array[]> {
      const resolved = options.model ?? base.identity?.()?.model;
      const labels: Record<string, TelemetryValue> = { 'cortex.embedding.count': texts.length };
      if (typeof resolved === 'string') labels['gen_ai.request.model'] = resolved;
      if (options.system !== undefined) labels['gen_ai.system'] = options.system;
      const span = startSpan(options.telemetry, options.scope, 'cortex.embedding.embed', labels);
      try {
        const result = await base.embed(texts);
        const dimensions = result.length > 0 ? result[0]!.length : 0;
        span.setAttribute('cortex.embedding.dimensions', dimensions);
        markSuccess(span);
        recordMetric(options.telemetry, options.scope, {
          name: 'cortex.embedding.calls',
          instrument: 'counter',
          value: 1,
          unit: '{call}',
          attributes: { ...labels, 'cortex.outcome': 'ok' },
        });
        return result;
      } catch (error) {
        const outcome = failureOutcome(error, false, (value) => {
          return value instanceof EmbeddingQuotaExhaustedError;
        });
        markFailure(span, outcome, error);
        recordMetric(options.telemetry, options.scope, {
          name: 'cortex.embedding.calls',
          instrument: 'counter',
          value: 1,
          unit: '{call}',
          attributes: { ...labels, 'cortex.outcome': outcome },
        });
        if (outcome === 'refused') {
          recordLog(options.telemetry, options.scope, 'error', 'quota exhausted: embedding', {
            'cortex.quota.kind': 'embedding',
          });
        }
        throw error;
      } finally {
        span.end();
      }
    },
    dimension(): number {
      return base.dimension();
    },
    ...(base.identity === undefined
      ? {}
      : {
          identity(): EmbeddingIdentity {
            return base.identity!();
          },
        }),
  };
  OBSERVED.add(wrapper);
  return wrapper;
}

/**
 * Wraps a `RerankScoreFn` so every scoring pass emits `cortex.rerank.score` with the candidate
 * count and family. No content enters the span.
 */
export function observeRerank(score: RerankScoreFn, options: ObserveRerankOptions): RerankScoreFn {
  if (OBSERVED.has(score)) return score;
  const wrapped: RerankScoreFn = async (pairs) => {
    const labels: Record<string, TelemetryValue> = {
      'cortex.rerank.candidates': pairs.length,
      'cortex.rerank.kind': options.kind ?? 'unknown',
    };
    if (options.model !== undefined) labels['gen_ai.request.model'] = options.model;
    const span = startSpan(options.telemetry, options.scope, 'cortex.rerank.score', labels);
    try {
      const scores = await score(pairs);
      markSuccess(span);
      return scores;
    } catch (error) {
      markFailure(span, 'error', error);
      throw error;
    } finally {
      span.end();
    }
  };
  OBSERVED.add(wrapped);
  return wrapped;
}
