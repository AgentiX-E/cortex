/**
 * Embedding provenance: which backend produced the vectors a run was graded on.
 *
 * The 429 root-cause audit found the diagnostics artifact carried
 * `embeddingMaxAbsDiff` with no provider, model, or dimension beside it. A
 * determinism score of `0` is read as "the embedding is deterministic" and says
 * nothing about WHICH embedding — the hash fallback and Zhipu embedding-3 are
 * both deterministic and differ by ~150x in dimension. Two runs whose artifacts
 * both read `embeddingMaxAbsDiff: 0` are therefore not comparable, and nothing
 * in the artifact said so.
 *
 * These tests pin the substitution down at the boundary where it happens
 * (`createEmbeddingWithProvenanceFromEnv`), rather than trusting that the
 * absence of an error means the intended backend was reached.
 */
import { describe, expect, it } from 'vitest';
import { adaptivePacerReading } from '@agentix-e/cortex-ai';
import { embeddingQuotaReading } from '../embedding-quota-valve.js';
import {
  createEmbeddingFromEnv,
  createEmbeddingWithProvenanceFromEnv,
  resolveEmbeddingProvenance,
  DEFAULT_HASH_DIMENSION,
  DEFAULT_ZHIPU_BASE_URL,
  DEFAULT_ZHIPU_EMBEDDING_DIMENSIONS,
  DEFAULT_ZHIPU_EMBEDDING_MODEL,
} from '../embedding-factory.js';

describe('createEmbeddingWithProvenanceFromEnv', () => {
  it('names the remote backend it actually built', () => {
    const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv({
      EMBEDDING_API_KEY: 'k',
      EMBEDDING_BASE_URL: 'https://api.example.com/v1',
      EMBEDDING_MODEL: 'text-embedding-3-small',
      EMBEDDING_DIMENSIONS: '1536',
    });
    // The client is now wrapped by the quota valve, so its class is no longer the observable --
    // the identity is, and it is what `EmbeddingSpace` actually reads before it will query an index.
    expect(embedding.identity?.()).toEqual({
      provider: 'openai-compatible',
      model: 'text-embedding-3-small',
      endpoint: 'https://api.example.com/v1',
      dimensions: 1536,
    });
    expect(provenance).toEqual({
      provider: 'openai-compatible',
      model: 'text-embedding-3-small',
      baseUrl: 'https://api.example.com/v1',
      dimensions: 1536,
    });
  });

  it('reports the Zhipu defaults that an unconfigured run actually uses', () => {
    const { provenance } = createEmbeddingWithProvenanceFromEnv({ ZHIPU_API_KEY: 'zhipu-key' });
    expect(provenance).toEqual({
      provider: 'openai-compatible',
      model: DEFAULT_ZHIPU_EMBEDDING_MODEL,
      baseUrl: DEFAULT_ZHIPU_BASE_URL,
      dimensions: DEFAULT_ZHIPU_EMBEDDING_DIMENSIONS,
    });
  });

  it('reports the hash fallback as a fallback, not as a provider', () => {
    const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv({});
    expect(embedding.identity?.().provider).toBe('hash');
    // `null` for model and baseUrl, not the Zhipu defaults: a fallback run must
    // not name a provider it never contacted. Falling back is silent by design
    // (it is what keeps the benchmark runnable without secrets), so the
    // provenance entry is the only place the substitution becomes visible.
    expect(provenance).toEqual({
      provider: 'hash',
      model: null,
      baseUrl: null,
      dimensions: DEFAULT_HASH_DIMENSION,
    });
  });

  it('reports the hash fallback when the dimension is invalid', () => {
    const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv({
      ZHIPU_API_KEY: 'k',
      EMBEDDING_DIMENSIONS: 'not-a-number',
    });
    expect(embedding.identity?.().provider).toBe('hash');
    expect(provenance.provider).toBe('hash');
  });

  it('reports the hash fallback for a zero or negative dimension', () => {
    // `Number.isInteger(0)` and `Number.isInteger(-5)` are both true, so a guard
    // written as `isInteger` alone admits both. A zero-length vector is not an
    // embedding and `Float64Array(-5)` throws, so each of these would fail the
    // run in a place that does not name the misconfigured variable.
    for (const dimensions of ['0', '-5', '-1']) {
      const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv({
        ZHIPU_API_KEY: 'k',
        EMBEDDING_DIMENSIONS: dimensions,
      });
      expect(embedding.identity?.().provider, `EMBEDDING_DIMENSIONS=${dimensions}`).toBe('hash');
      expect(provenance.provider).toBe('hash');
    }
  });

  it('reports the hash fallback when only a dimension is configured', () => {
    // A key is required for the remote path. Without one the run embeds through
    // the hash, even though every other variable is present and valid.
    const { provenance } = createEmbeddingWithProvenanceFromEnv({ EMBEDDING_DIMENSIONS: '1536' });
    expect(provenance).toEqual({
      provider: 'hash',
      model: null,
      baseUrl: null,
      dimensions: DEFAULT_HASH_DIMENSION,
    });
  });

  it('agrees with the embedding it returns: dimensions are the model’s own', () => {
    // The provenance dimension is copied rather than recomputed, so it cannot
    // drift from the vector length a reader would measure. Asserting the two
    // against each other is what keeps that copy honest.
    for (const env of [
      { EMBEDDING_API_KEY: 'k', EMBEDDING_DIMENSIONS: '1536' },
      { ZHIPU_API_KEY: 'z' },
      {},
    ]) {
      const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv(env);
      expect(provenance.dimensions).toBe(embedding.dimension());
    }
  });

  it('treats an empty API key as absent', () => {
    // `??` only skips null and undefined, so an empty string from an unset CI
    // secret reaches the remote path unless it is filtered. The remote client
    // would then 401 against the Zhipu base URL, which is a run-ending error
    // where the fallback was available.
    const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv({
      ZHIPU_API_KEY: '',
      EMBEDDING_DIMENSIONS: '1536',
    });
    expect(embedding.identity?.().provider).toBe('hash');
    expect(provenance.provider).toBe('hash');
  });
});

describe('createEmbeddingFromEnv', () => {
  it('stays the same function the provenance variant builds', () => {
    const env = { EMBEDDING_API_KEY: 'k', EMBEDDING_DIMENSIONS: '768' };
    const direct = createEmbeddingFromEnv(env);
    const { embedding } = createEmbeddingWithProvenanceFromEnv(env);
    expect(direct.dimension()).toBe(embedding.dimension());
    expect(direct.identity?.()).toEqual(embedding.identity?.());
    // Both paths install the valve. Asserted here rather than in the valve's own suite because this
    // is the seam a third entry point would arrive at, and "the safety is on the factory" is a claim
    // about the factory: a caller that reaches for the shorter function gets the same protection.
    expect(embeddingQuotaReading()).not.toBeNull();
  });
});

/**
 * The provenance alone, resolvable without building a client.
 *
 * ## Why this exists as its own export rather than a destructure of the factory
 *
 * Both benchmark entry points persist the embedding cache on their FAILURE path as well as their
 * success path — a run that dies at question 300 of 500 has still paid for its embeddings. Those
 * handlers sit in `main().catch(...)`, outside the scope where the factory was called, so they
 * cannot see the provenance it returned. The two options were to hold it in module state (an
 * implicit global, in a package that keeps its configuration explicit) or to make the thing itself
 * resolvable, and the provenance is a pure function of the environment.
 *
 * The parse must not drift from the factory's, so the assertion below is **equivalence on four
 * environments** rather than four hand-written expectations: a second copy of these rules would
 * pass its own tests while the cache it stamped carried the wrong identity.
 */
describe('resolveEmbeddingProvenance', () => {
  const ENVIRONMENTS: Record<string, Record<string, string>> = {
    'remote with an explicit model, endpoint and width': {
      EMBEDDING_API_KEY: 'k',
      EMBEDDING_BASE_URL: 'https://api.example.com/v1',
      EMBEDDING_MODEL: 'text-embedding-3-small',
      EMBEDDING_DIMENSIONS: '1536',
    },
    'remote with every value defaulted': { ZHIPU_API_KEY: 'k' },
    'no credential at all, so the offline fallback': {},
    'a credential that arrives as the empty string CI sends for an unset secret': {
      ZHIPU_API_KEY: '',
    },
  };

  for (const [name, env] of Object.entries(ENVIRONMENTS)) {
    it(`agrees with the factory on ${name}`, () => {
      expect(resolveEmbeddingProvenance(env)).toEqual(
        createEmbeddingWithProvenanceFromEnv(env).provenance,
      );
    });
  }

  it('needs no key to run, which is what makes it usable on a failure path', () => {
    // The failure path may be reached BECAUSE the credential is wrong. A resolver that threw on a
    // missing key could not run there, and the cache that run paid for would be discarded.
    expect(() => resolveEmbeddingProvenance({})).not.toThrow();
  });

  it('defaults to the hash fallback dimensions when no credential is present', () => {
    expect(resolveEmbeddingProvenance({}).dimensions).toBe(DEFAULT_HASH_DIMENSION);
  });
});

/**
 * The schedule the remote branch installs.
 *
 * ## Why this is asserted at the factory and not only in `pacing.test.ts`
 *
 * Because the defect was not in the schedule. `41553176719`, `41552258320` and `44354315890` all ran
 * against a provider that throttles on request rate, with a tested gate in the repository and no gate
 * on the embedding path: `OpenAIEmbedding` had no `pacer` option, so every embedding call in every
 * benchmark left at whatever rate the batch loop produced. A test of the gate cannot see that. This
 * one can, and it fails if the factory ever stops passing one.
 */
describe('the remote branch is paced', () => {
  it('starts at the documented floor rather than at no schedule at all', () => {
    createEmbeddingWithProvenanceFromEnv({ ZHIPU_API_KEY: 'k' });
    // The published defaults, transcribed on purpose: this is the specification of what a dispatch
    // that configures nothing emits, so it has to move only when someone decides it should.
    expect(adaptivePacerReading()).toMatchObject({
      floorMs: 100,
      ceilingMs: 5_000,
      intervalMs: 100,
    });
  });

  it('takes the floor, the ceiling and the decay run from the environment', () => {
    // A deployment with a stricter quota states its own rate; a deployment with none can lower the
    // floor, and the schedule still searches upward from there if the provider refuses.
    createEmbeddingWithProvenanceFromEnv({
      ZHIPU_API_KEY: 'k',
      EMBEDDING_MIN_INTERVAL_MS: '750',
      EMBEDDING_MAX_INTERVAL_MS: '3000',
      EMBEDDING_PACING_DECAY_AFTER: '6',
    });
    expect(adaptivePacerReading()).toMatchObject({
      floorMs: 750,
      ceilingMs: 3_000,
      intervalMs: 750,
    });
  });

  it('treats a blank value as "not stated" rather than as zero', () => {
    // A `workflow_dispatch` input left alone arrives as `''`, and `Number('')` is 0 -- which the
    // schedule refuses, correctly, because a zero floor is an unpaced client. Without this the run
    // would die before its first request on a field the operator never touched.
    createEmbeddingWithProvenanceFromEnv({
      ZHIPU_API_KEY: 'k',
      EMBEDDING_MIN_INTERVAL_MS: '',
      EMBEDDING_MAX_INTERVAL_MS: '  ',
      EMBEDDING_PACING_DECAY_AFTER: '',
    });
    expect(adaptivePacerReading()).toMatchObject({
      floorMs: 100,
      ceilingMs: 5_000,
      intervalMs: 100,
    });
  });

  it('refuses an unparseable floor instead of pacing at a rate nobody chose', () => {
    // The alternative -- falling back to the default -- would make a typo in a dispatch variable
    // invisible in the artifact while the run paced at a number no one configured.
    expect(() =>
      createEmbeddingWithProvenanceFromEnv({ ZHIPU_API_KEY: 'k', EMBEDDING_MIN_INTERVAL_MS: '0' }),
    ).toThrow(/positive floor/);
    expect(() =>
      createEmbeddingWithProvenanceFromEnv({
        ZHIPU_API_KEY: 'k',
        EMBEDDING_MIN_INTERVAL_MS: 'fast',
      }),
    ).toThrow(/positive floor/);
  });
});
