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

/**
 * The corpus name written into the benchmark report header, derived from the
 * same kind that selected the rows. Kept beside the selector so a kind can
 * never be accepted for conversion yet mislabelled in the report (run
 * 46225363204 printed `dataset: longmemeval` beside a LoCoMo fingerprint).
 */
export function datasetName(kind: string | undefined): string {
  if (kind === undefined || kind === '' || kind === 'longmemeval') return 'longmemeval';
  if (kind !== 'locomo') throw new DatasetKindError(kind);
  return 'locomo';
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
  const unresolved: string[] = [];
  for (const [index, raw] of parsed.entries()) {
    if (raw === null || typeof raw !== 'object' || !('qa' in raw) || !('conversation' in raw)) {
      throw new Error(`LoCoMo sample ${index} is missing qa/conversation`);
    }
    const sample = raw as LoCoMoSample;
    // Filter inside the converter, before categoryToCapability sees any qa.
    // Filtering the emitted rows here instead would still throw on an unmapped
    // category that the dispatch did not select (run 46220957371).
    // Unresolvable gold ids are collected and reported below: the published
    // corpus has 9 of them, and hiding them would report a broken denominator
    // as complete evidence.
    const converted = sampleToInstances(sample, options.categories, (id, qid) => {
      unresolved.push(`${qid}:${id}`);
    });
    rows.push(...converted);
    if (options.limit !== undefined && rows.length >= options.limit) break;
  }
  if (unresolved.length > 0) {
    // Transparent, not silent: the artifact's log says how many gold ids the
    // corpus itself could not resolve and which questions lost them.
    console.log(
      `LoCoMo: ${unresolved.length} unresolvable evidence id(s) skipped from gold: ` +
        unresolved.join(', '),
    );
  }
  const capped = options.limit === undefined ? rows : rows.slice(0, options.limit);
  return capped;
}
