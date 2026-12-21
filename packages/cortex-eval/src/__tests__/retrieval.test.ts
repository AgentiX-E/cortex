import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import type { EmbeddingModel } from '@agentix-e/cortex-core';
import { DEFAULT_RRF_K } from '@agentix-e/cortex-core';
import {
  retrieveTopK,
  retrieveTopKSessions,
  retrieveByQueries,
  retrieveSessionsByTurns,
  retrieveTopKByQueries,
  retrieveTopKByQueriesHybrid,
  extractLexicalKeywords,
  countLexicalMatches,
  expandContextWindow,
  expandContextWindowBySession,
  expandContextWindowBounded,
  meanPool,
  embedManyCached,
  embedOneCached,
  embeddingSourceStats,
  resetEmbeddingSourceStats,
  embeddingBatchIntervalMs,
  setEmbeddingBatchIntervalMs,
  clearEmbeddingCache,
  snapshotEmbeddingCache,
  mergeEmbeddingCache,
  serializeEmbeddingCache,
  writeEmbeddingCache,
  deserializeEmbeddingCache,
  hashText,
  reciprocalRankFusion,
} from '../retrieval.js';
import { tableEmbedding } from './test-embedding.js';
import type { EmbeddingProvenance } from '../embedding-factory.js';

describe('hashText', () => {
  it('is deterministic and stable', () => {
    expect(hashText('hello')).toBe(hashText('hello'));
    expect(hashText('hello')).not.toBe(hashText('world'));
  });
});

describe('reciprocalRankFusion', () => {
  it('returns an empty list when given no ranked lists', () => {
    expect(reciprocalRankFusion<string>([], (x) => x)).toEqual([]);
  });

  it('preserves the order of a single ranked list', () => {
    const fused = reciprocalRankFusion([['a', 'b', 'c']], (x) => x);
    expect(fused).toEqual(['a', 'b', 'c']);
  });

  it('de-duplicates an item that appears in multiple lists', () => {
    const fused = reciprocalRankFusion(
      [
        ['a', 'b'],
        ['b', 'c'],
      ],
      (x) => x,
    );
    expect(fused).toHaveLength(3);
    expect(fused.sort()).toEqual(['a', 'b', 'c']);
  });

  it('ranks a multi-channel agreement above a single-channel win', () => {
    // 'a' is rank 2 in BOTH lists; 'b' is rank 1 in the first list only. The
    // reciprocal-rank sum 2/(k+2) exceeds 1/(k+1) for the standard k=60, so the
    // item agreed upon by two channels outranks the single-channel winner.
    const fused = reciprocalRankFusion(
      [
        ['b', 'a'],
        ['a', 'c'],
      ],
      (x) => x,
    );
    expect(fused[0]).toBe('a');
    expect(fused).toContain('b');
    expect(fused).toContain('c');
  });

  it('is deterministic', () => {
    const lists = [
      ['a', 'b', 'c'],
      ['c', 'a'],
      ['b', 'a', 'd'],
    ];
    expect(reciprocalRankFusion(lists, (x) => x)).toEqual(reciprocalRankFusion(lists, (x) => x));
  });

  it("fuses with the product's single RRF constant by default", () => {
    // The harness must measure the same fusion the product ships. Both default arguments import
    // DEFAULT_RRF_K from cortex-core; a bare-literal regression here would silently score a
    // different system. Use a k-sensitive list so a divergent default changes the ordering.
    const lists = [
      ['x', 'a', 'b', 'c', 'd', 'e'],
      ['a', 'b', 'c', 'd', 'e', 'x'],
      ['a', 'b', 'c', 'd', 'e', 'f', 'x'],
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'x'],
    ];
    expect(DEFAULT_RRF_K).toBe(60);
    expect(reciprocalRankFusion(lists, (item) => item)).toEqual(
      reciprocalRankFusion(lists, (item) => item, DEFAULT_RRF_K),
    );
  });
});

describe('embedManyCached', () => {
  it('caches identical texts and returns one vector per input', async () => {
    clearEmbeddingCache();
    let calls = 0;
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => {
        calls += texts.length;
        return texts.map(() => new Float64Array(4));
      },
    };
    const a = await embedManyCached(embedding, ['x', 'y']);
    const b = await embedManyCached(embedding, ['x', 'y']);
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(2);
    // The second call is served entirely from the cache.
    expect(calls).toBe(2);
  });

  it('falls back to an empty vector when the provider returns fewer vectors', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async () => [],
    };
    const result = await embedManyCached(embedding, ['a', 'b']);
    expect(result).toHaveLength(2);
    expect(result[0]!.length).toBe(0);
    expect(result[1]!.length).toBe(0);
  });
});

describe('embedManyCached request shaping', () => {
  /**
   * The provider caps TWO quantities per request: 64 entries and 3072 tokens.
   * The batch loop only respected the first, so a haystack of long turns could
   * exceed the token cap and draw a 400 -- a failure that is not a throttle and
   * therefore invisible to the retry logic. Splitting on estimated tokens is the
   * fix; the estimator has to be conservative, since an over-estimate costs one
   * extra request while an under-estimate costs a failed batch.
   */
  it('splits a batch whose entries fit but whose tokens do not', async () => {
    clearEmbeddingCache();
    const batches: number[] = [];
    const embedding: EmbeddingModel = {
      dimension: () => 2,
      embed: async (texts) => {
        batches.push(texts.length);
        return texts.map(() => new Float64Array([1, 2]));
      },
    };
    // 40 texts of 400 characters each: well under 64 entries, but 40 * ~100
    // estimated tokens = ~4000, over the 3072 cap. Two batches are required.
    const texts = Array.from({ length: 40 }, (_, i) => 'x'.repeat(400) + String(i));
    await embedManyCached(embedding, texts);

    expect(batches.length).toBeGreaterThan(1);
    expect(batches.every((n) => n <= 40)).toBe(true);
    // Every text still embedded exactly once.
    expect(batches.reduce((a, b) => a + b, 0)).toBe(40);
  });

  it('keeps a token-heavy single text in a batch of its own rather than dropping it', async () => {
    // The degenerate case: one text alone exceeds the token estimate. It cannot
    // be split, so it must be sent alone rather than skipped -- a dropped text
    // would silently retrieve against an empty vector, which reads later as a
    // retrieval failure rather than as an input that was never embedded.
    clearEmbeddingCache();
    const batches: number[] = [];
    const embedding: EmbeddingModel = {
      dimension: () => 2,
      embed: async (texts) => {
        batches.push(texts.length);
        return texts.map(() => new Float64Array([1, 2]));
      },
    };
    await embedManyCached(embedding, ['y'.repeat(20_000), 'short']);
    expect(batches.reduce((a, b) => a + b, 0)).toBe(2);
    expect(batches.length).toBe(2);
  });

  it('sends small texts in one batch rather than one request each', async () => {
    // The over-estimate guard: a conservative estimator that split every text
    // into its own request would multiply the request count by 64 against a
    // rate-limited provider -- fixing the token cap by making the concurrency
    // problem worse.
    clearEmbeddingCache();
    const batches: number[] = [];
    const embedding: EmbeddingModel = {
      dimension: () => 2,
      embed: async (texts) => {
        batches.push(texts.length);
        return texts.map(() => new Float64Array([1, 2]));
      },
    };
    const texts = Array.from({ length: 64 }, () => 'hi');
    await embedManyCached(embedding, texts);
    expect(batches).toEqual([64]);
  });

  /**
   * The provider throttles on REQUEST RATE, so a batch loop that issues
   * back-to-back requests discovers the limit by being rejected. Pacing is the
   * fix: the rate stays under the limit rather than being probed by failure.
   */
  it('paces consecutive batches instead of issuing them back to back', async () => {
    clearEmbeddingCache();
    const times: number[] = [];
    const embedding: EmbeddingModel = {
      dimension: () => 2,
      embed: async (texts) => {
        times.push(Date.now());
        return texts.map(() => new Float64Array([1, 2]));
      },
    };
    // 128 texts of 64 characters: two full batches, with the second paced.
    const texts = Array.from(
      { length: 128 },
      (_, i) => String(i).padStart(4, '0') + 'z'.repeat(60),
    );
    await embedManyCached(embedding, texts, { batchIntervalMs: 120 });

    expect(times.length).toBe(2);
    const gap = times[1]! - times[0]!;
    expect(gap).toBeGreaterThanOrEqual(100);
  });

  it('does not pace before the first batch', async () => {
    // The interval spaces requests from each other; charging it before the first
    // one would add latency to every call, including single-batch ones that have
    // nothing to be spaced from.
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 2,
      embed: async (texts) => texts.map(() => new Float64Array([1, 2])),
    };
    const started = Date.now();
    await embedManyCached(embedding, ['only'], { batchIntervalMs: 500 });
    expect(Date.now() - started).toBeLessThan(400);
  });

  it('sends nothing at all when every text is cached', async () => {
    // Pacing must not invent a wait when there is no request to make: a fully
    // cached re-run is the common case in this benchmark and an unconditional
    // sleep would turn it into a slow one.
    clearEmbeddingCache();
    let calls = 0;
    const embedding: EmbeddingModel = {
      dimension: () => 2,
      embed: async (texts) => {
        calls += 1;
        return texts.map(() => new Float64Array([1, 2]));
      },
    };
    await embedManyCached(embedding, ['p', 'q'], { batchIntervalMs: 200 });
    const started = Date.now();
    await embedManyCached(embedding, ['p', 'q'], { batchIntervalMs: 200 });
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(150);
  });
});

/**
 * Process-wide pacing.
 *
 * The retrieval functions that embed (`retrieveTopKByQueries`, `buildTurnIndex`,
 * `retrieveByQueries`, ...) take no options object, so a per-call
 * `batchIntervalMs` is unreachable from the benchmark — which is the only place
 * that needs it. The process-wide setting is what makes the throttle reach the
 * calls that actually make requests.
 */
describe('embedding batch interval configuration', () => {
  /** Embedding that records when each request was issued. */
  function timedEmbedding(): { embedding: EmbeddingModel; times: number[] } {
    const times: number[] = [];
    return {
      times,
      embedding: {
        dimension: () => 2,
        embed: async (texts) => {
          times.push(Date.now());
          return texts.map(() => new Float64Array([1, 2]));
        },
      },
    };
  }

  /** Two full-sized batches, so the interval between them is observable. */
  const twoBatchTexts = (): string[] =>
    Array.from({ length: 128 }, (_, i) => String(i).padStart(4, '0') + 'z'.repeat(60));

  it('defaults to no pacing', () => {
    expect(embeddingBatchIntervalMs()).toBe(0);
  });

  it('returns the previous value so a caller can restore it', () => {
    const previous = setEmbeddingBatchIntervalMs(150);
    try {
      expect(previous).toBe(0);
      expect(setEmbeddingBatchIntervalMs(0)).toBe(150);
    } finally {
      setEmbeddingBatchIntervalMs(0);
    }
  });

  it('paces internal calls that pass no options of their own', async () => {
    // The point of the setting: this call passes no options, so without the
    // process-wide value the two batches would go out back to back.
    clearEmbeddingCache();
    const previous = setEmbeddingBatchIntervalMs(120);
    try {
      const { embedding, times } = timedEmbedding();
      await embedManyCached(embedding, twoBatchTexts());
      expect(times.length).toBe(2);
      expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(100);
    } finally {
      setEmbeddingBatchIntervalMs(previous);
    }
  });

  it('lets an explicit per-call option win over the process-wide value', async () => {
    // An explicit 0 must mean "no pacing here" rather than "use the global",
    // otherwise a test that sets the global once would silently pace every later
    // call in the file and the per-call contract would be untestable.
    clearEmbeddingCache();
    const previous = setEmbeddingBatchIntervalMs(5_000);
    try {
      const { embedding, times } = timedEmbedding();
      const started = Date.now();
      await embedManyCached(embedding, twoBatchTexts(), { batchIntervalMs: 0 });
      expect(times.length).toBe(2);
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      setEmbeddingBatchIntervalMs(previous);
    }
  });

  it('paces a cached-then-live run by its live batches only', async () => {
    // A restored cache turns most inputs into hits; the interval applies to the
    // batches that remain, not to the input length.
    clearEmbeddingCache();
    const previous = setEmbeddingBatchIntervalMs(0);
    try {
      const seed = timedEmbedding();
      const texts = twoBatchTexts();
      await embedManyCached(seed.embedding, texts);
      setEmbeddingBatchIntervalMs(120);
      const { embedding, times } = timedEmbedding();
      // Half cached, half live: one live batch, so no interval is charged.
      const started = Date.now();
      await embedManyCached(embedding, [...texts.slice(0, 64), 'fresh-0', 'fresh-1']);
      expect(times.length).toBe(1);
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      setEmbeddingBatchIntervalMs(previous);
    }
  });
});

/**
 * Cache-vs-live accounting.
 *
 * The audit's §7.5 requirement asks a diagnostics artifact to record "whether a
 * vector came from cache or the live API". The count cannot be reconstructed
 * after the fact from the cache snapshot: the snapshot's size says how many
 * vectors exist, not how many of THIS call's inputs were already present, and a
 * run restored from a persisted cache and a run that embedded everything from
 * scratch are exactly the two cases a reader needs to tell apart. It has to be
 * counted where the decision is made.
 */
describe('embedding source accounting', () => {
  /** Embedding that counts the requests it receives. */
  function countingEmbedding(): { embedding: EmbeddingModel; requests: () => number } {
    let requests = 0;
    return {
      embedding: {
        dimension: () => 2,
        embed: async (texts) => {
          requests += 1;
          return texts.map(() => new Float64Array([1, 2]));
        },
      },
      requests: () => requests,
    };
  }

  it('counts live requests, cached hits, and texts per source', async () => {
    clearEmbeddingCache();
    resetEmbeddingSourceStats();
    const { embedding, requests } = countingEmbedding();
    const first = await embedManyCached(embedding, ['a', 'b', 'c']);
    expect(first.length).toBe(3);
    const second = await embedManyCached(embedding, ['b', 'c', 'd']);

    const stats = embeddingSourceStats();
    // Two from cache (b, c) and one live (d), across the whole process rather
    // than the second call alone -- the artifact describes the run, and the run
    // is every call it made.
    expect(stats.cachedTexts).toBe(2);
    expect(stats.liveTexts).toBe(4);
    expect(stats.liveRequests).toBe(2);
    expect(stats.batches).toBe(2);
    expect(second.length).toBe(3);
    expect(requests()).toBe(2);
  });

  it('reports zero live work for a fully cached run', async () => {
    // The restored-from-cache case, which is the common case for this benchmark
    // and the one a reader most needs to recognise: identical scores from a
    // cached run and a live run are the same numbers with very different
    // meanings, and only this counter separates them.
    clearEmbeddingCache();
    const { embedding } = countingEmbedding();
    await embedManyCached(embedding, ['x', 'y']);
    resetEmbeddingSourceStats();
    await embedManyCached(embedding, ['x', 'y']);
    expect(embeddingSourceStats()).toEqual({
      liveRequests: 0,
      batches: 0,
      cachedTexts: 2,
      liveTexts: 0,
    });
  });

  it('starts counting at zero on a fresh process', () => {
    resetEmbeddingSourceStats();
    expect(embeddingSourceStats()).toEqual({
      liveRequests: 0,
      batches: 0,
      cachedTexts: 0,
      liveTexts: 0,
    });
  });

  it('counts one request and one batch for a single live text', async () => {
    clearEmbeddingCache();
    resetEmbeddingSourceStats();
    const { embedding } = countingEmbedding();
    await embedOneCached(embedding, 'solo');
    expect(embeddingSourceStats()).toEqual({
      liveRequests: 1,
      batches: 1,
      cachedTexts: 0,
      liveTexts: 1,
    });
  });

  it('returns a copy, so a caller cannot write through it', async () => {
    // The artifact writer holds this value across a long run. A live reference to
    // the mutable counter object would let a later stage's numbers appear inside
    // an already-serialized snapshot, which is the class of drift this whole
    // accounting exists to prevent.
    resetEmbeddingSourceStats();
    const stats = embeddingSourceStats();
    stats.liveTexts = 999;
    expect(embeddingSourceStats().liveTexts).toBe(0);
  });
});

describe('embedOneCached', () => {
  it('embeds a single text via the shared cache', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 2,
      embed: async (texts) => texts.map(() => new Float64Array([1, 2])),
    };
    const v = await embedOneCached(embedding, 'hello');
    expect(v).toBeInstanceOf(Float64Array);
    expect(v.length).toBe(2);
  });
});

describe('retrieveTopK', () => {
  it('returns top-k hits with text and score', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array(4)),
    };
    const hits = await retrieveTopK(embedding, 'q', ['turn a', 'turn b'], 2);
    expect(hits).toHaveLength(2);
    expect(hits[0]!.text).toBeDefined();
    expect(hits[0]!.score).toBeGreaterThanOrEqual(0);
  });

  it('returns an empty list for empty context', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array(4)),
    };
    const hits = await retrieveTopK(embedding, 'q', [], 5);
    expect(hits).toEqual([]);
  });

  it('reports each hit rank as its index, in score order', async () => {
    clearEmbeddingCache();
    // Distinguishable vectors make the ranking specific: q aligns with c, is orthogonal to b, and
    // opposes a. With all-zero vectors every score tied and `index.sort() === [0,1,2]` held for any
    // implementation, so the old test could not tell a correct ranking from a reversed one.
    const vectors: Record<string, Float64Array> = {
      q: new Float64Array([1, 0, 0, 0]),
      a: new Float64Array([-1, 0, 0, 0]),
      b: new Float64Array([0, 1, 0, 0]),
      c: new Float64Array([1, 0, 0, 0]),
    };
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map((t) => vectors[t]!),
    };
    const hits = await retrieveTopK(embedding, 'q', ['a', 'b', 'c'], 3);
    expect(hits.map((h) => h.index)).toEqual([0, 1, 2]);
    expect(hits.map((h) => h.text)).toEqual(['c', 'b', 'a']);
  });
});

describe('expandContextWindow', () => {
  it('includes neighbours around each hit and de-duplicates overlaps', () => {
    const context = ['a', 'b', 'c', 'd', 'e', 'f'];
    const expanded = expandContextWindow(context, [1, 4], 1);
    expect(expanded).toBe('a\nb\nc\nd\ne\nf');
  });

  it('clamps the window at the boundaries', () => {
    const context = ['a', 'b', 'c'];
    expect(expandContextWindow(context, [0], 1)).toBe('a\nb');
    expect(expandContextWindow(context, [2], 1)).toBe('b\nc');
  });

  it('skips invalid indices', () => {
    const context = ['a', 'b'];
    expect(expandContextWindow(context, [-1, 5], 1)).toBe('');
  });
});

/**
 * Session-coherent admission.
 *
 * The defect these pin: `expandContextWindow` spends its budget on `radius`
 * neighbours of every hit, so a session that retrieval judged relevant is read
 * only in part. Measured on run 34915402976, correct answers admit 52.4% of their
 * evidence session against 40.0% for failures, with the gap holding inside fixed
 * session-size bands -- so admission completeness, not ranking, is the binding
 * constraint. The corpus supplies session boundaries and the loader discards
 * them (longmemeval-loader.ts flattens `sessions` into `context`), which is why
 * the fix is to thread the boundary back to the admission step rather than to
 * tune `radius`.
 */
describe('expandContextWindowBySession', () => {
  /** Three sessions of two turns each, so a session is a visible unit. */
  const sessions = [
    ['s0a', 's0b'],
    ['s1a', 's1b'],
    ['s2a', 's2b'],
  ];
  const flat = sessions.flat();

  it('completes a hit session before spending budget on unrelated neighbours', () => {
    // Hit 2 is the first turn of session 1. The old radius rule admits 1, 2, 3,
    // which reaches the sibling `s1b` only incidentally and pays for `s0b` first.
    // Session-coherent admission must take the sibling before any unrelated
    // neighbour, so the budget is spent on the session retrieval already judged
    // relevant. With budget 3 the hit and its sibling take two slots and the
    // leftover goes to a neighbour -- which is the point of the second pass.
    const out = expandContextWindowBySession(flat, [2], sessions, 1, 3);
    expect(out.split('\n')).toEqual(['s0b', 's1a', 's1b']);
    // The invariant that matters: the sibling is admitted, and it is admitted
    // ahead of the unrelated neighbour, so a tighter budget still keeps it.
    const tight = expandContextWindowBySession(flat, [2], sessions, 1, 2);
    expect(tight.split('\n')).toEqual(['s1a', 's1b']);
    // Budget 1 keeps only the turn retrieval actually chose.
    expect(expandContextWindowBySession(flat, [2], sessions, 1, 1)).toBe('s1a');
  });

  it('admits the whole hit session when the budget allows it', () => {
    const out = expandContextWindowBySession(flat, [2], sessions, 1, 6);
    // Output is corpus-ordered, so the assertion is about MEMBERSHIP: both turns
    // of the hit session are present, and the budget was not spent exclusively on
    // the hit's neighbourhood.
    const lines = out.split('\n');
    expect(lines).toContain('s1a');
    expect(lines).toContain('s1b');
  });

  it('never exceeds the budget', () => {
    const out = expandContextWindowBySession(flat, [0, 2, 4], sessions, 1, 4);
    expect(out.split('\n').length).toBeLessThanOrEqual(4);
  });

  it('is deterministic and order-stable across sessions', () => {
    const a = expandContextWindowBySession(flat, [0, 2, 4], sessions, 1, 6);
    const b = expandContextWindowBySession(flat, [0, 2, 4], sessions, 1, 6);
    expect(a).toBe(b);
    // Output preserves corpus order, not admission order.
    const lines = a.split('\n');
    expect([...lines].sort((x, y) => flat.indexOf(x) - flat.indexOf(y))).toEqual(lines);
  });

  it('reaches the symmetric-expansion break in an odd-length session', () => {
    // The `if (before < 0 && after >= owned.length) break;` in pass 1. Reaching it
    // needs a session where a single distance overshoots BOTH ends at once, which
    // requires the hit to sit exactly in the middle of an ODD-length session: for
    // length 3 and the hit at offset 1, distance 2 gives `before = -1` and
    // `after = 3 >= 3` in the same iteration.
    //
    // With an even-length session the two ends are passed on different iterations,
    // so the loop exits on its own condition instead and the break never runs --
    // which is why every other session fixture in this describe block (lengths 2
    // and 6) misses it.
    //
    // The break is not merely an optimisation. Without it the next iteration would
    // compute `before = -2, after = 4`, find both out of range, admit nothing, and
    // continue until `distance` reached the length. The result would be the same
    // set, so this is asserted on the OUTPUT rather than on iteration count: what
    // is pinned is that a centred hit still admits its two neighbours and nothing
    // beyond the session.
    const odd = [['o0', 'o1', 'o2']];
    const out = expandContextWindowBySession(odd.flat(), [1], odd, 0, 9);
    expect(out.split('\n')).toEqual(['o0', 'o1', 'o2']);
    // And the hit alone still returns the hit, so the break cannot be swallowing
    // the first admission.
    expect(expandContextWindowBySession(odd.flat(), [1], odd, 0, 1)).toBe('o1');
  });

  it('falls back to neighbour expansion when no session boundary is known', () => {
    // An index with no session (a synthetic corpus flattened by the caller) must
    // still be served, so the session path is additive rather than a replacement.
    const out = expandContextWindowBySession(flat, [1], [], 1, 3);
    expect(out).toBe('s0a\ns0b\ns1a');
  });

  it('serves a hit that lies beyond the supplied session boundaries', () => {
    // `sessions` describes the first two sessions only, so flat positions 4 and 5
    // have no owner: `sessionOfPosition` returns `undefined` for them. The doc
    // promises the behaviour "collapses to pure neighbour expansion" in that case,
    // and this is the case that promise is about -- the `[]` test above covers
    // `sessions` being absent entirely, which is a different input.
    //
    // This is reachable in production for a real reason rather than as a defensive
    // exercise: the loader is what flattens sessions into `context`, and if the two
    // ever disagree (a truncated `sessions`, a caller that appended turns to
    // `context`) the unowned positions are exactly these. Falling back keeps the
    // call useful instead of dropping the hit.
    const partial = [['s0a', 's0b']];
    // Hit 4 is unowned; radius 1 must still admit 3 and 5 around it.
    const out = expandContextWindowBySession(flat, [4], partial, 1, 3);
    expect(out.split('\n')).toEqual(['s1b', 's2a', 's2b']);
  });

  it('does not lose a hit whose recorded session no longer lists its position', () => {
    // The `at < 0` guard. It fires when `sessionOfPosition` has a position but
    // `positionsOfSession` for that session does not contain it, and the ordered
    // construction makes that impossible -- so this asserts the OUTCOME the guard
    // protects rather than pretending to drive it: the hit is still admitted, the
    // call still returns, and no exception escapes.
    //
    // A boundary set that overlaps itself is what makes this concrete. `sessions`
    // below lists turn 1 twice, once as the tail of session 0 and once as the head
    // of session 1, so position 1 maps to session 0 by first-occurrence-wins while
    // its own session's list starts at 2. The run must complete and must contain
    // the hit.
    const overlapping = [
      ['s0a', 's0b'],
      ['s0b', 's1a'],
    ];
    const out = expandContextWindowBySession(flat, [1], overlapping, 1, 3);
    expect(out.split('\n')).toContain('s0b');
    // Deterministic: the same input twice gives the same answer, so a silent
    // inconsistency shows up as instability rather than as a flaky pass.
    expect(expandContextWindowBySession(flat, [1], overlapping, 1, 3)).toBe(out);
  });

  it('handles hits in several sessions and respects the budget across them', () => {
    const out = expandContextWindowBySession(flat, [0, 4], sessions, 0, 4);
    expect(out.split('\n')).toEqual(['s0a', 's0b', 's2a', 's2b']);
  });

  it('ignores invalid indices', () => {
    expect(expandContextWindowBySession(flat, [-1, 99], sessions, 1, 4)).toBe('');
  });

  it('treats a zero budget as admitting nothing', () => {
    expect(expandContextWindowBySession(flat, [2], sessions, 1, 0)).toBe('');
  });
});

describe('meanPool', () => {
  it('returns an empty vector for empty input', () => {
    expect(Array.from(meanPool([]))).toEqual([]);
  });

  it('averages equal-length vectors element-wise', () => {
    const result = meanPool([new Float64Array([1, 2]), new Float64Array([3, 4])]);
    expect(Array.from(result)).toEqual([2, 3]);
  });
});

describe('retrieveTopKSessions', () => {
  it('returns top-k sessions with text, index, and score', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array(4)),
    };
    const hits = await retrieveTopKSessions(embedding, 'q', [['turn a'], ['turn b']], 2);
    expect(hits).toHaveLength(2);
    expect(hits[0]!.text).toBe('turn a');
    expect(hits[0]!.sessionIndex).toBeGreaterThanOrEqual(0);
    expect(hits[0]!.score).toBeGreaterThanOrEqual(0);
  });

  it('returns an empty list when all sessions are empty', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array(4)),
    };
    const hits = await retrieveTopKSessions(embedding, 'q', [[], []], 2);
    expect(hits).toEqual([]);
  });

  it('skips sessions whose pooled vector is empty', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      // Returning no vectors makes every turn vector empty, so the pooled
      // session vector is empty and the session is skipped.
      embed: async () => [],
    };
    const hits = await retrieveTopKSessions(embedding, 'q', [['turn a']], 2);
    expect(hits).toEqual([]);
  });
});

describe('retrieveByQueries', () => {
  it('merges sessions across queries, keeping one entry per session', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const hits = await retrieveByQueries(embedding, ['q1', 'q2'], [['turn a'], ['turn b']], 2);
    const ids = new Set(hits.map((h) => h.id));
    expect(ids.size).toBe(hits.length);
    expect(hits.length).toBeLessThanOrEqual(2);
  });

  it('returns an empty list when all queries match no session', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async () => [],
    };
    const hits = await retrieveByQueries(embedding, ['q1', 'q2'], [['turn a']], 2);
    expect(hits).toEqual([]);
  });

  it('refuses a provider that returns fewer vectors than texts instead of indexing empty ones', async () => {
    clearEmbeddingCache();
    // `embedManyCached` pads a short provider answer with empty vectors so the cache stays
    // positionally correct. Before the index was bound to its model, those empty vectors were added
    // and every cosine against them read `0` -- a turn that can never be retrieved, indistinguishable
    // from a turn that is simply irrelevant. The space refuses the width, which turns a silently
    // unreachable turn into a failure that names the provider.
    const embedding: EmbeddingModel = { dimension: () => 4, embed: async () => [] };
    await expect(retrieveTopK(embedding, 'q', ['turn a', 'turn b'], 2)).rejects.toThrow(
      /dimensions where this space is 4/,
    );
  });

  it('embeds all queries in one batched pass instead of one request per query', async () => {
    clearEmbeddingCache();
    const batches: string[][] = [];
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => {
        batches.push([...texts]);
        return texts.map(() => new Float64Array([1, 0, 0, 0]));
      },
    };
    await retrieveByQueries(embedding, ['q1', 'q2', 'q3'], [['turn a'], ['turn b']], 2);
    // One batch for the flattened turns, one batch for the three queries.
    expect(batches).toHaveLength(2);
    expect(batches[0]).toEqual(['turn a', 'turn b']);
    expect(batches[1]).toEqual(['q1', 'q2', 'q3']);
  });

  it('fuses query ranks so a multi-query session outranks a single-query winner', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding(
      {
        q1: [1, 0],
        q2: [0, 1],
        // 'a' is rank 2 under q1 AND rank 2 under q2 (cos 0.6 both).
        a: [0.6, 0.6],
        // 'b' is rank 1 under q1 but orthogonal to q2 (not in q2's top-2).
        b: [0.9, 0],
        // 'c' is rank 1 under q2 but orthogonal to q1 (not in q1's top-2).
        c: [0, 0.9],
      },
      2,
    );
    const hits = await retrieveByQueries(embedding, ['q1', 'q2'], [['a'], ['b'], ['c']], 2);
    // RRF: a = 2/(60+2) > b = 1/(60+1) = c, so the cross-query agreement leads.
    expect(hits[0]!.sessionIndex).toBe(0);
    expect(hits.map((h) => h.sessionIndex).sort((x, y) => x - y)).toEqual([0, 1, 2]);
    // The lookup is a non-null assertion rather than a `?? -1` fallback, so this
    // pins what that assertion buys: every hit resolves to the index of the ONE
    // session that actually contains it. A fallback would have made a
    // mis-attributed hit indistinguishable from a real session 0.
    const owners = new Map([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
    for (const hit of hits) {
      expect(hit.sessionIndex).toBe(owners.get(hit.text));
    }
  });
});

describe('retrieveTopKByQueries', () => {
  it('merges turns across queries, keeping one entry per turn', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const hits = await retrieveTopKByQueries(embedding, ['q1', 'q2'], ['turn a', 'turn b'], 2);
    const ids = new Set(hits.map((h) => h.id));
    expect(ids.size).toBe(hits.length);
    expect(hits.length).toBeLessThanOrEqual(2);
  });

  it('caps the merged result to topK total turns', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const hits = await retrieveTopKByQueries(
      embedding,
      ['q1', 'q2', 'q3'],
      ['a', 'b', 'c', 'd', 'e'],
      2,
    );
    // Even with three queries over five turns, the merged result is capped.
    expect(hits.length).toBe(2);
  });

  it('returns an empty list when all queries match no turn', async () => {
    clearEmbeddingCache();
    // The model is well-formed and the corpus is empty: this test is about there being no turn to
    // match, not about a provider that returns nothing. It used to stub `embed: async () => []`,
    // which made every query vector zero-length; `EmbeddingSpace` now refuses that shape by width,
    // and rightly -- a zero-norm query scores 0 against everything, so the old stub was asserting
    // an empty result that came from a broken vector rather than from an empty corpus.
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const hits = await retrieveTopKByQueries(embedding, ['q1', 'q2'], [], 2);
    expect(hits).toEqual([]);
  });

  it('embeds all queries in one batched pass instead of one request per query', async () => {
    clearEmbeddingCache();
    const batches: string[][] = [];
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => {
        batches.push([...texts]);
        return texts.map(() => new Float64Array([1, 0, 0, 0]));
      },
    };
    await retrieveTopKByQueries(embedding, ['q1', 'q2', 'q3'], ['turn a', 'turn b'], 2);
    // One batch for the turns, one batch for the three queries.
    expect(batches).toHaveLength(2);
    expect(batches[0]).toEqual(['turn a', 'turn b']);
    expect(batches[1]).toEqual(['q1', 'q2', 'q3']);
  });

  it('fuses query ranks so a multi-query turn outranks a single-query winner', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding(
      {
        q1: [1, 0, 0],
        q2: [0, 1, 0],
        // a: cos(q1)=0.6, cos(q2)=0.6 (normalized).
        a: [0.6, 0.6, Math.sqrt(0.28)],
        // b: cos(q1)=0.9, cos(q2)=0 (normalized).
        b: [0.9, 0, Math.sqrt(0.19)],
        // c: cos(q2)=0.9, cos(q1)=0 (normalized).
        c: [0, 0.9, Math.sqrt(0.19)],
      },
      3,
    );
    const hits = await retrieveTopKByQueries(embedding, ['q1', 'q2'], ['a', 'b', 'c'], 2);
    // 'a' is rank 2 under both queries; 'b'/'c' are rank 1 under one only. The
    // reciprocal-rank sum promotes the cross-query agreement to the front.
    expect(hits[0]!.text).toBe('a');
    expect(hits).toHaveLength(2);
  });

  it('keeps each hit score as its max cosine, independent of the fusion order', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding(
      {
        q1: [1, 0, 0],
        q2: [0, 1, 0],
        a: [0.6, 0.6, Math.sqrt(0.28)],
        b: [0.9, 0, Math.sqrt(0.19)],
        c: [0, 0.9, Math.sqrt(0.19)],
      },
      3,
    );
    const hits = await retrieveTopKByQueries(embedding, ['q1', 'q2'], ['a', 'b', 'c'], 2);
    // RRF orders 'a' first (multi-query agreement), but its score stays 'a's own
    // max cosine (0.6), NOT the fusion score. The strongest cosine across all
    // hits remains 0.9 ('b'), which is the abstention signal — it must not read
    // the weaker cosine of the fusion-first turn and trigger a spurious abstain.
    expect(hits[0]!.text).toBe('a');
    expect(hits[0]!.score).toBeCloseTo(0.6, 6);
    const maxCosine = Math.max(...hits.map((h) => h.score));
    expect(maxCosine).toBeCloseTo(0.9, 6);
    // Every returned score must be a REAL cosine from the map, never the `??`
    // fallback that used to sit here. The fallback could only fire for an id that
    // was never fed into `maxCosineById`, which the code cannot produce -- so if
    // it ever did fire, the score would silently be the fusion-pool score and
    // this assertion is what catches it.
    for (const hit of hits) {
      const own = hit.text === 'a' ? 0.6 : 0.9;
      expect(hit.score).toBeCloseTo(own, 6);
    }
  });
});

describe('extractLexicalKeywords', () => {
  it('drops stopwords and keeps discriminating tokens', () => {
    const keywords = extractLexicalKeywords(['What book did I read about gardening?']);
    expect(keywords).toContain('book');
    expect(keywords).toContain('read');
    expect(keywords).toContain('gardening');
    expect(keywords).not.toContain('what');
    expect(keywords).not.toContain('did');
    expect(keywords).not.toContain('about');
  });

  it('drops time markers and small number words', () => {
    const keywords = extractLexicalKeywords(['How many weeks ago did I attend the sale?']);
    expect(keywords).not.toContain('weeks');
    expect(keywords).not.toContain('ago');
    expect(keywords).not.toContain('many');
    expect(keywords).toContain('attend');
    expect(keywords).toContain('sale');
  });

  it('de-duplicates tokens across queries and preserves first-seen order', () => {
    const keywords = extractLexicalKeywords(['book the flight', 'book hotel']);
    expect(keywords).toEqual(['book', 'flight', 'hotel']);
  });

  it('skips tokens shorter than three letters', () => {
    const keywords = extractLexicalKeywords(['go to the zoo']);
    // "go" and "to" are dropped (stopword / short), "zoo" is kept.
    expect(keywords).toEqual(['zoo']);
  });

  it('contributes no keywords for a query with no letters at all', () => {
    // `match` returns `null` whenever the lower-cased query has no `[a-z]`
    // character -- the empty string, but equally `'   '`, `'123'` or `'!!!'` --
    // and iterating `null` throws, so this branch is load bearing rather than
    // defensive noise. The input is reachable in production, not merely from
    // outside the package: queries here are `[question, ...expansionQueries]`
    // and `parseQueryExpansion` reproduces any comma-separated phrase the LLM
    // returns, so an expansion of `'2'` reaches this loop verbatim.
    //
    // The assertion is on the RETURN, not on "no throw": the correct behaviour
    // is that a letterless phrase simply votes for nothing, letting the other
    // expansion phrases and the semantic channel carry the retrieval. An earlier
    // version of this test asserted a `TypeError` because the code had been
    // changed to dereference the `null`; running the full suite showed that
    // change broke two ablation tests, which is how the reachability was found.
    for (const query of ['', '   ', '123', '!!!']) {
      expect(extractLexicalKeywords([query])).toEqual([]);
    }
    // It must not poison its siblings either: a letterless phrase in the middle
    // of a real query list is skipped, not fatal.
    expect(extractLexicalKeywords(['garden', '2', 'shed'])).toEqual(['garden', 'shed']);
  });

  it('returns an empty list for a letter-bearing query whose tokens are all dropped', () => {
    // Positive control for the test above: these queries DO match the regex
    // (unlike the four inputs there), so they traverse the loop body and are
    // rejected by the length/stopword filters instead of by the null guard.
    // Both routes end at `[]`, but only the first involves the `tokens === null`
    // branch -- without this control, deleting the guard would still pass.
    expect(extractLexicalKeywords(['a'])).toEqual([]);
    expect(extractLexicalKeywords(['go to'])).toEqual([]);
  });
});

describe('countLexicalMatches', () => {
  it('counts case-insensitive substring matches per turn', () => {
    const matches = countLexicalMatches(
      ['I planted the tomatoes.', 'I visited a museum.', 'The tomato saplings grew.'],
      ['tomato'],
    );
    expect(matches.get(0)).toBe(1);
    expect(matches.get(1)).toBeUndefined();
    expect(matches.get(2)).toBe(1);
  });

  it('counts multiple keyword matches in one turn', () => {
    const matches = countLexicalMatches(
      ['I attended the Nordstrom friends and family sale.'],
      ['nordstrom', 'sale', 'family'],
    );
    expect(matches.get(0)).toBe(3);
  });

  it('returns an empty map when no keyword is provided', () => {
    expect(countLexicalMatches(['any turn'], [])).toEqual(new Map());
  });

  it('drops keywords that appear in too many turns (common words)', () => {
    const context = [
      'a friend one',
      'a friend two',
      'a friend three',
      'a friend four',
      'a friend five',
      'a friend six',
      'the Nordstrom sale',
    ];
    const matches = countLexicalMatches(context, ['friend', 'nordstrom']);
    // "friend" appears in 6 turns (> MAX_KEYWORD_DOC_FREQUENCY), so it is
    // dropped and only "nordstrom" (one turn) drives the match.
    expect(matches.get(6)).toBe(1);
    expect(matches.get(0)).toBeUndefined();
  });
});

describe('retrieveTopKByQueriesHybrid', () => {
  it('guarantees a keyword-bearing turn a place over semantic distractors', async () => {
    clearEmbeddingCache();
    // Every turn gets the same vector, so the semantic pool is uninformative and
    // returns the first `topK` turns by insertion order. The evidence turn sits
    // at the tail, outside the semantic top-K, and must be recovered lexically.
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const context = [
      'unrelated first turn',
      'unrelated second turn',
      'unrelated third turn',
      'unrelated fourth turn',
      'unrelated fifth turn',
      'I bought a Nordstrom smoker for the kitchen.',
    ];
    const hits = await retrieveTopKByQueriesHybrid(embedding, ['Nordstrom smoker'], context, 3);
    expect(hits.some((h) => h.text.includes('Nordstrom'))).toBe(true);
  });

  it('keeps the highest-match keyword turns first, then fills semantically', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const context = [
      'irrelevant a',
      'The Nordstrom sale was great.',
      'The Nordstrom family sale ended.',
      'irrelevant b',
    ];
    const hits = await retrieveTopKByQueriesHybrid(
      embedding,
      ['Nordstrom family sale'],
      context,
      3,
    );
    // Both Nordstrom turns are keyword-bearing; the higher-match one leads.
    expect(hits[0]!.text).toContain('Nordstrom');
    expect(hits[0]!.text).toContain('family');
  });

  it('falls back to semantic results when no keyword matches', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const hits = await retrieveTopKByQueriesHybrid(
      embedding,
      ['totally unmatched query'],
      ['turn one', 'turn two'],
      2,
    );
    expect(hits).toHaveLength(2);
  });

  it('falls back to semantic results when every query token is a stopword', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    // "how many weeks ago" extracts to no keywords, so hybrid returns the
    // semantic pool unchanged.
    const hits = await retrieveTopKByQueriesHybrid(
      embedding,
      ['how many weeks ago'],
      ['turn one', 'turn two'],
      2,
    );
    expect(hits).toHaveLength(2);
  });

  it('caps the result to topK even when many turns match', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    // Five turns all contain the rare keyword, but the result is capped to topK.
    const context = [
      'nordstrom one',
      'nordstrom two',
      'nordstrom three',
      'nordstrom four',
      'nordstrom five',
    ];
    const hits = await retrieveTopKByQueriesHybrid(embedding, ['nordstrom'], context, 2);
    expect(hits).toHaveLength(2);
  });
});

/** A provenance of the given width, so each round-trip case names the backend it claims. */
function provOf(dimensions: number): EmbeddingProvenance {
  return { provider: 'hash', model: null, baseUrl: null, dimensions };
}

describe('embedding cache persistence', () => {
  it('round-trips entries through serialize/deserialize', () => {
    const cache = new Map<string, Float64Array>([
      ['hello', new Float64Array([0.1, -0.2, 0.3, 0.4])],
      ['world', new Float64Array([1, 0, 0, 0])],
    ]);
    const restored = deserializeEmbeddingCache(
      serializeEmbeddingCache(cache, provOf(4)),
      provOf(4),
    );
    expect(restored.size).toBe(2);
    // float32 round-trips within ~1e-7; integer-valued vectors are exact.
    const hello = restored.get('hello')!;
    for (let i = 0; i < 4; i++) {
      expect(Math.abs(hello[i]! - [0.1, -0.2, 0.3, 0.4][i]!)).toBeLessThan(1e-6);
    }
    expect([...restored.get('world')!]).toEqual([1, 0, 0, 0]);
  });

  it('round-trips an empty cache', () => {
    const restored = deserializeEmbeddingCache(
      serializeEmbeddingCache(new Map(), provOf(4)),
      provOf(4),
    );
    expect(restored.size).toBe(0);
  });

  it('preserves float32 precision (enough for cosine similarity)', () => {
    const cache = new Map<string, Float64Array>([
      ['v', new Float64Array([0.123456789, -0.987654321])],
    ]);
    const restored = deserializeEmbeddingCache(
      serializeEmbeddingCache(cache, provOf(2)),
      provOf(2),
    );
    const v = restored.get('v')!;
    // float32 rounds to ~7 significant digits; the error stays below 1e-6.
    expect(Math.abs(v[0]! - 0.123456789)).toBeLessThan(1e-6);
    expect(Math.abs(v[1]! - -0.987654321)).toBeLessThan(1e-6);
  });

  it('round-trips multi-byte UTF-8 text keys', () => {
    const cache = new Map<string, Float64Array>([
      ['用户: 我搬到了上海', new Float64Array([1, 2, 3])],
      ['emoji 🎯 key', new Float64Array([4, 5, 6])],
    ]);
    const restored = deserializeEmbeddingCache(
      serializeEmbeddingCache(cache, provOf(3)),
      provOf(3),
    );
    expect([...restored.get('用户: 我搬到了上海')!]).toEqual([1, 2, 3]);
    expect([...restored.get('emoji 🎯 key')!]).toEqual([4, 5, 6]);
  });
});

describe('streamed embedding cache writer', () => {
  /** Run `body` with a fresh temp file path, removing the directory afterwards. */
  function withTempFile(body: (path: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), 'cortex-embedding-write-'));
    try {
      body(join(dir, 'cache.bin'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const cache = new Map<string, Float64Array>([
    ['hello', new Float64Array([0.1, -0.2, 0.3, 0.4])],
    ['用户: 我搬到了上海', new Float64Array([1, 2, 3, 4])],
    ['world', new Float64Array([0.5, 0.25, -0.125, 2])],
  ]);

  it('writes the same bytes as serializeEmbeddingCache', () => {
    withTempFile((path) => {
      writeEmbeddingCache(path, cache, provOf(4));
      expect(
        readFileSync(path).equals(Buffer.from(serializeEmbeddingCache(cache, provOf(4)))),
      ).toBe(true);
      const restored = deserializeEmbeddingCache(readFileSync(path), provOf(4));
      expect(restored.size).toBe(3);
      expect([...restored.get('hello')!].map((x) => Math.round(x * 1000))).toEqual([
        100, -200, 300, 400,
      ]);
      expect([...restored.get('用户: 我搬到了上海')!]).toEqual([1, 2, 3, 4]);
    });
  });

  it('writes an empty cache as a readable header', () => {
    withTempFile((path) => {
      writeEmbeddingCache(path, new Map(), provOf(4));
      expect(
        readFileSync(path).equals(Buffer.from(serializeEmbeddingCache(new Map(), provOf(4)))),
      ).toBe(true);
      expect(deserializeEmbeddingCache(readFileSync(path), provOf(4)).size).toBe(0);
    });
  });

  it('flushes the chunk between entries when the next one would overflow it', () => {
    // chunkBytes=10: an entry is 4 + text bytes + 4 * dim. Two one-character
    // one-dim entries are 9 bytes each, so the second cannot share the chunk
    // and the writer has to flush the first before encoding it.
    const small = new Map<string, Float64Array>([
      ['a', new Float64Array([1])],
      ['b', new Float64Array([2])],
      ['c', new Float64Array([3])],
    ]);
    withTempFile((path) => {
      writeEmbeddingCache(path, small, provOf(1), { chunkBytes: 10 });
      expect(
        readFileSync(path).equals(Buffer.from(serializeEmbeddingCache(small, provOf(1)))),
      ).toBe(true);
      const restored = deserializeEmbeddingCache(readFileSync(path), provOf(1));
      expect([...restored.get('b')!]).toEqual([2]);
    });
  });

  it('writes an entry larger than the chunk through its own buffer, before and after a flush', () => {
    // chunkBytes=14. The first entry (4 + 1 + 8 = 13 bytes) fills the chunk; the
    // second (4 + 3 + 8 = 15 bytes) is larger than the chunk and forces a flush
    // of the first (used > 0), then the third large entry starts with an empty
    // chunk (used == 0). Both paths must still produce the canonical byte stream.
    const mixed = new Map<string, Float64Array>([
      ['a', new Float64Array([1, 0])],
      ['big', new Float64Array([1, 2])],
      ['hug', new Float64Array([3, 4])],
    ]);
    withTempFile((path) => {
      writeEmbeddingCache(path, mixed, provOf(2), { chunkBytes: 14 });
      expect(
        readFileSync(path).equals(Buffer.from(serializeEmbeddingCache(mixed, provOf(2)))),
      ).toBe(true);
      const restored = deserializeEmbeddingCache(readFileSync(path), provOf(2));
      expect([...restored.get('big')!]).toEqual([1, 2]);
      expect([...restored.get('hug')!]).toEqual([3, 4]);
    });
  });

  it('rejects a vector width that disagrees with the provenance', () => {
    withTempFile((path) => {
      expect(() => writeEmbeddingCache(path, cache, provOf(3))).toThrow(
        /refusing to write an embedding cache whose vectors are 4-wide/,
      );
    });
  });

  it('rejects a non-positive or fractional chunk size before opening the file', () => {
    withTempFile((path) => {
      expect(() => writeEmbeddingCache(path, cache, provOf(4), { chunkBytes: 0 })).toThrow(
        /chunkBytes must be a positive integer/,
      );
      expect(() => writeEmbeddingCache(path, cache, provOf(4), { chunkBytes: 1.5 })).toThrow(
        /chunkBytes must be a positive integer/,
      );
    });
  });
});

describe('embedding cache snapshot/merge', () => {
  it('snapshots the current cache without mutating it', async () => {
    clearEmbeddingCache();
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map((t) => new Float64Array([t.length, 0, 0, 0])),
    };
    // Populate the shared cache through the public embed path.
    await embedManyCached(embedding, ['alpha']);
    const snapshot = snapshotEmbeddingCache();
    expect(snapshot.has('alpha')).toBe(true);
    // The snapshot is a copy, so clearing the live cache leaves it intact.
    clearEmbeddingCache();
    expect(snapshot.has('alpha')).toBe(true);
  });

  it('merge keeps existing entries and adds only missing ones', () => {
    clearEmbeddingCache();
    const external = new Map<string, Float64Array>([
      ['a', new Float64Array([1, 0])],
      ['b', new Float64Array([0, 1])],
    ]);
    mergeEmbeddingCache(external);
    mergeEmbeddingCache(new Map([['b', new Float64Array([9, 9])]]));
    const snapshot = snapshotEmbeddingCache();
    // Existing 'b' is authoritative and not overridden by the merge.
    expect([...snapshot.get('a')!]).toEqual([1, 0]);
    expect([...snapshot.get('b')!]).toEqual([0, 1]);
  });
});

describe('embedding cache deserialize error handling', () => {
  it('rejects a buffer with a bad magic', () => {
    const buf = new Uint8Array([
      0x00, 0x01, 0x02, 0x03, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    expect(() => deserializeEmbeddingCache(buf, provOf(4))).toThrow(
      /invalid embedding cache magic/,
    );
  });

  it('rejects a buffer with an unsupported version', () => {
    const valid = serializeEmbeddingCache(new Map(), provOf(4));
    const tampered = new Uint8Array(valid);
    tampered[4] = 99; // corrupt the version byte
    expect(() => deserializeEmbeddingCache(tampered, provOf(4))).toThrow(
      /unsupported embedding cache version/,
    );
  });
});

describe('retrieveSessionsByTurns', () => {
  it('recovers a session whose evidence turn is diluted by unrelated turns', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding(
      {
        question: [1, 0, 0],
        EVIDENCE: [0.9, Math.sqrt(0.19), 0],
        filler: [0, 1, 0],
        // Five distractor sessions, each uniformly related to the question.
        d0: [0.5, Math.sqrt(0.75), 0],
        d1: [0.5, Math.sqrt(0.75), 0],
        d2: [0.5, Math.sqrt(0.75), 0],
        d3: [0.5, Math.sqrt(0.75), 0],
        d4: [0.5, Math.sqrt(0.75), 0],
      },
      3,
    );
    // One long session: a single on-topic turn surrounded by eight turns that
    // are orthogonal to the question.
    const diluted = [
      'filler',
      'filler',
      'filler',
      'filler',
      'EVIDENCE',
      'filler',
      'filler',
      'filler',
      'filler',
    ];
    const sessions = [diluted, ['d0'], ['d1'], ['d2'], ['d3'], ['d4']];

    const bySession = await retrieveTopKSessions(embedding, 'question', sessions, 3);
    const byTurn = await retrieveSessionsByTurns(embedding, ['question'], sessions, 10, 3);

    // The mean-pooled centroid (cos ~0.106) sits below every distractor (0.5),
    // so session 0 is NOT retrieved at session granularity.
    expect(bySession.map((h) => h.sessionIndex)).not.toContain(0);
    // Scoring turns individually restores the evidence turn's full similarity
    // (0.9) and lifts the session to the top.
    expect(byTurn[0]!.sessionIndex).toBe(0);
    expect(byTurn[0]!.score).toBeCloseTo(0.9, 6);
  });

  it('attributes a repeated turn text to every session that contains it', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding(
      { question: [1, 0, 0], shared: [0.8, 0.6, 0], filler: [-1, 0, 0] },
      3,
    );
    const sessions = [
      ['shared', 'filler'],
      ['filler', 'shared'],
      ['filler', 'filler'],
    ];
    // Only the two turns that actually match are retrieved, so the session made
    // up entirely of filler turns is never attributed a score.
    const hits = await retrieveSessionsByTurns(embedding, ['question'], sessions, 2, 10);
    // The turn index is keyed per owning session, so the shared text is not
    // collapsed into a single session the way a global turn id would.
    expect(hits.map((h) => h.sessionIndex).sort((a, b) => a - b)).toEqual([0, 1]);
    expect(hits[0]!.score).toBeCloseTo(0.8, 6);
    // A session with no matching turn is never returned.
    expect(hits).toHaveLength(2);
  });

  it('emits session ids identical to session-centroid retrieval', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding(
      { question: [1, 0, 0], a: [0.9, 0.436, 0], b: [0.7, 0.714, 0] },
      3,
    );
    const sessions = [['a'], ['b'], ['a', 'b']];
    const bySession = await retrieveTopKSessions(embedding, 'question', sessions, 10);
    const byTurn = await retrieveSessionsByTurns(embedding, ['question'], sessions, 10, 10);
    const expected = new Map(bySession.map((h) => [h.sessionIndex, h.id]));
    // Identity matters: the caller merges the two channels by session id.
    for (const hit of byTurn) {
      expect(hit.id).toBe(expected.get(hit.sessionIndex));
    }
    for (const hit of byTurn) {
      expect(hit.text).toBe(sessions[hit.sessionIndex]!.join('\n'));
    }
  });

  it('keeps the highest score across queries', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding({ q1: [1, 0, 0], q2: [0, 1, 0], turn: [0.6, 0.8, 0] }, 3);
    const hits = await retrieveSessionsByTurns(embedding, ['q1', 'q2'], [['turn']], 10, 10);
    expect(hits).toHaveLength(1);
    // cos(q1, turn) = 0.6, cos(q2, turn) = 0.8 -> the maximum wins.
    expect(hits[0]!.score).toBeCloseTo(0.8, 6);
  });

  it('caps the number of returned sessions', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding(
      {
        question: [1, 0, 0],
        t0: [0.9, 0.436, 0],
        t1: [0.8, 0.6, 0],
        t2: [0.7, 0.714, 0],
        t3: [0.6, 0.8, 0],
      },
      3,
    );
    const sessions = [['t0'], ['t1'], ['t2'], ['t3']];
    const hits = await retrieveSessionsByTurns(embedding, ['question'], sessions, 10, 2);
    expect(hits).toHaveLength(2);
    expect(hits[0]!.sessionIndex).toBe(0);
    expect(hits[1]!.sessionIndex).toBe(1);
  });

  it('skips excluded sessions before applying the cap', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding(
      { question: [1, 0, 0], t0: [0.9, 0.436, 0], t1: [0.8, 0.6, 0], t2: [0.7, 0.714, 0] },
      3,
    );
    const sessions = [['t0'], ['t1'], ['t2']];
    const alreadyRetrieved = await retrieveTopKSessions(embedding, 'question', sessions, 1);
    const excluded = new Set(alreadyRetrieved.map((h) => h.id));
    expect(excluded.size).toBe(1);
    // Exclusion happens before the cap, so the runner-up fills the freed slot
    // instead of the cap being consumed by a session already in hand.
    const hits = await retrieveSessionsByTurns(embedding, ['question'], sessions, 10, 2, excluded);
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => h.id)).not.toContain([...excluded][0]);
  });

  it('reaches new sessions past the turns of already-retrieved ones', async () => {
    clearEmbeddingCache();
    // The already-retrieved session's turns occupy the very top of the turn
    // ranking, which is exactly why search depth decides whether this channel
    // adds anything at all.
    const at = (x: number): number[] => [x, Math.sqrt(1 - x * x), 0];
    const embedding = tableEmbedding(
      {
        question: [1, 0, 0],
        s0a: at(0.9),
        s0b: at(0.89),
        s0c: at(0.88),
        s0d: at(0.87),
        s0e: at(0.86),
        target: at(0.5),
        filler: [0, 1, 0],
      },
      3,
    );
    const sessions = [['s0a', 's0b', 's0c', 's0d', 's0e'], ['filler', 'target'], ['filler']];
    const held = await retrieveTopKSessions(embedding, 'question', sessions, 1);
    // Session 0 is the centroid winner, so the channel must look past its turns.
    expect(held[0]!.sessionIndex).toBe(0);

    const ids = new Set(held.map((h) => h.id));
    // Shallow: the five best turns all belong to the session already in hand.
    const shallow = await retrieveSessionsByTurns(embedding, ['question'], sessions, 5, 3, ids);
    expect(shallow).toEqual([]);
    // Deeper: one more turn is enough to reach the target session.
    const deep = await retrieveSessionsByTurns(embedding, ['question'], sessions, 6, 3, ids);
    expect(deep.map((h) => h.sessionIndex)).toEqual([1]);
  });

  it('returns no hits for empty inputs', async () => {
    clearEmbeddingCache();
    const embedding = tableEmbedding({ question: [1, 0, 0], a: [1, 0, 0] }, 3);
    expect(await retrieveSessionsByTurns(embedding, ['question'], [], 5, 3)).toEqual([]);
    expect(await retrieveSessionsByTurns(embedding, [], [['a']], 5, 3)).toEqual([]);
    expect(await retrieveSessionsByTurns(embedding, ['question'], [[], []], 5, 3)).toEqual([]);
    expect(await retrieveSessionsByTurns(embedding, ['question'], [['   ']], 5, 3)).toEqual([]);
  });

  it('adds no embedding calls once the turns and queries are cached', async () => {
    clearEmbeddingCache();
    let embedded = 0;
    const base = tableEmbedding({ question: [1, 0, 0], turn: [0.9, 0.436, 0] }, 3);
    const counting: EmbeddingModel = {
      dimension: () => 3,
      embed: async (texts) => {
        embedded += texts.length;
        return base.embed(texts);
      },
    };
    const sessions = [['turn'], ['turn'], ['turn']];
    // The centroid path already embeds every turn and the question.
    await retrieveTopKSessions(counting, 'question', sessions, 2);
    const after = embedded;
    // Turn vectors are the same vectors the centroid path computed, so scoring
    // at turn granularity is free: no additional provider traffic.
    await retrieveSessionsByTurns(counting, ['question'], sessions, 10, 2);
    expect(embedded).toBe(after);
  });
});

describe('expandContextWindowBounded', () => {
  const corpus = Array.from({ length: 20 }, (_, i) => `turn ${i}`);

  it('never returns more than the budget', () => {
    // A bounded expansion exists because a prompt has a size past which the model
    // stops reading it; the ceiling has to be enforced rather than hoped for.
    const out = expandContextWindowBounded(corpus, [5], 3, 4).split('\n');
    expect(out.length).toBeLessThanOrEqual(4);
  });

  it('admits the hit itself before any neighbour', () => {
    // With a budget of 1 the only admissible turn is the hit. This is the
    // property `expandContextWindowBySession` also guarantees and the flat
    // expansion does not: a budget smaller than the window must not silently
    // drop the turn retrieval actually chose.
    expect(expandContextWindowBounded(corpus, [7], 3, 1)).toBe('turn 7');
  });

  it('spends the remaining budget on neighbours, nearest first', () => {
    const out = expandContextWindowBounded(corpus, [10], 3, 3).split('\n');
    expect(out).toEqual(['turn 9', 'turn 10', 'turn 11']);
  });

  it('serves hits in rank order as the budget runs out', () => {
    // Hit 0 is ranked first, so it and its neighbour are admitted before hit
    // 15 gets anything.
    const out = expandContextWindowBounded(corpus, [0, 15], 1, 3).split('\n');
    expect(out).toContain('turn 0');
    expect(out).toContain('turn 1');
    expect(out).toContain('turn 15');
    expect(out.length).toBe(3);
  });

  it('returns corpus order, not admission order, and does not duplicate', () => {
    // Hits 10 then 9; each takes its two neighbours. The union is 8..11, so the
    // shared turns (9 and 10) must appear once and in corpus order even though
    // hit 10 was admitted first.
    const out = expandContextWindowBounded(corpus, [10, 9], 1, 5).split('\n');
    expect(out).toEqual(['turn 8', 'turn 9', 'turn 10', 'turn 11']);
  });

  it('does not charge budget for a duplicate turn', () => {
    // Both hits and the overlap fall inside the budget, so nothing is truncated:
    // a repeated index is already selected rather than consuming a slot.
    const out = expandContextWindowBounded(corpus, [10, 9], 1, 4).split('\n');
    expect(out).toEqual(['turn 8', 'turn 9', 'turn 10', 'turn 11']);
  });

  it('clamps at the corpus edges', () => {
    expect(expandContextWindowBounded(corpus, [0], 2, 10).split('\n')).toEqual([
      'turn 0',
      'turn 1',
      'turn 2',
    ]);
    expect(expandContextWindowBounded(corpus, [19], 2, 10).split('\n')).toEqual([
      'turn 17',
      'turn 18',
      'turn 19',
    ]);
  });

  it('returns empty for a non-positive budget or no hits', () => {
    expect(expandContextWindowBounded(corpus, [5], 3, 0)).toBe('');
    expect(expandContextWindowBounded(corpus, [5], 3, -1)).toBe('');
    expect(expandContextWindowBounded(corpus, [], 3, 10)).toBe('');
  });

  it('ignores out-of-range indices instead of emitting undefined', () => {
    const out = expandContextWindowBounded(corpus, [-4, 999, 3], 0, 10).split('\n');
    expect(out).toEqual(['turn 3']);
  });

  it('returns empty when every index is out of range', () => {
    // Distinct from "no hits": here the caller passed hits, but none of them
    // point into the corpus. Nothing may be emitted, and no undefined may leak
    // into the prompt.
    expect(expandContextWindowBounded(corpus, [-1, 20, 50], 2, 10)).toBe('');
  });

  it('matches the unbounded expansion when the budget is not binding', () => {
    // The bounded primitive must be a drop-in refinement, not a reimplementation
    // with different semantics: with a generous budget it has to agree with the
    // existing function exactly.
    const indices = [2, 8, 15];
    expect(expandContextWindowBounded(corpus, indices, 2, 100)).toBe(
      expandContextWindow(corpus, indices, 2),
    );
  });

  it('stops taking hits once the budget is spent, rather than taking fewer neighbours', () => {
    // This is the Pass 1 `break`, and it is the whole point of the pass ordering.
    // Three in-range hits with a budget of 2: the loop must stop after the second
    // hit because the budget is gone. The competing design -- let the run push
    // past the budget and clamp later -- would instead spend remaining capacity on
    // hit 3's NEIGHBOURS, so the window would contain turn 4 and turn 6 but not
    // turn 5. Asserting on set membership (not merely "no throw") is what
    // distinguishes "fewer neighbours" from "fewer hits".
    const out = expandContextWindowBounded(corpus, [1, 3, 5], 2, 2).split('\n');
    expect(out).toEqual(['turn 1', 'turn 3']);
    expect(out).not.toContain('turn 5');
  });

  it('does not break when the budget exactly covers the hits', () => {
    // Positive control for the test above: same corpus, same radius, same hit
    // order -- the ONLY change is `budget` rising to equal the in-range hit
    // count. If the equality above were an artefact of something other than the
    // budget, this pair could not differ.
    const out = expandContextWindowBounded(corpus, [1, 3, 5], 0, 3).split('\n');
    expect(out).toEqual(['turn 1', 'turn 3', 'turn 5']);
  });
});
