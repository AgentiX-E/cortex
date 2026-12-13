/**
 * OpenAI-compatible embedding adapter. Normalizes remote float32 outputs to
 * Float64Array so downstream Cortex math retains full precision.
 */
import type { EmbeddingIdentity, EmbeddingModel } from '@agentix-e/cortex-core';
import type { RequestPacer } from '../pacing.js';
import { isQuotaExhausted, retryableFetch } from '../retry.js';
import { EmbeddingQuotaExhaustedError } from './quota-error.js';

export type OpenAIEmbeddingOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
  fetchFn?: typeof fetch;
  /** Retries for transient (429/5xx) failures; default `DEFAULT_MAX_RETRIES` (8). */
  maxRetries?: number;
  /** Initial backoff in milliseconds; doubles each retry. */
  retryBaseDelayMs?: number;
  /** Per-attempt request deadline in milliseconds; default 60000. */
  timeoutMs?: number;
  /**
   * The admission schedule every request must wait for.
   *
   * Absent unless a caller installs one, and the omission is what this option exists to correct:
   * the gate has been wired into the LLM adapter since it was written and into this adapter never,
   * so every embedding call in every benchmark left at whatever rate the batch loop produced.
   * Dispatch `44354315890` issued 3,129 such calls and was answered `429` 431 times, which the
   * transport layer classified as an exhausted balance.
   *
   * Typed as {@link RequestPacer} and not as the adaptive class, because the seam is "a schedule",
   * not "this schedule": a fixed rate from an operator and an estimate that searches for the
   * provider's limit are both legal here, and the adapter has no basis to prefer either.
   */
  pacer?: RequestPacer | undefined;
};

export class OpenAIEmbedding implements EmbeddingModel {
  private readonly options: OpenAIEmbeddingOptions;

  constructor(options: OpenAIEmbeddingOptions) {
    this.options = options;
  }

  dimension(): number {
    return this.options.dimensions;
  }

  /**
   * The identity of the space these vectors live in.
   *
   * `provider` is `'openai-compatible'` rather than a vendor name, because that is what this adapter
   * can honestly state: it speaks one protocol and reaches whatever `baseUrl` was configured. The
   * vendor is legible from `endpoint`, which is a field of the identity for exactly this reason — the
   * same model id served by two gateways can be two different sets of weights.
   */
  identity(): EmbeddingIdentity {
    return {
      provider: 'openai-compatible',
      model: this.options.model,
      endpoint: this.options.baseUrl,
      dimensions: this.options.dimensions,
    };
  }

  async embed(texts: string[]): Promise<Float64Array[]> {
    const fetchFn = this.options.fetchFn ?? fetch;
    const body: Record<string, unknown> = { model: this.options.model, input: texts };
    // Variable-dimension models (e.g. Zhipu embedding-3) require an explicit
    // `dimensions` parameter; omitting it yields 400 Bad Request.
    if (this.options.dimensions > 0) {
      body['dimensions'] = this.options.dimensions;
    }
    const res = await retryableFetch(
      fetchFn,
      `${this.options.baseUrl}/embeddings`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.options.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      {
        maxRetries: this.options.maxRetries,
        baseDelayMs: this.options.retryBaseDelayMs,
        timeoutMs: this.options.timeoutMs,
        pacer: this.options.pacer,
      },
    );
    if (!res.ok) {
      // `withBufferedBody` in `retry.ts` reads every body to completion inside the attempt, so a
      // body that dies mid-read is a transport failure the ladder retries and then rethrows with
      // its exhaustion record. What still reaches this line is a response with a null body whose
      // `text()` the injector overrode, which is the seam `llm.test.ts` uses because the network
      // path cannot produce it — and the arm exists so that a read failure is downgraded to "no
      // detail" instead of masking the status the provider did publish.
      const bodyText = await res.text().catch(() => '');
      const detail = bodyText ? ` — ${bodyText.slice(0, 400)}` : '';
      // An exhausted balance is a different event from a rejected request, and the ladder above has
      // already decided not to retry it. Naming it here is what lets a caller choose between stopping
      // and running without the provider. The readers are named rather than described, because an
      // earlier version of this comment claimed a reader that did not exist: `SearchIndex`'s
      // `onEmbedFailure` policy is the product's, and `cortex-eval`'s `guardEmbeddingQuota` is the
      // harness's -- it turns this type into a paced probe rather than a verdict, so a throttle
      // storm costs a few requests instead of the run.
      if (isQuotaExhausted(res.status, bodyText)) {
        throw new EmbeddingQuotaExhaustedError(
          `Embedding provider has no quota left: ${res.status} ${res.statusText}${detail}`,
          res.status,
          bodyText.slice(0, 400),
        );
      }
      throw new Error(`Embedding request failed: ${res.status} ${res.statusText}${detail}`);
    }
    const json = (await res.json()) as { data?: { embedding?: number[] }[] };
    const data = json.data ?? [];
    return data.map((d) => new Float64Array(d.embedding ?? []));
  }
}
