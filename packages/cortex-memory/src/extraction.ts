/**
 * The extraction pipeline: the caller `buildProposerPrompt` did not have.
 *
 * ## What was missing, and what its absence cost
 *
 * `AUDIT-LEDGER-COMPLETENESS.md` §4 records it as a `blocked` row: the proposer was exported from
 * `cortex-core`, tested, and imported by nothing outside its own test. So the product could print turns
 * and nothing else, while the `S10` row's own competitor recipe priced the alternative — *a system can
 * beat a verbatim window by choosing what text it prints*. This module is that choice: it asks the
 * proposer about the turns a question is about to show, and the renderer prints the atoms instead.
 *
 * ## Where the model call happens, and why not at ingest
 *
 * `DESIGN-EXTRACTION-PATH.md` §2 put the call at ingest, on the argument that extraction moves cost from
 * read time to write time. It does, and the first sketch of this file did it there — which would have
 * bought one call per **turn in the corpus**. A LongMemEval-S haystack is hundreds of sessions, and the
 * registered arm prints forty turns of it: 90% of that bill would have bought atoms for text the reader
 * never sees, on a run whose whole purpose is the reader's accuracy.
 *
 * So the call is **lazy, at render, memoised by wording**. The atoms are identical either way — they are a
 * function of the sentence and the prompt version — and the bill becomes proportional to what is printed.
 * A second question over an overlapping haystack pays only for the turns it newly prints.
 *
 * ## Why `propose` is injected, and why it takes text rather than an `LLM`
 *
 * This package owns no provider and reads no key. The arm supplies `(text) => proposer.propose(text)`,
 * where the proposer is `TriageProposer` — so the four gates that already exist (content grounding, rule
 * re-check, `retention: 'never'`, span bounds) run over every atom a reader is shown, and there is no
 * second implementation of "what may a model add" to keep in step.
 *
 * The consequence worth stating: **the prompt is `triage-proposer/v4`, the same prompt `D1`'s dataset was
 * read under** (A3 round 2, 20 pairs). A new prompt for extraction would have needed its own fidelity
 * reading before it could be trusted; reusing this one means `D1`'s 44.1% verbatim share is a reading
 * about the atoms the product would actually print, not about a sibling prompt.
 *
 * ## What happens when it fails
 *
 * The turn is printed as it always was, and the failure is **counted**. A stage that fired on forty turns
 * and produced nothing must not read the same as one that never fired — the shape `rerankDegraded` and
 * `truncatedCalls` established. Two failure kinds are cached as the empty answer because the model did
 * answer: `empty` and `all-withheld` are statements about the sentence, and re-asking them costs a call
 * for the same result. A provider error is not cached: it is a statement about the network.
 */

import {
  ExtractionCache,
  projectAtoms,
  type ExtractionStats,
  type Atom,
} from '@agentix-e/cortex-core';
import { PROPOSER_PROMPT_VERSION, type ProposalResult } from '@agentix-e/cortex-core';

import type { AdmittedTurn } from './admission.js';

/** The one call this module makes, injected so the package stays provider-agnostic. */
export type ExtractionProposer = (text: string) => Promise<ProposalResult>;

/**
 * How many proposer calls one render has in flight by default.
 *
 * Eight, and the number is a compromise between two measured bounds. `48575420551` was serial and spent
 * 3h44m reaching question 100 of 150 in the first of eight passes, which is a job that cannot finish
 * inside its own timeout. At the other end, the same run saw 87 `429` answers across 50,786 requests at
 * four reader workers, so a width far above the reader's would turn a wall-clock problem into a retry
 * ladder problem -- the cost of which is wall clock, which is what this constant is trying to buy back.
 */
const DEFAULT_CONCURRENCY = 8;

/** The knobs every extraction path takes, whichever way it obtains a proposal. */
export type ExtractionTuning = {
  /**
   * Part of every cache key. Defaults to the proposer's own version, and a deployment that keeps its own
   * prompt must name its own — two prompts sharing entries make a comparison measure the cache.
   */
  readonly promptVersion?: string;
  /** Overrides the memo. Supplied when a caller wants to read its statistics separately. */
  readonly cache?: ExtractionCache;
  /** The memo's bound, when this module builds it. */
  readonly maxEntries?: number;
  /**
   * How many proposer calls one render may have in flight. Defaults to {@link DEFAULT_CONCURRENCY}.
   *
   * A knob rather than a constant because the two things it trades are the deployment's: a provider with a
   * per-key concurrency limit wants a small number, and a run that has to finish inside a job timeout wants
   * a large one. What it cannot change is the prompt: every call is about one sentence and the results are
   * re-attached by the sentence they came from, so the rendered bytes are the same at any width.
   */
  readonly concurrency?: number;
};

export type ExtractionOptions = ExtractionTuning & {
  /**
   * Ask the proposer about one sentence.
   *
   * Typed as `TriageProposer['propose']`'s result rather than as raw JSON, because the gates are the
   * reason to use the proposer at all: a raw reply would have to be re-validated here, which is a second
   * copy of `proposer.ts`'s four gates.
   */
  readonly propose: ExtractionProposer;
};

/** What this pipeline did, in the shape the other stages' censuses use: counts beside calls. */
export type ExtractionCensus = {
  /** Distinct sentences asked about (hits included: this is what the prompt looked up). */
  readonly turns: number;
  /** Calls actually spent. */
  readonly calls: number;
  /** Calls whose reply was unusable, by kind. Never cached except where noted. */
  readonly failed: { readonly provider: number; readonly malformed: number };
  /** Sentences the model answered with nothing usable. Cached as empty. */
  readonly withoutAtoms: number;
  /** Atoms handed to the renderer. */
  readonly atoms: number;
  /** Of those, the ones that are slices rather than distillations. */
  readonly verbatim: number;
  /** The share `D1` reads, or `null` when no atom was produced. */
  readonly verbatimShare: number | null;
  /** Atoms the projection refused, by cause. */
  readonly refused: { readonly empty: number; readonly unattested: number };
  readonly cache: ExtractionStats;
};

export class ExtractionPipeline {
  readonly #propose: ExtractionProposer;
  readonly #cache: ExtractionCache;
  readonly #version: string;
  readonly #concurrency: number;
  #turns = 0;
  #calls = 0;
  #providerFailed = 0;
  #malformed = 0;
  #withoutAtoms = 0;
  #atoms = 0;
  #verbatim = 0;
  #refusedEmpty = 0;
  #refusedUnattested = 0;

  constructor(options: ExtractionOptions) {
    this.#propose = options.propose;
    this.#version = options.promptVersion ?? PROPOSER_PROMPT_VERSION;
    this.#concurrency = Math.max(1, Math.trunc(options.concurrency ?? DEFAULT_CONCURRENCY));
    this.#cache =
      options.cache ??
      (options.maxEntries === undefined
        ? new ExtractionCache()
        : new ExtractionCache({ maxEntries: options.maxEntries }));
  }

  /**
   * The atoms for one turn's body, or `undefined` when the turn should be printed as it is.
   *
   * `undefined` is the fallback and not an error: a turn whose extraction failed is a turn the product
   * already knows how to show. The only thing that must not happen is a turn printed as an empty string,
   * which is why an empty atom list is returned as `undefined` rather than as `[]` — the renderer would
   * otherwise print a turn as nothing.
   */
  async atomsFor(body: string): Promise<readonly Atom[] | undefined> {
    if (body.trim() === '') return undefined;
    this.#turns += 1;

    const memo = this.#cache.get(body, this.#version);
    if (memo !== undefined) return memo.length === 0 ? undefined : memo;

    this.#calls += 1;
    let result: ProposalResult;
    try {
      result = await this.#propose(body);
    } catch {
      // A throw is a caller's proposer misbehaving, not a fact about the sentence: counted, not cached.
      this.#providerFailed += 1;
      return undefined;
    }

    if (!result.ok) {
      if (result.failure.reason === 'provider-error' || result.failure.reason === 'malformed') {
        if (result.failure.reason === 'provider-error') this.#providerFailed += 1;
        else this.#malformed += 1;
        return undefined;
      }
      // `empty` and `all-withheld`: the model answered, and the answer is "nothing usable".
      this.#withoutAtoms += 1;
      this.#cache.put(body, this.#version, []);
      return undefined;
    }

    const projected = projectAtoms(
      body,
      result.proposal.facts.map((fact) => fact.text),
    );
    this.#refusedEmpty += projected.refused.filter((reason) => reason === 'empty').length;
    this.#refusedUnattested += projected.refused.filter((reason) => reason === 'unattested').length;

    if (projected.atoms.length === 0) {
      this.#withoutAtoms += 1;
      this.#cache.put(body, this.#version, []);
      return undefined;
    }

    this.#atoms += projected.atoms.length;
    this.#verbatim += projected.atoms.filter((atom) => atom.verbatim).length;
    this.#cache.put(body, this.#version, projected.atoms);
    return projected.atoms;
  }

  /**
   * The turns a route is about to print, with their content replaced by atoms where there are any.
   *
   * ## The head is kept
   *
   * On the capped routes a turn's content arrives with its own `[date] {role}:` head attached, and `TR`'s
   * answers *are* dates. An extraction that replaced the whole content would delete the dateline from
   * every turn it touched, which is the defect `43427857069` recorded for the window (226 of 10,381 items
   * losing their dateline, 139 of them on `TR`). So the head is split off, the body is extracted, and the
   * head is re-attached: the atoms answer "what did this turn say", and the dateline is not part of that.
   *
   * ## Identity is preserved
   *
   * Every other field is carried through untouched, so everything downstream that keys on `turn.id`
   * — the evidence record, the supersede marks, the width plan — sees the same turns it would have seen.
   * Only the bytes change, which is the entire mechanism.
   */
  async render(turns: readonly AdmittedTurn[]): Promise<AdmittedTurn[]> {
    const parsed = turns.map((turn) => splitHead(turn.content));
    // One entry per distinct sentence, in first-appearance order. Deduplicated rather than passed straight
    // through because concurrency would otherwise have two calls for the same wording in flight at once,
    // both finding an empty memo -- the sequential version answered the second one from the first one's
    // entry, and a concurrent version that kept the duplicates would pay twice for a saving this module
    // claims. `Set` preserves insertion order, so the order below is the turn order.
    const bodies = [...new Set(parsed.map((entry) => entry.body))];
    const atoms = new Map<string, readonly Atom[] | undefined>();

    for (let start = 0; start < bodies.length; start += this.#concurrency) {
      const batch = bodies.slice(start, start + this.#concurrency);
      const results = await Promise.all(batch.map((body) => this.atomsFor(body)));
      batch.forEach((body, index) => atoms.set(body, results[index]));
    }

    return turns.map((turn, index) => {
      const entry = parsed[index] as { readonly head: string; readonly body: string };
      const list = atoms.get(entry.body);
      // Not an empty string: a turn whose extraction produced nothing is a turn the product already knows
      // how to print, and `atomsFor` returns the same `undefined` for a failure and for a model that said
      // the sentence carries no fact.
      if (list === undefined) return turn;
      return { ...turn, content: `${entry.head}${list.map((atom) => atom.text).join(' ')}` };
    });
  }

  /** Erase the memo entries these sentences occupy. The ninth erasure surface's own half. */
  forget(texts: readonly string[]): number {
    return this.#cache.forget(keysOf(texts));
  }

  /** How many of these sentences the memo still holds, over both the whole text and its body. */
  held(texts: readonly string[]): number {
    return this.#cache.held(keysOf(texts));
  }

  census(): ExtractionCensus {
    return {
      turns: this.#turns,
      calls: this.#calls,
      failed: { provider: this.#providerFailed, malformed: this.#malformed },
      withoutAtoms: this.#withoutAtoms,
      atoms: this.#atoms,
      verbatim: this.#verbatim,
      verbatimShare: this.#atoms === 0 ? null : this.#verbatim / this.#atoms,
      refused: { empty: this.#refusedEmpty, unattested: this.#refusedUnattested },
      cache: this.#cache.stats(),
    };
  }
}

/** Wire the pipeline. A function rather than `new` at the call site, matching `assembleMemory`'s style. */
export function prepareExtraction(options: ExtractionOptions): ExtractionPipeline {
  return new ExtractionPipeline(options);
}

/**
 * Every key these texts can occupy: the whole string and, when it carries a head, its body.
 *
 * Deduplicated, because a text with no head has itself as its body and a count that reported two entries
 * for one would make an erasure's number wrong in the direction that looks like thoroughness. A caller may
 * know the wording either as the product stored it (`[date] user: ...`) or as the sentence alone, and it
 * should not have to know which of the two the memo used.
 */
function keysOf(texts: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const text of texts) {
    keys.add(text);
    keys.add(splitHead(text).body);
  }
  return [...keys];
}

/**
 * The `[date] {role}:` head and the sentence after it.
 *
 * The pattern is deliberately narrow: it matches a bracketed head followed by a role word and a colon, and
 * nothing else. A sentence that happens to start with a bracket — `[Note] I moved` — has no role word, so
 * it is left whole and extracted as one piece. The narrowness is the point: a greedy head-splitter would
 * quietly start extracting only the tail of some turns.
 */
function splitHead(content: string): { readonly head: string; readonly body: string } {
  const match = /^(\[[^\]]{0,64}\]\s+[A-Za-z][\w-]{0,23}:\s*)/.exec(content);
  if (match === null) return { head: '', body: content };
  const head = match[1] as string;
  return { head, body: content.slice(head.length) };
}
