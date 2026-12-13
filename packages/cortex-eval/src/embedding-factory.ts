/**
 * Embedding factory: resolves a remote OpenAI-compatible embedding (Zhipu
 * embedding-3 by default) when the API credentials are present, otherwise falls
 * back to the deterministic hash embedding for local development. This keeps the
 * benchmark reproducible without secrets while supporting a real embedding on CI
 * runners.
 *
 * The factory also reports WHICH backend it built. The fallback is silent — that
 * is what makes the benchmark runnable without secrets — and a silent
 * substitution between two deterministic-but-incompatible embeddings is
 * invisible in every downstream number: both produce stable vectors, so a
 * determinism probe reads `0` either way, and a retrieval score computed against
 * 256-dimension hash vectors looks exactly like one computed against Zhipu's
 * 1024. The provenance is what makes two runs comparable without assuming.
 */
import type { EmbeddingModel } from '@agentix-e/cortex-core';
import { OpenAIEmbedding, sharedAdaptiveGate } from '@agentix-e/cortex-ai';
import { HashEmbedding } from './embedding.js';
import { guardEmbeddingQuota } from './embedding-quota-valve.js';

export type EmbeddingEnv = Record<string, string | undefined>;

export const DEFAULT_HASH_DIMENSION = 256;
export const DEFAULT_ZHIPU_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4';
export const DEFAULT_ZHIPU_EMBEDDING_MODEL = 'embedding-3';
export const DEFAULT_ZHIPU_EMBEDDING_DIMENSIONS = 1024;

/**
 * The fastest a remote embedding run emits, unless the environment says otherwise.
 *
 * Three module constants rather than three exports, because the census asks the question that
 * matters here: a knob nothing outside this file can name is a knob a deployment configures through
 * the environment, and the test that pins these numbers is pinning a *published* default rather than
 * a value it shares with the implementation.
 *
 * ## Why a default of 100 ms and not 0
 *
 * The previous default was "no schedule", and its cost is a measurement rather than a preference:
 * `44354315890` issued 3,129 embedding calls back to back and was answered `429` `1113` 431 times.
 * That refusal is Zhipu's "no resource pack is available right now", which is a concurrency and rate
 * budget -- the account was solvent the whole time, and the client was simply filling its pack.
 *
 * Ten requests per second is chosen to be a rate a paid pack will not refuse while still being an
 * order of magnitude faster than the 1.41 requests per minute the throttled runs achieved. It costs
 * wall clock and nothing else: pacing does not change a vector, so no accuracy reading moves.
 *
 * ## Why the default is a floor for a schedule that searches, and not a fixed rate
 *
 * A fixed rate has to be right for every account, and the account's limit is unpublished. A floor of
 * 100 ms plus a doubling search is right for every account *eventually* and needs no per-vendor
 * table -- which is the same reason the retry ladder states a duration rather than an attempt count.
 */
const DEFAULT_EMBEDDING_PACING_FLOOR_MS = 100;
/** The slowest the search will back off to before it stops being a schedule and becomes a stall. */
const DEFAULT_EMBEDDING_PACING_CEILING_MS = 5_000;
/** Answers in a row that prove the slower rate is inside the limit, before halving back. */
const DEFAULT_EMBEDDING_PACING_DECAY_AFTER = 20;

/**
 * The backend an embedding actually came from.
 *
 * `provider: 'hash'` carries `model: null` and `baseUrl: null` rather than the
 * Zhipu defaults it would have used had a key been present. Naming a provider
 * the process never contacted is worse than naming none: it would make a
 * credential-less run read as a Zhipu run in the artifact, which is the
 * substitution this type exists to expose.
 *
 * `dimensions` is the resolved value, so a reader can tell a 256-dimension hash
 * run from a 1024-dimension Zhipu run without knowing which model was asked for.
 */
export type EmbeddingProvenance = {
  /** `'openai-compatible'` for any HTTP embedding, `'hash'` for the offline fallback. */
  provider: 'openai-compatible' | 'hash';
  /** Resolved model id, or `null` when the hash fallback was used. */
  model: string | null;
  /** Resolved endpoint, or `null` when the hash fallback was used. */
  baseUrl: string | null;
  /** Vector length the model produces. */
  dimensions: number;
};

/** An embedding plus the backend that produced it. */
export type EmbeddingWithProvenance = {
  embedding: EmbeddingModel;
  provenance: EmbeddingProvenance;
};

/**
 * Resolve the embedding and report which backend was reached.
 *
 * An API key that is present but empty is treated as absent. The env helpers in
 * this codebase read `KEY ?? default`, and `??` only skips null and undefined, so
 * an unset CI secret (which arrives as `""`) would otherwise select the remote
 * path and fail the run with a 401 against a URL nobody configured — losing the
 * whole benchmark to what is defined here as a missing credential.
 *
 * ## Why every client is guarded here rather than at the entry points
 *
 * `guardEmbeddingQuota` is applied to both branches, including the offline hash fallback
 * where it can never fire. A valve installed at the two entry points would be one a
 * third entry point can forget, and the failure it prevents is a run that asks a
 * refusing provider four hundred times. Wrapping the fallback too keeps this function
 * free of a branch that exists only to decide whether safety is required.
 *
 * The remote branch additionally gets the adaptive schedule, and that is the half this
 * function was missing for every run until now: the valve decides how often to *ask
 * again*, and only a schedule decides how often to *ask*. A valve without a schedule is
 * a repair for a symptom the client is still producing at full speed.
 */
export function createEmbeddingWithProvenanceFromEnv(env: EmbeddingEnv): EmbeddingWithProvenance {
  const apiKey = firstNonEmpty(env['ZHIPU_API_KEY'], env['EMBEDDING_API_KEY']);
  const provenance = resolveEmbeddingProvenance(env);
  if (
    apiKey !== undefined &&
    provenance.provider === 'openai-compatible' &&
    provenance.model !== null &&
    provenance.baseUrl !== null
  ) {
    return {
      // `dimensions` is the value just validated and handed to the client, and
      // the client's own `dimension()` returns that same field, so the two cannot
      // disagree. Reported explicitly rather than read back so this stays a plain
      // object a caller can log before the client exists.
      embedding: guardEmbeddingQuota(
        new OpenAIEmbedding({
          baseUrl: provenance.baseUrl,
          apiKey,
          model: provenance.model,
          dimensions: provenance.dimensions,
          // The schedule the remote path never had. Read from the environment so a deployment can
          // state its own floor, and installed by default so the unpaced configuration that
          // produced the 431 refusals is not one a missing variable can reproduce.
          pacer: sharedAdaptiveGate(...pacingFromEnv(env)),
        }),
      ),
      provenance,
    };
  }
  return { embedding: guardEmbeddingQuota(new HashEmbedding(DEFAULT_HASH_DIMENSION)), provenance };
}

/**
 * Which backend `createEmbeddingWithProvenanceFromEnv` would build, without building it.
 *
 * ## Why this is exported rather than kept internal
 *
 * Both benchmark entry points persist the embedding cache on their **failure** path as well as
 * their success path: a run that dies at question 300 of 500 has still paid for its embeddings,
 * and discarding them charges the next run for the same vectors. Those handlers live in
 * `main().catch(...)`, outside the scope where the factory was called, so they cannot see the
 * provenance it returned. The choices were module state (an implicit global in a package that
 * keeps its configuration explicit) or making the thing resolvable — and the provenance is a
 * pure function of the environment, which is what makes the second one honest.
 *
 * ## Why the two must not be allowed to drift
 *
 * This is the same parse, and `createEmbeddingWithProvenanceFromEnv` now delegates to it rather
 * than repeating it. That is load-bearing: a second copy would pass its own tests while the cache
 * it stamped carried an identity the run was not actually using, which is the exact defect the
 * provenance block exists to make impossible. `embedding-provenance.test.ts` asserts the
 * equivalence on four environments rather than pinning this function's outputs separately.
 *
 * It takes no credential and throws on nothing, which is what makes it usable on a path that may
 * be running *because* the credential is wrong.
 */
export function resolveEmbeddingProvenance(env: EmbeddingEnv): EmbeddingProvenance {
  const apiKey = firstNonEmpty(env['ZHIPU_API_KEY'], env['EMBEDDING_API_KEY']);
  const baseUrl =
    firstNonEmpty(env['ZHIPU_BASE_URL'], env['EMBEDDING_BASE_URL']) ?? DEFAULT_ZHIPU_BASE_URL;
  const model =
    firstNonEmpty(env['ZHIPU_EMBEDDING_MODEL'], env['EMBEDDING_MODEL']) ??
    DEFAULT_ZHIPU_EMBEDDING_MODEL;
  const dimensions = Number(env['EMBEDDING_DIMENSIONS'] ?? DEFAULT_ZHIPU_EMBEDDING_DIMENSIONS);
  if (apiKey !== undefined && Number.isInteger(dimensions) && dimensions > 0) {
    return { provider: 'openai-compatible', model, baseUrl, dimensions };
  }
  return {
    provider: 'hash',
    model: null,
    baseUrl: null,
    dimensions: DEFAULT_HASH_DIMENSION,
  };
}

/** First value that is neither undefined nor an empty/blank string. */
function firstNonEmpty(...values: (string | undefined)[]): string | undefined {
  for (const value of values) {
    if (value !== undefined && value.trim() !== '') {
      return value;
    }
  }
  return undefined;
}

/**
 * The adaptive schedule's three settings, resolved from the environment.
 *
 * Returned positionally because `sharedAdaptiveGate` takes exactly these three and a named object
 * would be destructured back into the same call. The values are resolved together here so that a
 * deployment configures a schedule in one place, and so that the arithmetic in the schedule's
 * constructor -- which rejects a floor that is not a rate and a ceiling below its floor -- is the
 * only validation: a second parser in front of it could disagree with it.
 *
 * An unparseable value arrives at that constructor as `NaN` and is refused there with the variable's
 * own name in the message, which is the difference between a failed dispatch and a run that paced at
 * a rate nobody chose.
 */
function pacingFromEnv(env: EmbeddingEnv): [number, number, number] {
  return [
    pacingNumber(env['EMBEDDING_MIN_INTERVAL_MS'], DEFAULT_EMBEDDING_PACING_FLOOR_MS),
    pacingNumber(env['EMBEDDING_MAX_INTERVAL_MS'], DEFAULT_EMBEDDING_PACING_CEILING_MS),
    pacingNumber(env['EMBEDDING_PACING_DECAY_AFTER'], DEFAULT_EMBEDDING_PACING_DECAY_AFTER),
  ];
}

/**
 * A pacing value, where blank means "not stated".
 *
 * `??` is not enough and the case is not hypothetical: a `workflow_dispatch` input that the operator
 * left alone arrives as `''`, not as `undefined`, and `Number('')` is `0`. A zero floor is refused by
 * the schedule -- correctly, since it is an unpaced client wearing a schedule's name -- so the run
 * would die before its first request on a field nobody touched. The distinction this function draws
 * is between "the deployment said nothing" and "the deployment said zero", and only the second is a
 * statement worth refusing.
 */
function pacingNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  return Number(raw);
}

export function createEmbeddingFromEnv(env: EmbeddingEnv): EmbeddingModel {
  return createEmbeddingWithProvenanceFromEnv(env).embedding;
}
