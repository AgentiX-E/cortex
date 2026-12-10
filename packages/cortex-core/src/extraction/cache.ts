/**
 * The extraction memo: what an atom costs once rather than once per question.
 *
 * ## Why the key is the wording and not the turn's identity
 *
 * An atom is a **function of (text, prompt version)**. Nothing else reaches it: the proposer is given a
 * sentence and returns statements about that sentence, and the turn's session, ordinal and clock are not
 * inputs. So two identical turns in two sessions have the same atoms by construction, and a cache keyed
 * by identity would pay twice for the same answer and store two copies of the same bytes.
 *
 * The second reason is erasure. The product's erasure is a statement about **wording** — `Corpus.forget`
 * matches on text, `SearchIndex.forget` matches on text, and `EmbeddingMemo.forget` matches on text —
 * because the identity a card was cut from is not recorded anywhere. A memo keyed by wording is erased by
 * exactly the same statement, with no second derivation of "which entries hold this sentence".
 *
 * ## Why the version is part of the entry rather than only of the key
 *
 * `DESIGN-EMBEDDING-CACHE-DIMENSION-KEY.md` records the defect: two configurations sharing a cache make an
 * A/B measure the cache. The same defect arrives here the first time somebody changes the proposer prompt,
 * and it is worse than it sounds — the atoms would be *correct* for the old prompt and silently served to
 * the new one, so the run would report the new prompt's accuracy and the old prompt's atoms.
 *
 * Storing the version beside the atoms lets `get` **refuse** rather than merely miss, and the refusal is
 * counted (`drifted`). A miss says "not asked yet"; a refusal says "asked, under another prompt". The two
 * are different facts and only one of them means the bill was wasted.
 *
 * ## Why it is bounded
 *
 * A 500-question run asks about hundreds of thousands of turn texts, and a memo that keeps every one of
 * them is a leak with a hit rate. The bound is an LRU at {@link DEFAULT_MAX_ENTRIES}, and evictions are
 * counted so that "the cache worked" stays falsifiable: a run whose `evicted` is large is a run whose hit
 * rate the bound, not the repetition, decided.
 */

import type { Atom } from './atom.js';

/**
 * How many texts the memo holds by default.
 *
 * Twice the turns in the largest LongMemEval-S haystack this repository measures against, with room for a
 * second repetition's worth. It is a product default rather than a tuned number, and `stats().evicted`
 * is what says whether it bound.
 */
export const DEFAULT_MAX_ENTRIES = 4096;

export type ExtractionStats = {
  /** Answers served from the memo. */
  readonly hits: number;
  /** Questions the memo had no entry for. */
  readonly misses: number;
  /** Entries refused because they were written under another prompt version, and dropped. */
  readonly drifted: number;
  /** Entries dropped because the bound was reached. Non-zero means the hit rate is the bound's. */
  readonly evicted: number;
  /** Texts held now. */
  readonly entries: number;
};

type Entry = {
  readonly promptVersion: string;
  readonly atoms: readonly Atom[];
};

export class ExtractionCache {
  readonly #max: number;
  /**
   * Insertion order is the LRU order: `Map` preserves it, `get` re-inserts, and the oldest key is the
   * first one iteration yields. A separate linked list would be the same structure with a bug surface.
   */
  readonly #entries = new Map<string, Entry>();
  #hits = 0;
  #misses = 0;
  #drifted = 0;
  #evicted = 0;

  constructor(options: { readonly maxEntries?: number } = {}) {
    const max = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (!Number.isInteger(max) || max < 1) {
      throw new RangeError(
        'maxEntries must be a positive integer: a memo that holds nothing is not a memo',
      );
    }
    this.#max = max;
  }

  /**
   * The atoms for this text under this prompt version, or `undefined`.
   *
   * A different version is a **refusal**: the entry is dropped and counted, because keeping it would let
   * the next `get` with the old version hit an entry the new prompt has already invalidated, and the run
   * that alternated versions would be the only one to notice.
   */
  get(text: string, promptVersion: string): readonly Atom[] | undefined {
    const entry = this.#entries.get(text);
    if (entry === undefined) {
      this.#misses += 1;
      return undefined;
    }
    if (entry.promptVersion !== promptVersion) {
      this.#entries.delete(text);
      this.#drifted += 1;
      this.#misses += 1;
      return undefined;
    }
    // Re-insert so the eviction order is last-used rather than first-written.
    this.#entries.delete(text);
    this.#entries.set(text, entry);
    this.#hits += 1;
    return entry.atoms;
  }

  /** Record an answer. Empty lists are recorded too: "asked, nothing to print" is a fact worth keeping. */
  put(text: string, promptVersion: string, atoms: readonly Atom[]): void {
    this.#entries.delete(text);
    this.#entries.set(text, { promptVersion, atoms });
    // No `done` check: the loop condition guarantees at least one key, and a guard for a state the
    // condition excludes is a branch no test can enter -- which reads as coverage debt forever instead of
    // as the impossible thing it is.
    while (this.#entries.size > this.#max) {
      const oldest = this.#entries.keys().next().value as string;
      this.#entries.delete(oldest);
      this.#evicted += 1;
    }
  }

  /**
   * Drop every entry whose key is one of these texts. Returns how many bytes-bearing entries went.
   *
   * This is the memo's half of the erasure contract: `held` and `forget` over **wording**, the same
   * statement `Corpus` makes. An atom derived from a turn that a person withdrew must not survive in a
   * cache that can be asked about that wording, and counting the removals is what lets an erasure
   * report a number rather than a promise.
   */
  forget(texts: readonly string[]): number {
    let removed = 0;
    // Deduplicated, because the list a caller passes is **not** a set: an erasure plan collects every string
    // an erased row held, and one sentence appears in five fields of it. Counting duplicates would report an
    // erasure of five entries for one, which is the kind of number that makes an audit look thorough.
    for (const text of new Set(texts)) {
      if (this.#entries.delete(text)) removed += 1;
    }
    return removed;
  }

  /** How many of these texts the memo still holds. Read after `forget`, never to decide it. */
  held(texts: readonly string[]): number {
    let held = 0;
    // Deduplicated for the reason `forget` deduplicates, and one more: this number is printed in the consent
    // prompt, and a prompt that says five when one entry is held over-reports what is about to be destroyed.
    for (const text of new Set(texts)) {
      if (this.#entries.has(text)) held += 1;
    }
    return held;
  }

  stats(): ExtractionStats {
    return {
      hits: this.#hits,
      misses: this.#misses,
      drifted: this.#drifted,
      evicted: this.#evicted,
      entries: this.#entries.size,
    };
  }
}
