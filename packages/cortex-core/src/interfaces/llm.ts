/**
 * LLM abstraction: a minimal completion primitive so Cortex never depends on a
 * specific provider SDK. Adapters use fetch (OpenAI-compatible) or a local model.
 */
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
