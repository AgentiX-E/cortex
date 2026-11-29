/**
 * Choose how a parsed dataset file becomes shared-loader instances.
 *
 * The runner accepts `LongMemEvalInstance[]` at every entry point, so dataset
 * selection belongs at exactly one boundary: the file read in `bench/run.ts`.
 * This module owns that boundary as a pure function so it can be measured
 * without an LLM, an embedding model, or a downloaded corpus.
 *
 * The default is the archived LongMemEval path: an unset kind is the identity,
 * so every existing dispatch behaves byte-for-byte as before. An unknown kind
 * is refused, not defaulted -- a typo in `CORTEX_DATASET` that silently ran
 * LongMemEval would publish a number for a corpus nobody asked for.
 */
import type { LongMemEvalInstance } from './longmemeval-loader.js';
import { categoryToCapability, sampleToInstances, type LoCoMoSample } from './locomo-loader.js';

export type SelectDatasetOptions = {
  categories?: readonly number[];
  limit?: number;
};

export class DatasetKindError extends Error {
  readonly kind: string;
  constructor(kind: string) {
    super(
      `Unknown dataset kind ${JSON.stringify(kind)}. Supported kinds: 'longmemeval' (default), 'locomo'.`,
    );
    this.name = 'DatasetKindError';
    this.kind = kind;
  }
}

/** Convert a parsed JSON body into shared-loader instances for the named kind. */
export function selectDatasetInstances(
  kind: string | undefined,
  parsed: unknown,
  options: SelectDatasetOptions = {},
): LongMemEvalInstance[] {
  if (!Array.isArray(parsed)) {
    throw new Error(`dataset file must contain a JSON array, got ${typeof parsed}`);
  }
  if (kind === undefined || kind === '' || kind === 'longmemeval') {
    return parsed as LongMemEvalInstance[];
  }
  if (kind !== 'locomo') {
    throw new DatasetKindError(kind);
  }

  if (options.categories !== undefined) {
    for (const category of options.categories) categoryToCapability(category);
  }

  const rows: LongMemEvalInstance[] = [];
  for (const [index, raw] of parsed.entries()) {
    if (raw === null || typeof raw !== 'object' || !('qa' in raw) || !('conversation' in raw)) {
      throw new Error(`LoCoMo sample ${index} is missing qa/conversation`);
    }
    const sample = raw as LoCoMoSample;
    // Filter inside the converter, before categoryToCapability sees any qa.
    // Filtering the emitted rows here instead would still throw on an unmapped
    // category that the dispatch did not select (run 46220957371).
    const converted = sampleToInstances(sample, options.categories);
    rows.push(...converted);
    if (options.limit !== undefined && rows.length >= options.limit) break;
  }
  const capped = options.limit === undefined ? rows : rows.slice(0, options.limit);
  return capped;
}
