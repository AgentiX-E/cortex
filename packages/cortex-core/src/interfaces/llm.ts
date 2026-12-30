/**
 * LLM abstraction: a minimal completion primitive so Cortex never depends on a
 * specific provider SDK. Adapters use fetch (OpenAI-compatible) or a local model.
 */
/**
 * What one completion reported it cost, handed to a per-call observer.
 *
 * Structurally satisfied by `cortex-ai`'s `LlmUsage` (plus the adapter's `truncated`/`answerChars`
 * facts), so an adapter can forward its own reading without a conversion. `priced: false` marks a
 * response with no usable usage block: the token fields are then zero placeholders rather than a
 * claim that the call was free.
 */
export type CompletionUsage = {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cacheHitPromptTokens?: number;
  readonly answerChars?: number;
  readonly truncated?: boolean;
  readonly priced?: boolean;
};

export type CompleteOptions = {
  /** Sampling temperature in [0, 2]. */
  temperature?: number;
  /** Maximum number of tokens to generate. */
  maxTokens?: number;
  /** Optional JSON schema for structured output. */
  schema?: JsonSchema;
  /**
   * Cancellation for one call.
   *
   * A caller that holds a deadline passes its signal here so the request stops when the deadline
   * fires instead of finishing work nobody will read. A signal that is already aborted rejects
   * without invoking the model; an adapter that can abort its transport (the HTTP client does)
   * stops waiting on the abort, and one that cannot must still reject as soon as it observes the
   * abort rather than resolving with an answer the caller has already abandoned.
   */
  signal?: AbortSignal;
  /**
   * Optional per-call usage observer, called once when the response is parsed.
   *
   * The process-level `observeUsage` hook in `cortex-ai` is a single replaceable pipe; a host that
   * also wants to observe (for telemetry, for per-tenant accounting) cannot share it without
   * overwriting the evaluation arm's pipe. This callback belongs to one call, so any number of
   * consumers coexist. It is fail-open: a throwing observer never changes the call's result.
   */
  onUsage?: (usage: CompletionUsage) => void;
};

/** A minimal structural JSON-schema description (subset of JSON Schema). */
export type JsonSchema = {
  type: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  description?: string;
};

export interface LLM {
  complete(prompt: string, opts?: CompleteOptions): Promise<string>;
  completeStructured<T>(prompt: string, schema: JsonSchema, opts?: CompleteOptions): Promise<T>;
}
